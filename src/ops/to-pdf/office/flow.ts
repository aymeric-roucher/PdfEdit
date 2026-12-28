import { checkPaper, FAMILIES, familyOf, layOut, marginsOf, type Paper, type Scene } from "../../../engine/html";

/** What is written at the top or bottom of the pages, by kind of page. What is `loose` is placed on the sheet. */
export type Running = Partial<Record<"first" | "even" | "default", { html: string; loose: string }>>;
/** A part of a document whose pages are alike. */
export interface Section {
  body: string;
  paper: Paper;
  header: Running;
  footer: Running;
  headerAt: number; // from the edge of the sheet, in points
  footerAt: number;
  titlePage: boolean; // the first page has its own header
  firstPage?: number; // the number of its first page, when it does not follow
  numbers?: string; // how pages are numbered
  heading?: string; // its name in the outline
}
/** A document of flowing text, as Word, OpenDocument and RTF have. Footnotes are `data-note` boxes after the body, called by `data-call`. */
export interface Flow { sections: Section[]; evenAndOdd: boolean; title: string; notes: string[] }

export const escape = (text: string): string => text.replace(/[&<>"]/g, (sign) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[sign]!);

const STYLE = `
  body { font: 10pt "Times New Roman"; color: #000; overflow-wrap: break-word; }
  .p { white-space: pre-wrap; } h1, h2, h3, h4, h5, h6 { margin: 0; font-size: inherit; font-weight: inherit; white-space: pre-wrap; }
  table { border-collapse: collapse; border-spacing: 0; } td { padding: 0; vertical-align: top; text-align: start; font-weight: normal; }
  a { color: inherit; text-decoration: none; } img, svg { max-width: none; } sup, sub { line-height: 0; }
  .pdf-tab { display: inline-block; white-space: pre; height: 1em; line-height: 1em; vertical-align: baseline; }`;

/** Texts that follow each other with the same look become one: letters that change with those beside them need it. */
const joined = (html: string): string => html.replace(/<span style="([^"]*)">[^<]*<\/span>(?:<span style="\1">[^<]*<\/span>)+/g, (runs, style: string) => (/display|position|float/.test(style) ? runs : `<span style="${style}">${runs.replace(/<[^>]*>/g, "")}</span>`));

export const pageOf = (body: string, title = ""): string => `<!doctype html><html><head><meta charset="utf-8"><title>${escape(title)}</title><style>${STYLE}</style></head><body>${joined(body)}</body></html>`;

/** The short line above the first footnote of a page. */
export const RULE = `<div style="width:30%;border-top:0.5pt solid #000;margin-bottom:2pt"></div>`;
/** The fields that change with the page are written as these marks, then filled. */
export const PAGE = "\ue000";
export const PAGES = "\ue001";

/** The parts of a header at the left, in the middle and at the right, each on the whole width. */
export const runningOf = (parts: [side: string, html: string][]): string => (parts.length ? `<div style="display:grid;align-items:end">${parts.map(([side, html]) => `<div style="grid-area:1/1;text-align:${side}">${html}</div>`).join("")}</div>` : "");

/** The signs of Wingdings that lists use. */
const SIGNS: Record<string, string> = { "\uf0b7": "•", "\uf0a7": "▪", "\uf0d8": "➢", "\uf0fc": "✓", "\uf0fb": "✗", "\uf076": "❖", "\uf0a8": "◻", "\uf06f": "☐", "\uf0fe": "☑", "\uf0e0": "→", "\uf0e8": "➔", "\uf02d": "−", "\uf06e": "■", "\uf06c": "●", "\uf071": "❑", "\uf04a": "☺" };
/** The signs of the Symbol font, from the space and from 160. */
const SYMBOLS = [" !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼", "€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…⏐⎯↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪•〉∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭"];
/** Fonts of signs hold them where others hold letters, or in a place of their own from f000. */
export function signs(text: string, font = ""): string {
  const own = /^(symbol|wingdings|webdings)/i.test(font) ? text.replace(/[\x21-\xff]/g, (sign) => String.fromCharCode(0xf000 + sign.charCodeAt(0))) : text;
  return own.replace(/[\uf000-\uf0ff]/g, (sign) => {
    const at = sign.charCodeAt(0) & 255;
    return (/^symbol/i.test(font) ? SYMBOLS[at < 128 ? 0 : 1]![at - (at < 128 ? 32 : 160)] : SIGNS[sign]) ?? "•";
  });
}

export const letters = (number: number): string => (number > 780 ? String(number) : number > 0 ? String.fromCharCode(97 + ((number - 1) % 26)).repeat(Math.ceil(number / 26)) : "");
export const roman = (number: number): string => {
  if (number > 32767) return String(number); // as Word does
  let rest = number;
  return ([["m", 1000], ["cm", 900], ["d", 500], ["cd", 400], ["c", 100], ["xc", 90], ["l", 50], ["xl", 40], ["x", 10], ["ix", 9], ["v", 5], ["iv", 4], ["i", 1]] as const)
    .map(([letter, value]) => { const times = Math.floor(rest / value); rest -= times * value; return letter.repeat(times); }).join("");
};
/** A number written as Word names its formats. */
export function numbered(number: number, format = "decimal"): string {
  if (format === "none") return "";
  if (format === "lowerLetter") return letters(number);
  if (format === "upperLetter") return letters(number).toUpperCase();
  if (format === "lowerRoman") return roman(number);
  if (format === "upperRoman") return roman(number).toUpperCase();
  if (format === "decimalZero") return String(number).padStart(2, "0");
  if (format === "ordinal") return `${number}.`;
  return String(number);
}

/** The height of lines that are `times` as high as the font asks. */
export const lineHeight = (times: number, font: string): string => (Math.abs(times - 1) < 0.01 ? "normal" : (times * FAMILIES[familyOf(font)].line).toFixed(3));

/** The text in columns, on `inner` points in all. No column is thinner than 10 points, whatever their number says. */
export function inColumns(html: string, asked: number, gap: number, inner: number): string {
  const count = Math.min(asked, Math.floor((inner + gap) / (gap + 10)));
  if (!(count > 1)) return html;
  const wide = (inner - gap * (count - 1)) / count;
  return `<div data-columns="${count}" data-step="${wide + gap}" style="width:${wide}pt">${html}</div>`;
}

/** Lay out the body, then the headers and footers, that need to know how many pages there are. */
export async function flowScenes({ sections, evenAndOdd, title }: Flow): Promise<Scene[]> {
  type Sides = { html: string; loose: string }[]; // top and bottom
  const none = { html: "", loose: "" };
  const running = (section: Section, index: number, number: number): Sides => {
    const kind = section.titlePage && index === 0 ? "first" : evenAndOdd && number % 2 === 0 ? "even" : "default";
    return [section.header[kind] ?? none, section.footer[kind] ?? none];
  };
  const sheets = (section: Section, contents: Sides[]): Promise<Scene> => {
    const { width, height } = section.paper;
    const [, right, , left] = marginsOf(section.paper);
    const place = `position:absolute;left:${left}pt;width:${width - left - right}pt`;
    return layOut(pageOf(contents.map(([top, bottom], index) => `<div style="position:relative;height:${height}pt;overflow:hidden;${index ? "break-before:page" : ""}">
      ${top!.loose}${bottom!.loose}<div data-mark="top${index}" style="${place};top:${section.headerAt}pt">${top!.html}</div><div data-mark="bottom${index}" style="${place};bottom:${section.footerAt}pt">${bottom!.html}</div></div>`).join("")), { width, height, margin: 0, exact: true });
  };
  const scenes: Scene[] = [];
  for (const section of sections) {
    checkPaper(section.paper);
    // A header higher than the margin pushes the text down, and a footer pushes it up. Both leave some room for the text.
    const kinds = [...new Set([section.titlePage ? "first" : "default", "default", ...(evenAndOdd ? ["even"] : [])])] as (keyof Running)[];
    const contents = kinds.map((kind): Sides => [section.header[kind] ?? none, section.footer[kind] ?? none]);
    const used = contents.flat().some(({ html, loose }) => html || loose);
    if (used) {
      const { marks } = await sheets(section, contents);
      const [top, right, bottom, left] = marginsOf(section.paper);
      const most = (section.paper.height - Math.max(top, bottom)) / 2;
      const height = (name: string): number => Math.max(...kinds.map((_, index) => marks[`${name}${index}`]!.height * 0.75));
      section.paper = { ...section.paper, margins: [Math.max(top, Math.min(most, section.headerAt + height("top"))), right, Math.max(bottom, Math.min(most, section.footerAt + height("bottom"))), left] };
    }
    const scene = await layOut(pageOf(section.body, title), section.paper);
    if (section.heading) scene.headings = [{ title: section.heading, level: 1, y: 0 }];
    scenes.push(scene);
  }
  const total = scenes.reduce((sum, { pages }) => sum + pages.length, 0);
  let number = 0;
  for (const [at, section] of sections.entries()) {
    const scene = scenes[at]!;
    if (section.firstPage !== undefined) number = section.firstPage - 1;
    const contents = scene.pages.map((_, index): Sides => {
      number++;
      const fill = (text: string): string => text.replaceAll(PAGE, numbered(number, section.numbers)).replaceAll(PAGES, String(total));
      return running(section, index, number).map(({ html, loose }) => ({ html: fill(html), loose: fill(loose) }));
    });
    if (contents.flat().some(({ html, loose }) => html || loose)) scene.under = await sheets(section, contents);
  }
  return scenes;
}
