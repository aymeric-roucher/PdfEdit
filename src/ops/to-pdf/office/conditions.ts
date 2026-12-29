import { utils, type CellObject, type Range, type WorkBook, type WorkSheet } from "xlsx";
import { attr, kid, kids, number } from "./dom";
import type { Computed } from "./formulas";

/** A rule of a sheet that changes the look of the cells after their values. */
export interface Rule {
  element: Element; // cfRule
  areas: Range[];
  base: [row: number, column: number]; // its formulas are written for this cell, from 0
  css: string; // of the cells that it finds
  colors: string[]; // of a scale or a bar
  bar: Element | undefined; // what newer programs add about a bar
}
/** What the rules make of a cell. `under` is drawn behind its value. */
export interface Mark { css: string; under: string; isHidden: boolean }

type Value = string | number | boolean | undefined;
const MOST_ASKED = 20_000; // formulas for the rules of a sheet
const isOn = (from: Element | undefined, name: string, usual: string): boolean => /^(1|true)$/.test(attr(from, name) ?? usual);
const formulasOf = (from: Element): string[] => kids(from).filter(({ localName }) => localName === "formula" || localName === "f").map(({ textContent }) => textContent!);

const SHAPE: Record<string, string> = {
  up: `<path d="M8 1 14 8H10.5V15H5.5V8H2Z"/>`,
  light: `<circle cx="8" cy="8" r="6.5"/>`,
  flag: `<path d="M3 1H5V15H3ZM5 2 14 5.5 5 9Z"/>`,
  cross: `<path d="M3 1 8 6 13 1 15 3 10 8 15 13 13 15 8 10 3 15 1 13 6 8 1 3Z"/>`,
  mark: `<path d="M6.5 1H9.5V10H6.5ZM6.5 12H9.5V15H6.5Z"/>`,
  tick: `<path d="M1 9 3 7 6 10 13 2 15 4 6 14Z"/>`,
};
const [RED, YELLOW, GREEN, GRAY] = ["#e04b45", "#f0b429", "#4ca64c", "#7f7f7f"];
/** The icon at a level of a set, the lowest first, or nothing for the rare sets. */
function iconOf(set: string, level: number, count: number): string | undefined {
  const color = [RED, YELLOW, GREEN][Math.round((level * 2) / (count - 1))]!;
  const draw = (shape: string, fill = color, turn = 0): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" style="position:absolute;left:2pt;bottom:.15em;width:.85em;height:.85em"><g fill="${fill}" transform="rotate(${turn} 8 8)">${SHAPE[shape]}</g></svg>`;
  if (set.includes("Arrows")) return draw("up", set.endsWith("Gray") ? GRAY : color, 180 - (180 * level) / (count - 1));
  if (set === "4RedToBlack") return draw("light", ["#404040", "#b0b0b0", "#f4a6a0", RED][level]);
  if (set === "4TrafficLights") return draw("light", ["#404040", RED, YELLOW, GREEN][level]);
  if (set.includes("TrafficLights")) return draw("light");
  if (set === "3Flags") return draw("flag");
  return set.startsWith("3Symbols") ? draw(["cross", "mark", "tick"][level]!) : undefined;
}

/** A formula written for one cell, as another cell reads it. */
const moved = (formula: string, down: number, across: number): string => formula.split(/("[^"]*"|'[^']*'!)/).map((part, index) => {
  if (index % 2) return part;
  const column = (name: string): string => utils.encode_col(utils.decode_col(name) + across);
  return part.replace(/(?<![\w.$])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\w(.])/g, (_, fixed: string, name: string, still: string, row: string) => `${fixed}${fixed ? name : column(name)}${still}${still ? row : Number(row) + down}`)
    .replace(/(?<![\w.$:])([A-Z]{1,3}):([A-Z]{1,3})(?![\w(.:])/g, (_, first: string, last: string) => `${column(first)}:${column(last)}`);
}).join("");

/** Text comes after numbers, and an empty cell is worth 0 or no text. */
function compare(one: Value, other: Value): number {
  const [a, b] = [one ?? (typeof other === "string" ? "" : 0), other ?? (typeof one === "string" ? "" : 0)];
  const rank = (value: Value): number => ["number", "string", "boolean"].indexOf(typeof value);
  return rank(a) - rank(b) || (typeof a === "string" ? a.localeCompare(String(b), undefined, { sensitivity: "accent" }) : Number(a) - Number(b));
}

