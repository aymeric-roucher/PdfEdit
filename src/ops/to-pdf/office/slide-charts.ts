import { attr, inside, kid, kids } from "./dom";
import { dateIn } from "./dates";
import { numberIn } from "./numbers";

interface Said { percent?: number; dataIndex?: number; name?: string }
interface Label { show?: boolean; position?: string; offset?: [number, number]; formatter?: string | ((said: Said) => string); fontSize?: number; fontFamily?: string; color?: string; overflow?: "none" }
interface Point { value?: number | null; name?: string; label?: Label; labelLine?: Series["labelLine"]; itemStyle?: { color?: string }; selected?: boolean; selectedOffset?: number }
interface Series { type?: string; name?: string; center?: (string | number)[]; radius?: string | number | (string | number)[]; data?: (Point | number | null)[]; label?: Label; labelLine?: { show?: boolean; length?: number; length2?: number }; selectedOffset?: number; stack?: string; stackStrategy?: "all"; xAxisIndex?: number; yAxisIndex?: number; labelLayout?: (label: { dataIndex?: number }) => { dx: number; dy: number } }
interface Letters { fontSize?: number; fontFamily?: string; fontWeight?: string; color?: string }
/** A chart like a web: its names stand around it. */
interface Web { indicator?: { name?: string; axisLabel?: Letters }[]; radius?: number; center?: [number, number]; axisName?: Letters & { textStyle?: Letters }; axisNameGap?: number }
interface Axis { type?: string; name?: string; nameGap?: number; nameTextStyle?: Letters; data?: unknown[]; min?: number; max?: number; interval?: number; inverse?: boolean; axisLabel?: { show?: boolean; fontSize?: number; fontFamily?: string; color?: string; showMinLabel?: boolean; showMaxLabel?: boolean; formatter?: string | ((value: number) => string) }; axisLine?: { show?: boolean }; splitLine?: { show?: boolean } }
interface Title { text?: string; left?: number | string; top?: number | string; textStyle?: { fontSize?: number; fontFamily?: string; fontWeight?: string; color?: string; width?: number; overflow?: "break" } }
/** What the library asks to draw for a chart. */
export interface Option { series?: Series[]; xAxis?: Axis[]; yAxis?: Axis[]; title?: Title[]; radar?: Web[]; color?: string[]; grid?: (Partial<Record<"top" | "bottom" | "left" | "right", number | string>> & { containLabel?: boolean; outerBoundsMode?: "same"; outerBoundsContain?: "all" })[] }

const valueOf = (from: Element | undefined, ...path: string[]): number | undefined => {
  const value = attr(kid(from, ...path), "val");
  return value === undefined ? undefined : Number(value);
};
const isHidden = (line: Element | undefined): boolean => Boolean(kid(line, "noFill"));
const pointOf = (point: Point | number | null): Point => (point !== null && typeof point === "object" ? point : { value: point });

/** Pixels, from a number of them or a part of the whole. */
const pixels = (length: number | string | undefined, whole: number): number => (String(length).endsWith("%") ? (Number.parseFloat(String(length)) / 100) * whole : Number(length ?? 0));
const widthOf = (text: string, { fontSize = 12, fontFamily = "sans-serif" }: { fontSize?: number; fontFamily?: string } = {}): number => {
  const pen = new OffscreenCanvas(1, 1).getContext("2d")!;
  pen.font = `${fontSize}px ${fontFamily}`;
  return pen.measureText(text).width;
};

/** The values or names of the points of a series, by their number, and how the file writes them. */
function pointsOf(series: Element | undefined, part: "val" | "cat"): { points: Map<number, string>; code: string } {
  const [holder] = kids(kid(series, part));
  const list = /Lit$/.test(holder?.localName ?? "") ? holder : kids(holder).find(({ localName }) => /Cache$/.test(localName));
  return { points: new Map(kids(list, "pt").map((point) => [Number(attr(point, "idx")), kid(point, "v")?.textContent ?? ""])), code: kid(list, "formatCode")?.textContent ?? "General" };
}
/** A number or a date, written in its format: the library drops the signs around the figures. */
const say = (value: number, code: string): string => (code === "General" ? String(Number(value.toPrecision(12))) : dateIn(code, value, false) ?? numberIn(code, value) ?? String(value));
/** The format that the file asks for, or else that of the values. */
const codeOf = (format: Element | undefined, values: string): string => (format && attr(format, "sourceLinked") !== "1" ? attr(format, "formatCode")! : values);
const isShares = (group: Element | null | undefined): boolean => attr(kid(group, "grouping"), "val") === "percentStacked";

