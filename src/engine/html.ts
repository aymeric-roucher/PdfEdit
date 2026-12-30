import { fontsFor } from "./fonts";
import { paginate, type Layout, type Part, type Room } from "./paginate";
import { setTabs } from "./tabs";
import { UserError } from "../types";

/** What to draw for a web page, in its own pixels, from the top of its first page to the bottom of its last one. */
export interface Scene {
  paper: Paper; // in points
  scale: number; // points in a pixel
  pages: Part[][];
  marks: Record<string, Box>; // where the elements with a `data-mark` are
  under?: Scene; // drawn first, on the whole sheet: the headers and footers
  items: Item[];
  links: { x: number; y: number; width: number; height: number; to: string | number }[]; // an address, or a height in the document
  headings: { title: string; level: number; y: number }[];
  scripts: string[]; // the font files for letters that the usual fonts do not have
  title: string;
  replaced: string[]; // the fonts of the page that are shown with others
}
export type Color = [red: number, green: number, blue: number, opacity: number];
export interface TextStyle { family: Family; bold: boolean; italic: boolean; size: number; color: Color }
export type Item = { x: number; y: number; width: number; height: number; clip?: Round; turn?: Matrix } & (
  | { kind: "box"; fill: Color; radius?: Radius; border?: number; isBetween?: boolean } // with a border, only its line is drawn. A line between two cells is whole on both pages when they part there
  | { kind: "text"; text: string; baseline: number; style: TextStyle }
  | { kind: "image"; bytes: Uint8Array; svg: boolean }
);
type Matrix = [number, number, number, number, number, number];
export interface Box { x: number; y: number; width: number; height: number }
export type Radius = [across: number, down: number];
export interface Round extends Box { radius?: Radius }
/** `turn` lets a wide page lie on its side. An `exact` one keeps its size when something sticks out. `margins` are those of each side, when they differ: top, right, bottom, left. */
export interface Paper { width: number; height: number; margin: number; margins?: [number, number, number, number]; turn?: boolean; exact?: boolean }
export const marginsOf = ({ margin, margins }: Paper): [number, number, number, number] => margins ?? [margin, margin, margin, margin];

export const PAPERS: Record<string, [number, number]> = { a4: [595.28, 841.89], letter: [612, 792], legal: [612, 1008], a3: [841.89, 1190.55], a5: [419.53, 595.28] };

/** The fonts that every page can use, with the height of a line. The first names are those of documents, whose letters have the same width. */
export const FAMILIES = {
  carlito: { names: /calibri|carlito/, file: "Carlito", line: 1.2207 },
  caladea: { names: /cambria|caladea/, file: "Caladea", line: 1.172 },
  mono: { names: /mono|courier|consol|menlo|monaco|code/, file: "LiberationMono", line: 1.1328 },
  serif: { names: /(?<!sans-|sans )serif|times|georgia|garamond|palatino|roman|baskerville|bookman|century schoolbook|minion|book antiqua|didot|bodoni|\bcharter\b/, file: "LiberationSerif", line: 1.149 },
  sans: { names: /./, file: "LiberationSans", line: 1.149 },
};
export type Family = keyof typeof FAMILIES;
export const faceFile = (family: Family, bold: boolean, italic: boolean): string => `${FAMILIES[family].file}-${bold ? "Bold" : ""}${italic ? "Italic" : ""}${bold || italic ? "" : "Regular"}.ttf`;

export function familyOf(css: string): Family {
  const names = css.toLowerCase().split(",").map((name) => name.trim());
  for (const name of names) for (const family of ["carlito", "caladea", "mono", "serif"] as const) if (FAMILIES[family].names.test(name)) return family;
  return "sans";
}

/** The fonts whose letters have the same width as those used here, and the names that let the browser choose. */
const ALIKE = /^(calibri|carlito|cambria|caladea|arial|helvetica|liberation .*|times([- ](roman|bold|italic|bolditalic|new roman))?|timesnewroman(ps)?(mt)?|courier( new)?|couriernew(ps)?(mt)?|arialmt|symbol|wingdings.*|webdings|(ui-)?(serif|sans-serif|monospace)|system-ui|-apple-system|noto .*|pdf-.*|)$/i;

const RESET = `
  html { background: none; text-spacing-trim: space-all; text-autospace: no-autospace; } /* the widths that the fonts give, as they are drawn */
  *, ::before, ::after { animation: none !important; transition: none !important; }
  body { margin: 0; overflow: visible !important; height: auto !important; min-height: 0 !important; -webkit-print-color-adjust: exact; }
  img, svg { max-width: 100%; }
  .pdf-plain::before, .pdf-plain::after { content: none !important; }`;

const PAIRS: Record<string, string> = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "«": "»", "»": "«", "<": ">", ">": "<" };
/** Signs as they are drawn among words that go from right to left. */
export const mirrored = (text: string): string => [...text].reverse().map((sign) => PAIRS[sign] ?? sign).join("");

/** Nothing of the page runs, and nothing is asked from the network: only what the file holds, and the fonts of the site. */
const policy = () => `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline' data: blob:; font-src ${location.origin} data: blob:">`;

const MOST_PAGES = 5000;
const LETTERS = 1638; // points, as in Word
/** Refuse the papers that a PDF cannot hold. They come from damaged files, and would keep the browser busy for ever. */
export function checkPaper(paper: Paper): void {
  const { width, height } = paper;
  const [top, right, bottom, left] = marginsOf(paper);
  const cm = (points: number): string => (points / 28.35).toLocaleString("en", { maximumFractionDigits: 1 });
  if (!(Math.min(width, height) >= 10 && Math.max(width, height) <= 14400)) throw new UserError(`This file asks for pages of ${cm(width)} by ${cm(height)} cm, and the pages of a PDF measure from 0.4 to 508 cm. Change the size of its paper, then convert it again.`);
  if (width - left - right < 10 || height - top - bottom < 10) throw new UserError("The margins of this file leave no room for its text. Make them smaller, then convert it again.");
}

/** Lay out a web page on sheets of paper. */
export const layOut = (html: string, paper: Paper): Promise<Scene> => layOutBetween(html, paper, () => [0, 0]);

