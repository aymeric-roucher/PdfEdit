import { marginsOf, type Paper } from "../../../engine/html";
import { UserError, type InputFile } from "../../../types";
import { contrast } from "./color";
import { pictureUrl } from "./dom";
import { escape, equalColumns, inColumns, lineHeight, onSheet, PAGE, PAGES, PLACED, placed, RULE, signs, type Drawing, type Flow, type Running, type Section } from "./flow";

type Settings = Record<string, number>;
/** What a group changes, and gives back when it ends. */
interface State { text: Settings; paragraph: Settings; stops: string[]; into: string; link?: string; skipLetters: number; depth: number }
interface Cell { css: string[]; right: number; merge?: "start" | "go"; down?: "start" | "go" }
interface Row { cells: Cell[]; html: string[]; left: number; height: number; heading: boolean; gap: number; right: boolean }
/** A table being read, inside the cell of the one before it. */
interface Level { text: string; row: Row; cell: Cell; rows: Row[] }

const PAGES_OF_CHARSET: Record<number, string> = { 128: "shift_jis", 129: "euc-kr", 134: "gbk", 136: "big5", 161: "windows-1253", 162: "windows-1254", 163: "windows-1258", 177: "windows-1255", 178: "windows-1256", 186: "windows-1257", 204: "windows-1251", 222: "windows-874", 238: "windows-1250" };
const PAGES_OF_CODE: Record<number, string> = { 932: "shift_jis", 936: "gbk", 949: "euc-kr", 950: "big5", 10000: "macintosh", 65001: "utf-8" };
const SIGNS: Record<string, string> = { emdash: "\u2014", tab: "\t", endash: "–", bullet: "•", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", emspace: "\u2003", enspace: "\u2002", line: "\n", zwj: "\u200d", zwnj: "\u200c", ltrmark: "\u200e", rtlmark: "\u200f" };
const SKIPPED = /^(fonttbl|colortbl|stylesheet|info|generator|listtable|listoverridetable|rsidtbl|themedata|colorschememapping|latentstyles|datastore|xmlnstbl|mmathPr|pgptbl|filetbl|revtbl|objdata|objclass|nonshppict|sp|picprop|blipuid|fldrslt_|bkmkend|pntxtb|pntxta|atnid|atnauthor|annotation|atrfstart|atrfend|template|operator|author|title|company|ftnsep|ftnsepc|ftncn|aftnsep|aftnsepc|aftncn|wgrffmtfilter|pnseclvl|xe|tc|nonesttables|shprslt|passwordhash|userprops|docvar|falt|panose)$/;
/** Signs that join or part the letters beside them. */
const JOINS = /^(zwj|zwnj|ltrmark|rtlmark)$/;
const twips = (value: number | undefined): number => (value ?? 0) / 20;

const OLD_PICTURE = "A picture in an old Windows format (WMF or EMF) is not shown.";
type Blip = "png" | "jpg" | "emf";
const urlOf = (hex: string, kind: Blip): string | undefined => {
  const digits = hex.replace(/[^0-9a-f]/gi, "");
  return pictureUrl(`x.${kind}`, Uint8Array.from({ length: digits.length >> 1 }, (_, index) => Number.parseInt(digits.slice(index * 2, index * 2 + 2), 16)));
};
/** What is in the line of a paragraph, without the drawings that have their own place. */
const inLine = (line: string): string => line.replace(/<span data-(placed|page-top).*?<\/span>/g, "");

/** Read an RTF document. */
export function rtf(file: InputFile): Flow {
  const source = new TextDecoder("latin1").decode(file.bytes);
  if (!source.startsWith("{\\rtf")) throw new UserError(`${file.name} is not an RTF document.`);
  const notes = new Set<string>();
  const usualPage = PAGES_OF_CODE[Number(/\\ansicpg(\d+)/.exec(source)?.[1])] ?? `windows-${/\\ansicpg(125\d)/.exec(source)?.[1] ?? "1252"}`;

  // The fonts and colors
  const fonts = new Map<number, { name: string; page: string }>();
  const groupAt = (start: number): string => { let depth = 0; for (let at = start; at < source.length; at++) { if (source[at] === "\\") at++; else if (source[at] === "{") depth++; else if (source[at] === "}" && --depth === 0) return source.slice(start, at + 1); } return source.slice(start); };
  const table = (name: string): string => { const at = source.indexOf(`{\\${name}`); return at < 0 ? "" : groupAt(at); };
  for (const [, id, rest] of table("fonttbl").matchAll(/\\f(\d+)\b((?:[^;{}]|\{[^{}]*\})*);/g)) fonts.set(Number(id), { name: rest!.replace(/\{[^{}]*\}/g, "").replace(/\\'([0-9a-f]{2})/gi, "").replace(/\\[a-z*]+-?\d* ?/gi, "").trim() || "Times New Roman", page: PAGES_OF_CHARSET[Number(/\\fcharset(\d+)/.exec(rest!)?.[1])] ?? usualPage });
  const colors = table("colortbl").replace(/^\{\\colortbl/, "").split(";").map((color) => (/\\red(\d+)/.test(color) ? `rgb(${["red", "green", "blue"].map((part) => new RegExp(`\\\\${part}(\\d+)`).exec(color)?.[1] ?? 0).join(",")})` : undefined));
  const usualFont = Number(/\\deff(\d+)/.exec(source)?.[1] ?? 0);
  const outlines = new Map<number, number>([...table("stylesheet").matchAll(/\\s(\d+)\b([^{};]*)/g)].flatMap(([, id, rest]) => { const level = /\\outlinelevel(\d)/.exec(rest!)?.[1]; return level ? [[Number(id), Number(level)] as [number, number]] : []; }));

  const fresh = (): State => ({ text: { f: usualFont, fs: 24 }, paragraph: {}, stops: [], into: "body", skipLetters: 1, depth: 1 });
  let state = fresh();
  const above: State[] = [];
  let unicodeSkip = 0;
  let units = ""; // the letters given by their codes, not written yet

  // Where the text goes: the body, a header, a note...
  interface Place { html: string; loose: string; line: string; rows: Row[]; break: boolean; tabs: boolean }
  const place = (): Place => ({ html: "", loose: "", line: "", rows: [], break: false, tabs: false });
  const places = new Map<string, Place>([["body", place()]]);
  const current = (): Place => { let found = places.get(state.into); if (!found) places.set(state.into, (found = place())); return found; };
  const texts = new Map<string, string>(); // the raw text of fields and pictures
  const footnotes: string[] = [];
  const document: Settings = {};
  let section: Settings = {};
  const sections: Section[] = [];
  let picture: Settings = {};
  let blip: Blip | undefined; // of that picture

  const textCss = (text: Settings): string => {
    const css = [`font-family:'${(fonts.get(text.f!)?.name ?? "Times New Roman").replace(/['";<>&]/g, "")}'`, `font-size:${(text.fs ?? 24) / 2}pt`];
    if (text.b) css.push("font-weight:700");
    if (text.i) css.push("font-style:italic");
    const lines = [text.ul && "underline", (text.strike || text.striked) && "line-through"].filter(Boolean);
    if (lines.length) css.push(`text-decoration:${lines.join(" ")}${["", "", " dotted", " dashed"][text.ul ?? 0]}`);
    if (text.cf && colors[text.cf]) css.push(`color:${colors[text.cf]}`);
    const back = colors[text.highlight || text.chcbpat || text.cb || 0];
    if (back) css.push(`background:${back}`, ...(text.cf && colors[text.cf] ? [] : [`color:${contrast(back)}`]));
    if (text.super || text.sub) css.push(`font-size:${(text.fs ?? 24) * 0.325}pt`, `vertical-align:${(text.fs ?? 24) / 2 * (text.super ? 0.33 : -0.14)}pt`, "line-height:0");
    if (text.caps) css.push("text-transform:uppercase");
    if (text.scaps) css.push("text-transform:uppercase", `font-size:${(text.fs ?? 24) * 0.4}pt`);
    if (text.expndtw) css.push(`letter-spacing:${twips(text.expndtw)}pt`);
    return css.join(";");
  };

  function write(words: string): void {
    if (!words) return;
    if (/^(instr|pict|bookmark|skip)/.test(state.into)) { texts.set(state.into, (texts.get(state.into) ?? "") + words); return; }
    if (state.text.revised || state.text.deleted) notes.add("The tracked changes are shown as accepted: what was added is there, and what was deleted is not.");
    if (state.text.v || state.text.deleted) return;
    const target = current();
    const font = fonts.get(state.text.f!)?.name ?? "";
    if (words.includes("\t")) target.tabs = true;
    const html = escape(signs(words, font)).replaceAll("\t", `<span class="pdf-tab"></span>`).replace(/[\n\u2028]/g, "<br>");
    const styled = `<span style="${escape(textCss(state.text))}">${html}</span>`;
    target.line += state.link ? `<a href="${escape(state.link)}">${styled}</a>` : styled;
  }

  function endParagraph(): string {
    const target = current();
    const { paragraph, text } = state;
    const [first, left, right] = [twips(paragraph.fi), twips(paragraph.li ?? paragraph.lin), twips(paragraph.ri ?? paragraph.rin)];
    const css = [`margin:${twips(paragraph.sb)}pt ${paragraph.rtlpar ? left : right}pt ${twips(paragraph.sa)}pt ${paragraph.rtlpar ? right : left}pt`, textCss(text).replace(/(?<![-\w])(color|text-decoration|background|vertical-align|text-transform|letter-spacing|line-height):[^;]*;?/g, "")];
    // Lines are as high as the letters they have, not as those of the empty end.
    const size = /font-size:([\d.]+)pt/.exec(target.line)?.[1];
    if (size) css.push(`font-size:${size}pt`);
    if (first) css.push(`text-indent:${first}pt`);
    if (paragraph.rtlpar) css.push("direction:rtl");
    css.push(`text-align:${paragraph.qc ? "center" : paragraph.qj ? "justify" : paragraph.qr ? "right" : paragraph.ql ? "left" : "start"}`);
    if (paragraph.sl && Math.abs(paragraph.sl) > 1) css.push(`line-height:${paragraph.slmult ? lineHeight(paragraph.sl / 240, fonts.get(text.f!)?.name ?? "") : `${Math.abs(twips(paragraph.sl))}pt`}`);
    if (paragraph.keepn) css.push("break-after:avoid");
    if (paragraph.keep) css.push("break-inside:avoid");
    if (target.break || paragraph.pagebb) css.push("break-before:page");
    if (paragraph.cbpat && colors[paragraph.cbpat]) css.push(`background:${colors[paragraph.cbpat]}`, `color:${contrast(colors[paragraph.cbpat]!)}`);
    for (const [side, name] of [["t", "top"], ["b", "bottom"], ["l", "left"], ["r", "right"]] as const) if (paragraph[`brdr${side}`]) css.push(`border-${name}:${Math.max(0.5, twips(paragraph[`brdr${side}w`] ?? 10))}pt solid ${colors[paragraph[`brdr${side}cf`] ?? 0] ?? "#000"}`);
    if (target.line.includes(PLACED)) css.push("position:relative");
    const stops = [...state.stops, ...(first < 0 ? [`${left},left,`] : [])].sort((one, other) => Number.parseFloat(one) - Number.parseFloat(other)).join(";");
    const level = paragraph.outlinelevel ?? outlines.get(paragraph.s ?? -1);
    const tag = level !== undefined && level < 6 && state.into === "body" ? `h${level + 1}` : "div";
    const html = `<${tag} class="p${paragraph.sl && paragraph.sl < -1 && !paragraph.slmult ? " exact" : ""}" style="${escape(css.join(";"))}"${target.tabs ? ` data-stops="${stops}|${twips(document.deftab ?? 720)}"` : ""}>${target.line}${/<(img|br)|pdf-tab/.test(inLine(target.line)) || inLine(target.line).replace(/<[^>]*>/g, "") ? "" : "<br>"}</${tag}>`;
    Object.assign(target, { line: "", break: false, tabs: false });
    return html;
  }
  /** Close the table above, when the text goes on without it. */
  function endTable(target: Place): void {
    if (target.rows.length) target.html += tableOf(target.rows);
    target.rows = [];
  }
  function tableOf(rows: Row[]): string {
    // The edges of all the rows cut the table in columns.
    const edges = [...new Set(rows.flatMap((row) => [row.left, ...row.cells.map(({ right }) => right)]))].sort((one, other) => one - other).filter((edge, index, all) => index === 0 || edge - all[index - 1]! > 2);
    const at = (edge: number): number => edges.findIndex((one) => Math.abs(one - edge) <= 2);
    const lines = rows.map((row, index) => {
      let left = row.left;
      const html = row.cells.map((cell, position) => {
        const from = left;
        left = cell.right;
        if (cell.merge === "go" || cell.down === "go") return "";
        let end = cell.right;
        for (let next = position + 1; row.cells[next]?.merge === "go"; next++) end = row.cells[next]!.right;
        let deep = 1;
        if (cell.down === "start") while (rows[index + deep]?.cells.some((other) => other.down === "go" && Math.abs(other.right - cell.right) <= 2)) deep++;
        const across = Math.max(1, at(end) - at(from));
        return `<td colspan="${across}" rowspan="${deep}" style="padding:0 ${twips(row.gap)}pt;${cell.css.join(";")}">${row.html[position] ?? ""}</td>`;
      }).join("");
      const before = at(row.left);
      return { heading: row.heading, html: `<tr${row.height ? ` style="height:${Math.abs(twips(row.height))}pt"` : ""}>${before > 0 ? `<td colspan="${before}"></td>` : ""}${html}</tr>` };
    });
    const rest = lines.findIndex(({ heading }) => !heading);
    const [head, body] = rest < 0 ? [[], lines] : [lines.slice(0, rest), lines.slice(rest)];
    return `<table style="table-layout:fixed;width:${twips(edges.at(-1)! - edges[0]!)}pt;${rows[0]!.right ? "direction:rtl;margin-right" : "margin-left"}:${twips(edges[0])}pt"><colgroup>${edges.slice(1).map((edge, index) => `<col style="width:${twips(edge - edges[index]!)}pt">`).join("")}</colgroup>${head.length ? `<thead>${head.map(({ html }) => html).join("")}</thead>` : ""}<tbody>${body.map(({ html }) => html).join("")}</tbody></table>`;
  }

  const levels: Level[] = [];
  const levelAt = (depth: number): Level => {
    while (levels.length < depth) levels.push({ text: "", row: { cells: [], html: [], left: 0, height: 0, heading: false, gap: 108, right: false }, cell: { css: [], right: 0 }, rows: [] });
    return levels[depth - 1]!;
  };
  /** The cell where the text goes. The tables inside it that are over are put in it. */
  const inCell = (): Level => {
    const depth = Math.max(1, state.paragraph.itap ?? 1);
    const own = levelAt(depth);
    while (levels.length > depth) { const { rows } = levels.pop()!; if (rows.length) levels.at(-1)!.text += tableOf(rows); }
    return own;
  };
  let border: { set(css: string): void; width: number; color?: string; code: number; kind: string } | undefined;
  const putBorder = (): void => { if (border) border.set(border.kind === "none" ? "" : `${Math.max(0.25, border.width)}pt ${border.kind} ${border.color ?? "#000"}`); };

  const paperOf = (settings: Settings): Paper => ({ width: twips(settings.pgwsxn ?? settings.paperw ?? 12240), height: twips(settings.pghsxn ?? settings.paperh ?? 15840), margin: 0, exact: true, margins: [Math.abs(twips(settings.margtsxn ?? settings.margt ?? 1440)), twips(settings.margrsxn ?? settings.margr ?? 1800), Math.abs(twips(settings.margbsxn ?? settings.margb ?? 1440)), twips(settings.marglsxn ?? settings.margl ?? 1800)] });
  function endSection(): void {
    const target = places.get("body")!;
    const saved = state.into;
    state.into = "body";
    if (target.line) target.html += endParagraph();
    endTable(target);
    state.into = saved;
    const settings = { ...document, ...section };
    const paper = paperOf(settings);
    const running = (kind: string): Running => Object.fromEntries((["default", "first", "even"] as const).flatMap((which) => {
      const found = places.get(kind + { default: "", first: "f", even: "l" }[which]) ?? (which === "default" ? places.get(`${kind}r`) : undefined);
      return found?.html || found?.loose ? [[which, { html: found.html, loose: found.loose }]] : [];
    }));
    const count = settings.cols ?? 1;
    const inner = paper.width - paper.margins![1] - paper.margins![3];
    const gap = twips(settings.colsx ?? 720);
    const body = inColumns(target.html, equalColumns(count, gap, inner));
    const below = footnotes.splice(0).join("");
    const last = sections.at(-1);
    if (last && section.sbknone && last.paper.width === paper.width) last.body = last.body.replace("<!--notes-->", `${body}<!--notes-->`) + below;
    else if (body) sections.push({ body: `${body}<!--notes-->${below}`, paper, header: running("header"), footer: running("footer"), headerAt: twips(settings.headery ?? 720), footerAt: twips(settings.footery ?? 720), background: "transparent", titlePage: Boolean(settings.titlepg), ...(settings.pgnrestart && { firstPage: settings.pgnstarts ?? 1 }) });
    target.html = "";
  }

  function word(name: string, value: number | undefined): void {
    const on = value ?? 1;
    const { text, paragraph } = state;
    const level = levelAt(state.depth);
    const { row, cell } = level;
    if (JOINS.test(name)) { units += SIGNS[name]; return; }
    if (name in SIGNS) { write(SIGNS[name]!); return; }
    switch (name) {
      case "par": {
        const target = current();
        if (paragraph.intbl) { inCell().text += endParagraph(); break; }
        endTable(target);
        target.html += endParagraph();
        break;
      }
      case "cell": case "nestcell": { const own = inCell(); own.row.html.push(own.text + endParagraph()); own.text = ""; break; }
      case "row": case "nestrow": (name === "row" ? current().rows : level.rows).push(row); level.row = { ...row, html: [] }; break;
      case "trowd": level.row = { cells: [], html: row.html, left: 0, height: 0, heading: false, gap: 108, right: false }; level.cell = { css: [], right: 0 }; border = undefined; break;
      case "trleft": row.left = on; break;
      case "trgaph": row.gap = on; break;
      case "trrh": row.height = on; break;
      case "rtlrow": row.right = true; break;
      case "trhdr": row.heading = true; break;
      case "clmgf": cell.merge = "start"; break;
      case "clmrg": cell.merge = "go"; break;
      case "clvmgf": cell.down = "start"; break;
      case "clvmrg": cell.down = "go"; break;
      case "clcbpat": if (colors[on]) cell.css.push(`background:${colors[on]}`, `color:${contrast(colors[on]!)}`); break;
      case "clvertalc": cell.css.push("vertical-align:middle"); break;
      case "clvertalb": cell.css.push("vertical-align:bottom"); break;
      case "clbrdrt": case "clbrdrb": case "clbrdrl": case "clbrdrr": {
        const [side, owner] = [{ t: "top", b: "bottom", l: "left", r: "right" }[name.at(-1)!]!, cell];
        border = { width: 0.5, code: 0, kind: "none", set: (css) => { owner.css = owner.css.filter((rule) => !rule.startsWith(`border-${side}`)); if (css) owner.css.push(`border-${side}:${css}`); } };
        break;
      }
      case "brdrt": case "brdrb": case "brdrl": case "brdrr": { const own = paragraph; border = { width: 0.5, code: 0, kind: "none", set: (css) => { if (css) { own[name] = 1; own[`${name}w`] = border!.width * 20; own[`${name}cf`] = border!.code; } } }; break; }
      case "brdrs": case "brdrdot": case "brdrdash": case "brdrdb": case "brdrth": case "brdrhair": if (border) { border.kind = name === "brdrdot" ? "dotted" : name === "brdrdash" ? "dashed" : name === "brdrdb" ? "double" : "solid"; putBorder(); } break;
      case "brdrw": if (border) { border.width = twips(on); putBorder(); } break;
      case "brdrcf": if (border) { border.color = colors[on]; border.code = on; putBorder(); } break;
      case "cellx": cell.right = on; row.cells.push(cell); level.cell = { css: [], right: 0 }; border = undefined; break;
      case "pard": state.paragraph = {}; state.stops = []; border = undefined; break;
      case "plain": state.text = { f: usualFont, fs: 24 }; break;
      case "sectd": section = {}; break;
      case "sect": endSection(); break;
      case "page": { const target = current(); if (target.line) target.html += endParagraph(); target.break = true; break; }
      case "ulnone": text.ul = 0; break;
      case "uldb": case "ulw": case "ulth": case "ulwave": text.ul = on; break;
      case "uld": text.ul = 2 * on; break;
      case "uldash": text.ul = 3 * on; break;
      case "nosupersub": text.super = text.sub = 0; break;
      case "chpgn": write(PAGE); break;
      case "chftn": write(String(footnotes.length + 1)); break;
      case "ql": case "qr": case "qc": case "qj": for (const side of ["ql", "qr", "qc", "qj"]) paragraph[side] = 0; paragraph[name] = 1; break;
      case "tqr": case "tqc": case "tqdec": case "tldot": case "tlhyph": case "tlul": state.paragraph = { ...paragraph, [name]: 1 }; break;
      case "tx": {
        state.stops = [...state.stops, `${twips(on)},${paragraph.tqr ? "right" : paragraph.tqc ? "center" : paragraph.tqdec ? "decimal" : "left"},${paragraph.tldot ? "." : paragraph.tlhyph ? "-" : paragraph.tlul ? "_" : ""}`];
        for (const kind of ["tqr", "tqc", "tqdec", "tldot", "tlhyph", "tlul"]) delete state.paragraph[kind];
        break;
      }
      case "uc": state.skipLetters = on; break;
      case "u": units += String.fromCharCode(on < 0 ? on + 65536 : on); unicodeSkip = state.skipLetters; break;
      case "pngblip": blip = "png"; break;
      case "jpegblip": blip = "jpg"; break;
      case "emfblip": blip = "emf"; break;
      case "picw": case "pich": case "picwgoal": case "pichgoal": case "picscalex": case "picscaley": picture[name] = on; break;
      default:
        if (/^(fi|li|ri|lin|rin|sb|sa|sl|slmult|keep|keepn|pagebb|intbl|itap|rtlpar|cbpat|outlinelevel|s)$/.test(name)) paragraph[name] = on;
        else if (name === "ltrpar") paragraph.rtlpar = 0;
        else if (/^(f|fs|b|i|ul|strike|striked|cf|cb|highlight|chcbpat|super|sub|caps|scaps|v|deleted|revised|expndtw)$/.test(name)) text[name] = on;
        else if (/^(pgwsxn|pghsxn|marg[lrtb]sxn|headery|footery|titlepg|cols|colsx|sbknone|pgnrestart|pgnstarts)$/.test(name)) section[name] = on;
        else if (/^(paperw|paperh|marg[lrtb]|deftab)$/.test(name)) document[name] = on;
    }
  }

  /** A drawing that has its own place. Its text, if any, is read with the rest. */
  function shape(start: number): void {
    const group = groupAt(start);
    const property = (name: string): string | undefined => { const at = group.indexOf(`{\\sn ${name}}`); return at < 0 ? undefined : group.slice(group.indexOf("{\\sv", at) + 5, group.indexOf("}", group.indexOf("{\\sv", at))).trim(); };
    const side = (name: string): number => twips(Number(new RegExp(`\\\\shp${name}(-?\\d+)`).exec(group)?.[1]));
    const [left, top, right, bottom] = [side("left"), side("top"), side("right"), side("bottom")];
    const kind = Number(property("shapeType"));
    const from = group.indexOf("{\\pict", group.indexOf("{\\sn pib}"));
    const bytes = group.includes("{\\sn pib}") && from >= 0 ? groupAt(start + from).slice(0, -1) : "";
    // The digits of the picture are after its last word or group.
    const hex = bytes.slice(bytes.lastIndexOf("}") + 1).replace(/^(\{?\\[a-z]+(-?\d+)? ?|\s)*/, "");
    let html = "";
    if (!/\\shpleft/.test(group)) notes.add("Some drawn shapes are not shown."); // it is in a group, that places it in its own way
    else if (bytes) {
      const own = /\\(png|jpeg|emf)blip/.exec(bytes)?.[1];
      const url = own && hex && !/[^0-9a-f\s]/i.test(hex) ? urlOf(hex, own === "jpeg" ? "jpg" : own as Blip) : undefined;
      if (url) html = `<img src="${url}" style="display:block;width:100%;height:100%">`; else notes.add(OLD_PICTURE);
    }
    else if (kind === 1 && !group.includes("\\shptxt")) {
      const ink = (name: string, usual: number): string => { const value = Number(property(name) ?? usual); return `rgb(${value & 255},${(value >> 8) & 255},${(value >> 16) & 255})`; };
      const line = property("fLine") === "0" ? "" : `border:${Number(property("lineWidth") ?? 9525) / 12700}pt solid ${ink("lineColor", 0)};`;
      html = `<div style="box-sizing:border-box;width:100%;height:100%;${line}${property("fFilled") === "0" ? "" : `background:${ink("fillColor", 0xffffff)}`}"></div>`;
    } else if (!group.includes("\\shptxt")) notes.add("Some drawn shapes are not shown.");
    if (!html) return;
    const paper = paperOf({ ...document, ...section });
    const [topMargin, rightMargin, , leftMargin] = marginsOf(paper);
    // Newer programs tell where the place is counted from in a property, and ask to ignore the old word for it.
    const [across, down] = [property("posrelh") ?? (/\\shpbxpage/.test(group) ? "1" : "2"), property("posrelv") ?? (/\\shpbypage/.test(group) ? "1" : /\\shpbymargin/.test(group) ? "0" : "2")];
    const wrap = Number(/\\shpwr(\d)/.exec(group)?.[1]);
    const drawing: Drawing = {
      html, x: across === "1" ? left - leftMargin : left, y: down === "1" ? top - topMargin : top, width: right - left, height: bottom - top, inner: paper.width - leftMargin - rightMargin, onPage: down === "0" || down === "1",
      wrap: wrap === 1 ? "above" : wrap === 2 || wrap === 4 ? "around" : "none", behind: /\\shpfblwtxt1/.test(group), order: Number(/\\shpz(\d+)/.exec(group)?.[1] ?? 0),
    };
    if (drawing.onPage && /^(header|footer)/.test(state.into)) current().loose += onSheet(drawing, paper); else current().line += placed(drawing);
  }

  function endGroup(): void {
    const { into } = state;
    const parent = above.pop();
    if (!parent) return;
    if (into !== parent.into) {
      if (into.startsWith("instr")) {
        const code = texts.get(into) ?? "";
        texts.delete(into);
        const [, address, anchor] = /HYPERLINK\s+(?:"([^"]*)")?\s*(?:\\l\s+"([^"]*)")?/i.exec(code) ?? [];
        parent.link = address || (anchor ? `#${anchor}` : undefined);
        const mark = /^\s*PAGE\b/i.test(code) ? PAGE : /^\s*NUMPAGES\b/i.test(code) ? PAGES : "";
        state = parent;
        if (mark) { write(mark); state.paragraph = { ...state.paragraph, filled: 1 }; }
        return;
      }
      if (into.startsWith("pict")) {
        const hex = texts.get(into) ?? "";
        texts.delete(into);
        state = parent;
        const url = blip && urlOf(hex, blip);
        const [width, height] = [twips((picture.picwgoal ?? (picture.picw ?? 0) * 15) * ((picture.picscalex ?? 100) / 100)), twips((picture.pichgoal ?? (picture.pich ?? 0) * 15) * ((picture.picscaley ?? 100) / 100))];
        if (url) current().line += `<img src="${url}" style="${width && height ? `width:${width}pt;height:${height}pt` : "max-width:100%"}">`;
        else if (hex) notes.add(OLD_PICTURE);
        return;
      }
      if (into.startsWith("bookmark")) { const name = texts.get(into) ?? ""; texts.delete(into); state = parent; current().line += `<span id="${escape(name.trim())}"></span>`; return; }
      if (into.startsWith("note")) {
        const target = current();
        if (target.line) target.html += endParagraph();
        const id = `n${sections.length}-${footnotes.length + 1}`;
        footnotes.push(`<div data-note="${id}" style="display:flow-root;clear:both;padding-top:2pt">${footnotes.length ? "" : RULE}${target.html}</div>`);
        places.delete(into);
        state = parent;
        current().line += `<span data-call="${id}"></span>`;
        return;
      }
      if (/^(header|footer)/.test(into)) { const target = current(); if (target.line) target.html += endParagraph(); endTable(target); }
    }
    if (state.paragraph !== parent.paragraph && into === parent.into && !texts.size) parent.paragraph = { ...parent.paragraph };
    state = parent;
  }

  const decoder = new Map<string, TextDecoder>();
  const decode = (bytes: number[]): string => {
    const page = fonts.get(state.text.f!)?.page ?? usualPage;
    if (!decoder.has(page)) decoder.set(page, new TextDecoder(page));
    return decoder.get(page)!.decode(Uint8Array.from(bytes));
  };
  let bytes: number[] = [];
  const flush = (): void => { if (units) { const words = units; units = ""; write(words); } if (bytes.length) { const words = decode(bytes); bytes = []; write(words); } };
  const token = /\\([a-zA-Z]+)(-?\d+)? ?|\\'([0-9a-fA-F]{2})|\\([^a-zA-Z])|([{}])|[\r\n]+|([^\\{}\r\n]+)/g;
  for (let match = token.exec(source); match; match = token.exec(source)) {
    const [, name, value, hex, sign, brace, words] = match;
    if (hex) { if (unicodeSkip > 0) unicodeSkip--; else { if (units) flush(); bytes.push(Number.parseInt(hex, 16)); } continue; }
    if (words) {
      const rest = words.slice(unicodeSkip);
      unicodeSkip = Math.max(0, unicodeSkip - words.length);
      if (rest && units) flush();
      if (state.into.startsWith("pict")) write(rest); else for (const letter of rest) bytes.push(letter.charCodeAt(0));
      continue;
    }
    if (match[0].startsWith("\r") || match[0].startsWith("\n")) continue;
    // Emoji take two codes, and Arabic or Hindi letters change with those beside them: codes that follow each other are written together.
    if (!name || !(name === "u" || JOINS.test(name)) || bytes.length) flush();
    unicodeSkip = 0;
    if (brace === "{") {
      above.push(state);
      state = { ...state, text: { ...state.text }, paragraph: { ...state.paragraph }, stops: [...state.stops] };
      const start = /^\{\s*(\\\*)?\s*\\([a-zA-Z]+)(-?\d+)?/.exec(source.slice(match.index, match.index + 60));
      const [, starred, kind] = start ?? [];
      if (kind && SKIPPED.test(kind)) { token.lastIndex = match.index + groupAt(match.index).length; state = above.pop()!; }
      else if (kind === "fldinst") state.into = `instr${above.length}`;
      else if (kind === "fldrslt" && state.paragraph.filled) { token.lastIndex = match.index + groupAt(match.index).length; state = above.pop()!; delete state.paragraph.filled; }
      else if (kind === "shp") shape(match.index);
      else if (kind === "nesttableprops") state.depth = Math.max(1, state.paragraph.itap ?? 1);
      else if (kind === "pict") { state.into = `pict${above.length}`; picture = {}; blip = undefined; }
      else if (kind === "bkmkstart") state.into = `bookmark${above.length}`;
      else if (kind === "footnote") { state.into = `note${above.length}`; state.paragraph = {}; }
      else if (kind && /^(header|footer)[lrf]?$/.test(kind)) { state.into = kind; state.paragraph = {}; places.set(kind, place()); }
      else if (starred && !/^(shppict|shpinst|cs|listtext|pn|nesttableprops)$/.test(kind!)) { token.lastIndex = match.index + groupAt(match.index).length; state = above.pop()!; }
      if (kind === "object") notes.add("An embedded object is shown as its picture, when it has one.");
    } else if (brace === "}") {
      endGroup();
      if (!above.length) break;
    } else if (name) {
      if (name === "bin") token.lastIndex += Number(value ?? 0);
      else word(name, value === undefined ? undefined : Number(value));
    } else if (sign === "~") write("\u00a0");
    else if (sign === "_") write("\u2011");
    else if (sign === "-") write("\u00ad");
    else if (sign === "\n" || sign === "\r") word("par", undefined);
    else if (sign && /[\\{}]/.test(sign)) write(sign);
  }
  flush();
  endSection();
  if (!sections.length) throw new UserError(`${file.name} is empty.`);
  return { sections, evenAndOdd: source.includes("\\facingp"), title: "", notes: [...notes] };
}