/** The size of letters in pixels: their own, or that of the whole chart, or 10 points. */
function lettersOf(from: Element | undefined): number {
  const sizeOf = (one: Element | undefined): string | undefined => attr(inside(kid(one, "txPr"), "defRPr"), "sz");
  return Number(sizeOf(from) ?? sizeOf(from?.ownerDocument.documentElement) ?? 1000) / 75;
}

/** An axis that is not shown still says how long the bars are and where they start, and a line without color is not drawn. */
function settleAxes(option: Option, plot: Element): void {
  const axes = [...(option.xAxis ?? []), ...(option.yAxis ?? [])];
  const values = kids(plot, "valAx");
  const named = kids(plot).filter(({ localName }) => localName === "catAx" || localName === "dateAx");
  if (!named.length) values.sort((one, two) => Number(/[lr]/.test(attr(kid(one, "axPos"), "val") ?? "")) - Number(/[lr]/.test(attr(kid(two, "axPos"), "val") ?? "")));
  for (const [kind, written] of [["value", values], ["category", named]] as const) {
    for (const [index, axis] of axes.filter(({ type }) => type === kind).entries()) {
      const own = written[index];
      if (!own) continue;
      if (kind === "value") {
        const [min, max] = [valueOf(own, "scaling", "min"), valueOf(own, "scaling", "max")];
        if (min !== undefined) axis.min = min;
        if (max !== undefined) axis.max = max;
      }
      axis.axisLabel = { ...axis.axisLabel, fontSize: lettersOf(own) };
      if (kind === "value" && axis.axisLabel) {
        const groups = kids(plot).filter((group) => kids(group, "axId").some((id) => attr(id, "val") === attr(kid(own, "axId"), "val")));
        const code = codeOf(kid(own, "numFmt"), pointsOf(kid(groups[0], "ser"), "val").code);
        axis.axisLabel.formatter = (value) => say(value, code === "General" && groups.some(isShares) ? "0%" : code);
      }
      axis.inverse = attr(kid(own, "scaling", "orientation"), "val") === "maxMin";
      if (isHidden(kid(own, "spPr", "ln"))) axis.axisLine = { ...axis.axisLine, show: false };
      if (isHidden(kid(own, "majorGridlines", "spPr", "ln"))) axis.splitLine = { ...axis.splitLine, show: false };
    }
  }
  const { points, code } = pointsOf(inside(plot, "ser"), "cat");
  if (code !== "General") for (const axis of axes) if (axis.type === "category") axis.data = axis.data?.map((name, index) => (points.get(index) ? say(Number(points.get(index)), code) : name));
  // Without names the bars have no place of their own, and are not put on one another.
  const most = Math.max(...option.series!.map(({ data }) => data?.length ?? 0));
  for (const axis of axes) if (axis.type === "category" && !axis.data?.length) axis.data = Array.from({ length: most }, (_, index) => index + 1);
}

/** What the label of a point says. */
function wordsOf(own: Element, index: number, { name = "", percent = 0 }: Said): string {
  const { points, code } = pointsOf(own, "val");
  const whole = kid(own, "dLbls");
  const from = [kids(whole, "dLbl").find((label) => valueOf(label, "idx") === index), whole, kid(own.parentElement, "dLbls")];
  const asks = (part: string): boolean => from.map((one) => attr(kid(one, part), "val")).find(Boolean) === "1";
  const written = codeOf(from.map((one) => kid(one, "numFmt")).find(Boolean), code);
  const value = points.get(index);
  const parts = [
    asks("showSerName") && inside(kid(own, "tx"), "v")?.textContent,
    asks("showCatName") && name,
    asks("showVal") && value && say(Number(value), written),
    asks("showPercent") && say(percent / 100, /%/.test(written) ? written : "0%"),
  ];
  return parts.filter(Boolean).join(from.map((one) => kid(one, "separator")?.textContent).find(Boolean) ?? " ");
}
/** The labels say what the file asks for, except those that the author wrote. */
function settleWords(series: Series, own: Element | undefined): void {
  if (!own || (inside(kid(own, "tx"), "v")?.textContent ?? series.name) !== series.name) return;
  const formatter = ({ dataIndex = 0, ...said }: Said): string => wordsOf(own, dataIndex, said);
  const isWritten = new Set(kids(kid(own, "dLbls"), "dLbl").filter((label) => kid(label, "tx")).map((label) => valueOf(label, "idx")));
  if (series.label?.show) series.label = { ...series.label, formatter };
  series.data = series.data?.map((written, index) => {
    const point = pointOf(written);
    return point.label?.show && !isWritten.has(index) ? { ...point, label: { ...point.label, formatter } } : written;
  });
}

