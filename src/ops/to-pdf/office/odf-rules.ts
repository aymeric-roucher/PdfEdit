import { utils, type Range } from "xlsx";
import type { Rule } from "./conditions";
import { attr, kids, parse } from "./dom";
import { escape } from "./flow";

/** Conditional formatting of OpenDocument sheets, written as the rules of Excel, that `marksOf` draws. */

const LIMITS: Record<string, string> = { minimum: "min", maximum: "max", number: "num", "auto-minimum": "autoMin", "auto-maximum": "autoMax" }; // the other names are the same
const COMPARISONS: Record<string, string> = { "=": "equal", "!=": "notEqual", "<>": "notEqual", ">": "greaterThan", ">=": "greaterThanOrEqual", "<": "lessThan", "<=": "lessThanOrEqual" };
const TEXTS: Record<string, [type: string, test: (word: string, cell: string) => string]> = {
  "contains-text": ["containsText", (word, cell) => `NOT(ISERROR(SEARCH(${word},${cell})))`],
  "not-contains-text": ["notContainsText", (word, cell) => `ISERROR(SEARCH(${word},${cell}))`],
  "begins-with": ["beginsWith", (word, cell) => `LEFT(${cell},LEN(${word}))=${word}`],
  "ends-with": ["endsWith", (word, cell) => `RIGHT(${cell},LEN(${word}))=${word}`],
};
const PLAIN: Record<string, string> = {
  duplicate: 'type="duplicateValues"', unique: 'type="uniqueValues"', "is-error": 'type="containsErrors"', "is-no-error": 'type="notContainsErrors"',
  "above-average": 'type="aboveAverage"', "below-average": 'type="aboveAverage" aboveAverage="0"', "above-equal-average": 'type="aboveAverage" equalAverage="1"', "below-equal-average": 'type="aboveAverage" aboveAverage="0" equalAverage="1"',
};
const UNKNOWN = '<cfRule type="unknown"/>';

/** The addresses of cells without the name of their sheet: Sheet1.$A$1:Sheet1.B2 is A1:B2. */
const cellsIn = (written: string): string => written.replace(/\$?('([^']|'')*'|[^\s:.']+)?\./g, "").replaceAll("$", "");

/** A formula of OpenDocument as Excel writes it: [$Sheet1.A1:.B2] is Sheet1!A1:B2, and a comma is between two values. */
const formulaOf = (written: string): string => written.trim().replace(/^of:=?/, "").split(/("[^"]*"|\[(?:'[^']*'|[^\]'])*\])/).map((part, index) => {
  if (index % 2 === 0) return part.replaceAll(";", ",");
  return part.startsWith("[") ? part.slice(1, -1).replace(/(?:\$?('(?:[^']|'')*'|[^:.']+))?\.(?=[$A-Z\d])/g, (_, sheet: string | undefined) => (sheet ? `${sheet}!` : "")) : part;
}).join("");

/** A condition such as >5, between(1,3) or formula-is([.A1]>2), as a rule of Excel. */
function ruleOf(condition: string, base: string): string {
  const [, name, inner] = /^([a-z-]+)(?:\((.*)\))?$/s.exec(condition) ?? [];
  const formula = (one: string): string => `<formula>${escape(formulaOf(one))}</formula>`;
  if (name === undefined) {
    const [, sign, value] = /^(!=|<>|>=|<=|=|>|<)(.+)$/s.exec(condition) ?? [];
    return sign ? `<cfRule type="cellIs" operator="${COMPARISONS[sign]}">${formula(value!)}</cfRule>` : UNKNOWN;
  }
  if (PLAIN[name]) return `<cfRule ${PLAIN[name]}/>`;
  if (inner === undefined) return UNKNOWN;
  if (name === "between" || name === "not-between") {
    // The comma that is neither in a text nor in the name of a sheet.
    const [low, high] = inner.match(/("[^"]*"|'[^']*'|[^,"'])+/g) ?? [];
    return low && high ? `<cfRule type="cellIs" operator="${name === "between" ? "between" : "notBetween"}">${formula(low)}${formula(high)}</cfRule>` : UNKNOWN;
  }
  if (name === "formula-is") return `<cfRule type="expression">${formula(inner)}</cfRule>`;
  const [, side, what] = /^(top|bottom)-(elements|percent)$/.exec(name) ?? [];
  if (side && /^\d+$/.test(inner)) return `<cfRule type="top10" rank="${inner}" bottom="${side === "bottom" ? 1 : 0}" percent="${what === "percent" ? 1 : 0}"/>`;
  if (!TEXTS[name]) return UNKNOWN;
  const [type, test] = TEXTS[name];
  const word = formulaOf(inner);
  const [, text] = /^"((?:[^"]|"")*)"$/.exec(word) ?? [];
  return `<cfRule type="${type}"${text === undefined ? "" : ` text="${escape(text.replaceAll('""', '"'))}"`}><formula>${escape(test(word, base))}</formula></cfRule>`;
}

