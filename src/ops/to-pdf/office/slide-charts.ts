import { attr, inside, kid, kids } from "./dom";

interface Said { percent?: number }
interface Label { show?: boolean; position?: string; offset?: [number, number]; formatter?: string | ((said: Said) => string) }
interface Point { value?: number | null; name?: string; label?: Label; itemStyle?: { color?: string }; selected?: boolean; selectedOffset?: number }
interface Series { type?: string; center?: (string | number)[]; radius?: string | number | (string | number)[]; data?: (Point | number | null)[]; label?: Label; labelLine?: { show?: boolean }; selectedOffset?: number; labelLayout?: (label: { dataIndex?: number }) => { dx: number; dy: number } }
interface Axis { type?: string; data?: unknown[]; min?: number; max?: number; inverse?: boolean; axisLabel?: { fontSize?: number }; axisLine?: { show?: boolean }; splitLine?: { show?: boolean } }
interface Title { text?: string; left?: number | string; top?: number | string; textStyle?: { fontSize?: number; fontFamily?: string; fontWeight?: string; width?: number; overflow?: "break" } }
/** What the library asks to draw for a chart. */
export interface Option { series?: Series[]; xAxis?: Axis[]; yAxis?: Axis[]; title?: Title[]; grid?: { top?: number | string }[] }

const valueOf = (from: Element | undefined, ...path: string[]): number | undefined => {
  const value = attr(kid(from, ...path), "val");
  return value === undefined ? undefined : Number(value);
};
const isHidden = (line: Element | undefined): boolean => Boolean(kid(line, "noFill"));
const pointOf = (point: Point | number | null): Point => (point !== null && typeof point === "object" ? point : { value: point });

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
      axis.inverse = attr(kid(own, "scaling", "orientation"), "val") === "maxMin";
      if (isHidden(kid(own, "spPr", "ln"))) axis.axisLine = { ...axis.axisLine, show: false };
      if (isHidden(kid(own, "majorGridlines", "spPr", "ln"))) axis.splitLine = { ...axis.splitLine, show: false };
    }
  }
  // The library does not read names in several levels: the nearest to the axis are the first.
  const levels = inside(inside(plot, "cat"), "multiLvlStrRef");
  const names = levels && kids(inside(levels, "lvl"), "pt").map((point) => kid(point, "v")?.textContent ?? "");
  if (names?.length) for (const axis of axes) if (axis.type === "category") axis.data = names;
  // Without names the bars have no place of their own, and are not put on one another.
  const most = Math.max(...option.series!.map(({ data }) => data?.length ?? 0));
  for (const axis of axes) if (axis.type === "category" && !axis.data?.length) axis.data = Array.from({ length: most }, (_, index) => index + 1);
}

const ENDS: Record<string, [up: string, down: string, right: string, left: string]> = { top: ["top", "bottom", "right", "left"], insideTop: ["insideTop", "insideBottom", "insideRight", "insideLeft"], insideBottom: ["insideBottom", "insideTop", "insideLeft", "insideRight"] };

/** How far the author moved the labels, by the number of their point. */
const movesOf = (series: Element | undefined, { width, height }: DOMRect): Map<number | undefined, [number, number]> => new Map(kids(kid(series, "dLbls"), "dLbl").map((label) => {
  const layout = kid(label, "layout", "manualLayout");
  return [valueOf(label, "idx"), [(valueOf(layout, "x") ?? 0) * width, (valueOf(layout, "y") ?? 0) * height]];
}));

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