/** The library adds up what goes up and what goes down in a pile, and forgets the parts that go down in a pile of percentages. */
function settlePiles(option: Option, plot: Element, bars: Element[]): void {
  const shares = bars.map((bar) => (isShares(bar.parentElement) ? new Map([...pointsOf(bar, "val").points].map(([at, value]) => [at, Number(value)])) : undefined));
  for (const [index, series] of option.series!.filter(({ type }) => type === "bar").entries()) {
    const own = shares[index];
    if (!own || ![...shares].some((one) => [...(one?.values() ?? [])].some((value) => value < 0))) continue;
    series.data = series.data?.map((written, at) => ({ ...pointOf(written), value: (own.get(at) ?? 0) / (shares.reduce((sum, one) => sum + Math.abs(one?.get(at) ?? 0), 0) || 1) }));
  }
  for (const [side, axes] of [["xAxisIndex", option.xAxis], ["yAxisIndex", option.yAxis]] as const) for (const [index, axis] of (axes ?? []).entries()) {
    if (axis.type !== "value") continue;
    const piled = option.series!.filter((series) => series.stack && (series[side] ?? 0) === index);
    const reached = [0]; // by the piles
    for (let at = 0; at < Math.max(0, ...piled.map(({ data }) => data?.length ?? 0)); at++) {
      const values = piled.map(({ data }) => pointOf(data?.[at] ?? null).value ?? 0);
      if (piled[0]!.type === "bar") reached.push(...[1, -1].map((way) => values.reduce((sum, value) => sum + (value * way > 0 ? value : 0), 0)));
      else { let sum = 0; for (const value of values) reached.push(sum += value); }
    }
    const [low, high] = [Math.min(...reached), Math.max(...reached)];
    if (low >= 0) continue;
    for (const series of piled) if (series.type === "line") series.stackStrategy = "all";
    const own = kids(plot, "valAx")[index];
    const given = [valueOf(own, "scaling", "min"), valueOf(own, "scaling", "max")];
    if (piled[0]!.type === "bar" && bars.some((bar) => isShares(bar.parentElement))) {
      [axis.min, axis.max] = [given[0] ?? -1, given[1] ?? (high > 0 ? 1 : 0)];
      continue;
    }
    const raw = (high - low) / 8;
    const unit = 10 ** Math.floor(Math.log10(raw));
    const step = valueOf(own, "majorUnit") ?? [1, 2, 5, 10].map((one) => one * unit).find((one) => one >= raw)!;
    const spare = 0.05 * (high - low); // the last line stands a little further than the last bar
    Object.assign(axis, { interval: step, min: given[0] ?? step * Math.floor((low - spare) / step), max: given[1] ?? (high > 0 ? step * Math.ceil((high + spare) / step) : 0) });
  }
}

