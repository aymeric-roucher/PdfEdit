import type { Paper } from "../../../engine/html";
import { UserError, type InputFile } from "../../../types";
import { kindOf } from "../../../engine/kind";
import type { CellObject, Range, WorkBook } from "xlsx";
import { chart, type Values } from "./chart";
import { dateIn } from "./dates";
import { contrast, drawnColor, themeOf, tinted, type Theme } from "./color";
import { attr, kid, kids, number, Package, pictureUrl } from "./dom";
import { escape, PAGE, PAGES, runningOf, type Flow, type Running, type Section } from "./flow";
import { readOds } from "./odf";
import type { Rule } from "./conditions";
import { tableLooks } from "./table-styles";
import type { Computed } from "./formulas";
import { isWaiting, MOST_CELLS, readBook, tooMany } from "../../xls-to-xlsx";
import { inWorker } from "../../../engine/client";

export interface Look { css: string; font: string; size: number; wrap: boolean; align?: string; turn: number; reads?: string }
interface Drawn { html: string; row: number; column: number; x: number; y: number; width: number; height: number }
/** What the values do not tell: how cells look, and how the sheet is printed. */
export interface Looks {
  cell(row: number, column: number): Look | undefined;
  widths: Map<number, number>; // in points
  heights: Map<number, number>;
  usualWidth: number;
  usualHeight: number;
  hiddenColumns: Set<number>;
  hiddenRows: Set<number>;
  drawings: Drawn[];
  landscape?: boolean;
  paper?: [number, number];
  scale?: number;
  fit?: [across: number, down: number]; // how many pages the sheet asks to fill at most, 0 for any number
  rules: Rule[];
  gridlines: boolean;
  right: boolean;
  centred: boolean; // between the sides of the page
  breaks: Set<number>; // a page starts at these rows
  header?: Running;
  footer?: Running;
  headerAt?: number; // from the edge of the sheet, in points
  footerAt?: number;
  titlePage?: boolean;
  firstPage?: number;
}

const PLAIN: Look = { css: "", font: "Calibri", size: 11, wrap: false, turn: 0 };
const SIZES: Record<string, [number, number]> = { 1: [612, 792], 3: [792, 1224], 5: [612, 1008], 8: [841.89, 1190.55], 9: [595.28, 841.89], 11: [419.53, 595.28] };
const usualPaper = (): [number, number] => (/-(US|CA|MX|PH)$/.test(navigator.language) ? [612, 792] : [595.28, 841.89]);
/** The width of a column is told in digits of the usual font. */
const digits = (width: number): number => Math.trunc(width * 7 + 5) * 0.75;

/** The header or footer of a sheet: its three parts, with codes for the page, the date, the look... */
function runningHtml(text: string, name: string, file: string, notes: Set<string>): string {
  const parts: Record<string, string> = {};
  let [side, look, words] = ["center", { font: "Calibri", size: 11, on: new Set<string>(), color: "" }, ""];
  const put = (): void => {
    if (!words) return;
    const css = [`font-family:'${look.font.replace(/['";<>&]/g, "")}'`, `font-size:${look.size}pt`, look.on.has("B") && "font-weight:700", look.on.has("I") && "font-style:italic", (look.on.has("U") || look.on.has("E") || look.on.has("S")) && `text-decoration:${look.on.has("U") || look.on.has("E") ? "underline" : ""} ${look.on.has("S") ? "line-through" : ""}`, look.on.has("X") ? "vertical-align:super" : look.on.has("Y") && "vertical-align:sub", look.color && `color:#${look.color}`].filter(Boolean).join(";");
    parts[side] = `${parts[side] ?? ""}<span style="${css}">${escape(words).replace(/\r?\n/g, "<br>")}</span>`;
    words = "";
  };
  for (const [whole, plain, font, size, color, code] of text.matchAll(/([^&]+)|&(?:"([^"]*)"|(\d+)|K([\da-fA-F]{6}|\d\d[+-]\d{3})|(&|[A-Za-z]))|&/g)) {
    if (plain ?? (whole === "&" || code === "&")) { words += plain ?? "&"; continue; }
    const said = ({ P: PAGE, N: PAGES, D: new Date().toLocaleDateString(), T: new Date().toLocaleTimeString([], { timeStyle: "short" }), F: file, A: name, Z: "" } as Record<string, string>)[code ?? ""];
    if (said !== undefined) { words += said; continue; }
    put();
    if (font !== undefined) {
      const [family, style = ""] = font.split(",");
      if (family && family !== "-") look.font = family;
      for (const [sign, pattern] of [["B", /bold|gras|fett|negrita|grassetto/i], ["I", /ital|kursiv|obli|cursiva|corsivo/i]] as const) if (pattern.test(style)) look.on.add(sign); else look.on.delete(sign);
    } else if (size) look.size = Number(size);
    else if (color) look.color = color.length === 6 ? color : "";
    else if (code === "L" || code === "C" || code === "R") { side = { L: "left", C: "center", R: "right" }[code]; look = { font: "Calibri", size: 11, on: new Set(), color: "" }; }
    else if (code === "G") notes.add("The pictures in the headers and footers of sheets are not shown.");
    else if (code && "BIUESXY".includes(code)) { if (look.on.has(code)) look.on.delete(code); else look.on.add(code); }
  }
  put();
  return runningOf(Object.entries(parts));
}

/** Numbers as the reader writes them, since a workbook leaves it to the computer it is opened on. The library writes them as in the United States. */
const marks = (): { group: string; decimal: string } => { const parts = new Intl.NumberFormat(navigator.language).formatToParts(12345.6); const of = (type: string): string => parts.find((part) => part.type === type)!.value.replace("\u202f", "\u00a0"); return { group: of("group"), decimal: of("decimal") }; };
export function localized(text: string, format: string): string {
  const { group, decimal } = marks();
  if (decimal === "." && group === ",") return text;
  // Signs written in the format itself, as in "dd.mm.yyyy", stay as they are.
  return /[dmyhs]/i.test(format.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "")) && !/general/i.test(format) ? text : text.replace(/\d[\d,]*(\.\d+)?|\.\d+/g, (number) => number.replace(/[,.]/g, (sign) => (sign === "," ? group : decimal)));
}