/** The same, where headers and footers take some points above and below the text inside the margins, that differ from page to page. */
export async function layOutBetween(html: string, paper: Paper, taken: (page: number) => [above: number, below: number]): Promise<Scene> {
  checkPaper(paper);
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  const across = (sheet: Paper): number => ((sheet.width - marginsOf(sheet)[1] - marginsOf(sheet)[3]) * 96) / 72;
  let width = across(paper);
  frame.style.cssText = `position:fixed;left:-20000px;top:0;width:${width}px;height:1000px;border:0;visibility:visible`;
  frame.srcdoc = policy() + html.replace(/\bloading\s*=\s*["']?lazy["']?/gi, ""); // nothing scrolls here, so lazy pictures would never come
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  document.body.append(frame);
  await loaded;
  const page = frame.contentDocument!;
  const replaced = await prepare(page);
  if (paper.turn && page.documentElement.scrollWidth > 1.1 * width) {
    paper = { ...paper, width: paper.height, height: paper.width };
    width = across(paper);
    frame.style.width = `${width}px`;
  }
  // A page made for a wide screen is laid out at its own width, then made smaller.
  const wide = paper.exact ? width : Math.min(Math.max(width, page.documentElement.scrollWidth - 1), 2.5 * width);
  frame.style.width = `${wide}px`;
  const [top, right, bottom, left] = marginsOf(paper);
  const scale = (paper.width - left - right) / wide;
  const sheet = (paper.height - top - bottom) / scale;
  const count = Math.round(page.documentElement.scrollHeight / sheet);
  if (count > MOST_PAGES) {
    frame.remove();
    throw new UserError(`This file would make about ${count.toLocaleString("en")} pages, and ${MOST_PAGES.toLocaleString("en")} is the most that can be made at once. If it is that long, cut it in several files. If it is not, a size or a space inside it is far too large.`);
  }
  const roomOf = (index: number): Room => {
    const [above, below] = taken(index);
    return { above: above / scale, height: sheet - (above + below) / scale };
  };
  let scene = await read(page, roomOf);
  for (let pass = 1; fitColumns(page, scene.pages, pass > FREE_PASSES); pass++) {
    setTabs(page);
    scene = await read(page, roomOf);
  }
  frame.remove();
  return { ...scene, paper, scale, replaced };
}

/** The columns of a text, in pixels. They are written as `left,width;left,width`, in points. */
const columnsOf = (holder: HTMLElement): { left: number; width: number }[] => holder.dataset.columns!.split(";").map((column) => {
  const [left, width] = column.split(",").map((value) => (Number(value) * 96) / 72) as [number, number];
  return { left, width };
});

const FREE_PASSES = 30;

/**
 * Where columns have different widths, give each block the width of its column, or of the thinnest one when it is cut between several.
 * This moves what follows, so it is done again until nothing changes. To be sure to end, the last passes leave the thinnest width to all that is not settled.
 */
function fitColumns(page: Document, pages: Part[][], last: boolean): boolean {
  let changed = false;
  for (const holder of page.querySelectorAll<HTMLElement>("[data-columns]")) {
    const columns = columnsOf(holder);
    const thinnest = Math.min(...columns.map(({ width }) => width));
    if (columns.every(({ width }) => width === thinnest)) continue;
    let settled = true;
    const blocks = ([...holder.children] as HTMLElement[]).map((block) => ({ block, box: block.getBoundingClientRect() }));
    for (const { block, box: { top, bottom, width: now } } of blocks) {
      const parts = pages.flat().filter(({ from, to, items }) => !items && from < bottom - 1 && to > top + 1);
      const own = columns.filter(({ left }) => parts.some((part) => part.left === left)).map(({ width }) => width);
      const width = settled || !last ? Math.min(...own) : thinnest;
      if (width === Infinity || Math.abs(width - now) < 0.1 || (last && width > now)) continue;
      block.style.width = `${width}px`;
      changed = true;
      settled = false;
    }
  }
  return changed;
}

const BLOCK = /^(block|list-item|flex|grid|table|flow-root)$/;

/** Give the page the fonts that the PDF can hold, and tell which ones they replace. */
async function prepare(page: Document): Promise<string[]> {
  const view = page.defaultView!;
  const scripts = fontsFor(page.body.textContent + "•◦▪");
  const face = (name: string, file: string, bold = false, italic = false) =>
    `@font-face { font-family: "${name}"; src: url("${location.origin}/fonts/${file}"); font-weight: ${bold ? "600 900" : "100 500"}; font-style: ${italic ? "italic" : "normal"}; }`;
  const style = page.createElement("style");
  style.textContent = RESET + [
    ...(Object.keys(FAMILIES) as Family[]).flatMap((family) => [false, true].flatMap((bold) => [false, true].map((italic) => face(`pdf-${family}`, faceFile(family, bold, italic), bold, italic)))),
    ...scripts.map(({ file }) => `@font-face { font-family: "pdf-${file}"; src: url("${location.origin}/fonts/${file}"); }`),
  ].join("\n");
  page.head.prepend(style);
  const others = scripts.map(({ file }) => `, "pdf-${file}"`).join("");

  const elements = [...page.body.querySelectorAll<HTMLElement>("*"), page.body];
  const changes: (() => void)[] = [];
  const replaced = new Set<string>();
  for (const element of elements) {
    if (!("style" in element) || element.closest("svg") !== null) continue;
    const css = view.getComputedStyle(element);
    const family = familyOf(css.fontFamily);
    const asked = css.fontFamily.split(",")[0]!.replace(/["']/g, "").trim();
    if (!ALIKE.test(asked) && [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim())) replaced.add(asked);
    changes.push(() => element.style.setProperty("font-family", `"pdf-${family}"${others}`, "important"));
    if (Number.parseFloat(css.fontSize) * 0.75 > LETTERS) changes.push(() => element.style.setProperty("font-size", `${LETTERS}pt`, "important"));
    if (css.position === "fixed" || css.position === "sticky") changes.push(() => element.style.setProperty("position", css.position === "fixed" ? "absolute" : "static", "important"));
    for (const place of ["::before", "::after"] as const) {
      const pseudo = view.getComputedStyle(element, place);
      // Counters and pictures are left out. What follows a slash is only for screen readers.
      const text = [...pseudo.content.split('" / "')[0]!.matchAll(/"((?:[^"\\]|\\.)*)("|$)/gs)].map(([, part]) => part!.replace(/\\(.)/gs, "$1")).join("");
      if (!text || pseudo.display === "none") continue;
      const span = page.createElement("span");
      span.textContent = text;
      span.style.cssText = `color:${pseudo.color};font-size:${pseudo.fontSize};font-weight:${pseudo.fontWeight};font-style:${pseudo.fontStyle};display:${pseudo.display};position:${pseudo.position};margin:${pseudo.margin};font-family:"pdf-${familyOf(pseudo.fontFamily)}"${others}`;
      changes.push(() => { element.classList.add("pdf-plain"); if (place === "::before") element.prepend(span); else element.append(span); });
    }
    if (css.display === "list-item" && css.listStyleType !== "none") {
      const marker = markerOf(element, css.listStyleType);
      changes.push(() => addMarker(element, marker, view));
    }
    if (element instanceof view.HTMLInputElement || element instanceof view.HTMLTextAreaElement || element instanceof view.HTMLSelectElement) changes.push(() => showValue(element, page));
    if (element instanceof view.HTMLDetailsElement) changes.push(() => { element.open = true; });
  }
  for (const change of changes) change();
  await page.fonts.ready;
  // Fonts load when a text needs them, so this waits until the layout asks for no more.
  while ([...page.fonts].some(({ status }) => status === "loading")) await page.fonts.ready;
  setTabs(page);
  return [...replaced];
}

function markerOf(item: HTMLElement, type: string): string {
  if (type === "disc") return "•";
  if (type === "circle") return "◦";
  if (type === "square") return "▪";
  if (type.startsWith("disclosure")) return type.endsWith("open") ? "▾" : "▸";
  const list = item.parentElement as HTMLOListElement;
  const siblings = [...list.children].filter(({ tagName }) => tagName === "LI") as HTMLLIElement[];
  let number = list.start || 1;
  for (const sibling of siblings) {
    if (sibling.hasAttribute("value")) number = sibling.value;
    if (sibling === item) break;
    number++;
  }
  if (/alpha|latin/.test(type) && number > 0) return `${String.fromCharCode((type.startsWith("upper") ? 64 : 96) + ((number - 1) % 26) + 1)}.`;
  if (type.endsWith("roman") && number > 0 && number < 4000) {
    let rest = number;
    const roman = ([["m", 1000], ["cm", 900], ["d", 500], ["cd", 400], ["c", 100], ["xc", 90], ["l", 50], ["xl", 40], ["x", 10], ["ix", 9], ["v", 5], ["iv", 4], ["i", 1]] as const)
      .map(([letters, value]) => { const times = Math.floor(rest / value); rest -= times * value; return letters.repeat(times); }).join("");
    return `${type.startsWith("upper") ? roman.toUpperCase() : roman}.`;
  }
  return `${number}.`;
}

function addMarker(item: HTMLElement, text: string, view: Window): void {
  // When the item starts with a paragraph, its marker goes on the first line of this paragraph.
  const firstOf = (element: Element): ChildNode | undefined => [...element.childNodes].find((node) => node.nodeType === 1 || node.textContent!.trim());
  let host: Element = item;
  for (let first = firstOf(host); first?.nodeType === 1 && /^(P|DIV|H[1-6])$/.test((first as Element).tagName) && BLOCK.test(view.getComputedStyle(first as Element).display); first = firstOf(host)) host = first as Element;
  const holder = item.ownerDocument.createElement("span");
  const right = view.getComputedStyle(item).direction === "rtl";
  holder.style.cssText = "display:inline-block;width:0;position:relative";
  holder.innerHTML = `<span style="position:absolute;bottom:0;${right ? "left" : "right"}:.45em;white-space:pre"></span>\u200b`;
  holder.firstElementChild!.textContent = text;
  item.style.listStyle = "none";
  host.prepend(holder);
}

/** A field of a form is shown with what it holds. */
function showValue(field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, page: Document): void {
  const css = page.defaultView!.getComputedStyle(field);
  const span = page.createElement("span");
  const type = field.type;
  const checked = "checked" in field && field.checked;
  span.textContent = type === "checkbox" || type === "radio" ? (type === "radio" ? (checked ? "◉" : "○") : checked ? "☑" : "☐") : field.type === "hidden" || type === "file" ? "" : "selectedOptions" in field ? (field.selectedOptions[0]?.textContent ?? "") : field.value;
  if (css.display === "none" || type === "hidden") span.style.display = "none";
  else span.style.cssText = `display:inline-block;vertical-align:middle;box-sizing:border-box;width:${css.width};min-height:${css.height};padding:${css.padding};border:${css.border};background:${css.backgroundColor};color:${css.color};font-size:${css.fontSize};white-space:pre-wrap;font-family:${field.style.fontFamily}`;
  field.replaceWith(span);
}

const matrixOf = ({ a, b, c, d, e, f }: DOMMatrix): Matrix => [a, b, c, d, e, f];

type Unscaled = Omit<Scene, "paper" | "scale" | "under" | "replaced">;

/** Read where the browser has put everything. */
async function read(page: Document, roomOf: (page: number) => Room): Promise<Unscaled> {
  const view = page.defaultView!;
  const items: Item[] = [];
  let between = new Map<string, Item>(); // the lines between the cells of a table, that come over all their backgrounds
  const links: Scene["links"] = [];
  const headings: Scene["headings"] = [];
  const layout: Layout = { end: 1, whole: [], lines: [], forced: [], heads: [], notes: [], columns: [] };
  const { whole, forced, heads, notes, columns } = layout;
  const marks: Scene["marks"] = {};
  const calls = new Map<string, number>(); // the footnotes, and where the text calls them
  const loose: { items: Item[]; down: number; top: number; anchor: number; behind: boolean; order: number }[] = []; // placed from the top of a page
  let lines = layout.lines;
  const pictures: Promise<void>[] = [];
  const range = page.createRange();
  const metrics = new Map<string, number>();
  const pen = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
  const colors = new Map<string, Color>();
  const ruler = page.createElement("canvas").getContext("2d")!;

  const color = (css: string): Color => {
    let found = colors.get(css);
    if (!found) {
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = css;
      pen.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = pen.getImageData(0, 0, 1, 1).data;
      found = [red! / 255, green! / 255, blue! / 255, alpha! / 255];
      colors.set(css, found);
    }
    return found;
  };
  const fade = ([red, green, blue, alpha]: Color, opacity: number): Color => [red, green, blue, alpha * opacity];
  const boxOf = ({ left, top, width, height }: DOMRect): Box => ({ x: left + view.scrollX, y: top + view.scrollY, width, height });
  const meet = (one: Box, two: Box): Box => {
    const x = Math.max(one.x, two.x);
    const y = Math.max(one.y, two.y);
    return { x, y, width: Math.max(0, Math.min(one.x + one.width, two.x + two.width) - x), height: Math.max(0, Math.min(one.y + one.height, two.y + two.height) - y) };
  };

  interface State { clip?: Round; opacity: number; lines: { line: string; style: string; color: Color }[] }


  function drawLines(box: Box, baseline: number, size: number, state: State): void {
    const height = Math.max(0.7, size / 16);
    for (const { line, style, color: fill } of state.lines) {
      const y = line === "underline" ? baseline + size * 0.1 : line === "overline" ? box.y : baseline - size * 0.28;
      const long = style === "dotted" ? height : style === "dashed" ? 4 * height : box.width;
      // Dots stand at the same places from a word to the next.
      const step = long === box.width ? Infinity : style === "dotted" ? 2 * height : 6 * height;
      for (let x = step === Infinity ? box.x : Math.ceil(box.x / step) * step; x < box.x + box.width; x += step) items.push({ kind: "box", x, y, width: Math.min(long, box.x + box.width - x), height, fill });
    }
  }

  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  function readText(node: Text, state: State): void {
    const css = view.getComputedStyle(node.parentElement!);
    if (css.visibility !== "visible" || css.fontSize === "0px") return;
    const style: TextStyle = {
      family: /pdf-(\w+)/.exec(css.fontFamily)![1] as Family,
      bold: Number(css.fontWeight) >= 600, italic: css.fontStyle !== "normal", size: Number.parseFloat(css.fontSize), color: fade(color(css.backgroundClip === "text" ? /(?:rgba?|color)\([^)]*\)/.exec(css.backgroundImage)?.[0] ?? css.color : css.color), state.opacity),
    };
    const key = `${css.fontStyle} ${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
    let ascent = metrics.get(key);
    if (ascent === undefined) {
      ruler.font = key;
      ascent = ruler.measureText("x").fontBoundingBoxAscent;
      metrics.set(key, ascent);
    }
    const change = { uppercase: (text: string) => text.toLocaleUpperCase(), lowercase: (text: string) => text.toLocaleLowerCase(), capitalize: (text: string) => text.replace(/^\P{L}*\p{L}/u, (start) => start.toLocaleUpperCase()) }[css.textTransform] ?? ((text: string) => text);
    const isRight = css.direction === "rtl";
    // Lines that go down are read as if they went to the right, then turned.
    const isDown = css.writingMode.startsWith("vertical");
    const flat = (rect: DOMRect): DOMRect => (isDown ? new DOMRect(rect.top, -rect.right, rect.height, rect.width) : rect);
    const put = (text: string, rect: DOMRect): void => {
      if (isRight && !/[\p{L}\p{N}]/u.test(text)) text = mirrored(text);
      if (isDown) return putDown(text, rect);
      const box = boxOf(rect);
      if (box.width === 0 || (state.clip && (meet(box, state.clip).width === 0 || meet(box, state.clip).height < box.height / 3))) return;
      const sides = state.clip && { x: state.clip.x, y: box.y - box.height, width: state.clip.width, height: 3 * box.height }; // a line of text is only cut at its sides
      const seen = sides ? meet(box, sides) : box;
      const baseline = box.y + ascent;
      const space = !text.trim();
      if (!space && style.color[3] > 0) lines.push([box.y + 0.12 * box.height, box.y + 0.88 * box.height]);
      items.push({ kind: "text", ...box, text: space ? " " : change(text), baseline, style, ...(!space && seen.width < box.width - 0.5 && { clip: sides }) });
      drawLines(seen, baseline, style.size, state);
    };
    const putDown = (text: string, line: DOMRect): void => {
      const box = boxOf(new DOMRect(-line.bottom, line.left, line.height, line.width));
      if (!text.trim() || !box.height) return;
      lines.push([box.y, box.y + box.height]);
      // Chinese and Japanese signs stand upright, one under the other.
      const isUpright = css.textOrientation === "upright" || (css.textOrientation === "mixed" && /[\u2e80-\u9fff\uac00-\ud7ff\uf900-\ufaff\uff00-\uffef]/.test(text));
      const signs = isUpright ? [...graphemes.segment(change(text))].map(({ segment }) => segment) : [change(text)];
      const step = box.height / signs.length;
      for (const [index, sign] of signs.entries()) {
        const y = box.y + index * step;
        if (isUpright) items.push({ kind: "text", x: box.x + (box.width - style.size) / 2, y, width: style.size, height: step, text: sign, baseline: y + 0.88 * style.size, style });
        else items.push({ kind: "text", x: box.x, y, width: box.height, height: box.width, text: sign, baseline: y + ascent, style, turn: [0, 1, -1, 0, box.x + box.width + y, y - box.x] });
      }
    };
    for (const match of node.data.matchAll(/\s+|[^\s]+/g)) {
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const rects = [...range.getClientRects()].map(flat).filter(({ width }) => width > 0);
      if (rects.length === 1) put(match[0], rects[0]!);
      else if (rects.length > 1 && match[0].trim()) {
        // The word goes over several lines, or its signs and figures go another way than its letters: it is cut where the browser cut it.
        let start = match.index;
        let line: DOMRect | undefined;
        let toLeft: boolean | undefined; // the way that its letters go
        const end = match.index + match[0].length;
        for (const { index, segment } of graphemes.segment(match[0])) { // a letter stays with its vowels and tones
          const at = match.index + index;
          const next = at + segment.length;
          range.setStart(node, at);
          range.setEnd(node, next);
          const rect = flat(range.getBoundingClientRect());
          if (rect.width > 0 && line) {
            const near = 0.2 * style.size;
            const side = Math.abs(rect.left - line.right) < near ? false : Math.abs(rect.right - line.left) < near ? true : undefined;
            if (Math.abs(rect.top - line.top) > rect.height / 2 || side === undefined || (toLeft !== undefined && side !== toLeft)) {
              put(node.data.slice(start, at), line);
              [start, line, toLeft] = [at, undefined, undefined];
            } else toLeft = side;
          }
          if (rect.width > 0) {
            const left = Math.min(rect.left, line?.left ?? Infinity);
            line = new DOMRect(left, rect.top, Math.max(rect.right, line?.right ?? -Infinity) - left, rect.height);
          }
        }
        if (line) put(node.data.slice(start, end), line);
      }
    }
  }

  /** How round the corners of a box are, once its sides have room for them. */
  function radiusOf(css: CSSStyleDeclaration, { width, height }: Box): Radius | undefined {
    const [across, down = across] = css.borderTopLeftRadius.split(" ");
    const [x, y] = [[across!, width], [down!, height]].map(([value, side]) => Number.parseFloat(value as string) * ((value as string).endsWith("%") ? (side as number) / 100 : 1)) as Radius;
    if (!(x > 0 && y > 0)) return undefined;
    const fit = Math.min(1, width / (2 * x), height / (2 * y));
    return [x * fit, y * fit];
  }
  /** What of a box can be seen through another one, with the round corners of the one that is inside. */
  function through(box: Round, clip: Round | undefined): Round {
    if (!clip) return box;
    const met = meet(box, clip);
    const isAll = (one: Box): boolean => (["x", "y", "width", "height"] as const).every((side) => Math.abs(one[side] - met[side]) < 0.01);
    const radius = isAll(box) ? box.radius : isAll(clip) ? clip.radius : undefined;
    return { ...met, ...(radius && { radius }) };
  }

  /** The parts of a line that is double, or made of dashes or dots. */
  function piecesOf(line: Box, style: string, isAcross: boolean): Box[] {
    const [thick, start, long] = isAcross ? [line.height, line.x, line.width] : [line.width, line.y, line.height];
    if (style === "double") return [0, 2].map((at) => (isAcross ? { ...line, y: line.y + (at * thick) / 3, height: thick / 3 } : { ...line, x: line.x + (at * thick) / 3, width: thick / 3 }));
    if (style !== "dashed" && style !== "dotted") return [line];
    const [dash, step] = style === "dotted" ? [thick, 2 * thick] : [3 * thick, 5 * thick];
    const pieces: Box[] = [];
    // They stand at the same places from a cell to the next.
    for (let at = Math.floor(start / step) * step; at < start + long; at += step) {
      const [from, to] = [Math.max(start, at), Math.min(start + long, at + dash)];
      if (to > from) pieces.push(isAcross ? { ...line, x: from, width: to - from } : { ...line, y: from, height: to - from });
    }
    return pieces;
  }

  function readBox(element: Element, css: CSSStyleDeclaration, state: State): void {
    const rects = css.display === "inline" ? [...element.getClientRects()] : [element.getBoundingClientRect()];
    const gradient = /^(linear|radial)-gradient\(/.test(css.backgroundImage) ? css.backgroundImage : undefined;
    const fill = fade(color(css.backgroundColor), state.opacity);
    for (const [index, rect] of rects.entries()) {
      const box = boxOf(rect);
      if (!box.width || !box.height) continue;
      const radius = radiusOf(css, box);
      const add = (part: Box, ink: Color, look: { radius?: Radius; border?: number } = {}) => ink[3] > 0 && part.width > 0 && part.height > 0 && items.push({ kind: "box", ...part, fill: ink, ...look, ...(state.clip && { clip: state.clip }) });
      if (css.maskImage !== "none" || css.backgroundClip === "text") continue; // an icon or letters cut in a color, that would show as a full square
      add(box, fill, { radius });
      if (gradient) addPicture(gradientSvg(gradient, box, radius), box, state);
      const picture = /^url\("((?:data|blob):[^"]+)"\)/.exec(css.backgroundImage)?.[1];
      if (picture) addBackground(picture, box, css, state);
      const side = (name: "Top" | "Right" | "Bottom" | "Left"): number => (/none|hidden/.test(css[`border${name}Style`]) ? 0 : Number.parseFloat(css[`border${name}Width`]));
      const ink = (name: "Top" | "Right" | "Bottom" | "Left") => fade(color(css[`border${name}Color`]), state.opacity);
      const [top, right, bottom, left] = [side("Top"), side("Right"), side("Bottom"), side("Left")];
      if (radius && top && top === right && top === bottom && top === left) {
        add(box, ink("Top"), { radius, border: top });
        continue;
      }
      if (css.borderCollapse === "collapse" && /^(TD|TH|TR|THEAD|TBODY|TFOOT)$/.test(element.tagName)) {
        // Two cells share their line, in the middle of which they meet.
        const wide = { x: box.x - left / 2, width: box.width + (left + right) / 2 };
        const high = { y: box.y - top / 2, height: box.height + (top + bottom) / 2 };
        for (const [name, part] of [["Top", { ...wide, y: box.y - top / 2, height: top }], ["Bottom", { ...wide, y: box.y + box.height - bottom / 2, height: bottom }], ["Left", { ...high, x: box.x - left / 2, width: left }], ["Right", { ...high, x: box.x + box.width - right / 2, width: right }]] as const) {
          const fill = ink(name);
          if (fill[3] && part.width && part.height) for (const piece of piecesOf(part, css[`border${name}Style`], name === "Top" || name === "Bottom")) between.set(Object.values(piece).map((one) => one.toFixed(1)).join(" "), { kind: "box", ...piece, fill, isBetween: true, ...(state.clip && { clip: state.clip }) });
        }
        continue;
      }
      const line = (part: Box, name: "Top" | "Right" | "Bottom" | "Left"): void => { if (part.width > 0 && part.height > 0) for (const piece of piecesOf(part, css[`border${name}Style`], name === "Top" || name === "Bottom")) add(piece, ink(name)); };
      line({ ...box, height: top }, "Top");
      line({ ...box, y: box.y + box.height - bottom, height: bottom }, "Bottom");
      if (index === 0) line({ ...box, width: left }, "Left");
      if (index === rects.length - 1) line({ ...box, x: box.x + box.width - right, width: right }, "Right");
    }
  }

  /** A drawing of a gradient, with its colors in order. */
  function gradientSvg(css: string, { width, height }: Box, [rx, ry]: Radius = [0, 0]): string {
    const parts = css.slice(css.indexOf("(") + 1, css.lastIndexOf(")")).split(/,(?![^(]*\))/).map((part) => part.trim());
    const round = css.startsWith("radial");
    const told = !/^(rgba?|color|oklch|oklab|hsla?|lab|lch|#)/.test(parts[0]!);
    const first = told ? parts.shift()! : "";
    const toward = { "to top": 0, "to right": 90, "to bottom": 180, "to left": 270, "to top right": 45, "to bottom right": 135, "to bottom left": 225, "to top left": 315 }[first];
    const angle = ((toward ?? (first.endsWith("deg") ? Number.parseFloat(first) : 180)) * Math.PI) / 180;
    // As CSS has it, the line is long enough for its ends to be level with the corners.
    const half = (Math.abs(width * Math.sin(angle)) + Math.abs(height * Math.cos(angle))) / 2;
    const [x, y] = [Math.sin(angle) * half, -Math.cos(angle) * half];
    const stops = parts.map((part, index) => {
      const place = /([\d.]+)%\s*$/.exec(part)?.[1];
      const [red, green, blue, alpha] = color(part.replace(/\s+[\d.]+(%|px)\s*$/, "").replace(/\s+[\d.]+(%|px)\s*$/, ""));
      return `<stop offset="${place ?? (index * 100) / Math.max(1, parts.length - 1)}%" stop-color="rgb(${[red, green, blue].map((part) => Math.round(part * 255)).join(",")})" stop-opacity="${alpha}"/>`;
    }).join("");
    const area = round ? `<radialGradient id="g" gradientUnits="userSpaceOnUse" cx="${width / 2}" cy="${height / 2}" r="${Math.hypot(width, height) / 2}">${stops}</radialGradient>`
      : `<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="${width / 2 - x}" y1="${height / 2 - y}" x2="${width / 2 + x}" y2="${height / 2 + y}">${stops}</linearGradient>`;
    return `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs>${area}</defs><rect width="${width}" height="${height}" rx="${rx}" ry="${ry}" fill="url(#g)"/></svg>`)}`;
  }

  /** The picture behind a box, at its size and place, repeated if asked. */
  function addBackground(address: string, box: Box, css: CSSStyleDeclaration, state: State): void {
    const item: Item = { kind: "image", ...box, bytes: new Uint8Array(), svg: false, ...(state.clip && { clip: state.clip }) };
    items.push(item);
    pictures.push((async () => {
      const image = new Image();
      await new Promise((resolve) => { image.onload = image.onerror = resolve; image.src = address; });
      const fine = Math.min(2, 4000 / Math.max(box.width, box.height));
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(box.width * fine)), Math.max(1, Math.round(box.height * fine)));
      const context = canvas.getContext("2d")!;
      const [wide, high] = [image.naturalWidth || box.width, image.naturalHeight || box.height];
      if (image.naturalWidth || address.startsWith("data:image/svg")) {
        const length = (value: string | undefined, whole: number): number | undefined => (!value || value === "auto" ? undefined : value.endsWith("%") ? (Number.parseFloat(value) / 100) * whole : Number.parseFloat(value));
        const [first, second] = css.backgroundSize.split(",")[0]!.trim().split(" ");
        const fit = first === "cover" ? Math.max(box.width / wide, box.height / high) : first === "contain" ? Math.min(box.width / wide, box.height / high) : undefined;
        const [askedWidth, askedHeight] = fit ? [wide * fit, high * fit] : [length(first, box.width), length(second, box.height)];
        const width = askedWidth ?? (askedHeight ? (askedHeight * wide) / high : wide);
        const height = askedHeight ?? (askedWidth ? (askedWidth * high) / wide : high);
        const place = (value: string, room: number) => value.trim().split(/ (?![^(]*\))/)[0]!.replace(/^calc\((.*)\)$/, "$1").split(" + ").reduce((sum, part) => sum + length(part, room)!, 0);
        const [x, y] = [place(css.backgroundPositionX.split(",")[0]!, box.width - width), place(css.backgroundPositionY.split(",")[0]!, box.height - height)];
        const repeat = css.backgroundRepeat.split(",")[0]!.trim();
        const [across, down] = [/^(repeat|repeat-x|round|space)( |$)/.test(repeat), /^(repeat|repeat-y|round|space)$/.test(repeat) || / repeat$/.test(repeat)];
        context.scale(fine, fine);
        if (width > 0.5 && height > 0.5) {
          for (let left = across ? (x % width) - width : x; left < box.width; left += width) {
            for (let top = down ? (y % height) - height : y; top < box.height; top += height) {
              context.drawImage(image, left, top, width, height);
              if (!down) break;
            }
            if (!across) break;
          }
        }
      }
      item.bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
    })());
  }

  /** An SVG that holds its pictures, since the program that draws it opens no address. */
  async function withPictures(drawing: Element): Promise<Blob> {
    await Promise.all([...drawing.querySelectorAll("image")].map(async (image) => {
      const address = image.getAttribute("href") ?? image.getAttribute("xlink:href");
      if (!address?.startsWith("blob:")) return;
      const picture = await (await fetch(address)).blob();
      const reader = new FileReader();
      await new Promise((resolve, reject) => { reader.onload = resolve; reader.onerror = reject; reader.readAsDataURL(picture); });
      image.removeAttribute("xlink:href");
      image.setAttribute("href", reader.result as string);
    }));
    return new Blob([new XMLSerializer().serializeToString(drawing)], { type: "image/svg+xml" });
  }

  function addPicture(source: string | Promise<Blob>, box: Box, state: State): void {
    const item: Item = { kind: "image", ...box, bytes: new Uint8Array(), svg: typeof source !== "string" || source.startsWith("data:image/svg"), ...(state.clip && { clip: state.clip }) };
    items.push(item);
    pictures.push((async () => {
      const blob = await (typeof source === "string" ? (await fetch(source)).blob() : source);
      item.bytes = new Uint8Array(await blob.arrayBuffer());
      if (item.svg) return;
      // A sound JPEG goes in the PDF as it is. The rest is drawn anew: browsers turn photos as the camera says and forgive damaged files, a PDF does not.
      const photo = item.bytes[0] === 0xff && item.bytes[1] === 0xd8;
      const turned = new TextDecoder("latin1").decode(item.bytes.subarray(0, 40)).includes("Exif");
      if (photo && !turned && item.bytes.at(-2) === 0xff && item.bytes.at(-1) === 0xd9) return;
      const image = new Image();
      await new Promise((resolve) => { image.onload = image.onerror = resolve; image.src = source as string; });
      const canvas = new OffscreenCanvas(image.naturalWidth || 1, image.naturalHeight || 1);
      const context = canvas.getContext("2d")!;
      if (image.naturalWidth) context.drawImage(image, 0, 0);
      item.bytes = new Uint8Array(await (await canvas.convertToBlob(photo ? { type: "image/jpeg", quality: 0.94 } : {})).arrayBuffer());
    })());
  }

  const moved = (item: Item, down: number): Item => ({
    ...item, y: item.y + down, ...(item.kind === "text" && { baseline: item.baseline + down }), ...(item.clip && { clip: { ...item.clip, y: item.clip.y + down } }),
    ...(item.turn && { turn: matrixOf(new DOMMatrix().translate(0, down).multiply(new DOMMatrix(item.turn)).translate(0, -down)) }),
  });

  /** What is turned or stretched is read straight, and turned when it is drawn. */
  function visitTurned(element: HTMLElement | SVGSVGElement, turn: DOMMatrix, origin: string, above: State): void {
    const own = element.style.cssText;
    element.style.setProperty("transform", "none", "important");
    const { x, y } = boxOf(element.getBoundingClientRect());
    const [across, down] = origin.split(" ").map(Number.parseFloat) as [number, number];
    const matrix = new DOMMatrix().translate(x + across, y + down).multiply(turn).translate(-x - across, -y - down);
    const [item, link] = [items.length, links.length];
    visit(element, { ...above, clip: undefined });
    element.style.cssText = own;
    for (const one of items.slice(item)) {
      one.turn = matrixOf(one.turn ? matrix.multiply(new DOMMatrix(one.turn)) : matrix);
    }
    for (const one of links.slice(link)) {
      const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([right, low]) => matrix.transformPoint({ x: one.x + right! * one.width, y: one.y + low! * one.height }));
      const [left, top] = [Math.min(...corners.map((corner) => corner.x)), Math.min(...corners.map((corner) => corner.y))];
      Object.assign(one, { x: left, y: top, width: Math.max(...corners.map((corner) => corner.x)) - left, height: Math.max(...corners.map((corner) => corner.y)) - top });
    }
  }

  /** How far the lines and the shadows of a drawing go out of its frame. */
  function sticksOut(drawing: SVGSVGElement, box: Box): number {
    let most = 0;
    for (const shape of drawing.querySelectorAll<SVGGeometryElement>("path, line, rect, ellipse, circle, polygon, polyline")) {
      if (shape.closest("defs, clipPath, marker, pattern, mask, symbol")) continue;
      const css = view.getComputedStyle(shape);
      const matrix = shape.getScreenCTM();
      const blur = drawing.querySelector(`[id="${/url\("?#([^")]+)/.exec(css.filter)?.[1] ?? ""}"] feDropShadow`);
      if ((css.stroke === "none" && !blur) || !matrix) continue;
      const [far, across, down] = ["stdDeviation", "dx", "dy"].map((name) => Math.abs(Number(blur?.getAttribute(name) ?? 0))) as [number, number, number];
      const line = css.stroke === "none" ? 0 : Number.parseFloat(css.strokeWidth);
      const thick = Math.max(line, blur ? 3 * far + Math.max(across, down) : 0) * (css.vectorEffect === "non-scaling-stroke" ? 1 : Math.hypot(matrix.a, matrix.b));
      const { x, y, width, height } = shape.getBBox();
      const corners = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]].map(([left, top]) => new view.DOMPoint(left, top).matrixTransform(matrix));
      const [left, top] = [box.x - view.scrollX, box.y - view.scrollY];
      for (const corner of corners) most = Math.max(most, thick + Math.max(left - corner.x, corner.x - left - box.width, top - corner.y, corner.y - top - box.height));
    }
    return most;
  }

  /** Whether nothing comes before an element, not even an empty line: it is on a new page already, below its own margin. */
  function isFirst(element: Element): boolean {
    for (let one = element; one !== page.body; one = one.parentElement!) {
      for (let before = one.previousElementSibling; before; before = before.previousElementSibling) if (before.getBoundingClientRect().height) return false;
    }
    return true;
  }

  function visit(element: Element, above: State): void {
    const css = view.getComputedStyle(element);
    if (css.display === "none" || css.opacity === "0") return;
    const box = boxOf(element.getBoundingClientRect());
    if (css.transform !== "none" && (element instanceof view.HTMLElement || element instanceof view.SVGSVGElement)) {
      const turn = new DOMMatrix(css.transform);
      if (turn.b || turn.c || turn.a !== 1 || turn.d !== 1) return visitTurned(element, turn, css.transformOrigin, above);
    }
    if (element instanceof view.HTMLElement && element.dataset.pageTop && lines === layout.lines) {
      const start = items.length;
      lines = [];
      visit(element, above);
      lines = layout.lines;
      const top = (Number(element.dataset.pageTop) * 96) / 72;
      loose.push({ items: items.splice(start), down: top - box.y, top, anchor: boxOf(element.parentElement!.getBoundingClientRect()).y, behind: element.dataset.behind === "true", order: Number(element.dataset.order) });
      return;
    }
    const state: State = { ...above, opacity: above.opacity * Number(css.opacity) };
    const { top, bottom } = { top: box.y, bottom: box.y + box.height };
    if (/page|always|left|right/.test(css.breakBefore) && top > 0 && !(box.height && isFirst(element))) forced.push(top);
    if (/page|always|left|right/.test(css.breakAfter)) forced.push(bottom);
    if (css.breakInside !== "auto" || element.tagName === "TR") whole.push([top + 1, bottom - 1]);
    if (css.breakAfter === "avoid") whole.push([top, bottom + 2 * Number.parseFloat(css.fontSize)]);
    if (element instanceof view.HTMLElement) {
      const { mark, call, note, columns: inColumns } = element.dataset;
      if (mark) marks[mark] = box;
      if (call) calls.set(call, top + 1);
      if (note && calls.has(note)) notes.push({ at: calls.get(note)!, from: top, to: bottom });
      if (inColumns) columns.push({ from: top, to: bottom, lefts: columnsOf(element).map(({ left }) => left) });
    }
    if (element.tagName === "THEAD") heads.push({ from: top, to: bottom, end: boxOf(element.parentElement!.getBoundingClientRect()).y + element.parentElement!.getBoundingClientRect().height });
    const level = /^H([1-6])$/.exec(element.tagName)?.[1];
    const title = level && element.textContent!.replace(/[\s\u200b]+/g, " ").trim();
    if (title) {
      headings.push({ title, level: Number(level), y: top });
      whole.push([top, bottom + 2.5 * Number.parseFloat(css.fontSize)]);
    }
    if (css.visibility === "visible") readBox(element, css, state);
    if (element instanceof view.HTMLAnchorElement && element.getAttribute("href")) {
      const target = element.hash && element.getAttribute("href")!.startsWith("#") ? page.getElementById(decodeURIComponent(element.hash.slice(1))) : null;
      const to = target ? boxOf(target.getBoundingClientRect()).y : element.getAttribute("href")!;
      if (typeof to === "number" || /^(https?|mailto|tel):/i.test(to)) for (const rect of element.getClientRects()) links.push({ ...boxOf(rect), to });
    }
    const inside = Number.parseFloat(css.paddingLeft) + Number.parseFloat(css.borderLeftWidth);
    if (element instanceof view.HTMLImageElement) {
      if (!element.complete || !element.naturalWidth || !box.width || !box.height || css.visibility !== "visible") return;
      const frame = { x: box.x + inside, y: box.y + Number.parseFloat(css.paddingTop) + Number.parseFloat(css.borderTopWidth), width: Number.parseFloat(css.width), height: Number.parseFloat(css.height) };
      if (css.boxSizing === "border-box") { frame.width -= 2 * inside; frame.height -= 2 * (frame.y - box.y); }
      if (css.objectFit === "contain" || css.objectFit === "scale-down") {
        const fit = Math.min(frame.width / element.naturalWidth, frame.height / element.naturalHeight);
        const [width, height] = [element.naturalWidth * fit, element.naturalHeight * fit];
        Object.assign(frame, { x: frame.x + (frame.width - width) / 2, y: frame.y + (frame.height - height) / 2, width, height });
      }
      lines.push([top, bottom]);
      const radius = radiusOf(css, box);
      addPicture(element.currentSrc, frame, radius ? { ...state, clip: through({ ...box, radius }, state.clip) } : state);
      return;
    }
    if (element instanceof view.SVGSVGElement) {
      if (!box.width || !box.height) return;
      const copy = element.cloneNode(true) as SVGSVGElement;
      const wide = css.overflowX === "visible" ? sticksOut(element, box) : 0;
      copy.setAttribute("width", String(box.width));
      copy.setAttribute("height", String(box.height));
      copy.style.color = css.color;
      copy.style.fill = css.fill;
      lines.push([top, bottom]);
      let drawing: Element = copy;
      const place = { x: box.x - wide, y: box.y - wide, width: box.width + 2 * wide, height: box.height + 2 * wide };
      if (wide) {
        copy.setAttribute("x", String(wide));
        copy.setAttribute("y", String(wide));
        for (const name of ["width", "height", "position"]) copy.style.removeProperty(name);
        copy.style.overflow = "visible";
        drawing = page.createElementNS("http://www.w3.org/2000/svg", "svg");
        drawing.setAttribute("width", String(place.width));
        drawing.setAttribute("height", String(place.height));
        drawing.append(copy);
      }
      addPicture(withPictures(drawing), place, state);
      return;
    }
    if (css.overflowX !== "visible" && element !== page.body) {
      const [left, above, right, below] = [css.borderLeftWidth, css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth].map(Number.parseFloat) as [number, number, number, number];
      const radius = radiusOf(css, box);
      state.clip = through({ x: box.x + left, y: box.y + above, width: box.width - left - right, height: box.height - above - below, ...(radius && { radius: [Math.max(0, radius[0] - left), Math.max(0, radius[1] - above)] }) }, state.clip);
    }
    if (css.textDecorationLine !== "none") state.lines = [...state.lines, ...css.textDecorationLine.split(" ").map((line) => ({ line, style: css.textDecorationStyle, color: fade(color(css.textDecorationColor), state.opacity) }))];
    if (element.matches(".pdf-tab:empty, [data-pptx-tab-stop]") && css.writingMode === "horizontal-tb") drawLines(box, box.y + box.height, Number.parseFloat(css.fontSize), state); // a line to write on
    const outer = between;
    if (element.tagName === "TABLE") between = new Map();
    for (const child of element.childNodes) {
      if (child instanceof view.Text) readText(child, state);
      else if (child instanceof view.Element) visit(child, state);
    }
    if (element.tagName === "TABLE") {
      for (const line of between.values()) items.push(line);
      between = outer;
    }
  }
  visit(page.body, { opacity: 1, lines: [] });
  await Promise.all(pictures);

  const start = Math.min(Infinity, ...notes.map(({ from }) => from));
  layout.end = Math.max(1, ...items.filter((item) => item.y < start && (item.kind !== "text" || item.text.trim())).map((item) => item.y + (item.kind === "box" && item.isBetween ? item.height / 2 : item.height)), ...forced.filter((place) => place < start));
  if (notes.length) layout.end = Math.min(layout.end, start);
  const pages = paginate(layout, roomOf);
  // The lowest is drawn first. Those behind the text are put before all the rest, so they come from the highest to the lowest.
  loose.sort((one, other) => one.order - other.order);
  for (const { items: own, down, top, anchor, behind } of [...loose.filter(({ behind }) => behind).reverse(), ...loose.filter(({ behind }) => !behind)]) {
    const page = pages.find((parts) => parts.some(({ from, to }) => from <= anchor + 1 && to > anchor + 1)) ?? pages.at(-1)!;
    const part: Part = { from: top, to: top, at: top, left: 0, items: own.map((item) => moved(item, down)) };
    if (behind) page.unshift(part); else page.push(part);
  }
  return { pages, marks, items, links, headings, scripts: fontsFor(page.body.textContent!).map(({ file }) => file).concat("DejaVuSans.ttf"), title: page.title };
}