/** An axis has as many numbers as it has room for, the first and the last included. */
function settleSteps(option: Option, plot: Element, chart: HTMLElement): void {
  const { width, height } = chart.getBoundingClientRect();
  const { top, bottom, left, right } = option.grid?.[0] ?? {};
  for (const [axes, others, isAcross] of [[option.xAxis, option.yAxis, true], [option.yAxis, option.xAxis, false]] as const) for (const axis of axes ?? []) {
    const { min, max, interval, axisLabel: label } = axis;
    if (axis.type !== "value" || !label || label.show === false || min === undefined || max === undefined || !interval) continue;
    const beside = others?.[0]; // whose names or numbers take their part of the chart
    const names = beside?.type === "category" ? (beside.data ?? []).map((name) => widthOf(String(name), beside.axisLabel)) : [widthOf(String(beside?.max ?? 0), beside?.axisLabel)];
    const room = isAcross ? width - pixels(left, width) - pixels(right, width) - Math.max(0, ...names) : height - pixels(top, height) - pixels(bottom, height) - (beside?.axisLabel?.show === false ? 0 : 1.4 * (beside?.axisLabel?.fontSize ?? 12));
    const { fontSize = 12 } = label;
    const each = isAcross ? Math.max(...[min, max].map((value) => widthOf(typeof label.formatter === "function" ? label.formatter(value) : String(value), label))) + fontSize / 2 : 1.2 * fontSize;
    const isGiven = kids(plot, "valAx").some((own) => valueOf(own, "majorUnit") !== undefined);
    const steps = (isGiven ? [1] : [1, 2, 5, 10, 20, 50, 100]).map((times) => times * interval).filter((step) => ((max - min) / step) * each <= room);
    const step = steps.find((one) => Math.abs((max - min) / one - Math.round((max - min) / one)) < 1e-6 && Math.abs(min / one - Math.round(min / one)) < 1e-6);
    if (step) axis.interval = step;
    if (step || !isGiven) Object.assign(label, { showMinLabel: true, showMaxLabel: true });
  }
}

/** The letters of a title: those that it asks for, or else those of the whole chart, times `larger`. */
const titleSize = (title: Element | undefined, larger: number, root: Element): number => {
  const own = ["rPr", "defRPr"].flatMap((name) => [...(title?.getElementsByTagNameNS("*", name) ?? [])]).map((letters) => attr(letters, "sz")).find(Boolean);
  return own ? Number(own) / 75 : larger * lettersOf(root);
};

/** The titles of the axes stand beyond their numbers, inside the frame: the library writes them out of it. */
function settleNames(option: Option, plot: Element, letters: Letters): void {
  const isNamed = (axis: Axis): boolean => Boolean(axis.name);
  if (!option.xAxis?.some(isNamed) && !option.yAxis?.some(isNamed)) return;
  for (const grid of option.grid ?? []) Object.assign(grid, { containLabel: false, outerBoundsMode: "same", outerBoundsContain: "all" });
  for (const [axes, isAcross] of [[option.xAxis, true], [option.yAxis, false]] as const) for (const axis of (axes ?? []).filter(isNamed)) {
    const { axisLabel: label = {}, min = 0, max = 0, interval = max } = axis;
    const words = axis.type === "category" ? (axis.data ?? []).map(String) : [min, max, min + interval].map((value) => (typeof label.formatter === "function" ? label.formatter(value) : String(value)));
    const numbers = label.show === false ? 0 : isAcross ? 1.2 * (label.fontSize ?? 12) : Math.max(0, ...words.map((word) => widthOf(word, label)));
    axis.nameGap = 8 + numbers + 6; // from the axis to its numbers, then to its title
    const own = kids(plot).map((one) => kid(one, "title")).find((title) => title && [...title.getElementsByTagNameNS("*", "t")].map(({ textContent }) => textContent).join("") === axis.name!.replace(/\{r\d+\|([^}]*)\}|\n/g, "$1"));
    axis.nameTextStyle = { ...letters, fontWeight: "bold", ...axis.nameTextStyle, fontSize: titleSize(own, 1, plot.ownerDocument.documentElement) };
  }
}

const ENDS: Record<string, [up: string, down: string, right: string, left: string]> = { top: ["top", "bottom", "right", "left"], insideTop: ["insideTop", "insideBottom", "insideRight", "insideLeft"], insideBottom: ["insideBottom", "insideTop", "insideLeft", "insideRight"] };

/** How far the author moved the labels, by the number of their point. */
const movesOf = (series: Element | undefined, { width, height }: DOMRect): Map<number | undefined, [number, number]> => new Map(kids(kid(series, "dLbls"), "dLbl").map((label) => {
  const layout = kid(label, "layout", "manualLayout");
  return [valueOf(label, "idx"), [(valueOf(layout, "x") ?? 0) * width, (valueOf(layout, "y") ?? 0) * height]];
}));