/** The first rule that holds gives its look, and the next ones are not read. */
const conditionRule = (condition: string, areas: Range[], base: string, priority: number, css: string): Rule => {
  const element = parse(new TextEncoder().encode(ruleOf(condition, base)));
  element.setAttribute("priority", String(priority));
  element.setAttribute("stopIfTrue", "1");
  const { r, c } = utils.decode_cell(base);
  return { element, areas, base: [r, c], css, colors: [], bar: undefined };
};

/** The rules at the end of a sheet. */
export function rulesOf(formats: Element, cssOf: (style: string) => string): Rule[] {
  let priority = 0;
  return kids(formats, "conditional-format").flatMap((format) => {
    const areas = cellsIn(attr(format, "target-range-address")!).split(" ").map((area) => utils.decode_range(area));
    const first = utils.encode_cell({ r: Math.min(...areas.map(({ s }) => s.r)), c: Math.min(...areas.map(({ s }) => s.c)) });
    return kids(format).map((one): Rule => {
      if (one.localName === "condition") return conditionRule(attr(one, "value")!, areas, cellsIn(attr(one, "base-cell-address")!), ++priority, cssOf(attr(one, "apply-style-name")!));
      const { r, c } = utils.decode_cell(first);
      const entries = [...kids(one, "color-scale-entry"), ...kids(one, "formatting-entry")];
      const limits = entries.map((entry) => `<cfvo type="${LIMITS[attr(entry, "type")!] ?? attr(entry, "type")}" val="${escape(formulaOf(attr(entry, "value")!))}" gte="${attr(entry, "greater-equal") ?? "true"}"/>`).join("");
      const setting = (name: string, usual: string): string => attr(one, name) ?? usual;
      const written = {
        "color-scale": `<cfRule type="colorScale"><colorScale>${limits}</colorScale></cfRule>`,
        "data-bar": `<cfRule type="dataBar"><dataBar minLength="${setting("min-length", "0")}" maxLength="${setting("max-length", "100")}" showValue="${setting("show-value", "true")}" gradient="${setting("gradient", "true")}" axisPosition="${setting("axis-position", "automatic")}">${limits}</dataBar></cfRule>`,
        // The setting of the values is written on the first limit.
        "icon-set": `<cfRule type="iconSet"><iconSet iconSet="${attr(one, "icon-set-type")}" custom="${setting("custom", "false")}" showValue="${attr(entries[0], "show-value") ?? setting("show-value", "true")}">${limits}</iconSet></cfRule>`,
      }[one.localName] ?? UNKNOWN;
      const element = parse(new TextEncoder().encode(written));
      // Scales, bars and icons are drawn whatever the conditions of the cell.
      element.setAttribute("priority", "0");
      const colors = one.localName === "color-scale" ? entries.map((entry) => attr(entry, "color")!) : [attr(one, "positive-color"), attr(one, "negative-color")].filter((color) => color !== undefined);
      return { element, areas, base: [r, c], css: "", colors, bar: one.localName === "data-bar" ? element : undefined };
    });
  });
}

/** The rules in the style of some cells. */
export function mapsOf(maps: Element[], areas: Range[], cssOf: (style: string) => string): Rule[] {
  return maps.map((map, at) => {
    const condition = attr(map, "condition")!.replace(/^of:/, "").replace(/^cell-content\(\)\s*/, "").replace(/^cell-content-is-/, "").replace(/^is-true-formula/, "formula-is");
    return conditionRule(condition, areas, cellsIn(attr(map, "base-cell-address") ?? `.${utils.encode_cell(areas[0]!.s)}`), at + 1, cssOf(attr(map, "apply-style-name")!));
  });
}
