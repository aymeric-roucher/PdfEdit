import { drawnColor, type Theme } from "./color";
import { dateIn } from "./dates";
import { attr, inside, kid, kids, number } from "./dom";
import { escape } from "./flow";

/** Finds the values of cells, for the charts that do not keep them, or what is read in these cells. */
export type Values = (reference: string, isShown?: boolean) => (string | undefined)[];
interface Series { name: string; values: (number | undefined)[]; places: number[]; color: string; points: Map<number, string>; kind: string }

/** Draw a chart from the values kept in the file: bars, lines, areas, points, pies. Gives nothing for the other kinds. */
export function chart(root: Element, width: number, height: number, theme: Theme, cells?: Values): string | undefined {
  const space = kid(root, "chart");
  const plots = kids(kid(space, "plotArea")).filter(({ localName }) => localName.endsWith("Chart"));
  if (!plots.length || plots.some(({ localName }) => !/^(bar|bar3D|line|line3D|area|area3D|pie|pie3D|doughnut|scatter)Chart$/.test(localName))) return undefined;
  const accent = (index: number): string => `#${theme[`accent${(index % 6) + 1}`] ?? "4472C4"}`;
  const points = (holder: Element | undefined): (string | undefined)[] => {
    const reference = inside(holder, "f")?.textContent;
    if (cells && reference && !inside(holder, "pt")) return cells(reference);
    const list: (string | undefined)[] = [];
    list.length = number(attr(inside(holder, "ptCount"), "val"));
    // A point has a value for each level of its category. The first level is the closest to the axis.
    for (const point of kids(inside(holder, "lvl") ?? inside(holder, "numCache") ?? inside(holder, "strCache") ?? inside(holder, "numLit") ?? inside(holder, "strLit"), "pt")) list[number(attr(point, "idx"))] = kid(point, "v")?.textContent ?? "";
    return Array.from(list);
  };
  const colorOf = (holder: Element | undefined): string | undefined => drawnColor(kid(kid(holder, "spPr"), "solidFill") ?? kid(kid(holder, "spPr"), "ln", "solidFill"), theme);
  const series: Series[] = [];
  let labels: string[] = [];
  for (const plot of plots) for (const one of kids(plot, "ser")) {
    const values = points(kid(one, "val") ?? kid(one, "yVal")).map((value) => (value === undefined || value === "" ? undefined : Number(value)));
    const names = points(kid(one, "cat") ?? kid(one, "xVal"));
    const code = inside(kid(one, "cat"), "formatCode")?.textContent ?? "";
    // Some programs keep dates as plain numbers in the chart: the cells say what they are.
    const shown = cells?.(inside(kid(one, "cat"), "f")?.textContent ?? "", true) ?? [];
    if (names.length > labels.length) labels = names.map((name, index) => (Number(name) ? dateIn(code, Number(name), false) : undefined) ?? (shown.length === names.length ? shown[index] : undefined) ?? name ?? "");
    series.push({
      name: kid(one, "tx", "v")?.textContent ?? points(kid(one, "tx"))[0] ?? `Series ${series.length + 1}`, values, places: names.map((name, index) => (name !== undefined && Number.isFinite(Number(name)) ? Number(name) : index + 1)), color: colorOf(one) ?? accent(number(attr(kid(one, "idx"), "val"))),
      points: new Map(kids(one, "dPt").flatMap((point) => { const color = colorOf(point); return color ? [[number(attr(kid(point, "idx"), "val")), color]] : []; })), kind: plot.localName.replace(/3D|Chart/g, ""),
    });
  }
  if (!series.length) return undefined;
  if (!labels.length) labels = series[0]!.values.map((_, index) => String(index + 1));

  const size = Math.min(10, Math.max(6, height / 24));
  const svg: string[] = [];
  const text = (x: number, y: number, words: string, anchor = "middle", own = size, more = ""): void => void svg.push(`<text x="${x}" y="${y}" font-family="Calibri" font-size="${own}" text-anchor="${anchor}" fill="#404040"${more}>${escape(words)}</text>`);
  const box = (x: number, y: number, wide: number, high: number, color: string): void => void svg.push(`<rect x="${x}" y="${y}" width="${Math.max(0, wide)}" height="${Math.max(0, high)}" fill="${color}"/>`);
  const show = (value: number): string => String(Number(value.toPrecision(6))).replace(".", (0.5).toLocaleString().charAt(1));

  const written = [...(inside(kid(space, "title"), "rich")?.getElementsByTagNameNS("*", "t") ?? [])].map((part) => part.textContent).join("");
  const title = attr(kid(space, "autoTitleDeleted"), "val") === "1" ? "" : written || (kid(space, "title") && series.length === 1 ? series[0]!.name : "");
  let [top, bottom, right] = [size, height - size, width - size];
  if (title) { text(width / 2, size * 2, title, "middle", size * 1.4); top = size * 3; }

  const round = /pie|doughnut/.test(series[0]!.kind);
  const legend = kid(space, "legend");
  if (legend) {
    const names = round ? labels.map((label, index) => [label, series[0]!.points.get(index) ?? accent(index)]) : series.map(({ name, color }) => [name, color]);
    const wide = Math.max(...names.map(([name]) => name!.length)) * size * 0.5 + size * 2;
    if (/^(r|tr|l)$/.test(attr(kid(legend, "legendPos"), "val") ?? "r") && wide < width * 0.4) {
      right -= wide;
      names.forEach(([name, color], index) => { const y = (top + bottom) / 2 + (index - names.length / 2) * size * 1.5; box(right + size * 0.7, y, size * 0.7, size * 0.7, color!); text(right + size * 1.7, y + size * 0.7, name!, "start"); });
    } else {
      const total = names.reduce((sum, [name]) => sum + name!.length * size * 0.5 + size * 2.2, 0);
      let x = Math.max(size, (width - total) / 2);
      for (const [name, color] of names) { box(x, bottom - size * 0.7, size * 0.7, size * 0.7, color!); text(x + size, bottom, name!, "start"); x += name!.length * size * 0.5 + size * 2.2; }
      bottom -= size * 1.8;
    }
  }

  if (round) {
    const [one] = series;
    const total = one!.values.reduce<number>((sum, value) => sum + Math.abs(value ?? 0), 0);
    const radius = Math.min(right - size, bottom - top) / 2 - size;
    const [x, y] = [(size + right) / 2, (top + bottom) / 2];
    let angle = (number(attr(kid(plots[0], "firstSliceAng"), "val")) / 180) * Math.PI - Math.PI / 2;
    const percent = attr(inside(plots[0], "showPercent"), "val") === "1";
    const inner = one!.kind === "doughnut" ? radius * 0.5 : 0;
    one!.values.forEach((value, index) => {
      const part = Math.min(0.99999, Math.abs(value ?? 0) / total) * 2 * Math.PI;
      const at = (turn: number, far: number): string => `${x + far * Math.cos(turn)} ${y + far * Math.sin(turn)}`;
      const large = part > Math.PI ? 1 : 0;
      svg.push(`<path d="M${at(angle, radius)}A${radius} ${radius} 0 ${large} 1 ${at(angle + part, radius)}L${at(angle + part, inner)}${inner ? `A${inner} ${inner} 0 ${large} 0 ${at(angle, inner)}` : ""}Z" fill="${one!.points.get(index) ?? accent(index)}" stroke="#fff" stroke-width="0.75"/>`);
      if (percent && part > 0.1) { const [cx, cy] = at(angle + part / 2, radius * 0.7).split(" ").map(Number) as [number, number]; text(cx, cy + size / 3, `${Math.round((part / 2 / Math.PI) * 100)}%`); }
      angle += part;
    });
  } else {
    const stacking = attr(kid(plots[0], "grouping"), "val") ?? "";
    const stacked = /stacked/i.test(stacking);
    const whole = stacking === "percentStacked";
    const sums = labels.map((_, index) => series.reduce((sum, { values }) => sum + Math.abs(values[index] ?? 0), 0) || 1);
    const value = (one: Series, index: number): number | undefined => (whole && one.values[index] !== undefined ? (one.values[index]! / sums[index]!) * 100 : one.values[index]);
    const flat = attr(kid(plots[0], "barDir"), "val") === "bar";
    const ends = stacked ? labels.flatMap((_, index) => { const all = series.map((one) => value(one, index) ?? 0); return [all.filter((each) => each > 0).reduce((sum, each) => sum + each, 0), all.filter((each) => each < 0).reduce((sum, each) => sum + each, 0)]; }) : series.flatMap((one) => labels.map((_, index) => value(one, index) ?? 0));
    const axis = kids(kid(space, "plotArea"), "valAx").at(-1);
    let [low, high] = [Math.min(0, ...ends), Math.max(0, ...ends)];
    const rough = (high - low || 1) / 5;
    const power = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 5, 10].map((times) => times * power).find((each) => each >= rough)!;
    low = number(attr(kid(axis, "scaling", "min"), "val")) || Math.floor(low / step) * step;
    high = number(attr(kid(axis, "scaling", "max"), "val")) || Math.ceil((high + step * 0.05) / step) * step;
    const ticks = Array.from({ length: Math.round((high - low) / step) + 1 }, (_, index) => low + index * step);
    const spot = series[0]!.kind === "scatter";
    const names = spot ? [] : labels;
    const left = size * 1.5 + size * 0.5 * Math.max(...(flat ? names : ticks.map(show)).map((word) => Math.min(24, word.length)));
    bottom -= size * 1.6;
    const [across, down] = [right - left, bottom - top];
    const level = (each: number): number => (flat ? left + ((each - low) / (high - low)) * across : bottom - ((each - low) / (high - low)) * down);
    for (const tick of ticks) {
      const at = level(tick);
      svg.push(flat ? `<path d="M${at} ${top}V${bottom}" stroke="#d9d9d9" stroke-width="0.5"/>` : `<path d="M${left} ${at}H${right}" stroke="#d9d9d9" stroke-width="0.5"/>`);
      if (flat) text(at, bottom + size * 1.3, show(tick)); else text(left - size * 0.5, at + size / 3, show(tick) + (whole ? "%" : ""), "end");
    }
    const slot = (flat ? down : across) / Math.max(1, labels.length);
    const skip = flat ? 1 : Math.ceil((Math.max(...names.map(({ length }) => length), 1) * size * 0.5) / slot);
    names.forEach((label, index) => { if (flat) text(left - size * 0.5, bottom - (index + 0.5) * slot + size / 3, label.slice(0, 24), "end"); else if (index % skip === 0) text(left + (index + 0.5) * slot, bottom + size * 1.3, label); });
    const bars = series.filter(({ kind }) => kind === "bar");
    const thick = (slot * 0.7) / (stacked ? 1 : bars.length || 1);
    const above = labels.map(() => 0);
    const under = labels.map(() => 0);
    bars.forEach((one, at) => labels.forEach((_, index) => {
      const each = value(one, index);
      if (each === undefined) return;
      const pile = each < 0 ? under : above;
      const from = stacked ? pile[index]! : Math.max(low, 0);
      if (stacked) pile[index]! += each;
      const [near, far] = [level(from), level(stacked ? from + each : each)];
      const side = (index + 0.15) * slot + (stacked ? 0 : at * thick);
      const color = one.points.get(index) ?? one.color;
      if (flat) box(Math.min(near, far), bottom - side - thick, Math.abs(far - near), thick, color); else box(left + side, Math.min(near, far), thick, Math.abs(far - near), color);
    }));
    const [first, final] = [Math.min(...series.flatMap(({ places }) => places)), Math.max(...series.flatMap(({ places }) => places))];
    const spread = spot ? { from: first - (final - first) * 0.05, range: (final - first) * 1.1 || 1 } : undefined;
    if (spread) for (let index = 0; index <= 4; index++) text(left + (across * index) / 4, bottom + size * 1.3, show(Number((spread.from + (spread.range * index) / 4).toPrecision(3))));
    for (const one of series.filter(({ kind }) => kind !== "bar")) {
      const spots = one.values.flatMap((_, index) => {
        const each = value(one, index);
        if (each === undefined) return [];
        const total = one.kind === "area" && stacked ? (above[index]! += each) : each;
        return [[spread ? left + ((one.places[index]! - spread.from) / spread.range) * across : left + (index + 0.5) * slot, level(total)]];
      });
      if (!spots.length) continue;
      if (one.kind === "area") svg.unshift(`<path d="M${spots[0]![0]} ${level(0)}L${spots.map((place) => place.join(" ")).join("L")}L${spots.at(-1)![0]} ${level(0)}Z" fill="${one.color}"/>`);
      else {
        if (one.kind === "line") svg.push(`<path d="M${spots.map((place) => place.join(" ")).join("L")}" fill="none" stroke="${one.color}" stroke-width="2" stroke-linejoin="round"/>`);
        else for (const [x, y] of spots) svg.push(`<circle cx="${x}" cy="${y}" r="2.5" fill="${one.color}"/>`);
      }
    }
    svg.push(flat ? `<path d="M${level(Math.max(low, 0))} ${top}V${bottom}" stroke="#808080" stroke-width="0.75"/>` : `<path d="M${left} ${level(Math.max(low, 0))}H${right}" stroke="#808080" stroke-width="0.75"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}pt" height="${height}pt" viewBox="0 0 ${width} ${height}">${svg.join("")}</svg>`;
}