/** The labels take the letters of the chart when they say none. */
function settleLetters(series: Series, own: Element | undefined, letters: Letters): void {
  const whole = [kid(own, "dLbls"), kid(own?.parentElement, "dLbls")];
  const usual = lettersOf(whole.find((labels) => kid(labels, "txPr")) ?? own);
  if (series.label) series.label = { ...letters, ...series.label, fontSize: usual };
  series.data = series.data?.map((written, index) => {
    const point = pointOf(written);
    if (!point.label) return written;
    const label = kids(whole[0], "dLbl").find((one) => valueOf(one, "idx") === index);
    return { ...point, label: { ...point.label, fontSize: kid(label, "txPr") ? lettersOf(label) : usual } };
  });
}

/** The names around a web are whole: it takes the place that they leave. */
function settleWeb(web: Web, plot: Element, below: number, chart: HTMLElement): void {
  const fontSize = lettersOf(kid(plot, "catAx"));
  const letters: Letters = { ...web.axisName?.textStyle, fontSize };
  web.axisName = { ...web.axisName, ...letters, textStyle: letters };
  for (const { axisLabel } of web.indicator ?? []) if (axisLabel) axisLabel.fontSize = lettersOf(kid(plot, "valAx"));
  const gap = (web.axisNameGap = 8);
  const free = besideLegend(chart, below);
  const [wide, high] = [free.right - free.left - 8, free.bottom - free.top - 8];
  const names = (web.indicator ?? []).map(({ name = "" }, index, { length }) => {
    const angle = 2 * Math.PI * (index / length + 0.25);
    const [x, y, width] = [Math.cos(angle), -Math.sin(angle), widthOf(name, letters)];
    const isMiddle = Math.abs(x) < 0.01; // over or under its corner, and not beside it
    return { x, y, width, before: isMiddle ? width / 2 : x < 0 ? width : 0, over: isMiddle ? (y < 0 ? 1.2 * fontSize : 0) : 0.6 * fontSize };
  });
  const reach = (radius: number): { left: number; right: number; top: number; bottom: number } => {
    const boxes = names.map(({ x, y, width, before, over }) => ({ left: (radius + gap) * x - before, top: (radius + gap) * y - over, width }));
    return { left: Math.min(...boxes.map(({ left }) => left)), right: Math.max(...boxes.map(({ left, width }) => left + width)), top: Math.min(...boxes.map(({ top }) => top)), bottom: Math.max(...boxes.map(({ top }) => top + 1.2 * fontSize)) };
  };
  let radius = Math.min(wide, high) / 2;
  const fits = ({ left, right, top, bottom }: ReturnType<typeof reach>): boolean => right - left <= wide && bottom - top <= high;
  while (radius > 10 && !fits(reach(radius))) radius--;
  const { left, right, top, bottom } = reach(radius);
  web.radius = radius;
  web.center = [(free.left + free.right - left - right) / 2, (free.top + free.bottom - top - bottom) / 2];
}

/** The labels of bars stand at the end of their bar, whichever way it goes, or where the author moved them. */
function settleLabels(series: Series, own: Element | undefined, across: boolean, frame: DOMRect): void {
  const moved = movesOf(own, frame);
  series.data = series.data?.map((written, index) => {
    const point = pointOf(written);
    const label = { ...series.label, ...point.label };
    if (!label.show) return written;
    const ends = ENDS[label.position ?? ""];
    const position = ends?.[(across ? 2 : 0) + Number((point.value ?? 0) < 0)] ?? label.position;
    const [x, y] = moved.get(index) ?? [0, 0];
    const offset: [number, number] | undefined = x || y ? [x, !across && (point.value ?? 0) < 0 ? -y : y] : undefined; // up means away from the axis
    return { ...point, label: { ...point.label, show: true, ...(position && { position }), ...(offset && { offset }) } };
  });
}