const INKS: Record<string, string> = { black: "#000", blue: "#00f", cyan: "#0ff", green: "#0f0", magenta: "#f0f", red: "#f00", white: "#fff", yellow: "#ff0" };
/** The color that a format gives to a number, as in "0;[Red]-0" for those below zero. */
export function inkOf(format: string, value: number): string | undefined {
  const parts = format.replace(/"[^"]*"|\\./g, "").split(";").slice(0, 3);
  const tests = parts.map((part) => /\[(<=|>=|<>|<|>|=)(-?[\d.]+)\]/.exec(part));
  const holds = ([, sign, than]: RegExpExecArray): boolean => ({ "<": value < Number(than), ">": value > Number(than), "<=": value <= Number(than), ">=": value >= Number(than), "=": value === Number(than), "<>": value !== Number(than) })[sign!]!;
  const part = tests.some(Boolean) ? parts.find((_, at) => !tests[at] || holds(tests[at])) : parts[value < 0 ? 1 : value === 0 ? 2 : 0] ?? parts[0];
  const [, name, number] = /\[(black|blue|cyan|green|magenta|red|white|yellow|color ?(\d+))\]/i.exec(part ?? "") ?? [];
  return number ? `#${INDEXED[Number(number) + 7]}` : name && INKS[name.toLowerCase()];
}