const mixed = (one: string, other: string, part: number): string => `#${[1, 3, 5].map((at) => { const [a, b] = [one, other].map((color) => parseInt(color.slice(at, at + 2), 16)) as [number, number]; return Math.round(a + (b - a) * part).toString(16).padStart(2, "0"); }).join("")}`;

/** The looks that the rules of a sheet give to its cells, by row and column from 1. */
export async function marksOf(book: WorkBook, name: string, rules: Rule[], compute: (book: WorkBook, waiting: string[]) => Promise<Computed>, notes: Set<string>): Promise<Map<string, Mark>> {
  const marks = new Map<string, Mark>();
  const sheet: WorkSheet = book.Sheets[name]!;
  if (!rules.length || !sheet["!ref"]) return marks;
  const whole = utils.decode_range(sheet["!ref"]);
  const cellAt = (row: number, column: number): CellObject | undefined => sheet[utils.encode_cell({ r: row, c: column })] as CellObject | undefined;

  // The formulas of the rules are written beside the sheet for each cell, and computed all at once.
  const asked: Record<string, CellObject> = {};
  let width = whole.e.c + 1;
  const results = new Map<string, CellObject>();
  const ask = (formula: string, places: [row: number, column: number][], [top, left]: [number, number]): ((row: number, column: number) => Value) => {
    if (/^-?[\d.]+(E[-+]?\d+)?$/i.test(formula)) return () => Number(formula);
    if (/^"([^"]|"")*"$/.test(formula)) return () => formula.slice(1, -1).replaceAll('""', '"');
    const isSame = moved(formula, 1, 1) === formula;
    const [from, first, columns] = [width + 1, places[0]!, places.map(([, column]) => column)];
    const [least, most] = columns.reduce(([low, high], column) => [Math.min(low, column), Math.max(high, column)], [Infinity, 0]) as [number, number];
    width += isSame ? 1 : most - least + 1;
    const keyOf = (row: number, column: number): string => (isSame ? utils.encode_cell({ r: first[0], c: from }) : utils.encode_cell({ r: row, c: from + column - least }));
    for (const [row, column] of isSame ? [first] : places) asked[keyOf(row, column)] = { t: "z", f: moved(formula, row - top, column - left) };
    return (row, column) => results.get(keyOf(row, column))?.v as Value;
  };

  const readers = [...rules].sort((one, other) => number(attr(one.element, "priority")) - number(attr(other.element, "priority"))).flatMap((rule) => {
    const { element, areas, base, colors } = rule;
    const kind = attr(element, "type") ?? "";
    const places = areas.flatMap(({ s, e }) => { const found: [number, number][] = []; for (let r = s.r; r <= Math.min(e.r, whole.e.r); r++) for (let c = s.c; c <= Math.min(e.c, whole.e.c); c++) found.push([r, c]); return found; });
    if (!places.length) return [];
    const values = places.map(([r, c]) => cellAt(r, c)).filter((cell) => cell && cell.t !== "e" && cell.t !== "z" && cell.v !== "").map((cell) => cell!.v as Value);
    const numbers = values.filter((value) => typeof value === "number").sort((one, other) => one - other);
    const formulas = formulasOf(element);
    const [lowest, highest] = [numbers[0] ?? 0, numbers.at(-1) ?? 0];
    const css = (holds: (value: Value, row: number, column: number) => boolean) => ({ places, stops: isOn(element, "stopIfTrue", "0"), mark: (cell: CellObject | undefined, row: number, column: number): Mark | undefined => (cell?.t !== "e" && holds(cell?.v as Value, row, column) ? { css: rule.css, under: "", isHidden: false } : undefined) });
    /** The limits of a scale, a bar or a set of icons. */
    const limits = (holder: Element | undefined): (() => number)[] => kids(holder, "cfvo").map((limit) => {
      const written = attr(limit, "val") ?? formulasOf(limit)[0] ?? "0";
      switch (attr(limit, "type")) {
        case "min": return () => lowest;
        case "max": return () => highest;
        case "autoMin": return () => Math.min(0, lowest);
        case "autoMax": return () => Math.max(0, highest);
        case "percent": return () => lowest + ((highest - lowest) * Number(written)) / 100;
        case "percentile": return () => { const at = ((numbers.length - 1) * Number(written)) / 100; const low = numbers[Math.floor(at)] ?? 0; return low + ((numbers[Math.ceil(at)] ?? 0) - low) * (at % 1); };
        default: { const found = ask(written, places, base); return () => Number(found(...places[0]!)); }
      }
    });
    const drawn = (draw: (value: number) => Mark | undefined) => ({ places, stops: false, mark: (cell: CellObject | undefined): Mark | undefined => (cell?.t === "n" ? draw(cell.v as number) : undefined) });
    const formula = formulas[0] ?? "";
    const text = attr(element, "text");
    const test = (): ReturnType<typeof css>[] => {
      if (!formula) return [];
      const found = ask(formula, places, base);
      return [css((_, row, column) => { const value = found(row, column); return typeof value === "string" ? false : Boolean(value); })];
    };
    switch (kind) {
      case "cellIs": {
        const [first, second] = formulas.map((one) => ask(one, places, base));
        const operator = attr(element, "operator") ?? "equal";
        return [css((value, row, column) => {
          const at = compare(value, first?.(row, column));
          if (/etween$/.test(operator)) {
            const [low, high] = [first?.(row, column), second?.(row, column)].sort(compare);
            return (compare(value, low) >= 0 && compare(value, high) <= 0) === (operator === "between");
          }
          return { equal: at === 0, notEqual: at !== 0, greaterThan: at > 0, greaterThanOrEqual: at >= 0, lessThan: at < 0, lessThanOrEqual: at <= 0 }[operator] ?? false;
        })];
      }
      case "containsText": case "notContainsText": case "beginsWith": case "endsWith": {
        // The text may be the one of another cell: only the formula tells it.
        if (text === undefined || !formula.includes(`"${text.replaceAll('"', '""')}"`)) return test();
        const word = text.toLowerCase();
        return [css((value) => { const own = String(value ?? "").toLowerCase(); return kind === "beginsWith" ? own.startsWith(word) : kind === "endsWith" ? own.endsWith(word) : own.includes(word) === (kind === "containsText"); })];
      }
      case "containsBlanks": case "notContainsBlanks": return [css((value) => (String(value ?? "").trim() === "") === (kind === "containsBlanks"))];
      case "containsErrors": case "notContainsErrors": return [{ places, stops: isOn(element, "stopIfTrue", "0"), mark: (cell: CellObject | undefined): Mark | undefined => ((cell?.t === "e") === (kind === "containsErrors") ? { css: rule.css, under: "", isHidden: false } : undefined) }];
      case "duplicateValues": case "uniqueValues": {
        const times = new Map<string, number>();
        const keyOf = (value: Value): string => String(value).toLowerCase();
        for (const value of values) times.set(keyOf(value), (times.get(keyOf(value)) ?? 0) + 1);
        return [css((value) => value !== undefined && value !== "" && (times.get(keyOf(value))! > 1) === (kind === "duplicateValues"))];
      }
      case "top10": {
        const rank = number(attr(element, "rank") ?? "10");
        const count = Math.min(numbers.length, Math.max(1, isOn(element, "percent", "0") ? Math.floor((numbers.length * rank) / 100) : rank));
        const isBottom = isOn(element, "bottom", "0");
        const limit = isBottom ? numbers[count - 1]! : numbers[numbers.length - count]!;
        return [css((value) => typeof value === "number" && (isBottom ? value <= limit : value >= limit))];
      }
      case "aboveAverage": {
        const mean = numbers.reduce((sum, one) => sum + one, 0) / numbers.length;
        const isAbove = isOn(element, "aboveAverage", "1");
        const away = number(attr(element, "stdDev")) * Math.sqrt(numbers.reduce((sum, one) => sum + (one - mean) ** 2, 0) / numbers.length);
        const limit = isAbove ? mean + away : mean - away;
        return [css((value) => typeof value === "number" && ((isAbove ? value > limit : value < limit) || (value === limit && isOn(element, "equalAverage", "0"))))];
      }
      case "expression": case "timePeriod": return test();
      case "colorScale": {
        const steps = limits(kid(element, "colorScale"));
        if (steps.length < 2 || colors.length !== steps.length) return [];
        return [drawn((value) => {
          const at = steps.map((step) => step());
          const next = Math.max(1, at.findIndex((step) => value <= step) === -1 ? at.length - 1 : at.findIndex((step) => value <= step));
          const [low, high] = [at[next - 1]!, at[next]!];
          return { css: `background:${mixed(colors[next - 1]!, colors[next]!, high === low ? 1 : Math.min(1, Math.max(0, (value - low) / (high - low))))}`, under: "", isHidden: false };
        })];
      }
      case "dataBar": {
        const old = kid(element, "dataBar");
        const newer = kid(rule.bar, "dataBar");
        const [from, to] = limits(newer ?? old);
        const [least, most] = [number(attr(newer ?? old, "minLength") ?? "10"), number(attr(newer ?? old, "maxLength") ?? "90")];
        const [color, negative] = [colors[0], colors[1] ?? "#ff0000"];
        if (!from || !to || !color) return [];
        return [drawn((value) => {
          const [low, high] = [from(), to()];
          const part = (one: number): number => (high === low ? 1 : Math.min(1, Math.max(0, (one - low) / (high - low))));
          const hasAxis = newer !== undefined && low < 0 && attr(newer, "axisPosition") !== "none";
          const axis = hasAxis ? part(0) * 100 : 0;
          const end = hasAxis ? part(value) * 100 : least + (most - least) * part(value);
          const isBelow = hasAxis && value < 0;
          const own = isBelow ? negative : color;
          const isPlain = newer !== undefined && !isOn(newer, "gradient", "1");
          const fill = isPlain ? own : `linear-gradient(${isBelow ? 270 : 90}deg, ${own}, ${mixed(own, "#ffffff", 0.75)})`;
          const isLeft = attr(newer, "direction") !== "rightToLeft";
          return { css: "position:relative", under: `<div style="position:absolute;top:1px;bottom:1px;${isLeft ? "left" : "right"}:${Math.min(axis, end)}%;width:${Math.abs(end - axis)}%;background:${fill}"></div>`, isHidden: !isOn(old ?? newer, "showValue", "1") };
        })];
      }
      case "iconSet": {
        const holder = kid(element, "iconSet");
        const set = attr(holder, "iconSet") ?? "3TrafficLights1";
        const steps = limits(holder);
        const isStrict = kids(holder, "cfvo").map((limit) => !isOn(limit, "gte", "1"));
        if (!iconOf(set, 0, steps.length) || isOn(holder, "custom", "0")) { notes.add("Some icons of conditional formatting are not shown."); return []; }
        return [drawn((value) => {
          const level = Math.max(0, steps.findLastIndex((step, at) => at === 0 || (isStrict[at] ? value > step() : value >= step())));
          return { css: "position:relative", under: iconOf(set, isOn(holder, "reverse", "0") ? steps.length - 1 - level : level, steps.length)!, isHidden: !isOn(holder, "showValue", "1") };
        })];
      }
      default: notes.add("Some rules of conditional formatting are not known here, and are not shown."); return [];
    }
  });

  const keys = Object.keys(asked);
  if (keys.length > MOST_ASKED) notes.add(`The sheet "${name}" has conditional formatting with too many formulas: some of its colors are not shown.`);
  else if (keys.length) {
    const { found } = await compute({ ...book, Sheets: { ...book.Sheets, [name]: { ...sheet, ...asked } } }, keys.map((key) => `${name}!${key}`));
    for (const [where, key, cell] of found) if (where === name && key in asked) results.set(key, cell);
    if (keys.some((key) => !results.has(key))) notes.add(`Some conditional formatting of the sheet "${name}" could not be computed here: its colors are not shown.`);
  }
  // The first rule wins over the next ones, that only add what it does not say.
  const stopped = new Set<string>();
  for (const { places, stops, mark } of readers) for (const [row, column] of places) {
    const key = `${row + 1} ${column + 1}`;
    if (stopped.has(key)) continue;
    const found = mark(cellAt(row, column), row, column);
    if (!found) continue;
    const before = marks.get(key);
    marks.set(key, before ? { css: `${found.css};${before.css}`, under: before.under + found.under, isHidden: before.isHidden || found.isHidden } : found);
    if (stops) stopped.add(key);
  }
  return marks;
}