/** A title, asked or taken from the only series, goes over several lines when it is long, and pushes down the legend at the top. Gives where it ends. */
function settleTitle([title]: Title[], chart: HTMLElement, file: Document): number {
  const own = kid(file.documentElement, "chart", "title");
  if (!title?.text || kid(own, "layout", "manualLayout") || attr(kid(own, "overlay"), "val") === "1") return 0;
  const { width } = chart.getBoundingClientRect();
  const { fontSize = 24, fontFamily = "sans-serif", fontWeight = "normal" } = title.textStyle ?? {};
  Object.assign(title, { top: 5, textStyle: { ...title.textStyle, width: 0.9 * width, overflow: "break" } });
  const pen = new OffscreenCanvas(1, 1).getContext("2d")!;
  pen.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
  let lines = 0;
  for (const paragraph of title.text.replace(/\{r\d+\|([^}]*)\}/g, "$1").split("\n")) {
    let line = "";
    lines++;
    for (const word of paragraph.split(" ")) {
      if (line && pen.measureText(`${line} ${word}`).width > 0.9 * width) { lines++; line = word; } else line = line ? `${line} ${word}` : word;
    }
  }
  const end = 10 + 1.2 * fontSize * lines;
  const legend = kid(file.documentElement, "chart", "legend");
  const shown = chart.parentElement!.querySelector<HTMLElement>(".pptx-chart-custom-legend");
  if (shown && attr(kid(legend, "legendPos"), "val") === "t" && !kid(legend, "layout", "manualLayout")) shown.style.top = `${end}px`;
  return end;
}

/** The plot goes up to the legend beside it, and leaves the room of the labels at the end of its longest bars. */
function settleSides(option: Option, plot: Element, chart: HTMLElement, across: boolean): void {
  if (kid(plot, "layout", "manualLayout")) return;
  const { left, right } = besideLegend(chart, 0);
  const width = chart.clientWidth;
  const most = option.xAxis?.[0]?.max ?? 0;
  const labels = across && most > 0 ? (option.series ?? []).filter(({ type }) => type === "bar").flatMap((series) => (series.data ?? []).map((written, dataIndex) => {
    const { value, label: own } = pointOf(written);
    const label = { ...series.label, ...own };
    if (!label.show || label.position !== "right" || !value || value < 0) return 0;
    return widthOf(typeof label.formatter === "function" ? label.formatter({ dataIndex, name: "" }) : String(value), label) + 10 - (1 - value / most) * 0.5 * width;
  })) : [];
  for (const grid of option.grid ?? []) {
    if (left > 0) grid.left = left + 12;
    if (right < width) grid.right = width - right + 12;
    grid.right = Math.max(pixels(grid.right, width), width - right + Math.max(0, ...labels));
  }
}

/** The part of a chart that its legend leaves free, from its own corner. */
function besideLegend(chart: HTMLElement, below: number): { left: number; right: number; top: number; bottom: number } {
  const all = chart.getBoundingClientRect();
  const free = { left: 0, right: all.width, top: below, bottom: all.height };
  const legend = chart.parentElement!.querySelector<HTMLElement>(".pptx-chart-custom-legend");
  if (!legend) return free;
  const { left, right, top, bottom } = legend.getBoundingClientRect();
  if (legend.style.flexDirection === "column") {
    if (left + right > all.left + all.right) free.right = left - all.left; else free.left = right - all.left;
  } else if (top + bottom > all.top + all.bottom) free.bottom = top - all.top; else free.top = bottom - all.top;
  return free;
}

const radiiOf = ({ radius }: Series): number[] => [radius ?? "75%"].flat().map((one) => Number.parseFloat(String(one)));
/** How far the parts of a pie are pulled out. */
const outOf = (pie: Series): number => Math.max(pie.selectedOffset ?? 0, ...(pie.data ?? []).map((point) => pointOf(point).selectedOffset ?? 0));