/** The looks of an .xlsx or .xlsm file, read from its XML. */
function readLooks(pack: Package, file: InputFile, notes: Set<string>, values: Values, areaOf: (written: string) => Range): Map<string, Looks> {
  const main = [...pack.links("").values()].find(({ type }) => type === "officeDocument")?.target ?? "xl/workbook.xml";
  const [book, links] = [pack.xml(main)!, pack.links(main)];
  const part = (type: string): Element | undefined => { const found = [...links.values()].find((link) => link.type === type); return found && pack.xml(found.target); };
  const theme = themeOf(part("theme"));
  const styles = part("styles");
  const palette = kids(kid(styles, "colors", "indexedColors"), "rgbColor").map((color) => attr(color, "rgb")!.slice(-6));
  const colorOf = (color: Element | undefined): string | undefined => {
    if (!color) return undefined;
    const [rgb, themed, indexed] = [attr(color, "rgb"), attr(color, "theme"), attr(color, "indexed")];
    const base = rgb ? rgb.slice(-6) : themed ? theme[["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"][Number(themed)]!] : indexed ? (palette[Number(indexed)] ?? INDEXED[Number(indexed)]) : undefined;
    return base && `#${tinted(base, number(attr(color, "tint")))}`;
  };
  const fontCss = (font: Element | undefined): string[] => {
    const css: string[] = [];
    const on = (name: string): boolean => { const found = kid(font, name); return found !== undefined && !/^(0|false|none)$/.test(attr(found, "val") ?? "1"); };
    if (kid(font, "b")) css.push(`font-weight:${on("b") ? 700 : 400}`);
    if (on("i")) css.push("font-style:italic");
    const lines = [on("u") && "underline", on("strike") && "line-through"].filter(Boolean);
    if (lines.length) css.push(`text-decoration:${lines.join(" ")}`);
    const color = colorOf(kid(font, "color"));
    if (color) css.push(`color:${color}`);
    return css;
  };
  const fillCss = (fill: Element | undefined): string[] => {
    const pattern = kid(fill, "patternFill");
    const kind = attr(pattern, "patternType");
    // In the formats that depend on values, a plain fill has its color behind.
    const color = kid(fill, "gradientFill") ? colorOf(kid(fill, "gradientFill", "stop", "color")) : kind === "none" ? undefined : colorOf(kind === "solid" ? kid(pattern, "fgColor") ?? kid(pattern, "bgColor") : kid(pattern, "bgColor") ?? kid(pattern, "fgColor"));
    return color ? [`background:${color}`] : [];
  };
  const linesOf = (border: Element | undefined): Record<string, string> => Object.fromEntries(["left", "right", "top", "bottom", "horizontal", "vertical"].flatMap((side) => {
    const found = kid(border, side) ?? kid(border, side === "left" ? "start" : "end");
    const kind = attr(found, "style");
    if (!kind || kind === "none" || !found) return [];
    const width = /thick|double/.test(kind) ? 2 : /medium/i.test(kind) ? 1.5 : kind === "hair" ? 0.4 : 0.75;
    return [[side, `${width}pt ${kind === "double" ? "double" : /dash/i.test(kind) ? "dashed" : kind === "dotted" ? "dotted" : "solid"} ${colorOf(kid(found, "color")) ?? "#000"}`]];
  }));
  const borderCss = (border: Element | undefined): string[] => Object.entries(linesOf(border)).flatMap(([side, line]) => (/horizontal|vertical/.test(side) ? [] : [`border-${side}:${line}`]));
  const [fonts, fills, borders] = ["fonts", "fills", "borders"].map((name) => kids(kid(styles, name))) as [Element[], Element[], Element[]];
  const looks = kids(kid(styles, "cellXfs"), "xf").map((format): Look => {
    const font = fonts[number(attr(format, "fontId"))];
    const place = kid(format, "alignment");
    const align = attr(place, "horizontal");
    const turn = number(attr(place, "textRotation"));
    const css = [...fontCss(font), ...fillCss(fills[number(attr(format, "fillId"))]), ...borderCss(borders[number(attr(format, "borderId"))])];
    css.push(`vertical-align:${{ top: "top", center: "middle", justify: "top" }[attr(place, "vertical") ?? ""] ?? "bottom"}`);
    if (number(attr(place, "indent"))) css.push(`padding-${align === "right" ? "right" : "left"}:${2 + number(attr(place, "indent")) * 7}pt`);
    const wrap = /^(1|true)$/.test(attr(place, "wrapText") ?? "") || align === "justify";
    const reads = { 1: "ltr", 2: "rtl" }[attr(place, "readingOrder") ?? ""];
    return { css: css.join(";"), font: attr(kid(font, "name"), "val") ?? "Calibri", size: number(attr(kid(font, "sz"), "val")) || 11, wrap, turn: turn > 90 && turn !== 255 ? 90 - turn : turn === 255 ? 0 : turn, ...(align && align !== "general" && { align: { centerContinuous: "center", distributed: "center", fill: "left" }[align] ?? align }), ...(reads && { reads }) };
  });
  const changes = kids(kid(styles, "dxfs"));
  const changeCss = (change: Element | undefined): string => [...fontCss(kid(change, "font")), ...fillCss(kid(change, "fill")), ...borderCss(kid(change, "border"))].join(";");
  const tables = new Map<string, Looks>();
  for (const sheet of kids(kid(book, "sheets"), "sheet")) {
    const target = links.get(attr(sheet, "id")!)!.target;
    const root = pack.xml(target)!;
    if (root.localName !== "worksheet") continue;
    const own = pack.links(target);
    const cells = new Map<string, Look>();
    const [widths, heights, hiddenColumns, hiddenRows, columnLooks, rowLooks] = [new Map<number, number>(), new Map<number, number>(), new Set<number>(), new Set<number>(), new Map<number, Look>(), new Map<number, Look>()];
    for (const column of kids(kid(root, "cols"), "col")) for (let at = number(attr(column, "min")); at <= Math.min(number(attr(column, "max")), 2000); at++) {
      if (attr(column, "width")) widths.set(at, digits(number(attr(column, "width"))));
      if (/^(1|true)$/.test(attr(column, "hidden") ?? "")) hiddenColumns.add(at);
      if (attr(column, "style")) columnLooks.set(at, looks[number(attr(column, "style"))]!);
    }
    let rowAt = 0;
    for (const row of kids(kid(root, "sheetData"), "row")) {
      rowAt = number(attr(row, "r")) || rowAt + 1;
      if (attr(row, "ht")) heights.set(rowAt, number(attr(row, "ht")));
      if (/^(1|true)$/.test(attr(row, "hidden") ?? "")) hiddenRows.add(rowAt);
      if (/^(1|true)$/.test(attr(row, "customFormat") ?? "")) rowLooks.set(rowAt, looks[number(attr(row, "s"))]!);
      let columnAt = 0;
      for (const cell of kids(row, "c")) {
        const letters = /^[A-Z]+/.exec(attr(cell, "r") ?? "")?.[0];
        columnAt = letters ? [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) : columnAt + 1;
        const look = looks[number(attr(cell, "s"))];
        if (look) cells.set(`${rowAt} ${columnAt}`, look);
      }
    }
    // The style of a table is under what its cells say themselves. The usual color of the letters says nothing.
    const usualInk = /(?:^|;)color:[^;]*/.exec(looks[0]?.css ?? "")?.[0].replace(";", "");
    for (const { type, target: path } of own.values()) if (type === "table") for (const [row, column, css] of tableLooks(pack.xml(path)!, styles, theme, areaOf, rowAt, (look) => [...fontCss(kid(look, "font")), ...fillCss(kid(look, "fill"))].join(";"), (look) => linesOf(kid(look, "border")))) {
      const look = cells.get(`${row} ${column}`) ?? rowLooks.get(row) ?? columnLooks.get(column) ?? looks[0] ?? PLAIN;
      cells.set(`${row} ${column}`, { ...look, css: `${css};${look.css.split(";").filter((one) => one !== usualInk).join(";")}` });
    }
    // Newer programs write some rules apart, at the end, with their look inside. For a bar, only what is new is there.
    const newer = kids(kid(root, "extLst"), "ext").flatMap((extension) => kids(kid(extension, "conditionalFormattings"), "conditionalFormatting"));
    const bars = new Map(newer.flatMap((group) => kids(group, "cfRule")).map((rule) => [attr(rule, "id"), rule]));
    const known = new Set([...root.getElementsByTagNameNS("*", "cfRule")].flatMap((rule) => kid(rule, "extLst", "ext", "id")?.textContent ?? []));
    const rules = [...kids(root, "conditionalFormatting"), ...newer].flatMap((group) => {
      const areas = (attr(group, "sqref") ?? kid(group, "sqref")?.textContent ?? "").split(/\s+/).filter(Boolean).map(areaOf);
      return kids(group, "cfRule").filter((rule) => !known.has(attr(rule, "id") ?? "")).map((element): Rule => {
        const [look, bar] = [attr(element, "dxfId"), bars.get(kid(element, "extLst", "ext", "id")?.textContent ?? undefined)];
        const drawn = kid(element, "colorScale") ?? kid(element, "dataBar");
        const colors = [...kids(drawn, "color"), ...kids(drawn, "fillColor").slice(0, 1), ...kids(kid(bar, "dataBar") ?? drawn, "negativeFillColor")];
        return { element, areas, base: [Math.min(...areas.map(({ s }) => s.r)), Math.min(...areas.map(({ s }) => s.c))], css: changeCss(look === undefined ? kid(element, "dxf") : changes[Number(look)]), colors: colors.map((color) => colorOf(color) ?? "#ffffff"), bar: bar ?? (attr(element, "id") ? element : undefined) };
      });
    });
    const [format, setup] = [kid(root, "sheetFormatPr"), kid(root, "pageSetup")];
    const view = kid(root, "sheetViews", "sheetView");
    const drawingLink = own.get(attr(kid(root, "drawing"), "id") ?? "")?.target;
    const fits = /^(1|true)$/.test(attr(kid(root, "sheetPr", "pageSetUpPr"), "fitToPage") ?? "");
    const [written, margins] = [kid(root, "headerFooter"), kid(root, "pageMargins")];
    const isSet = (name: string): boolean => /^(1|true)$/.test(attr(written, name) ?? "");
    const running = (kind: "Header" | "Footer"): Running => Object.fromEntries((["default", "first", "even"] as const).flatMap((which) => {
      if ((which === "first" && !isSet("differentFirst")) || (which === "even" && !isSet("differentOddEven"))) return [];
      const text = kid(written, `${which === "default" ? "odd" : which}${kind}`)?.textContent;
      return [[which, { html: text ? runningHtml(text, attr(sheet, "name")!, file.name, notes) : "", loose: "" }]];
    }));
    tables.set(attr(sheet, "name")!, {
      header: running("Header"), footer: running("Footer"), headerAt: number(attr(margins, "header") ?? "0.3") * 72, footerAt: number(attr(margins, "footer") ?? "0.3") * 72, titlePage: isSet("differentFirst"),
      ...(/^(1|true)$/.test(attr(setup, "useFirstPageNumber") ?? "") && { firstPage: number(attr(setup, "firstPageNumber") ?? "1") }),
      cell: (row, column) => cells.get(`${row} ${column}`) ?? rowLooks.get(row) ?? columnLooks.get(column) ?? looks[0],
      widths, heights, hiddenColumns, hiddenRows, usualWidth: digits(number(attr(format, "defaultColWidth")) || number(attr(format, "baseColWidth") ?? "8") + 0.43), usualHeight: number(attr(format, "defaultRowHeight")) || 15,
      drawings: drawingLink ? readDrawings(pack, drawingLink, theme, notes, values) : [],
      ...(attr(setup, "orientation") && { landscape: attr(setup, "orientation") === "landscape" }), ...(SIZES[attr(setup, "paperSize") ?? ""] && { paper: SIZES[attr(setup, "paperSize")!]! }),
      ...(attr(setup, "scale") && !fits && { scale: number(attr(setup, "scale")) / 100 }),
      ...(fits && { fit: [number(attr(setup, "fitToWidth") ?? "1"), number(attr(setup, "fitToHeight") ?? "1")] }),
      rules, gridlines: /^(1|true)$/.test(attr(kid(root, "printOptions"), "gridLines") ?? ""), right: /^(1|true)$/.test(attr(view, "rightToLeft") ?? ""), centred: /^(1|true)$/.test(attr(kid(root, "printOptions"), "horizontalCentered") ?? ""),
      breaks: new Set(kids(kid(root, "rowBreaks"), "brk").map((one) => number(attr(one, "id")) + 1)),
    });
  }
  return tables;
}