/** A title goes over several lines when it is long, and pushes down the legend at the top. Gives where it ends. */
function settleTitle([title]: Title[], chart: HTMLElement, file: Document): number {
  const own = kid(file.documentElement, "chart", "title");
  if (!title?.text || !own || kid(own, "layout", "manualLayout") || attr(kid(own, "overlay"), "val") === "1") return 0;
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

/** Pies take the place that the author gave them. Without one they stay inside their frame, beside their legend and below their title. The rings around one another become smaller together. */
function settlePie(pie: Series, own: Element | undefined, whole: { radius: number; out: number }, below: number, chart: HTMLElement, plot: Element): void {
  const { width: wide, height: high } = chart.getBoundingClientRect();
  // The legend takes the usual colors, even when the parts have their own.
  for (const entry of chart.parentElement!.querySelectorAll(".pptx-chart-custom-legend > div")) {
    const own = pie.data?.map(pointOf).find(({ name }) => name === entry.textContent)?.itemStyle?.color;
    if (own) for (const mark of entry.querySelectorAll("svg [fill]")) mark.setAttribute("fill", own);
  }
  const rings = radiiOf(pie);
  const isRing = rings.length > 1;
  // Percentages have the figures that the file asks for: none, most of the time.
  const digits = /0\.(0+)%/.exec(attr(kid(own, "dLbls", "numFmt"), "formatCode") ?? "")?.[1]!.length ?? 0;
  const rounded = (label: Label | undefined): Pick<Label, "formatter"> => {
    const say = label?.formatter;
    return typeof say === "function" ? { formatter: (said) => say({ ...said, ...(said.percent !== undefined && { percent: Number(said.percent.toFixed(digits)) }) }) } : {};
  };
  pie.label = { ...pie.label, ...rounded(pie.label) };
  // A part that is not there has no label, and those of a ring are written on it.
  pie.data = pie.data?.map((written) => {
    const point = pointOf(written);
    const label = { ...point.label, ...rounded(point.label), ...(isRing && { position: "inside" }), ...(!point.value && { show: false }) };
    return { ...point, label, ...(!point.value && { labelLine: { show: false } }) };
  });
  if (isRing) pie.label.position = "inside";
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

/** Correct what the library asks to draw, from what the file says. */
export function settle(option: Option, chart: HTMLElement, file: Document): void {
  const plot = inside(file.documentElement, "plotArea")!;
  enlarge(option);
  const legend = `${lettersOf(inside(file.documentElement, "legend"))}px`;
  for (const text of chart.parentElement!.querySelectorAll<HTMLElement>(".pptx-chart-custom-legend, .pptx-chart-custom-legend *")) if (text.style.fontSize) text.style.fontSize = legend;
  const below = settleTitle(option.title ?? [], chart, file);
  if (below && !kid(plot, "layout", "manualLayout")) for (const grid of option.grid ?? []) {
    const { top } = besideLegend(chart, below);
    const now = String(grid.top ?? 0).endsWith("%") ? (Number.parseFloat(String(grid.top)) / 100) * chart.clientHeight : Number(grid.top ?? 0);
    grid.top = Math.max(now, top + 8);
  }
  const bars = kid(plot, "barChart");
  const across = attr(kid(bars, "barDir"), "val") === "bar";
  settleAxes(option, plot);
  const order = (one: Element): number => valueOf(one, "order") ?? 0;
  const written = kids(plot, "barChart").flatMap((group) => kids(group, "ser").sort((one, two) => order(one) - order(two)));
  for (const [index, series] of (option.series ?? []).filter(({ type }) => type === "bar").entries()) settleLabels(series, written[index], across, chart.getBoundingClientRect());
  const parts = kids(plot).filter(({ localName }) => /^(pie|pie3D|doughnut|ofPie)Chart$/.test(localName)).flatMap((group) => kids(group, "ser"));
  const pies = (option.series ?? []).filter(({ type }) => type === "pie");
  for (const inner of pies.slice(0, -1)) Object.assign(inner, { selectedOffset: 0, data: inner.data?.map((point) => ({ ...pointOf(point), selected: false, selectedOffset: 0 })) }); // only the parts of the outer ring are pulled out
  const whole = { radius: Math.max(...pies.flatMap(radiiOf)), out: Math.max(...pies.map(outOf)) };
  for (const [index, pie] of pies.entries()) settlePie(pie, parts[index], whole, below, chart, plot);
}