/** The labels of a pie stand in their part when it is wide enough for them, or outside, close to it and whole. Gives the room that they take around the pie. */
function placeLabels(pie: Series, own: Element | undefined, radius: number): { across: number; down: number } {
  const total = (pie.data ?? []).reduce<number>((sum, point) => sum + (pointOf(point).value ?? 0), 0) || 1;
  const written = [kid(own, "dLbls"), kid(own?.parentElement, "dLbls")];
  const moved = new Set(kids(written[0], "dLbl").filter((label) => kid(label, "layout", "manualLayout")).map((label) => valueOf(label, "idx")));
  const usual = written.map((labels) => attr(kid(labels, "dLblPos"), "val")).find(Boolean);
  let [across, down] = [0, 0];
  pie.data = pie.data?.map((one, index) => {
    const point = pointOf(one);
    const label = { ...pie.label, ...point.label };
    const share = (point.value ?? 0) / total;
    if (!label.show || !share || moved.has(index)) return point;
    const place = attr(kid(kids(written[0], "dLbl").find((one) => valueOf(one, "idx") === index), "dLblPos"), "val") ?? usual ?? "bestFit";
    const width = typeof label.formatter === "function" ? widthOf(label.formatter({ dataIndex: index, name: point.name, percent: 100 * share }), label) : 0;
    const isInside = /^(ctr|inEnd|inBase)$/.test(place) || (place === "bestFit" && width < 0.8 * radius && width + 8 < 2 * Math.PI * 0.5 * radius * share);
    if (!isInside) [across, down] = [Math.max(across, width + 14), Math.max(down, 10 + (label.fontSize ?? 12))];
    return { ...point, label: { ...point.label, show: true, overflow: "none" as const, position: isInside ? "inside" : "outside" }, labelLine: { show: false, length: 10, length2: 0 } };
  });
  return { across, down };
}

/** Pies take the place that the author gave them. Without one they stay inside their frame, beside their legend and below their title. The rings around one another become smaller together. */
function settlePie(pie: Series, own: Element | undefined, whole: { radius: number; out: number }, below: number, chart: HTMLElement, plot: Element, colors: string[]): void {
  const { width: wide, height: high } = chart.getBoundingClientRect();
  // The legend takes the usual colors, even when the parts have their own.
  for (const entry of chart.parentElement!.querySelectorAll(".pptx-chart-custom-legend > div")) {
    const own = pie.data?.map(pointOf).find(({ name }) => name === entry.textContent)?.itemStyle?.color;
    if (own) for (const mark of entry.querySelectorAll("svg [fill]")) mark.setAttribute("fill", own);
  }
  const rings = radiiOf(pie);
  const isRing = rings.length > 1;
  // A part with a color of its own does not take that of the next.
  pie.data = pie.data?.map((written, index) => { const point = pointOf(written); return { ...point, itemStyle: { ...point.itemStyle, color: point.itemStyle?.color ?? colors[index % colors.length] } }; });
  // A part that is not there has no label, and those of a ring are written on it.
  pie.data = pie.data?.map((written) => {
    const point = pointOf(written);
    const label = { ...point.label, ...(isRing && { position: "inside" }), ...(!point.value && { show: false }) };
    return { ...point, label, ...(!point.value && { labelLine: { show: false } }) };
  });
  if (isRing) pie.label = { ...pie.label, position: "inside" };
  if (isRing) {
    pie.labelLine = { ...pie.labelLine, show: false };
    const moved = movesOf(own, chart.getBoundingClientRect());
    pie.labelLayout = ({ dataIndex }) => { const [dx, dy] = moved.get(dataIndex) ?? [0, 0]; return { dx, dy }; };
  }
  const unit = Math.min(wide, high) / 200; // the pixels of one percent
  const { out } = whole;
  const reach = whole.radius * unit + out;
  const layout = kid(plot, "layout", "manualLayout");
  const [x, y, width, height] = ["x", "y", "w", "h"].map((side) => valueOf(layout, side));
  const isPlaced = x !== undefined && y !== undefined && width !== undefined && height !== undefined;
  const free = besideLegend(chart, below);
  if (!isRing) {
    const room = placeLabels(pie, own, Math.min(free.right - free.left, free.bottom - free.top) / 2);
    free.left += room.across; free.right -= room.across; free.top += room.down; free.bottom -= room.down;
  }
  const [left, right, top, bottom] = isPlaced ? [x * wide, (x + width) * wide, y * high, (y + height) * high]
    : [free.left + 4, free.right - 4, free.top + 4, free.bottom - 4];
  const most = Math.min(right - left, bottom - top) / 2;
  const part = isPlaced ? most / reach : Math.min(1, most / reach);
  const round = reach * part;
  const [across, down] = isPlaced ? [(left + right) / 2, (top + bottom) / 2] : (pie.center ?? ["50%", "50%"]).map((at, side) => (Number.parseFloat(String(at)) / 100) * (side ? high : wide)) as [number, number];
  const kept = (at: number, from: number, to: number): number => Math.max(from + round, Math.min(to - round, at));
  pie.center = [`${(100 * kept(across, left, right)) / wide}%`, `${(100 * kept(down, top, bottom)) / high}%`];
  pie.radius = [...(isRing ? [] : [0]), ...rings].map((ring) => `${ring * part}%`);
  if (out) {
    pie.selectedOffset = (pie.selectedOffset ?? 0) * part;
    pie.data = pie.data?.map((written) => { const point = pointOf(written); return { ...point, ...(point.selectedOffset && { selectedOffset: point.selectedOffset * part }) }; });
  }
}