/** The pictures and charts over the cells. */
function readDrawings(pack: Package, name: string, theme: Theme, notes: Set<string>, values: Values): Drawn[] {
  const links = pack.links(name);
  const points = (element: Element | undefined): number => number(element?.textContent ?? "0") / 12700;
  return kids(pack.xml(name)).flatMap((holder): Drawn[] => {
    const [from, to] = [kid(holder, "from"), kid(holder, "to")];
    const place = { row: number(kid(from, "row")?.textContent ?? "0") + 1, column: number(kid(from, "col")?.textContent ?? "0") + 1, x: points(kid(from, "colOff")), y: points(kid(from, "rowOff")) };
    const size = kid(holder, "ext");
    // The end is told as a cell: its place is found once the widths are known.
    const end = to ? { width: -(number(kid(to, "col")!.textContent!) + 1), height: -(number(kid(to, "row")!.textContent!) + 1) } : { width: number(attr(size, "cx")) / 12700, height: number(attr(size, "cy")) / 12700 };
    const picture = kid(holder, "pic");
    if (picture) {
      const target = links.get(attr(kid(picture, "blipFill", "blip"), "embed") ?? "")?.target;
      const bytes = target && pack.bytes(target);
      const url = bytes && pictureUrl(target, bytes);
      if (url) return [{ html: `<img src="${url}" style="width:100%;height:100%;display:block">`, ...place, ...end }];
      notes.add("A picture in an old format is not shown.");
      return [];
    }
    const drawn = kid(holder, "graphicFrame", "graphic", "graphicData", "chart");
    if (drawn) return [{ html: `chart:${links.get(attr(drawn, "id")!)!.target}`, ...place, ...end }];
    const shape = kid(holder, "sp");
    if (shape) {
      const look = kid(shape, "spPr");
      const [fill, line] = [drawnColor(kid(look, "solidFill"), theme), drawnColor(kid(look, "ln", "solidFill"), theme)];
      const words = kids(kid(shape, "txBody"), "p").map((paragraph) => `<div${attr(kid(paragraph, "pPr"), "algn") === "ctr" ? ` style="text-align:center"` : ""}>${kids(paragraph, "r").map((run) => { const own = kid(run, "rPr"); const color = drawnColor(kid(own, "solidFill"), theme); return `<span style="font-size:${(number(attr(own, "sz")) || 1100) / 100}pt;${attr(own, "b") === "1" ? "font-weight:700;" : ""}${attr(own, "i") === "1" ? "font-style:italic;" : ""}${color ? `color:${color}` : ""}">${escape(kid(run, "t")?.textContent ?? "")}</span>`; }).join("") || "<br>"}</div>`).join("");
      if (!/^(rect|roundRect|)$/.test(attr(kid(look, "prstGeom"), "prst") ?? "")) notes.add("Shapes drawn over the cells are shown as rectangles.");
      return [{ html: `<div style="box-sizing:border-box;width:100%;height:100%;${kid(shape, "txBody")?.textContent?.trim() ? "padding:3.6pt 7.2pt;" : "font-size:0;"}font-family:Calibri;${fill ? `background:${fill};` : ""}${line ? `border:0.75pt solid ${line};` : ""}">${words}</div>`, ...place, ...end }];
    }
    if (holder.localName.endsWith("Anchor")) notes.add("Some shapes drawn over the cells are not shown.");
    return [];
  }).map((one) => (one.html.startsWith("chart:") ? { ...one, html: chart(pack.xml(one.html.slice(6))!, 480, 288, theme, values) ?? (notes.add("A chart of a rare kind is not shown."), "") } : one));
}

const INDEXED = "000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333".split(" ");