/** The library takes the points of the letters for pixels. */
function enlarge(option: object): void {
  for (const [name, value] of Object.entries(option)) {
    if (name === "fontSize" && typeof value === "number") Object.assign(option, { fontSize: (value * 4) / 3 });
    else if (value && typeof value === "object") enlarge(value as object);
  }
}

/** Correct what the library asks to draw, from what the file says. `family` is the usual font of the presentation. */
export function settle(option: Option, chart: HTMLElement, file: Document, family: string): void {
  const plot = inside(file.documentElement, "plotArea")!;
  enlarge(option);
  const legend = `${lettersOf(inside(file.documentElement, "legend"))}px`;
  for (const text of chart.parentElement!.querySelectorAll<HTMLElement>(".pptx-chart-custom-legend, .pptx-chart-custom-legend *")) if (text.style.fontSize) text.style.fontSize = legend;
  const root = file.documentElement;
  const [title] = option.title ?? [];
  if (title?.textStyle) title.textStyle.fontSize = titleSize(kid(root, "chart", "title"), 1.2, root);
  const below = settleTitle(option.title ?? [], chart, file);
  const letters: Letters = { fontFamily: family, color: [...(option.xAxis ?? []), ...(option.yAxis ?? [])].find(({ axisLabel }) => axisLabel?.color)?.axisLabel?.color ?? title?.textStyle?.color ?? "#000" };
  if (below && !kid(plot, "layout", "manualLayout")) for (const grid of option.grid ?? []) {
    const { top } = besideLegend(chart, below);
    grid.top = Math.max(pixels(grid.top, chart.clientHeight), top + 8);
  }
  const seriesOf = (kinds: RegExp): Element[] => kids(plot).filter(({ localName }) => kinds.test(localName)).flatMap((group) => kids(group, "ser"));
  const parts = seriesOf(/^(pie|pie3D|doughnut|ofPie)Chart$/);
  const bars = kid(plot, "barChart");
  const across = attr(kid(bars, "barDir"), "val") === "bar";
  settleAxes(option, plot);
  const order = (one: Element): number => valueOf(one, "order") ?? 0;
  const written = kids(plot, "barChart").flatMap((group) => kids(group, "ser").sort((one, two) => order(one) - order(two)));
  for (const [type, own] of [["bar", written], ["line", seriesOf(/^(line|area)(3D)?Chart$/)], ["pie", parts]] as const) {
    for (const [index, series] of (option.series ?? []).filter((one) => one.type === type).entries()) { settleLetters(series, own[index], letters); settleWords(series, own[index]); }
  }
  settlePiles(option, plot, written);
  for (const web of option.radar ?? []) settleWeb(web, plot, below, chart);
  for (const [index, series] of (option.series ?? []).filter(({ type }) => type === "bar").entries()) settleLabels(series, written[index], across, chart.getBoundingClientRect());
  settleSides(option, plot, chart, across);
  settleSteps(option, plot, chart);
  settleNames(option, plot, letters);
  const pies = (option.series ?? []).filter(({ type }) => type === "pie");
  for (const inner of pies.slice(0, -1)) Object.assign(inner, { selectedOffset: 0, data: inner.data?.map((point) => ({ ...pointOf(point), selected: false, selectedOffset: 0 })) }); // only the parts of the outer ring are pulled out
  const whole = { radius: Math.max(...pies.flatMap(radiiOf)), out: Math.max(...pies.map(outOf)) };
  for (const [index, pie] of pies.entries()) settlePie(pie, parts[index], whole, below, chart, plot, option.color ?? []);
}