/** The places from the first to the last, without the empty stretches longer than `most`. `used` has the places that hold something. */
function withoutGaps(first: number, last: number, used: Iterable<number>, most: number): number[] {
  const kept: number[] = [];
  let next = first;
  const go = (to: number): void => { if (to - next <= most) for (; next < to; next++) kept.push(next); next = to; };
  for (const place of [...new Set(used)].filter((one) => one >= first && one <= last).sort((one, other) => one - other)) { go(place); go(place + 1); }
  go(last + 1);
  return kept;
}

/** Compute the formulas apart from the page, that stays alive, and for ten seconds at most. */
async function computed(book: WorkBook, waiting: string[]): Promise<Computed> {
  const late = AbortSignal.timeout(10_000);
  return inWorker((api) => api.compute(book), late).catch((error: unknown) => { if (!late.aborted) throw error; return { found: [], left: waiting }; });
}

/** Read a workbook as pages: a section for each sheet, with its values as the program shows them. */
export async function sheets(file: InputFile): Promise<Flow> {
  const { utils } = await import("xlsx");
  const { numberIn, quoted } = await import("./numbers");
  const { marksOf } = await import("./conditions");
  const notes = new Set<string>();
  const kind = kindOf(file);
  const pack = /^\.xls[mx]$|^\.xlt[mx]$/.test(kind) && file.bytes[0] === 0x50 ? new Package(file) : undefined;
  // The library goes through all the columns that a damaged file claims.
  for (const part of pack?.names(/worksheets\/[^/]+\.xml$/) ?? []) for (const [, last] of new TextDecoder().decode(pack!.bytes(part)).split(/<(?:\w+:)?sheetData/)[0]!.matchAll(/<(?:\w+:)?col\s[^>]*max\s*=\s*["'](\d+)/g)) {
    if (Number(last) > 16384) throw new UserError(`${file.name} is damaged: it tells the widths of ${Number(last).toLocaleString("en")} columns, and a sheet has 16,384 at most.`);
  }
  const open = /^\.(o[dt]s|fods)$/.test(kind) ? new Map(readOds(file, notes)) : undefined; // refuses the files that repeat too many cells
  const book = await readBook(file, { cellStyles: true, cellNF: true, cellDates: false });
  // Some programs write formulas without their result, and wait for Excel to compute it.
  const waiting = Object.entries(book.Sheets).flatMap(([name, sheet]) => Object.entries(sheet).filter(([key, cell]) => !key.startsWith("!") && isWaiting(cell as CellObject)).map(([key]) => `${name}!${key}`));
  if (waiting.length) {
    const { found: cells, left: refused } = await computed(book, waiting);
    for (const [name, key, cell] of cells) book.Sheets[name]![key] = cell;
    const empty = new Set(refused);
    const [found, left] = [waiting.filter((place) => !empty.has(place)), waiting.filter((place) => empty.has(place))];
    const list = (places: string[]): string => `${places.slice(0, 8).join(", ")}${places.length > 8 ? ` and ${places.length - 8} more in ${[...new Set(places.slice(8).map((place) => `"${place.slice(0, place.lastIndexOf("!"))}"`))].join(", ")}` : ""}`;
    if (found.length) notes.add(`${found.length === 1 ? "One formula has" : `${found.length} formulas have`} no result in the file, and ${found.length === 1 ? "was" : "were"} computed here. Check ${found.length === 1 ? "this cell" : "these cells"}: ${list(found)}.`);
    if (left.length) notes.add(`${left.length === 1 ? "One formula" : `${left.length} formulas`} could not be computed here as Excel does, and ${left.length === 1 ? "is" : "are"} left empty: ${list(left)}. Open the file in your spreadsheet program and save it, then convert it again.`);
  }
  /** The values that a chart takes from the sheets, such as 'My sales'!$B$2:$B$9. */
  const cells = (reference: string, isShown = false): (string | undefined)[] => {
    const [, name, area] = /^\(?'?(.*?)'?!([^,!]+)/.exec(reference) ?? [];
    const sheet = book.Sheets[name?.replaceAll("''", "'") ?? ""];
    if (!sheet || !area) return [];
    const { s, e } = utils.decode_range(area.replaceAll("$", ""));
    return Array.from({ length: Math.min(5000, (e.r - s.r + 1) * (e.c - s.c + 1)) }, (_, at) => { const wide = e.c - s.c + 1; const cell = sheet[utils.encode_cell({ r: s.r + Math.floor(at / wide), c: s.c + (at % wide) })]; return cell?.v === undefined ? undefined : (isShown && cell.t === "n" ? dateIn(String(cell.z ?? "General"), cell.v as number, book.Workbook?.WBProps?.date1904 ?? false) : undefined) ?? String(cell.v); });
  };
  const looks = open ?? (pack ? readLooks(pack, file, notes, cells, utils.decode_range) : new Map<string, Looks>());
  if (!looks.size) notes.add(kind === ".xls" ? "Only the values, widths, merged cells and background colors of .xls files are read. For the fonts, borders, headers, footers, pictures and charts, save the file as .xlsx first." : `Only the values, widths and merged cells of ${kind} files are read. For the fonts, colors, borders, headers, footers, pictures and charts, save the file as .xlsx first.`);
  const sections: Section[] = [];
  const context = document.createElement("canvas").getContext("2d")!;
  const defined = (name: string, index: number): string | undefined => book.Workbook?.Names?.find((one) => one.Name === `_xlnm.${name}` && one.Sheet === index)?.Ref;

  for (const [index, name] of book.SheetNames.entries()) {
    const sheet = book.Sheets[name]!;
    if (book.Workbook?.Sheets?.[index]?.Hidden) { notes.add("Hidden sheets are left out."); continue; }
    if (!sheet["!ref"] && !looks.get(name)?.drawings.length) continue;
    const own: Looks = looks.get(name) ?? {
      cell: (row, column) => { const color = (sheet[utils.encode_cell({ r: row - 1, c: column - 1 })]?.s as { patternType?: string; fgColor?: { rgb?: string } } | undefined); return color?.patternType === "solid" && color.fgColor?.rgb ? { ...PLAIN, css: `background:#${color.fgColor.rgb.slice(-6)};color:${contrast(`#${color.fgColor.rgb.slice(-6)}`)}` } : undefined; }, drawings: [], rules: [], gridlines: true, right: book.Workbook?.Views?.[index]?.RTL ?? false, centred: false, breaks: new Set(), usualWidth: 48, usualHeight: 15, heights: new Map(),
      widths: new Map((sheet["!cols"] ?? []).flatMap((column, at) => (column?.wpx ? [[at + 1, column.wpx * 0.75] as [number, number]] : []))),
      hiddenColumns: new Set((sheet["!cols"] ?? []).flatMap((column, at) => (column?.hidden ? [at + 1] : []))), hiddenRows: new Set((sheet["!rows"] ?? []).flatMap((row, at) => (row?.hidden ? [at + 1] : []))),
    };
    const marked = await marksOf(book, name, own.rules, computed, notes);
    const whole = utils.decode_range(sheet["!ref"] ?? "A1");
    const area = defined("Print_Area", index)?.split(",").map((one) => utils.decode_range(one.replace(/^.*!/, "").replace(/\$/g, "")))[0];
    const range = area ?? whole;
    const used = Object.keys(sheet).filter((key) => key[0] !== "!" && (sheet[key].w ?? sheet[key].v) !== undefined && String(sheet[key].w ?? sheet[key].v) !== "").map((key) => utils.decode_cell(key));
    // Without a print area, the empty rows and columns around the values are left out.
    if (!area) {
      const merges = sheet["!merges"] ?? [];
      const styled = (row: number, column: number): boolean => /background|border/.test(own.cell(row + 1, column + 1)?.css ?? "");
      let [lastRow, lastColumn] = [0, 0];
      for (const { r, c } of used) [lastRow, lastColumn] = [Math.max(lastRow, r), Math.max(lastColumn, c)];
      for (const { s, e } of merges) if (s.r <= lastRow && s.c <= lastColumn) [lastRow, lastColumn] = [Math.max(lastRow, e.r), Math.max(lastColumn, e.c)];
      while (lastColumn < Math.min(whole.e.c, lastColumn + 1) && styled(used[0]?.r ?? 0, lastColumn + 1)) lastColumn++;
      range.s = { r: 0, c: 0 };
      range.e = { r: lastRow, c: lastColumn };
    }
    // A value far away does not bring all the empty rows and columns before it.
    const drawn = own.drawings.map((one) => ({ row: one.row - 1, column: one.column - 1, right: (one.width < 0 ? -one.width : one.column + Math.ceil(one.width / own.usualWidth)) - 1, bottom: (one.height < 0 ? -one.height : one.row + Math.ceil(one.height / own.usualHeight)) - 1 }));
    const columnsIn = (first: number, last: number): number[] => withoutGaps(first, last, [...used.map(({ c }) => c), ...drawn.flatMap(({ column, right }) => [column, right])], 100);
    const rowsIn = (first: number, last: number): number[] => withoutGaps(first, last, [...used.map(({ r }) => r), ...drawn.flatMap(({ row, bottom }) => [row, bottom])], 1000);
    const [allColumns, allRows] = [columnsIn(range.s.c, range.e.c), rowsIn(range.s.r, range.e.r)];
    if (allColumns.length <= range.e.c - range.s.c || allRows.length <= range.e.r - range.s.r) notes.add(`The long stretches of empty rows or columns in the sheet "${name}" are left out.`);
    const columns = allColumns.filter((column) => !own.hiddenColumns.has(column + 1));
    const rows = allRows.filter((row) => !own.hiddenRows.has(row + 1));
    if (rows.length * columns.length > MOST_CELLS) throw tooMany(file, name, rows.length, columns.length);
    const MOST = 2835; // points: a meter
    const widthOf = (column: number): number => Math.min(MOST, own.widths.get(column + 1) ?? own.usualWidth);
    const heightOf = (row: number): number => Math.min(MOST, own.heights.get(row + 1) ?? own.usualHeight);

    const numberText = (cell: CellObject, text: string): string => {
      const [format, value, date1904] = [String(cell.z ?? "General"), cell.v as number, book.Workbook?.WBProps?.date1904 ?? false];
      const date = dateIn(format, value, date1904);
      if (date !== undefined) return date;
      const made = format === "General" ? text : numberIn(format, value, date1904);
      if (made === undefined) notes.add(`The number format ${format} is not known here: its numbers are shown without it.`);
      return localized(quoted(format) === format && !format.includes("%") ? text : made ?? text, quoted(format));
    };
    // Formats without widths get columns as wide as what they hold.
    const textOf = (row: number, column: number): string => { const cell = sheet[utils.encode_cell({ r: row, c: column })]; const text = cell === undefined || cell.t === "z" ? "" : String(cell.w ?? utils.format_cell(cell)); return cell?.t === "n" ? numberText(cell, text) : text; };
    if (!own.widths.size) {
      context.font = "11px Calibri, Carlito, sans-serif";
      const first = rows.slice(0, 400);
      const alone = new Set(columns.length > 1 ? first.filter((row) => columns.filter((column) => textOf(row, column)).length === 1) : []); // a remark goes over the empty cells beside it
      for (const column of columns) own.widths.set(column + 1, Math.min(260, Math.max(36, ...first.filter((row) => !alone.has(row)).map((row) => context.measureText(textOf(row, column)).width * 1.08 + 8))));
    }

    const merged = new Map<string, { across: number; down: number } | undefined>();
    for (const { s, e } of sheet["!merges"] ?? []) {
      const [across, down] = [columns.filter((column) => column >= s.c && column <= e.c), rows.filter((row) => row >= s.r && row <= e.r)];
      const [first, head] = [across[0], down[0]];
      if (first === undefined || head === undefined || merged.has(`${head} ${first}`)) continue;
      for (const row of down) for (const column of across) merged.set(`${row} ${column}`, undefined);
      merged.set(`${head} ${first}`, { across: across.length, down: down.length });
      if (first !== s.c || head !== s.r) sheet[utils.encode_cell({ r: head, c: first })] = sheet[utils.encode_cell(s)];
    }

    // The sheet lies on its side when it is wide. When it is wider still, it is made smaller, then cut between two columns.
    if (!area && columns.length) columns.push(...columnsIn(columns.at(-1)! + 1, Math.max(0, ...drawn.map(({ right }) => right))));
    if (!area && rows.length) rows.push(...rowsIn(rows.at(-1)! + 1, Math.max(0, ...drawn.map(({ bottom }) => bottom))));
    const total = columns.reduce((sum, column) => sum + widthOf(column), 0);
    const [short, long] = own.paper ?? usualPaper();
    const margin = 36;
    const landscape = own.landscape ?? total > (short - 2 * margin) / 0.8;
    const paper: Paper = { width: landscape ? long : short, height: landscape ? short : long, margin, exact: true };
    const room = paper.width - 2 * margin;
    const [across, down] = own.fit ?? [0, 0];
    const high = rows.reduce((sum, row) => sum + heightOf(row), 0);
    // Excel goes down to 10%. Rows may grow a little with their text, so some room is kept under them.
    const fitted = Math.max(0.1, Math.min(1, across ? (room * across) / total : 1, down ? ((paper.height - 2 * margin) * down * 0.95) / high : 1));
    const scale = own.fit ? fitted : Math.min(own.scale ?? 1, Math.max(own.scale ?? 0.55, room / total));
    const groups: number[][] = [[]];
    let filled = 0;
    for (const column of columns) {
      const width = Math.min(widthOf(column) * scale, room);
      if (filled + width > room + 1 && groups.at(-1)!.length) { groups.push([]); filled = 0; }
      groups.at(-1)!.push(column);
      filled += width;
    }

    const titles = /\$?(\d+):\$?(\d+)$/.exec(defined("Print_Titles", index) ?? "");
    const [titleFrom, titleTo] = titles ? [Number(titles[1]) - 1, Number(titles[2]) - 1] : [-1, -1];
    const size = (points: number): string => `${Number((points * scale).toFixed(2))}pt`;
    const tables = groups.map((group, groupAt) => {
      const leftOf = (column: number): number => group.filter((one) => one < column).reduce((sum, one) => sum + widthOf(one), 0);
      // What the columns leave of the page is after the last one, or on both sides of a centred sheet.
      const whole = group.reduce((sum, one) => sum + widthOf(one), 0);
      const spare = Math.max(0, room / scale - whole);
      const [atLeft, atRight] = own.centred ? [spare / 2, spare / 2] : own.right ? [spare, 0] : [0, spare];
      const place = (row: number, column: number): { x: number; y: number } => ({ x: leftOf(column), y: rows.filter((one) => one < row).reduce((sum, one) => sum + heightOf(one), 0) });
      const line = (row: number): string => {
        let html = "";
        for (const [at, column] of group.entries()) {
          const key = `${row} ${column}`;
          const joined = merged.get(key);
          if (merged.has(key) && !joined) continue;
          const cell = sheet[utils.encode_cell({ r: row, c: column })];
          const mark = marked.get(`${row + 1} ${column + 1}`);
          const usual = own.cell(row + 1, column + 1) ?? PLAIN;
          const look = mark ? { ...usual, css: `${usual.css};${mark.css}` } : usual;
          const text = textOf(row, column);
          const across = Math.min(joined?.across ?? 1, group.length - at);
          const css = [look.css.replace(/([\d.]+)pt/g, (_, points: string) => size(Number(points)))];
          const align = look.align ?? (cell?.t === "n" ? "right" : cell?.t === "b" || cell?.t === "e" ? "center" : "start");
          css.push(`text-align:${align === "start" && own.right ? "right" : align}`, `font-family:'${look.font.replace(/['";<>]/g, "")}'`, `font-size:${size(look.size)}`);
          const ink = cell?.t === "n" && inkOf(String(cell.z ?? "General"), cell.v as number);
          if (ink) css.push(`color:${ink}`);
          if (own.gridlines && !/border/.test(look.css)) css.push("border:0.5pt solid #d4d4d4");
          let inner = escape(text).replace(/\r?\n/g, "<br>");
          // Each text is read as the cell asks, or as its first letter is. It stays on the side where the sheet puts it.
          const reads = look.reads ?? (/^\P{L}*(?=\p{L})[\u0590-\u08ff\ufb1d-\ufefc]/u.test(text) ? "rtl" : "ltr");
          if (text && reads !== (own.right ? "rtl" : "ltr")) inner = `<span style="unicode-bidi:isolate;direction:${reads}">${inner}</span>`;
          const width = group.slice(at, at + across).reduce((sum, one) => sum + widthOf(one), 0);
          if (text && !look.wrap && !look.turn) {
            context.font = `${/font-weight:700/.test(look.css) ? "bold " : ""}${look.size}px '${look.font}', Carlito, Arial, sans-serif`;
            const needed = Math.max(...text.split(/\r?\n/).map((one) => context.measureText(one).width)) + 4;
            // Numbers never stick out. When they do not fit, their letters get smaller instead of the ##### of Excel.
            if (cell?.t === "n") {
              if (needed > width) inner = `<span style="font-size:${size((look.size * (width - 4)) / needed)}">${inner}</span>`;
            } else if (needed * 1.25 > width) { // the letters of another writing can be wider than measured
              // Text goes over the empty cells beside it, on the sides that its alignment leaves open, and is cut at the edge of the next one that is filled.
              const roomOn = (step: 1 | -1): number => {
                let free = 0;
                let next = step === 1 ? at + across : at - 1;
                for (; !joined && free < needed * 1.25 && group[next] !== undefined && textOf(row, group[next]!) === "" && !merged.has(`${row} ${group[next]!}`); next += step) free += widthOf(group[next]!);
                // Beyond the columns of the page, the text goes on to its edge, unless the column of the page beside it is filled.
                const beyond = columns[columns.indexOf(column) + next - at];
                return !joined && (next < 0 || next === group.length) && (beyond === undefined || textOf(row, beyond) === "") ? free + ((step === 1) === own.right ? atLeft : atRight) : free;
              };
              const side = align === "center" || align === "left" || align === "right" ? align : (align === "end") === own.right ? "left" : "right";
              let left = side === "left" ? 0 : roomOn(own.right ? 1 : -1);
              let right = side === "right" ? 0 : roomOn(own.right ? -1 : 1);
              // A text read against its sheet also goes over the empty cells of its other side, when its own side is too short.
              const more = side !== "center" && own.right !== (reads === "rtl") ? Math.max(0, Math.min(needed * 1.08 - width - left - right, roomOn((side === "left") === own.right ? 1 : -1))) : 0;
              if (side === "left") left = more;
              if (side === "right") right = more;
              const [before, after] = ["left", "right"].map((name) => Number([...look.css.matchAll(new RegExp(`padding(?:-${name})?:([\\d.]+)pt`, "g"))].at(-1)?.[1] ?? 2)) as [number, number];
              // A text too long for its room shows its beginning, or the side where it was put by hand.
              const within = align === "start" || more
                ? `<div style="direction:${reads};padding:0 ${size(after)} 0 ${size(before)}">${inner}</div>`
                : `<div style="display:flex;justify-content:${{ left: "flex-start", center: "center", right: "flex-end" }[side]};margin-left:${size(left + before)};width:${size(width - before - after)}"><div style="direction:${reads}">${inner}</div></div>`;
              inner = `<div style="direction:ltr;text-align:${more ? (side === "left" ? "right" : "left") : side}"><div style="overflow:hidden;margin-left:${size(-left - before)};width:${size(left + width + right)}">${within}</div></div>`;
            }
          }
          if (look.turn && text) inner = `<div style="position:relative;height:${size(Math.min(150, text.length * look.size * 0.55 + 4))};width:${size(look.size * 1.3)};margin:auto"><div style="position:absolute;bottom:0;left:${size(look.size * 1.2)};white-space:pre;line-height:1;transform-origin:0 100%;transform:rotate(${-look.turn}deg)">${inner}</div></div>`;
          const link = cell?.l?.Target;
          if (link && /^(https?|mailto):/i.test(link)) inner = `<a href="${escape(link)}">${inner}</a>`;
          if (mark) inner = mark.under + (mark.isHidden ? "" : inner);
          html += `<td${across > 1 ? ` colspan="${across}"` : ""}${(joined?.down ?? 1) > 1 ? ` rowspan="${joined!.down}"` : ""} style="${css.join(";")};white-space:${look.wrap ? "pre-wrap" : "pre"}">${inner}</td>`;
        }
        return `<tr style="height:${size(heightOf(row))}${own.breaks.has(row + 1) && row > range.s.r ? ";break-before:page" : ""}">${html}</tr>`;
      };
      const head = rows.filter((row) => row >= titleFrom && row <= titleTo);
      const before = rows.filter((row) => row < titleFrom);
      const [first, rest] = head.length && before.length ? [before, rows.filter((row) => row > titleTo)] : [[], rows.filter((row) => !head.includes(row))];
      const widths = `<colgroup>${group.map((column) => `<col style="width:${size(widthOf(column))}">`).join("")}</colgroup>`;
      const table = (body: number[], heading: number[] = []): string => `<table style="table-layout:fixed;width:${size(whole)};${own.right ? "direction:rtl" : ""}">${widths}${heading.length ? `<thead>${heading.map(line).join("")}</thead>` : ""}<tbody>${body.map(line).join("")}</tbody></table>`;
      const drawings = own.drawings.filter((one) => one.html && group.includes(one.column - 1)).map((one) => {
        const at = place(one.row - 1, one.column - 1);
        const [x, y] = [at.x + one.x, at.y + one.y];
        const end = place(-one.height - 1, -one.width - 1);
        const [width, height] = [one.width < 0 ? end.x - x : one.width, one.height < 0 ? end.y - y : one.height];
        const inner = one.html.startsWith("<svg") ? one.html.replace(/width="[^"]*" height="[^"]*"/, `width="${size(width)}" height="${size(height)}" preserveAspectRatio="none"`) : one.html;
        return `<div style="position:absolute;${own.right ? "right" : "left"}:${size(x)};top:${size(y)};width:${size(width)};height:${size(height)}">${inner}</div>`;
      }).join("");
      const deep = Math.max(0, ...own.drawings.map((one) => (one.height < 0 ? place(-one.height - 1, 0).y : place(one.row - 1, 0).y + one.y + one.height)));
      return `<div style="position:relative;width:${size(whole)};margin-left:${size(atLeft)};${groupAt ? "break-before:page;" : ""}min-height:${size(deep)}">${first.length ? table(first) : ""}${table(rest, head)}${drawings}</div>`;
    });
    if (groups.length > 1) notes.add(`The sheet "${name}" is wider than a page: its columns go on over several pages.`);
    sections.push({ body: `<style>td{padding:0 ${size(2)};line-height:1.15}</style>${tables.join("")}`, paper, header: own.header ?? {}, footer: own.footer ?? {}, headerAt: own.headerAt ?? 0, footerAt: own.footerAt ?? 0, background: "transparent", titlePage: own.titlePage ?? false, ...(own.firstPage !== undefined && { firstPage: own.firstPage }), heading: name });
  }
  if (!sections.length) throw new UserError(`${file.name} has nothing to print: its sheets are empty or hidden.`);
  if (/^\.xl[st]m$/.test(kind)) notes.add("The macros are left out.");
  const evenAndOdd = sections.some(({ header, footer }) => header.even ?? footer.even);
  // Even pages are told for the whole document: the sheets that do not part them have the same everywhere.
  if (evenAndOdd) for (const { header, footer } of sections) for (const side of [header, footer]) if (side.default) side.even ??= side.default;
  return { sections, evenAndOdd, title: "", notes: [...notes] };
}
