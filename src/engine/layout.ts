/** Reads a page as a person does: paragraphs, headings, lists, tables, columns and pictures, in reading order. A PDF only knows letters and lines at given places. */
import { asDrawn, FORMS, inOrder, isRtl as isMostlyRtl, RTL } from "./right-to-left";
import { safeAddress } from "./address";
import { findCharts } from "./charts";
import { mupdf, type Pdf } from "./pdf";
import { type Drawings, gridOf, readDrawings, type Grid, type Panel, type Rule } from "./drawings";
import { renderRegion } from "./region";

export { RTL };
export type Box = [left: number, top: number, right: number, bottom: number]; // in points, from the top left of the page
export type Align = "left" | "right" | "center" | "justify";

export interface Style {
  font: string; // its family, like "Times New Roman"
  size: number;
  bold: boolean;
  italic: boolean;
  mono: boolean;
  serif: boolean;
  color: string; // like "#1b4d8f"
  underline: boolean | "dotted";
  strike: boolean;
  spacing: number; // more space after each letter, in points
  rise: -1 | 0 | 1; // 1 for a superscript
  link: string; // an address, or ""
  highlight?: string; // the color behind it, when it is only behind these words
}

export interface Run {
  text: string;
  style: Style;
}

export interface Line {
  box: Box;
  baseline: number;
  size: number;
  runs: Run[];
}

export interface Paragraph {
  kind: "paragraph";
  box: Box;
  lines: Line[]; // as they are on the page
  runs: Run[]; // the whole text, where words cut at the end of a line are whole again. "\n" is a break that the author chose, "\t" a wide gap
  align: Align;
  wraps: boolean; // its lines break where they are full
  right: number; // how far its lines may go, from the left of the page
  indent: number; // of the first line, negative when it sticks out
  leading: number; // from one line to the next
  angle: number; // of its writing direction, 0 for usual text
  tabs: { from: number; at: number; align: "left" | "right" }[]; // where each "\t" starts, and where the text goes on after it, from the left of the page
  level: number; // 1 to 6 for a heading, 0 for the rest
  rtl?: true; // read from right to left. The indent and the places of the tabs then start from the right
  list?: { marker: string; ordered: boolean; level: number }; // the marker is not in the runs
}

export interface Border {
  color: string;
  width: number;
  dotted: boolean;
}

export interface Cell {
  row: number;
  column: number;
  rowSpan: number;
  columnSpan: number;
  box: Box;
  blocks: Block[];
  fill?: string;
  borders: { top?: Border; right?: Border; bottom?: Border; left?: Border };
}

export interface Table {
  kind: "table";
  box: Box;
  columns: number[]; // the edges, one more than the columns
  rows: number[];
  cells: Cell[]; // row after row, without the places covered by a merged cell
  frame: boolean; // only a box around a text
  rtl: boolean; // whether its first column is on the right
  radius: number;
  order?: number; // of the box, from back to front among the drawings
  unsure?: "columns" | "rows"; // no lines show them, and some of its texts do not stand clearly in one
}

export interface Picture {
  kind: "picture";
  box: Box;
  bytes: Uint8Array;
  type: "image/png" | "image/jpeg";
  shape?: { fill: string; radius: number }; // when it is only a plain rectangle
  parts?: { box: Box; fill: string; radius: number }[]; // when it is only some of them, from back to front
  order?: number; // from back to front among the drawings
  words?: string; // the texts drawn on it, which are not among the paragraphs
}

/** A horizontal line across the text. */
export interface Separator {
  kind: "separator";
  box: Box;
  border: Border;
}

/** Texts side by side. */
export interface Columns {
  kind: "columns";
  box: Box;
  columns: { box: Box; blocks: Block[] }[];
  lines: { box: Box; border: Border }[]; // upright ones, drawn between its columns
  flowing: boolean; // the text goes on from one column to the next, as in a newspaper
}

export type Block = Paragraph | Table | Picture | Separator | Columns;

/** A text that is not horizontal, and how it looks. */
export interface Turned {
  paragraph: Paragraph;
  picture: Picture;
}

export interface PageLayout {
  number: number; // from 1
  width: number;
  height: number;
  background: string; // "" for white
  backdrop: Picture[]; // drawn behind the text
  blocks: Block[];
  header: Block[];
  footer: Block[];
  turned: Turned[];
  scanned: boolean; // a picture without text, or words drawn as shapes
}

export interface DocumentLayout {
  title: string;
  author: string;
  language: string; // like "fr", or ""
  hyphenated: boolean; // whether it cuts words at the end of lines
  bodyFont: string;
  bodySize: number;
  pages: PageLayout[];
}

interface Glyph {
  text: string;
  left: number;
  right: number;
  style: Style;
  drop: number; // how far it is under the baseline of its line
  fromRight?: true; // on a page of Arabic or Hebrew
  isState?: true; // a dot whose color says something
}

/** Letters on one baseline, without a wide gap. */
interface Piece {
  justified?: true; // a line of a paragraph whose lines all end at the same place
  glyphs: Glyph[];
  baseline: number;
  size: number;
  box: Box;
  tabs: Paragraph["tabs"];
  read?: true; // whether its glyphs are in the order of reading. They are from left to right otherwise
}

type Item = { box: Box; piece: Piece; block?: undefined } | { box: Box; block: Block; piece?: undefined };

const BULLET = /^[•◦▪▫‣·○●■□➢➤✓✔–\-*]$/;
const NUMBERED = /^(\(?(\d{1,2}|[a-z]|[ivx]{1,4})[.)]|\d{1,2}°|\d{1,2}(\.\d{1,2}){0,3}\.?)$/;
const ENTRY = /(\.\s?){5,}\s*[\divxlc]+$/i; // of a contents page: dots, then its page
const INDEXED = /,\s\d+([,\s–-]+\d+)*$/; // a line of an index, that ends with its pages
const SYMBOLS: Record<string, string> = { "\uf0b7": "•", "\uf0a7": "▪", "\uf06f": "○", "\uf0fc": "✓", "\uf0d8": "➢", "\uf0a8": "□", "\uf02d": "–", "\uf0e0": "→" };
/** The letters and the signs of Chinese and Japanese, which are written without spaces. */
const CJK = /[\u3001-\u30ff\u3400-\u9fff\uff00-\uffef]/;
/** The sign between two parts of a sentence that were on two lines. */
export const joint = (before: string, after: string): "" | " " => (CJK.test(before.at(-1)!) || CJK.test(after[0]!) ? "" : " ");
/** A text without the characters that show nothing and that files made of XML may not hold. */
export const cleaned = (text: string): string => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffe\uffff]/g, "");
/** Letters that the font keeps for itself, or does not identify. */
export const UNKNOWN = /[\ue000-\uf8ff\ufffd]/g;

/** A line to write on, after its label. It becomes a tab with a line under it. */
const FIELD = "\ufdd0";
const hasField = (piece: Piece): boolean => piece.glyphs.some((glyph) => glyph.text === FIELD);

/** Whether two years, two full dates or two hours are drawn with the earlier one first, or the later one. Other numbers do not tell, like a score. */
function rangeOf(text: string): "rising" | "falling" | undefined {
  const ends = /^([\d.:/]+)(?:\s+[-\u2212]\s+|\s*[\u2013\u2014]\s*)([\d.:/]+)$/.exec(text)?.slice(1);
  const kinds = [/^(1[5-9]|2[01])\d\d$/, /^\d{1,2}([./])\d{1,2}\1\d{4}$/, /^([01]?\d|2[0-3]):[0-5]\d$/];
  if (!ends || !kinds.some((kind) => ends.every((end) => kind.test(end)))) return undefined;
  const [first, second] = ends.map((end) => {
    const parts = end.split(/[.:/]/).map((part) => part.padStart(4, "0"));
    return (parts.length === 3 ? parts.reverse() : parts).join();
  }) as [string, string];
  return first === second ? undefined : first < second ? "rising" : "falling";
}

const drawnText = (glyphs: Glyph[]): string => glyphs.map((glyph) => glyph.text).join("").trim();

/** Whether a text is a telephone number that ends with its plus sign: it is drawn from right to left. */
const isTurnedPhone = (text: string): boolean => /^\d[\d\s.-]*\+$/.test(text) && text.match(/\d/g)!.length > 6;

/** On a page read from the right, a table may be drawn from the left. The ranges with their earlier end first tell it, those of the same column before those of the others: the hours of a night stay as they are drawn. */
function keepRanges(cells: { column: number; pieces: Piece[] }[]): void {
  const texts = cells.flatMap(({ column, pieces }) => pieces.map(({ glyphs }) => ({ column, glyphs, text: drawnText(glyphs) })));
  const count = (own: typeof texts, kind: "rising" | "falling"): number => own.filter(({ text }) => rangeOf(text) === kind).length;
  const isFromLeft = (own: typeof texts): boolean => count(own, "rising") > 0 && count(own, "rising") >= count(own, "falling") && !own.some(({ text }) => isTurnedPhone(text));
  for (const { column, glyphs, text } of texts) {
    if (rangeOf(text) !== "falling") continue;
    const own = texts.filter((other) => other.column === column);
    if (isFromLeft(count(own, "rising") ? own : texts)) for (const glyph of glyphs) delete glyph.fromRight;
  }
}

/** The place of the space before the bullet that ends a line as it is drawn, or -1. */
const bulletAtRight = (glyphs: Glyph[]): number => {
  const last = glyphs.findLastIndex((glyph) => glyph.text.trim());
  return last > 1 && BULLET.test(glyphs[last]!.text) && !glyphs[last - 1]!.text.trim() ? last - 1 : -1;
};

/** The glyphs of a line in the order of reading. */
function read(glyphs: Glyph[], rtl: boolean): Glyph[] {
  const space = rtl ? bulletAtRight(glyphs) : -1, item = glyphs.slice(0, Math.max(0, space));
  if (!item.length || isMostlyRtl(item) !== false || RTL.test(item.findLast((glyph) => /\p{L}/u.test(glyph.text))!.text)) return inOrder(glyphs, rtl);
  // An item in Latin letters in a list that is read from the right: a sign without width keeps the bracket that ends it at its end.
  const last = item.at(-1)!, mark: Glyph[] = /[\p{L}\d]$/u.test(last.text) ? [] : [{ ...last, text: "\u200e", left: last.right }];
  return [glyphs[space + 1]!, glyphs[space]!, ...inOrder(item, false), ...mark];
}

/** Whether a line is read from right to left. On a page that is, so is one with more Latin letters, when it starts at the right with Arabic or Hebrew. */
function isRtl(glyphs: Glyph[]): boolean | undefined {
  const isMostly = isMostlyRtl(glyphs);
  if (isMostly || !glyphs.some((glyph) => glyph.fromRight)) return isMostly;
  if (isMostly === undefined) return rangeOf(drawnText(glyphs)) === "falling" || isTurnedPhone(drawnText(glyphs)) || undefined;
  return bulletAtRight(glyphs) > 0 || RTL.test(glyphs.findLast((glyph) => /\p{L}/u.test(glyph.text))!.text);
}

const textOf = (piece: Piece): string => (piece.read ? piece.glyphs : read(piece.glyphs, isRtl(piece.glyphs) === true)).map((glyph) => glyph.text).join("");
export const plain = (paragraph: { runs: Run[] }): string => paragraph.runs.map((run) => run.text).join("");
export const width = (box: Box): number => box[2] - box[0];
export const height = (box: Box): number => box[3] - box[1];
export const middle = (box: Box): [number, number] => [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
export const holds = (outer: Box, [x, y]: [number, number]): boolean => x > outer[0] && x < outer[2] && y > outer[1] && y < outer[3];
export const union = (boxes: Box[]): Box => [Math.min(...boxes.map((box) => box[0])), Math.min(...boxes.map((box) => box[1])), Math.max(...boxes.map((box) => box[2])), Math.max(...boxes.map((box) => box[3]))];
const grow = (box: Box, x: number, y = x): Box => [box[0] - x, box[1] - y, box[2] + x, box[3] + y];
const overlap = (a: Box, b: Box): Box => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const meet = (a: Box, b: Box): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const spread = (values: number[]): number => Math.max(...values) - Math.min(...values);
const median = (values: number[]): number => values.toSorted((a, b) => a - b)[values.length >> 1]!;
const near = (a: number, b: number, slack: number): boolean => Math.abs(a - b) < slack;

/** The families that office programs know, for the names found in PDFs. */
const FAMILIES: [RegExp, string][] = [
  [/^(times|nimbusrom|tex ?gyre ?termes|cm[a-z]*\d+$|sfrm|lmroman|computer ?modern|newcm)/i, "Times New Roman"],
  [/^(arial|nimbussan|liberation ?sans|tex ?gyre ?heros|type3)/i, "Arial"], [/^helvetica$/i, "Helvetica"],
  [/^(courier|nimbusmon|liberation ?mono|cmtt|lmmono|sftt)/i, "Courier New"], [/^(liberation|libertinus) ?serif/i, "Times New Roman"],
  [/^dejavu ?sans ?mono/i, "DejaVu Sans Mono"], [/^dejavu ?serif/i, "DejaVu Serif"], [/^dejavu/i, "DejaVu Sans"], [/^pingfang ?sc/i, "PingFang SC"], [/^stsongti/i, "Songti SC"],
  [/^hirakakupro/i, "Hiragino Kaku Gothic ProN"], [/^hiraminpro/i, "Hiragino Mincho ProN"], [/^hysmyeong/i, "Batang"], [/^heiseimin/i, "MS Mincho"],
];
const families = new Map<string, string>();
function family(name: string): string {
  const known = families.get(name);
  if (known) return known;
  const bare = name.replace(/^[A-Z]{6}\+/, "").replace(/(PSMT|PS-?|MT)(?=$|-)/, "").replace(/-(Sans|Serif|Mono)\b/gi, "$1").replace(/[-,@](.*)$/, "").replace(/((Semi|Extra|Demi)?Bold|Medium|Black|Italic|Oblique|Regular?)+$/i, "");
  const found = FAMILIES.find(([pattern]) => pattern.test(bare))?.[1] ?? (bare.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim() || "Arial");
  families.set(name, found);
  return found;
}

interface RawPage {
  pieces: Piece[];
  turned: Paragraph[];
  letters: number;
}

const textIn = (glyphs: Glyph[]): string => glyphs.map((glyph) => glyph.text).join("");

/** Whether two texts at one place are the same. A long one may have one sign more at its end, like a hyphen. */
const isTwice = (one: string, other: string): boolean => one === other || (Math.min(one.length, other.length) > 20 && Math.abs(one.length - other.length) < 3 && one.slice(0, -2) === other.slice(0, one.length - 2));

/** Letters set far from each other are still words: only the widest spaces between them are spaces. */
function joinSpaced(glyphs: Glyph[], visible: Glyph[]): void {
  const spaces = visible.slice(1).map((glyph, index) => ({ from: glyphs.indexOf(visible[index]!) + 1, to: glyphs.indexOf(glyph), wide: glyph.left - visible[index]!.right }));
  if (visible.length < 6 || spaces.filter(({ from, to }) => to > from).length < 0.8 * spaces.length || !visible.every(({ text }) => /[\p{L}\p{N}&]/u.test(text))) return;
  const usual = median(spaces.map(({ wide }) => wide)), text = visible.map((glyph) => glyph.text).join("");
  // One word in capitals has only narrow spaces. Letters in a list, like "a b c d", are no word.
  if (!spaces.some(({ wide }) => wide > 1.6 * usual) && !/^\p{Lu}+$/u.test(text) || /^(abc|ABC|xyz|XYZ)/.test(text)) return;
  for (const glyph of glyphs) glyph.style = { ...glyph.style, spacing: Math.round(2 * usual) / 2 };
  for (const { from, to, wide } of spaces.toReversed()) if (wide < 1.6 * usual) glyphs.splice(from, to - from);
}

/** Two parts of a line around a space that is stretched after the end of a sentence, when the line before or after it goes on where they meet. */
function joinSentences(pieces: Piece[]): Piece[] {
  const joined = pieces.slice();
  for (const first of pieces) {
    const [left, , right] = first.box, { size, baseline } = first;
    if (!/\S \S.*[.!?:]\s*$/.test(textOf(first))) continue;
    const next = joined.find(({ box, baseline: own, glyphs }) => near(own, baseline, 0.1 * size) && box[0] > right && box[0] - right < 1.8 * size && /\p{Lu}/u.test(glyphs[0]!.text));
    const crosses = next && pieces.some(({ box, baseline: own }) => own !== baseline && near(own, baseline, 1.6 * size) && near(box[0], left, 1) && near(box[2], next.box[2], 1));
    if (!crosses || pieces.some((other) => other !== next && near(other.box[0], next.box[0], 0.5) && near(other.baseline, baseline, 4 * size))) continue;
    joined.splice(joined.indexOf(next), 1);
    joined[joined.indexOf(first)] = joinRow([first, next], " ");
  }
  return joined.length < pieces.length ? joinSentences(joined) : joined;
}

/** The letters of a page, line by line. `beyond` gives the characters that MuPDF cuts in half, like emoji, and `faded` the colors of those that let the page show through, by their place. */
/** Some fonts have small raised digits of their own, for the numbers of notes. The file gives them as the others, only narrower: at the end of a word, or before the first one of a line. */
function raiseSmallDigits(pieces: Piece[]): void {
  const widest = new Map<string, number>();
  const keyOf = ({ text, style }: Glyph): string => `${style.font} ${style.bold} ${style.italic} ${text}`, share = ({ left, right, style }: Glyph): number => (right - left) / style.size;
  for (const { glyphs } of pieces) for (const glyph of glyphs) if (/\d/.test(glyph.text)) widest.set(keyOf(glyph), Math.max(widest.get(keyOf(glyph)) ?? 0, share(glyph)));
  const isNarrow = (glyph: Glyph): boolean => /\d/.test(glyph.text) && share(glyph) < 0.72 * widest.get(keyOf(glyph))!;
  for (const { glyphs } of pieces) for (const [index, glyph] of glyphs.entries()) {
    const before = glyphs[index - 1], after = glyphs[index + 1];
    const isNote = before ? (/[\p{L}.,;:!?)»”"]/u.test(before.text) || before.style.rise > 0) && (!after || !after.text.trim() || isNarrow(after)) : after && /\p{L}/u.test(after.text);
    if (isNarrow(glyph) && !glyph.style.rise && isNote) glyph.style = { ...glyph.style, rise: 1 };
  }
}

function readLetters(page: mupdf.PDFPage, rules: Rule[], { beyond, faded }: Drawings): RawPage & { used: Set<Rule> } {
  const links = page.getLinks().filter((link) => link.isExternal()).map((link) => ({ box: link.getBounds() as Box, uri: safeAddress(link.getURI()) })).filter(({ uri }) => uri);
  const styles = new Map<string, Style>();
  const pieces: Piece[] = [];
  const turned: Paragraph[] = [];
  const used = new Set<Rule>();
  let letters = 0;
  let line: { glyphs: Glyph[]; heights: number[]; angle: number; box: Box } | undefined;
  const drafts: { glyphs: Glyph[]; baseline: number; size: number }[] = [];
  const signs = new Set<Glyph>(); // of fonts without letters, that the file does not identify
  const fonts = new Map<number, { name: string; bold: boolean; italic: boolean; mono: boolean; serif: boolean }>();

  page.toStructuredText("preserve-whitespace").walk({
    beginLine(box, _mode, direction) {
      line = { glyphs: [], heights: [], angle: Math.round((Math.atan2(direction[1], direction[0]) * 180) / Math.PI), box: box as Box };
    },
    onChar(character, origin, font, size, quad, color) {
      if (!cleaned(character) && !/\s/.test(character)) return;
      let face = fonts.get(font.pointer);
      if (!face) {
        const name = font.getName();
        const mono = font.isMono() || family(name) === "Courier New" || /mono|courier|menlo|consol|cmtt/i.test(name);
        face = { name: family(name), bold: font.isBold() || /bold|bld|black|heavy|-medi$|-W[6-9]$/i.test(name), italic: font.isItalic() || /italic|oblique|ital$/i.test(name), mono, serif: font.isSerif() };
        fonts.set(font.pointer, face);
      }
      const left = Math.min(quad[0], quad[2], quad[4], quad[6]), right = Math.max(quad[0], quad[2], quad[4], quad[6]);
      const link = links.find(({ box }) => holds(box, [(left + right) / 2, (quad[1] + quad[5]) / 2]))?.uri ?? "";
      const place = `${Math.round(origin[0])} ${Math.round(origin[1])}`;
      const code = faded.get(place) ?? `#${(color as number[]).map((share) => Math.round(share * 255).toString(16).padStart(2, "0")).join("")}`;
      const rounded = Math.round(size * 2) / 2;
      const key = `${font.pointer} ${rounded} ${code} ${link}`;
      let style = styles.get(key);
      if (!style) {
        style = { font: face.name, size: rounded, bold: face.bold, italic: face.italic, mono: face.mono, serif: face.serif, color: code, underline: false, strike: false, spacing: 0, rise: 0, link };
        styles.set(key, style);
      }
      const text = SYMBOLS[character] ?? beyond.get(place) ?? (character === "\u00a0" || character === "\u202f" || character === "\u2009" ? character : character.replace(/\s/, " "));
      line!.glyphs.push({ text, left, right, style, drop: 0 });
      if (text === "\ufffd" && /wingdings|webdings|dingbats/i.test(font.getName())) signs.add(line!.glyphs.at(-1)!);
      line!.heights.push(origin[1]);
    },
    endLine() {
      const { glyphs, heights, angle, box } = line!;
      const visible = glyphs.filter((glyph) => glyph.text.trim());
      if (!visible.length) {
        if (glyphs.length && !angle) drafts.push({ glyphs, baseline: heights[0]!, size: glyphs[0]!.style.size });
        return;
      }
      letters += visible.length;
      // Many fonts for the Mac have "fi" and "fl" at these places.
      for (const [index, glyph] of visible.entries()) if (/[\uf0de\uf0df]/.test(glyph.text) && [visible[index - 1], visible[index + 1]].some((other) => other && /\p{L}/u.test(other.text))) glyph.text = glyph.text === "\uf0de" ? "fi" : "fl";
      joinSpaced(glyphs, visible);
      const [first, second] = glyphs.slice(glyphs.indexOf(visible[0]!));
      if (second && signs.has(first!)) {
        first!.text = "•";
        if (second.text.trim()) glyphs.splice(glyphs.indexOf(second), 0, { text: " ", left: first!.right, right: second.left, style: first!.style, drop: 0 });
      }
      // Word writes the hollow bullets of its lists with the letter "o" of another font.
      if (first!.text === "o" && second && !second.text.trim() && visible[1] && visible[1].style.font !== first!.style.font) first!.text = "◦";
      // The mark of a list may be larger than its text.
      const marked = visible.findIndex((glyph) => glyphs[glyphs.indexOf(glyph) + 1]?.text.trim() === ""), isMarked = marked >= 0 && marked < visible.length - 1 && [BULLET, NUMBERED].some((mark) => mark.test(textIn(visible.slice(0, marked + 1))));
      const main = (isMarked ? visible.slice(marked + 1) : visible).reduce((best, glyph) => (glyph.style.size > best.style.size ? glyph : best));
      const size = main.style.size;
      if (angle) {
        const runs = [{ text: glyphs.map((glyph) => glyph.text).join("").trim(), style: main.style }];
        turned.push({ kind: "paragraph", box, lines: [{ box, baseline: box[3], size, runs }], runs, align: "left", wraps: false, right: box[2], indent: 0, leading: size * 1.2, angle, tabs: [], level: 0 });
        return;
      }
      const baseline = heights[glyphs.indexOf(main)]!;
      for (const [index, glyph] of glyphs.entries()) {
        const rise = baseline - heights[index]!;
        if (glyph.style.size >= 0.9 * size) glyph.drop = -rise;
        else if (glyph.text.trim() && Math.abs(rise) > 0.08 * size) glyph.style = { ...glyph.style, rise: rise > 0 ? 1 : -1 };
      }
      const [left, right] = [visible[0]!.left, visible.at(-1)!.right];
      for (const rule of rules) {
        if (!rule.flat || rule.from < left - 3 || rule.to > right + 3) continue;
        const below = rule.at - baseline;
        const mark = below > 0 && below < 0.3 * size ? "underline" : below < -0.15 * size && below > -0.45 * size ? "strike" : undefined;
        if (!mark) continue;
        used.add(rule);
        for (const glyph of glyphs) if ((glyph.left + glyph.right) / 2 > rule.from && (glyph.left + glyph.right) / 2 < rule.to) glyph.style = { ...glyph.style, [mark]: true };
      }
      // A text drawn twice at one place, for its outline or its shadow, is one text: the last one, on top.
      const text = textIn(glyphs);
      const double = drafts.findIndex((draft) => near(draft.baseline, baseline, 0.15 * size) && near(draft.size, size, 0.1 * size) && near(draft.glyphs[0]!.left, glyphs[0]!.left, 0.15 * size) && isTwice(textIn(draft.glyphs), text));
      if (double >= 0) drafts.splice(double, 1);
      // MuPDF ends a line where a Chinese or Japanese sign takes less than its usual width.
      const last = drafts.at(-1), seam = last && glyphs[0]!.left - last.glyphs.at(-1)!.right;
      if (last && near(last.baseline, baseline, 0.1 * size) && seam! > -size && seam! < 0.3 * size && !joint(textIn(last.glyphs), text)) {
        last.glyphs.push(...glyphs);
        last.size = Math.max(last.size, size);
      } else drafts.push({ glyphs, baseline, size });
    },
  });
  // MuPDF gives each word of an Arabic or Hebrew line on its own, with the spaces apart.
  const rows: (typeof drafts)[] = [];
  for (const draft of drafts.filter(({ glyphs }) => glyphs.some((glyph) => RTL.test(glyph.text) || FORMS.test(glyph.text)))) {
    if (!rows.some(([first]) => near(first!.baseline, draft.baseline, 0.3 * draft.size))) rows.push([draft]);
  }
  for (const draft of drafts) {
    const row = rows.find(([first]) => near(first!.baseline, draft.baseline, 0.3 * first!.size));
    if (!row) pieces.push(...cut(draft.glyphs, draft.baseline, draft.size, (gap) => gap > 1.3 * draft.size));
    else if (row[0] !== draft) row.push(draft);
  }
  for (const row of rows) {
    const { baseline } = row[0]!, size = Math.max(...row.map((draft) => draft.size));
    const drawn = row.flatMap(({ glyphs }) => asDrawn(glyphs)).toSorted((a, b) => a.left - b.left);
    const bare = new Set<number>(); // the ends of the gaps where the file has no space
    const spaced = drawn.flatMap((glyph, index) => {
      const last = drawn[index - 1];
      if (!last || glyph.left - last.right <= 0.15 * size || !last.text.trim() || !glyph.text.trim()) return [glyph];
      bare.add(glyph.left);
      return [{ text: " ", left: last.right, right: glyph.left, style: last.style, drop: 0 }, glyph];
    });
    pieces.push(...cut(spaced, baseline, size, (gap, _, right) => gap > (bare.has(right) ? 0.6 : 1.3) * size));
  }
  if (isMostlyRtl(pieces.flatMap((piece) => piece.glyphs))) for (const { glyphs } of pieces) for (const glyph of glyphs) glyph.fromRight = true;
  raiseSmallDigits(pieces);
  return { pieces: joinSentences(pieces), turned, letters, used };
}

/** Cut a line wherever the gap between two letters asks for it. */
function cut(glyphs: Glyph[], baseline: number, size: number, wide: (gap: number, left: number, right: number) => boolean): Piece[] {
  const groups: Glyph[][] = [[]];
  let last: Glyph | undefined;
  for (const glyph of glyphs) {
    if (glyph.text.trim()) {
      if (last && glyph.text !== FIELD && wide(glyph.left - last.right, last.right, glyph.left)) groups.push([]);
      last = glyph;
    }
    groups.at(-1)!.push(glyph);
  }
  return groups.map((group) => pieceOf(group, baseline, size)).filter((piece) => piece !== undefined);
}

function pieceOf(glyphs: Glyph[], baseline: number, size: number, tabs: Paragraph["tabs"] = []): Piece | undefined {
  const first = glyphs.findIndex((glyph) => glyph.text.trim());
  if (first < 0) return undefined;
  const kept = glyphs.slice(first, glyphs.findLastIndex((glyph) => glyph.text.trim()) + 1);
  return { glyphs: kept, baseline, size, tabs, box: [kept[0]!.left, baseline - 0.78 * size, kept.at(-1)!.right, baseline + 0.22 * size] };
}

const words = (piece: Piece): Piece[] => cut(piece.glyphs.flatMap((glyph) => (glyph.text === " " ? [] : [glyph])), piece.baseline, piece.size, (gap) => gap > 0.12 * piece.size);

function runsOf(glyphs: Glyph[]): Run[] {
  const runs: Run[] = [];
  for (const { text, style } of glyphs) {
    const last = runs.at(-1);
    const joins = text.trim() ? last && sameStyle(last.style, style) : last && last.style.link === style.link && last.style.underline === style.underline && last.style.highlight === style.highlight;
    if (last && joins) last.text += text;
    else runs.push({ text, style });
  }
  return runs;
}

export const sameStyle = (a: Style, b: Style): boolean =>
  a.font === b.font && Math.abs(a.size - b.size) <= 0.5 && a.bold === b.bold && a.italic === b.italic && a.color === b.color && a.underline === b.underline && a.strike === b.strike && a.spacing === b.spacing && a.rise === b.rise && a.link === b.link && a.highlight === b.highlight;

/** What the whole document tells about each of its pages. */
interface Context {
  previous?: Table; // at the end of the page before, for the table that may go on

  bodySize: number;
  headings: number[]; // the sizes of the titles, largest first
  words: Set<string>;
  outline: Map<string, number>; // the depth of each bookmark, from 1
  stamps: Sketch["lines"]; // the large texts that are at the same place of many pages
}

/** What the drawings of a page tell about its texts. */
interface PageContext extends Context {
  order: Map<Box, number>; // of the drawings, from back to front
  cards: Box[]; // the drawings behind texts
}

/** What lies on a part of a page. */
interface Content {
  pieces: Piece[];
  blocks: Block[]; // the pictures
  panels: Panel[];
  rules: Rule[];
}

function region(content: Content, area: Box, context: PageContext): Block[] {
  const { panels, rules } = content;
  let { pieces, blocks } = content;
  const items: Block[] = [];
  const within = { ...context, previous: undefined };
  let freeRules = rules;
  let freePanels = panels;

  const inside = (box: Box, isCell = true): Content => ({
    pieces: pieces.flatMap((piece) => cutAt(piece, box)),
    blocks: blocks.filter((block) => holds(box, middle(block.box))),
    panels: freePanels.filter((panel) => holds(box, middle(panel.box)) && width(panel.box) < width(box) - 6),
    rules: freeRules.filter((rule) => (rule.flat ? holds(grow(box, 1, -3), [(rule.from + rule.to) / 2, rule.at]) && rule.to - rule.from < width(box) - 6 : !isCell && rule.at > box[0] + 3 && rule.at < box[2] - 3 && rule.from > box[1] - 1 && rule.to < box[3] + 1)),
  });
  const take = (box: Box): void => {
    // The words of a line that are beyond its edges stay.
    pieces = pieces.flatMap((piece) => (holds(box, middle(piece.box)) && cutAt(piece, box).length ? [...cutAt(piece, [-Infinity, box[1], box[0], box[3]]), ...cutAt(piece, [box[2], box[1], Infinity, box[3]])] : [piece]));
    blocks = blocks.filter((block) => !holds(box, middle(block.box)));
    freePanels = freePanels.filter((panel) => !holds(grow(box, 2), middle(panel.box)));
    freeRules = freeRules.filter((rule) => !holds(grow(box, 3), rule.flat ? [(rule.from + rule.to) / 2, rule.at] : [rule.at, (rule.from + rule.to) / 2]));
  };

  // Tables drawn with lines, from the largest: the others may be inside its cells.
  const grids = gridOf(rules).filter(({ box, cells }) => pieces.some((piece) => holds(box, middle(piece.box))) || cells.every(({ borders: { top, right, bottom, left } }) => top && right && bottom && left));
  const frames = panels.filter((panel) => isFrame(panel, panels, pieces, rules) || isBlank(panel, [...blocks, ...pieces].map(({ box }) => box).concat(context.cards))).map((panel) => ({ box: panel.box, panel }));
  // A table goes before the box that is its outline.
  const sizeOf = (container: { box: Box; grid?: Grid }): number => width(container.box) * height(container.box) * (container.grid ? 1.02 : 1);
  const containers = [...grids.map((grid) => ({ box: grid.box, grid })), ...frames].toSorted((a, b) => sizeOf(b) - sizeOf(a));
  const done: Box[] = [];
  for (const container of containers) {
    if (done.some((box) => meet(grow(box, -1), grow(container.box, -1)))) continue;
    done.push(container.box);
    if ("grid" in container) {
      const textsIn = (box: Box): Piece[] => inside(box).pieces;
      const rowed = splitRows(container.grid, textsIn), { unsure } = rowed, grid = joinCrossed(splitColumns(rowed.grid, textsIn, panels), pieces, rules);
      keepRanges(grid.cells.map(({ column, box }) => ({ column, pieces: textsIn(box) })));
      const cells: Cell[] = grid.cells.map((cell) => {
        const fill = panels.findLast((panel) => panel.fill && holds(grow(panel.box, 1), middle(cell.box)) && height(panel.box) < 1.5 * height(grid.box))?.fill;
        const blocks = region(inside(cell.box), cell.box, within), [only] = blocks;
        // A color that fills most of a cell, without a line around it, is the one of the cell.
        if (blocks.length === 1 && only!.kind === "table" && only!.frame && !only!.cells[0]!.borders.top && width(only!.box) * height(only!.box) > 0.5 * width(cell.box) * height(cell.box)) return { ...cell, fill: only!.cells[0]!.fill, blocks: only!.cells[0]!.blocks };
        return { ...cell, fill, blocks };
      });
      items.push({ kind: "table", box: grid.box, columns: grid.columns, rows: grid.rows, cells: alignCells(cells), frame: false, rtl: false, radius: 0, unsure });
    } else {
      const { box, panel } = container;
      const side = panel.border;
      // A thick line of another color along its left side.
      const bar = panels.find((other) => isBar(other) && near(other.box[1], box[1], 2) && near(other.box[3], box[3], 2) && other.box[2] > box[0] - 2 && other.box[0] < box[0] + 2);
      const line = rules.find((rule) => isEdge(rule, box));
      const left: Border | undefined = bar ? { color: bar.fill!, width: width(bar.box), dotted: false } : line && { color: line.color, width: line.width, dotted: line.dotted };
      const cell: Cell = { row: 0, column: 0, rowSpan: 1, columnSpan: 1, box, fill: panel.fill, borders: { ...(side && { top: side, right: side, bottom: side, left: side }), ...(left && { left }) }, blocks: region(inside(box, false), box, within) };
      items.push({ kind: "table", box, columns: [box[0], box[2]], rows: [box[1], box[3]], cells: [cell], frame: true, rtl: false, radius: panel.radius, order: context.order.get(panel.box) });
    }
    take(container.box);
  }
  const everything: Item[] = [...pieces.map((piece) => ({ box: piece.box, piece })), ...[...blocks, ...sideBySideFrames(items)].map((block) => ({ box: block.box, block }))];
  return flow(everything, area, { ...context, rules: freeRules.filter((rule) => rule.flat), panels: freePanels });
}

/** The part of a line that lies in a box, for lines that run over several cells. */
function cutAt(piece: Piece, box: Box): Piece[] {
  if (piece.baseline - 0.3 * piece.size < box[1] || piece.baseline - 0.3 * piece.size > box[3] || piece.box[0] > box[2] || piece.box[2] < box[0]) return [];
  // A word that goes a little over the edge stays whole.
  const places = words(piece).map((word) => word.box);
  const part = pieceOf(piece.glyphs.filter((glyph) => {
    const own = (glyph.left + glyph.right) / 2, [left, , right] = places.find((place) => own >= place[0] && own <= place[2]) ?? [own, 0, own];
    return (left + right) / 2 >= box[0] && (left + right) / 2 < box[2];
  }), piece.baseline, piece.size);
  return !part ? [] : part.glyphs.length === piece.glyphs.length ? [piece] : [{ ...part, justified: piece.justified }];
}

/** The rows of a table without lines between them: texts that face each other, with amounts, are on a row of their own. */
function splitRows(grid: Grid, textsIn: (box: Box) => Piece[]): { grid: Grid; unsure?: "rows" } {
  let unsure: "rows" | undefined;
  const bands = grid.rows.slice(1).map((bottom, row): number[] => {
    const own = grid.cells.filter((cell) => cell.row === row && cell.rowSpan === 1);
    const texts = own.map((cell) => textsIn(cell.box));
    const numbers = texts.map((column) => column.filter((piece) => VALUE.test(textOf(piece))).length);
    const lines: Piece[][][] = []; // the texts of each line in each column
    for (const [column, piece] of texts.flatMap((pieces, index) => pieces.map((each) => [index, each] as const)).toSorted(([, a], [, b]) => a.baseline - b.baseline)) {
      const last = lines.at(-1)?.flat()[0];
      if (!last || piece.baseline - last.baseline > 0.4 * piece.size) lines.push(own.map(() => []));
      lines.at(-1)![column]!.push(piece);
    }
    const counted = lines.filter((line) => line.some((cell, column) => cell.some((piece) => VALUE.test(textOf(piece))) && numbers[column]! > 1 && numbers[column]! >= 0.6 * texts[column]!.length));
    // A title over the titles of several columns has a row of its own.
    const under = lines.findIndex((line, index) => index > 0 && !line[0]!.length && lines[index - 1]!.flat().length === 1 && line.flat().length > 2 && line.filter((cell) => cell.length).length === 1);
    if (!counted.length && lines.length === 2 && under > 0) return [(Math.max(...lines[0]!.flat().map((piece) => piece.box[3])) + Math.min(...lines[1]!.flat().map((piece) => piece.box[1]))) / 2, bottom];
    if (counted.length < 2 || texts.filter((pieces) => pieces.length).length < 2) return [bottom];
    if (counted.filter((line) => line.filter((cell) => cell.length).length > 1).length < 0.7 * counted.length) {
      unsure = "rows";
      return [bottom];
    }
    const baseline = (line: Piece[][]): number => line.flat()[0]!.baseline;
    const usual = median(counted.slice(1).map((line, index) => baseline(line) - baseline(counted[index]!)));
    const hasFirst = counted.filter((line) => line[0]!.length).length > 0.7 * counted.length;
    /** Whether a line is the end of a text that starts above it. */
    const goesOn = (line: Piece[][], above: Piece[][]): boolean => !counted.includes(line) && !(lines.indexOf(line) < lines.indexOf(counted[0]!) && line.flat().length > above.flat().length) && line.every(([first], column) => {
      if (!first) return true;
      const last = above[column]!.at(-1), { box } = own[column]!;
      if (!last) return false;
      const side = Math.min(...texts[column]!.map((piece) => piece.box[0])) - box[0], room = box[2] - side - last.box[2];
      return (hasFirst && !line[0]!.length) || first.size < last.size - 0.5 || baseline(line) - baseline(above) < 0.85 * usual || words(first)[0]!.box[2] - first.box[0] + 0.25 * first.size > room;
    });
    const edges = lines.slice(1).flatMap((line, index) => (goesOn(line, lines[index]!) ? [] : [(Math.max(...lines[index]!.flat().map((piece) => piece.box[3])) + Math.min(...line.flat().map((piece) => piece.box[1]))) / 2]));
    return [...edges, bottom];
  });
  const place = (row: number): number => bands.slice(0, row).flat().length;
  const cells = grid.cells.flatMap((cell) => {
    if (cell.rowSpan > 1) return [{ ...cell, row: place(cell.row), rowSpan: place(cell.row + cell.rowSpan) - place(cell.row) }];
    const band = bands[cell.row]!;
    return band.map((bottom, index) => ({
      ...cell, row: place(cell.row) + index, box: [cell.box[0], band[index - 1] ?? cell.box[1], cell.box[2], bottom] as Box,
      borders: { ...cell.borders, top: index ? undefined : cell.borders.top, bottom: index < band.length - 1 ? undefined : cell.borders.bottom },
    }));
  });
  return { grid: { ...grid, rows: [grid.rows[0]!, ...bands.flat()], cells: cells.toSorted((a, b) => a.row - b.row || a.column - b.column) }, unsure };
}

/** The columns of a table without lines between them: numbers side by side, in most of the rows of one column that is drawn. */
function splitColumns(drawn: Grid, textsIn: (box: Box) => Piece[], panels: Panel[]): Grid {
  let grid = drawn;
  for (let column = drawn.columns.length - 2; column >= 0; column--) {
    const own = grid.cells.filter((cell) => cell.column === column && cell.columnSpan === 1).map((cell) => ({ cell, texts: textsIn(cell.box) }));
    const filled = own.filter(({ texts }) => texts.length);
    const counted = filled.filter(({ texts }) => texts.length > 1 && texts.every((piece) => VALUE.test(textOf(piece))) && spread(texts.map((piece) => piece.baseline)) < 0.4 * texts[0]!.size);
    if (counted.length < 3 || counted.length < 0.6 * filled.length) continue;
    const numbers = counted.flatMap(({ texts }) => texts), size = median(numbers.map((piece) => piece.size));
    const titles = filled.filter((row) => !counted.includes(row)).flatMap(({ texts }) => texts);
    const inner = gaps(numbers.map((piece) => piece.box), 0.6 * size).map(([from, to]) => {
      // The titles are wider than the numbers. The colors behind some numbers show the edge.
      const beside = titles.filter(({ box }) => !(box[0] < from && box[2] > to)).map((piece) => piece.box);
      const [free] = gaps([...numbers.map((piece) => piece.box), ...beside], 0.5).filter(([a, b]) => a < to && b > from).toSorted((a, b) => b[1] - b[0] - a[1] + a[0]);
      const edge = panels.flatMap(({ box, fill }) => (fill ? [box[0], box[2]] : [])).find((side) => side > from - 1 && side < to + 1);
      return edge ?? (free ? (free[0] + free[1]) / 2 : (from + to) / 2);
    });
    if (!inner.length || counted.filter(({ texts }) => texts.length === inner.length + 1).length < 0.6 * counted.length) continue;
    const edges = [grid.columns[column]!, ...inner, grid.columns[column + 1]!];
    const cells = grid.cells.flatMap((cell): Grid["cells"] => {
      if (cell.column > column) return [{ ...cell, column: cell.column + inner.length }];
      if (cell.column + cell.columnSpan <= column) return [cell];
      const found = own.find((other) => other.cell === cell);
      if (!found) return [{ ...cell, columnSpan: cell.columnSpan + inner.length }];
      const [only, ...others] = found.texts;
      const isTitle = only && !others.length && !VALUE.test(textOf(only)) && near(middle(only.box)[0], middle(cell.box)[0], size);
      // A text goes over the edges that it crosses.
      const kept = inner.filter((edge) => !isTitle && !found.texts.some(({ box }) => box[0] < edge - 1 && box[2] > edge + 1));
      const sides = [edges[0]!, ...kept, edges.at(-1)!];
      return sides.slice(1).map((right, index) => ({
        ...cell, column: column + edges.indexOf(sides[index]!), columnSpan: edges.indexOf(right) - edges.indexOf(sides[index]!), box: [sides[index]!, cell.box[1], right, cell.box[3]],
        borders: { ...cell.borders, left: index ? undefined : cell.borders.left, right: index < sides.length - 2 ? undefined : cell.borders.right },
      }));
    });
    grid = { ...grid, columns: grid.columns.toSpliced(column + 1, 0, ...inner), cells };
  }
  return grid;
}

/** A text that goes on into the next cells, where the line between them stops for it, has one cell. */
function joinCrossed(grid: Grid, pieces: Piece[], rules: Rule[]): Grid {
  const cells: Grid["cells"] = [];
  for (const cell of grid.cells) {
    const before = cells.at(-1), edge = cell.box[0], [, y] = middle(cell.box);
    const isOpen = before?.row === cell.row && before.rowSpan === 1 && cell.rowSpan === 1 && !rules.some((rule) => !rule.flat && near(rule.at, edge, 3) && rule.from < y && rule.to > y);
    if (isOpen && pieces.some(({ box }) => box[0] < edge - 1 && box[2] > edge + 1 && middle(box)[1] > cell.box[1] && middle(box)[1] < cell.box[3])) {
      cells[cells.length - 1] = { ...before!, columnSpan: before!.columnSpan + cell.columnSpan, box: union([before!.box, cell.box]), borders: { ...before!.borders, right: cell.borders.right } };
    } else cells.push(cell);
  }
  return { ...grid, cells };
}

/** Whether a color is behind one part of a page, with many lines that are not at the height of those beside it, as the texts of a table would be. */
function isSide({ box, fill }: Panel, pieces: Piece[]): boolean {
  const within = pieces.filter((piece) => holds(box, middle(piece.box)));
  const beside = pieces.filter((piece) => !holds(box, middle(piece.box)));
  const heights = within.map((piece) => piece.baseline).filter((baseline, index, all) => all.findIndex((other) => near(other, baseline, 1)) === index);
  return fill !== undefined && heights.length > 4 && height(box) > 150 && heights.filter((baseline) => beside.some((other) => near(other.baseline, baseline, 1))).length < 0.4 * heights.length;
}

/** Colors side by side, from the same top to the same bottom, are columns. */
function sideBySideFrames(items: Block[]): Block[] {
  const placed: Block[] = [];
  for (const item of items.toSorted((a, b) => a.box[0] - b.box[0])) {
    const row = placed.findIndex((other) => near(other.box[1], item.box[1], 2) && near(other.box[3], item.box[3], 2) && near(other.box[2], item.box[0], 3));
    if (item.kind !== "table" || !item.frame || row < 0) { placed.push(item); continue; }
    const before = placed[row]!, columns = before.kind === "columns" ? before.columns : [{ box: before.box, blocks: [before] }];
    if (before.kind === "table" && !before.frame) { placed.push(item); continue; }
    placed[row] = { kind: "columns", box: union([before.box, item.box]), columns: [...columns, { box: item.box, blocks: [item] }], lines: [], flowing: false };
  }
  return placed;
}

/** Whether a color is only a thick line. */
/** Whether a line is thick and goes along the whole left side of a box. */
const isEdge = (rule: Rule, box: Box): boolean => !rule.flat && rule.width >= 1.5 && near(rule.at, box[0], 3) && near(rule.from, box[1], 2) && near(rule.to, box[3], 2);
const isBar = ({ box, fill }: Panel): boolean => fill !== undefined && width(box) < 8 && height(box) > 2 * width(box);

/** Whether an outlined box is empty, to be filled in or for a signature. */
const isBlank = ({ box, fill, border }: Panel, others: Box[]): boolean => border !== undefined && !fill && width(box) > 20 && height(box) > 10 && !others.some((other) => meet(box, other));

/** Whether a colored or outlined box surrounds a text, and is not the color of a table row. */
function isFrame(panel: Panel, panels: Panel[], pieces: Piece[], rules: Rule[]): boolean {
  const { box } = panel;
  const within = pieces.filter((piece) => holds(box, middle(piece.box)));
  if (!within.length || (panel.border && !panel.fill && height(box) < 8)) return false;
  const beside = panels.some((other) => other !== panel && !isBar(other) && near(other.box[1], box[1], 2) && near(other.box[3], box[3], 2) && Math.min(Math.abs(other.box[0] - box[2]), Math.abs(box[0] - other.box[2])) < 6);
  const oneRow = spread(within.map((piece) => piece.baseline)) < 2;
  // A round outline around a word or two is no cell.
  if (oneRow && panel.border && !panel.fill && panel.radius > 0.3 * height(box) && within.every((piece) => piece.box[0] > box[0] && piece.box[2] < box[2])) return true;
  const more = pieces.some((piece) => !holds(box, middle(piece.box)) && piece.box[1] > box[1] - 3 * piece.size && piece.box[3] < box[3] + 3 * piece.size && within.some((own) => near(own.box[0], piece.box[0], 1) || near(own.box[2], piece.box[2], 1)));
  // A title that goes across a table has the height and the sides of the colors of another row.
  const asTall = panels.filter((other) => other !== panel && other.fill && near(height(other.box), height(box), 2) && Math.abs(other.box[1] - box[1]) < 6 * height(box) && other.box[0] > box[0] - 1 && other.box[2] < box[2] + 1);
  if (oneRow && asTall.some((other) => near(other.box[0], box[0], 1) && other.box[2] < box[2] - 3 && asTall.some((end) => near(end.box[1], other.box[1], 1) && near(end.box[2], box[2], 1)))) return false;
  // Lines from its texts to those beside it are between the rows of a table.
  if (!panel.border && rules.filter(({ flat, at, from, to }) => flat && at > box[1] + 3 && at < box[3] - 3 && near(from, box[0], 3) && to > box[2] + 20 && pieces.some((piece) => piece.box[0] > box[2] && piece.box[2] < to + 1 && piece.baseline < at && at - piece.baseline < 2 * piece.size)).length > 1) return false;
  // Texts beside it and colors that touch it above or below, as wide as it is, tell a cell of a column.
  if (isSide(panel, pieces)) return true;
  const inRow = pieces.some((piece) => !holds(box, middle(piece.box)) && near(piece.baseline, within[0]!.baseline, 1));
  const stacked = panels.some((other) => other !== panel && near(other.box[0], box[0], 1) && near(other.box[2], box[2], 1) && (near(other.box[1], box[3], 2) || near(other.box[3], box[1], 2)));
  return !beside && !(oneRow && ((within.length > 1 && more) || (inRow && (more || stacked))));
}

interface FlowContext extends PageContext {
  rules: Rule[];
  panels: Panel[];
}

const isPiece = (item: Item): item is Item & { piece: Piece } => item.piece !== undefined;

function flow(items: Item[], area: Box, context: FlowContext): Block[] {
  if (!items.length && !context.rules.length) return [];
  const whole = joinNotes(joinJustified(items)), page = textColumns(whole, context.rules);
  if (page) {
    const { top, bottom, gutters } = page;
    const within = (from: number, to: number, left = -Infinity, right = Infinity): Block[] => {
      const isIn = ([x, y]: [number, number]): boolean => x > left && x < right && y >= from && y < to;
      // A line just where the columns start is above them all.
      const own = whole.filter(({ box }) => isIn(middle(box))), rules = context.rules.filter(({ from: start, to: end, at }) => (at === top ? to === top : isIn([(start + end) / 2, at])));
      const place: Box = [Math.max(area[0], left), Math.max(area[1], from), Math.min(area[2], right), Math.min(area[3], to)];
      return flow(own, place, { ...context, rules, previous: from === -Infinity ? context.previous : undefined });
    };
    return [...within(-Infinity, top), columnsOf(whole.filter(({ box }) => middle(box)[1] >= top && middle(box)[1] < bottom), gutters, area, (_, [left, , right]: Box, index) => within(top, bottom, index ? left - 1 : -Infinity, index < gutters.length ? right : Infinity)), ...within(bottom, Infinity)];
  }
  const { left: outside, tables: open } = openTables(joinLists(whole), context);
  const tables = open.map((table) => (table.kind === "table" ? withPictures(withDrawings(table, outside.flatMap(({ block }) => (block?.kind === "picture" ? [block] : []))), outside.flatMap(({ block }) => block ?? []), context.rules) : table));
  const placed = new Set(tables.flatMap((table) => (table.kind === "table" ? table.cells.flatMap((cell) => cell.blocks) : [])));
  const left = outside.filter(({ block }) => !block || !placed.has(block));
  let rest: Item[] = joinMarkers(left).concat(tables.map((block) => ({ box: block.box, block })));
  const separators = context.rules.filter((rule) => rule.to - rule.from > 30 && holds(grow(area, 1), [(rule.from + rule.to) / 2, rule.at]) && !tables.some((table) => holds(grow(table.box, 5), [(rule.from + rule.to) / 2, rule.at])));
  rest = rest.concat(separators.map((rule) => {
    const box: Box = [rule.from, rule.at - rule.width / 2, rule.to, rule.at + rule.width / 2];
    return { box, block: { kind: "separator", box, border: { color: rule.color, width: rule.width, dotted: rule.dotted } } };
  }));
  const below = { ...context, rules: [], previous: undefined };
  const blocks: Block[] = [];
  let single: Item[] = [];
  const flush = () => {
    if (single.length) blocks.push(...stack(single, area, context));
    single = [];
  };
  for (const { bands, gutters } of sections(rest, area, context.bodySize)) {
    const inside = bands.flat();
    const rows = new Set(inside.filter(isPiece).map((item) => Math.round(item.piece.baseline / 3)));
    const inner = [-Infinity, ...gutters.map(([from]) => from), Infinity];
    // A line or a thin shape beside a text is not a column.
    const thin = inner.slice(1).some((edge, index) => inside.filter((item) => middle(item.box)[0] > inner[index]! && middle(item.box)[0] < edge).every(({ block, box }) => block?.kind === "separator" || (block?.kind === "picture" && block.shape && height(box) < 10)));
    if (!gutters.length || thin || isScattered(inside, gutters) || (inside.every(isPiece) && rows.size < 2)) {
      single.push(...inside);
      continue;
    }
    flush();
    blocks.push(columnsOf(inside, gutters, area, (own, place) => flow(own, place, below)));
  }
  flush();
  return blocks.reduce(besidePicture, blocks);
}

/** The texts just after a small picture, as high as it, like a name after its logo, are beside it. */
function besidePicture(blocks: Block[], picture: Block): Block[] {
  const [left, top, right, bottom] = picture.box;
  if (picture.kind !== "picture" || right - left < 10 || right - left > 150 || bottom - top < 10 || bottom - top > 100) return blocks;
  const level = blocks.filter((block) => block !== picture && block.box[1] < bottom - 1 && block.box[3] > top + 1);
  if (!level.length || !level.every(({ kind, box }) => kind === "paragraph" && box[0] > right - 1 && box[0] < right + 40 && middle(box)[1] > top && middle(box)[1] < bottom)) return blocks;
  const beside: Columns = { kind: "columns", box: union([picture, ...level].map((block) => block.box)), columns: [{ box: picture.box, blocks: [picture] }, { box: union(level.map((block) => block.box)), blocks: level }], lines: [], flowing: false };
  return blocks.flatMap((block) => (block === picture ? [beside] : level.includes(block) ? [] : [block]));
}

/** The drawings on a table are in its cells. Those after all the texts of a last column, like bars that show its numbers, have a column of their own. */
function withDrawings(drawn: Table, pictures: Picture[]): Table {
  // They may stand after its last column, one for each row.
  const rowOf = ({ box }: Block): number => drawn.rows.findLastIndex((edge) => edge < middle(box)[1]);
  const after = pictures.filter(({ box }) => box[0] > drawn.box[2] - 2 && box[0] < drawn.box[2] + 60 && middle(box)[1] > drawn.box[1] && middle(box)[1] < drawn.box[3]);
  const goesOn = after.length > 1 && new Set(after.map(rowOf)).size === after.length && spread(after.map(({ box }) => box[0])) < 6;
  const right = goesOn ? Math.max(...after.map(({ box }) => box[2])) + 3 : drawn.box[2], wide = (box: Box): Box => (near(box[2], drawn.box[2], 0.1) ? [box[0], box[1], right, box[3]] : box);
  const table: Table = { ...drawn, box: wide(drawn.box), columns: [...drawn.columns.slice(0, -1), right], cells: drawn.cells.map((cell) => ({ ...cell, box: wide(cell.box) })) };
  const inside = pictures.filter(({ box }) => holds(table.box, middle(box)));
  if (!inside.length) return drawn;
  const { columns } = table, last = columns.length - 2, texts = table.cells.filter((cell) => cell.column + cell.columnSpan - 1 === last).flatMap((cell) => cell.blocks.map((block) => block.box[2]));
  const start = Math.min(...inside.map(({ box }) => box[0])), end = Math.max(columns[last]!, ...texts), isApart = start > end + 3;
  const edges = isApart ? [...columns.slice(0, -1), (start + end) / 2, columns.at(-1)!] : columns;
  const cells = table.cells.flatMap((cell): Cell[] => {
    const isLast = isApart && cell.column + cell.columnSpan - 1 === last;
    const own: Cell = isLast ? { ...cell, box: [cell.box[0], cell.box[1], edges.at(-2)!, cell.box[3]] } : cell;
    return isLast ? [own, { ...cell, column: last + 1, columnSpan: 1, box: [edges.at(-2)!, cell.box[1], cell.box[2], cell.box[3]], blocks: [] }] : [own];
  });
  return { ...table, columns: edges, cells: cells.map((cell) => {
    const own = inside.filter((picture) => holds(cell.box, middle(picture.box)));
    return own.length ? { ...cell, blocks: [...cell.blocks, ...own].toSorted((a, b) => a.box[1] - b.box[1]) } : cell;
  }) };
}

/** The pictures on the left of a table, one beside each of some rows, are its first column. The lines between its rows may start under them. */
function withPictures(table: Table, blocks: Block[], rules: Rule[]): Table {
  const { box: [left, , right] } = table;
  const beside = blocks.filter(({ kind, box }) => (kind === "picture" || kind === "table") && box[2] < left + 2 && box[1] < table.box[3] && box[3] > table.box[1]);
  if (!beside.length) return table;
  // They may be taller than the texts of the first row and of the last one.
  const [top, bottom] = [Math.min(table.box[1], ...beside.map(({ box }) => box[1])), Math.max(table.box[3], ...beside.map(({ box }) => box[3]))], rows = [top, ...table.rows.slice(1, -1), bottom];
  const rowOf = ({ box }: Block): number => rows.findLastIndex((edge) => edge < middle(box)[1]);
  const lines = rules.filter(({ flat, to, at }) => flat && near(to, left, 3) && rows.some((edge) => near(edge, at, 2)));
  const isIn = (block: Block): boolean => block.box[1] > rows[rowOf(block)]! - 2 && block.box[3] < rows[rowOf(block) + 1]! + 2 && left - block.box[2] < 60;
  if (new Set(beside.map(rowOf)).size < beside.length || !beside.every(isIn) || (!lines.length && beside.length < 2)) return table;
  const start = Math.min(...beside.map(({ box }) => box[0] - 3), ...lines.map(({ from }) => from));
  const cells = rows.slice(1).map((edge, row): Cell => {
    const line = lines.find(({ at }) => near(at, edge, 2));
    return { row, column: 0, rowSpan: 1, columnSpan: 1, box: [start, rows[row]!, left, edge], borders: { bottom: line && { color: line.color, width: line.width, dotted: line.dotted } }, blocks: beside.filter((block) => rowOf(block) === row) };
  });
  return { ...table, box: [start, top, right, bottom], columns: [start, ...table.columns], rows, cells: [...cells, ...table.cells.map((cell) => ({ ...cell, column: cell.column + 1, box: [cell.box[0], rows[cell.row]!, cell.box[2], rows[cell.row + cell.rowSpan]!] as Box }))].toSorted((a, b) => a.row - b.row || a.column - b.column) };
}

/** Items side by side, on the two sides of each empty strip. */
function columnsOf(inside: Item[], gutters: [number, number][], area: Box, blocksIn: (own: Item[], place: Box, index: number) => Block[]): Columns {
  const box = union(inside.map((item) => item.box));
  const edges = [-Infinity, ...gutters.map(([from, to]) => (from + to) / 2), Infinity];
  const columns = edges.slice(1).map((edge, index) => {
    const own = inside.filter((item) => { const [x] = middle(item.box); return x > edges[index]! && x < edge; });
    const place: Box = [index ? gutters[index - 1]![1] : Math.min(area[0], box[0]), box[1], index < gutters.length ? gutters[index]![0] : Math.max(area[2], box[2]), box[3]];
    return { box: [Math.min(...own.map((item) => item.box[0])), box[1], Math.max(...own.map((item) => item.box[2])), box[3]] as Box, blocks: blocksIn(own, place, index) };
  });
  // A long line may go over the next column, but the column does not.
  const ends = columns.map((column, index) => Math.min(column.box[2], (columns[index + 1]?.box[0] ?? Infinity) - 6));
  const flowing = columns.every((column) => {
    const texts = column.blocks.filter((block) => block.kind === "paragraph"), lines = texts.flatMap((text) => text.lines.map((line) => plain(line)));
    return (texts.some((text) => text.wraps) || isMostly(lines.filter((line) => INDEXED.test(line)).length, lines.length)) && height(column.box) > 90;
  }) && spread(columns.map((column, index) => ends[index]! - column.box[0])) < 0.25 * width(area);
  if (flowing) for (const [index, column] of columns.entries()) column.box[2] = ends[index]!;
  return { kind: "columns", box, columns, lines: [], flowing };
}

/** The columns of a page with lines of a text in each, whatever else stands in them, and how far down they go. The rows of a table have texts too, but these start at the same heights. */
function textColumns(items: Item[], rules: Rule[]): { top: number; bottom: number; gutters: [number, number][] } | undefined {
  const texts = items.filter(isPiece), boxes = [...items.map(({ box }) => box), ...rules.map(({ from, to, at }): Box => [from, at, to, at])];
  /** The lines of a text: several words, and another line just above or below. */
  const goesOn = ({ piece, box }: { piece: Piece; box: Box }, among: typeof texts): boolean => among.some((other) => other.piece !== piece && other.piece.size > piece.size - 0.3 && near(other.box[0], box[0], piece.size) && Math.abs(other.piece.baseline - piece.baseline) < 2 * piece.size);
  const lines = texts.filter((item) => textOf(item.piece).split(" ").length > 4 && goesOn(item, texts));
  const starts = texts.map(({ box }) => box[0]).filter((start, index, all) => all.findIndex((other) => near(other, start, 1)) === index && all.filter((other) => near(other, start, 1)).length > 2);
  /** What is far above all the lines of the columns, like the end of a wide text, is not in them, nor is a title or a note under them all. */
  const withoutEnds = (top: number, bottom: number, inside: (Item & { piece: Piece })[]): [number, number, (Item & { piece: Piece })[]] => {
    const own = inside.filter((item) => goesOn(item, inside.filter((other) => lines.includes(other)))), all = inside.toSorted((a, b) => a.box[1] - b.box[1]);
    if (!own.length) return [top, bottom, inside];
    const [from, to] = [Math.min(...own.map(({ box }) => box[1])), Math.max(...own.map(({ box }) => box[3]))], size = median(own.map(({ piece }) => piece.size));
    for (const [index, { box }] of all.entries()) {
      const above = Math.max(-Infinity, ...all.slice(0, index).map((item) => item.box[3]));
      if (above === -Infinity) continue;
      if (box[1] <= from && box[1] - above > 1.6 * size) top = (above + box[1]) / 2;
      if (above >= to && box[1] - above > 0.5 * size) { bottom = (above + box[1]) / 2; break; }
    }
    return [top, bottom, inside.filter(({ box }) => box[1] >= top - 0.5 && box[3] <= bottom + 0.5)];
  };
  const found = starts.flatMap((start) => {
    const isAcross = (box: Box): boolean => box[0] < start - 2 && box[2] > start - 8;
    const across = boxes.filter(isAcross).toSorted((a, b) => a[1] - b[1]);
    const bands = [-Infinity, ...across.map((box) => box[3])].map((_, index, all) => ({ top: Math.max(...all.slice(0, index + 1)), bottom: across[index]?.[1] ?? Infinity }));
    return bands.flatMap((band) => {
      let { top, bottom } = band;
      let inside = texts.filter(({ box }) => box[1] >= top - 0.5 && box[3] <= bottom + 0.5);
      [top, bottom, inside] = withoutEnds(top, bottom, inside);
      const sides = [inside.filter(({ box }) => box[0] < start - 2), inside.filter(({ box }) => box[0] >= start - 2)];
      const counts = sides.map((side) => side.filter((item) => lines.includes(item)).length);
      if (Math.min(...counts) < 2 || counts[0]! + counts[1]! < 7) return [];
      // Where a text starts, after a space.
      const heads = sides.map((side) => {
        const heights = side.map(({ piece }) => piece.baseline).toSorted((a, b) => a - b), { size } = side[0]!.piece;
        return heights.filter((at, index) => index > 0 && at - heights[index - 1]! > 1.5 * size);
      });
      const least = Math.min(...heads.map((side) => side.length)), shared = heads[0]!.filter((at) => heads[1]!.some((other) => near(at, other, 2))).length;
      if (least > 1 && shared >= 0.5 * least) return [];
      return [{ top, bottom, gutter: [Math.max(...sides[0]!.map(({ box }) => box[2])), start] as [number, number], height: Math.min(bottom, Math.max(...inside.map(({ box }) => box[3]))) - Math.max(top, Math.min(...inside.map(({ box }) => box[1]))) }];
    });
  }).toSorted((a, b) => b.height - a.height);
  const [first] = found;
  if (!first) return undefined;
  const gutters = found.filter(({ top, bottom }) => top === first.top && bottom === first.bottom).map(({ gutter }) => gutter).toSorted((a, b) => a[1] - b[1]);
  return { top: first.top, bottom: first.bottom, gutters };
}

/** Whether the texts on the right are far from each other, each beside a line on the left, like the dates in the story of a career. They go with these lines. */
function isScattered(items: Item[], gutters: [number, number][]): boolean {
  if (gutters.length > 1) return false;
  const [from] = gutters[0]!, right = items.filter((item) => item.box[0] > from).toSorted((a, b) => a.box[1] - b.box[1]), left = items.filter((item) => item.box[0] <= from);
  if (!right.every(isPiece) || left.length < 2 * right.length) return false;
  return right.every(({ piece, box }, index) => textOf(piece).split(" ").length < 5 && (!index || box[1] - right[index - 1]!.box[3] > 1.5 * piece.size)
    && left.some((other) => other.piece && near(other.piece.baseline, piece.baseline, 1) && near(other.piece.size, piece.size, 0.6)));
}

/** Short notes in brackets at the end of several lines, like "(2 marks)", are no column: they go with the text of their line. */
function joinNotes(items: Item[]): Item[] {
  const NOTE = /^[([][^()[\]]{1,20}[)\]]$/;
  const rows = rowsOf(items).filter((row) => row.length === 2 && NOTE.test(textOf(row[1]!.piece!)) && !VALUE.test(textOf(row[1]!.piece!)) && !VALUE.test(textOf(row[0]!.piece!)));
  const joined = new Map<Item, Item | undefined>();
  for (const [text, note] of rows as [Item & { piece: Piece }, Item & { piece: Piece }][]) {
    if (rows.filter(([, other]) => near(other!.box[2], note.box[2], 1)).length < 2) continue;
    const piece = joinRow([text.piece, note.piece]);
    joined.set(text, { box: piece.box, piece }).set(note, undefined);
  }
  return items.flatMap((item) => (joined.has(item) ? joined.get(item) ?? [] : [item]));
}

/** The parts of the width that no item covers. */
function gaps(boxes: Box[], least: number): [number, number][] {
  const free: [number, number][] = [];
  let edge = Infinity;
  for (const box of boxes.toSorted((a, b) => a[0] - b[0])) {
    if (box[0] - edge >= least) free.push([edge, box[0]]);
    edge = edge === Infinity ? box[2] : Math.max(edge, box[2]);
  }
  return free;
}

/** Bands of the page from top to bottom, together as long as the same empty strips cross them. */
function sections(items: Item[], area: Box, bodySize: number): { bands: Item[][]; gutters: [number, number][] }[] {
  const bands: Item[][] = [];
  let bottom = -Infinity;
  for (const item of items.toSorted((a, b) => a.box[1] - b.box[1])) {
    if (item.box[1] >= bottom - 0.5) bands.push([]);
    bands.at(-1)!.push(item);
    bottom = Math.max(bottom, item.box[3]);
  }
  const found: { bands: Item[][]; gutters: [number, number][] }[] = [];
  let index = 0;
  while (index < bands.length) {
    const group = [bands[index]!];
    // A small text on a ground may stand closer to the text beside it.
    const isLabel = bands[index]!.some(({ block, box }) => block?.kind === "table" && block.frame && height(box) < 30);
    let gutters = gaps(bands[index]!.map((item) => item.box), isLabel ? 3 : 9);
    index++;
    const [only] = group[0]!, following = bands[index];
    // The first line of the column on the right may be a little higher than the other columns.
    if (!gutters.length && only!.piece && isRtl(only!.piece.glyphs) !== true && following) {
      const [last] = gaps(following.map((item) => item.box), 9).slice(-1);
      if (last && only!.box[0] > last[1] - 9 && Math.min(...following.map((item) => item.box[1])) - only!.box[3] < 0.6 * only!.piece.size) gutters = [last];
    }
    while (gutters.length && index < bands.length) {
      const band = bands[index]!, all = [...group.flat(), ...band];
      const wide = gaps(all.map((item) => item.box), 9);
      // A long line may end just before the next column, where many lines start, or even in its first word.
      const kept = wide.length || group.length < 3 ? wide : gutters.flatMap(([, start]) => {
        const next = Math.min(...all.map((item) => item.box[0]).filter((left) => left > start - 1));
        if (items.filter((item) => near(item.box[0], next, 0.5)).length < 3) return [];
        const beside = all.filter((item) => item.box[0] > next - 0.5);
        const ended = all.map(({ box }): Box => (box[0] < next - 2 && box[2] > next - 2 && beside.some((other) => near(other.box[1], box[1], 2) && other.box[0] < box[2] + 6) ? [box[0], box[1], next - 2, box[3]] : box));
        return gaps(ended, 2).filter(([, to]) => to === next);
      });
      const previous = Math.max(...group.at(-1)!.map((item) => item.box[3])), top = Math.min(...band.map((item) => item.box[1]));
      const oneSided = gaps(band.map((item) => item.box), 9).length === 0;
      const far = top - previous > (oneSided ? 1.6 : 4) * Math.max(...band.map((item) => item.piece?.size ?? 10));
      // A wide text ends the columns. So does a large space above a text that is on one side only, and a title between the two ends of the line above it.
      const [title] = band, isTitle = band.length === 1 && title!.piece && near(middle(title!.box)[0], middle(area)[0], 2) && gutters.some(([from, to]) => holds([title!.box[0], 0, title!.box[2], 2], [(from + to) / 2, 1])) && title!.piece.size > 1.1 * bodySize;
      if (!kept.length || isTitle || (far && oneSided) || (group.length < 2 && oneSided && kept.length > gutters.length)) break;
      gutters = kept;
      group.push(band);
      index++;
    }
    // A title under the first column, before a text that goes across the page, is the one of this text.
    const [title, ...more] = group.at(-1)!, sizes = group.flat().flatMap((item) => (item.piece ? [item.piece.size] : []));
    if (index < bands.length && group.length > 2 && !more.length && title!.piece && title!.box[2] < gutters[0]?.[0]! && title!.piece.size > 1.1 * median(sizes)) { group.pop(); index--; }
    found.push({ bands: group, gutters });
  }
  return found;
}

/** Lines with wide spaces between their words, to end where the lines around them do, are whole again. Two columns that are close to each other are cut apart. */
function joinJustified(items: Item[]): Item[] {
  type Text = Item & { piece: Piece };
  const texts = items.filter(isPiece);
  /** The places where three texts or more start, or end. */
  const often = (places: number[]): number[] => places.filter((place, index) => places.findIndex((other) => near(other, place, 1)) === index && places.filter((other) => near(other, place, 1)).length > 2);
  const [starts, ends] = [often(texts.map(({ box }) => box[0])), often(texts.map(({ box }) => box[2]))];
  let pieces = texts.flatMap((item): Text[] => {
    const parts = cut(item.piece.glyphs, item.piece.baseline, item.piece.size, (gap, left, right) => gap > 0.6 * item.piece.size && ends.some((end) => near(end, left, 1)) && starts.some((start) => near(start, right, 1)));
    return parts.length > 1 ? parts.map((piece) => ({ box: piece.box, piece })) : [item];
  });
  const spans = starts.flatMap((start) => ends.map((end) => [start, end] as const)).filter(([start, end]) => end - start > 60).toSorted((a, b) => a[1] - a[0] - b[1] + b[0]);
  for (const [start, end] of spans) {
    const inside = pieces.filter(({ box, piece }) => box[0] > start - 1 && box[0] < end && box[2] < end + 1 && piece.size < 30);
    const rows = [...Map.groupBy(inside, ({ piece }) => Math.round(piece.baseline)).values()].filter((row) => near(Math.max(...row.map(({ box }) => box[2])), end, 1));
    const wordsOf = (row: Text[]): Box[] => row.flatMap(({ piece }) => words(piece)).map((word) => word.box);
    const spaces = (row: Text[]): number[] => gaps(wordsOf(row), 0).map(([from, to]) => to - from);
    const even = rows.filter((row) => near(Math.min(...row.map(({ box }) => box[0])), start, 1) && spaces(row).length > 1 && spread(spaces(row)) < 0.12 * row[0]!.piece.size);
    // Few spaces of a text are above each other, all those of a table are.
    if (even.length < 3 || 2 * gaps(even.flatMap(wordsOf), 2.2).length >= median(even.map((row) => spaces(row).length))) continue;
    for (const [item] of even) item!.piece.justified = true;
    for (const row of rows) {
      // The first line of a paragraph may start a little further.
      if (row.length < 2 || Math.min(...row.map(({ box }) => box[0])) > start + 3 * row[0]!.piece.size || spread(spaces(row)) > 0.12 * row[0]!.piece.size) continue;
      const piece: Piece = { ...joinRow(row.map((item) => item.piece), " "), justified: true };
      pieces = pieces.flatMap((item) => (item === row[0] ? [{ box: piece.box, piece }] : row.includes(item) ? [] : [item]));
    }
  }
  return [...items.filter((item) => !isPiece(item)), ...pieces];
}

/** A bullet or a number goes with the text beside it. */
function joinMarkers(items: Item[]): Item[] {
  const joined = new Map<Item, Item | undefined>();
  const texts = items.filter(isPiece).toSorted((a, b) => a.box[0] - b.box[0]);
  const marks = (text: string): boolean => BULLET.test(text) || NUMBERED.test(text);
  const isNumber = (piece: Piece): boolean => /^\d+$/.test(textOf(piece)); // of an axis or a row: it marks no other number
  for (const item of texts) {
    const { piece } = item;
    const beside = texts.filter((other) => other !== item && near(other.piece.baseline, piece.baseline, 0.25 * piece.size));
    const right = marks(textOf(piece)) ? beside.find((other) => other.box[0] > item.box[2]) : undefined;
    const left = marks(inOrder(piece.glyphs, true).map((glyph) => glyph.text).join("")) ? beside.findLast((other) => other.box[2] < item.box[0] && isRtl(other.piece.glyphs)) : undefined;
    const next = left ?? right;
    if (!next || joined.has(item) || joined.has(next) || (isNumber(piece) && isNumber(next.piece)) || Math.max(next.box[0] - item.box[2], item.box[0] - next.box[2]) > 4 * piece.size) continue;
    const whole = joinRow([piece, next.piece]);
    joined.set(item, { box: whole.box, piece: whole }).set(next, undefined);
  }
  return items.flatMap((item) => (joined.has(item) ? joined.get(item) ?? [] : [item]));
}

/** Texts at the same height, with a tab or a space between them. */
function joinRow(row: Piece[], sign: "\t" | " " = "\t"): Piece {
  const [first, ...others] = row.toSorted((a, b) => a.box[0] - b.box[0]);
  let joined = first!;
  for (const piece of others) {
    const { right, style, text } = joined.glyphs.at(-1)!;
    // The space after a line to write on has no line.
    const tab: Glyph = { text: sign, left: right, right: piece.box[0], style: text === FIELD ? { ...style, underline: false } : style, drop: 0 };
    joined = { glyphs: [...joined.glyphs, tab, ...piece.glyphs], baseline: joined.baseline, size: Math.max(joined.size, piece.size), box: union([joined.box, piece.box]), tabs: sign === " " ? joined.tabs : [...joined.tabs, { from: right, at: piece.box[0], align: "left" }] };
  }
  return joined;
}

const VALUE = /^[-+(]?\s*(?:[€$£¥]|EUR|USD|GBP|CHF)?\s*[-+]?\d[\d\s.,:/\u00a0\u202f'-]*\)?\s*(?:[€$£¥%]|EUR|USD|GBP|CHF|[a-zA-Z]{1,3})?$/;

const AMOUNT = /(^|\s)[-(]?[€$£¥]?\d[\d.,\s'\u2019]*[.,]\d{2}\)?\s*[€$£¥]?$/;

/** The number at the start of a clause ("1.2") goes with its text, and so do the marks of a list, before tables are looked for: they are no column. In a row of a table there are other texts. */
function joinLists(items: Item[]): Item[] {
  const rows = rowsOf(items);
  const isListed = (row: Item[]): boolean => row.slice(0, -1).every((item, index) => {
    const mark = textOf(item.piece!);
    return (BULLET.test(mark) || (NUMBERED.test(mark) && !/^\d+$/.test(mark))) && row[index + 1]!.box[0] - item.box[2] < 5 * item.piece!.size;
  }) && !VALUE.test(textOf(row.at(-1)!.piece!));
  const joined = new Map<Item, Item | undefined>();
  for (const [index, row] of rows.entries()) {
    const beside = [rows[index - 1], rows[index + 1]].filter((other) => other && Math.abs(other[0]!.piece!.baseline - row[0]!.piece!.baseline) < 2.5 * row[0]!.piece!.size);
    if (row.length < 2 || !isListed(row) || !beside.every((other) => isListed(other!))) continue;
    const piece = joinRow(row.map((item) => item.piece!));
    for (const item of row) joined.set(item, item === row[0] ? { box: piece.box, piece } : undefined);
  }
  return items.flatMap((item) => (joined.has(item) ? joined.get(item) ?? [] : [item]));
}

/** The texts, line by line, from left to right. */
function rowsOf(items: Item[]): Item[][] {
  const rows: Item[][] = [];
  for (const item of items.filter(isPiece).toSorted((a, b) => a.piece.baseline - b.piece.baseline || a.box[0] - b.box[0])) {
    const last = rows.at(-1)?.[0]?.piece;
    if (last && near(last.baseline, item.piece.baseline, 0.3 * item.piece.size)) rows.at(-1)!.push(item);
    else rows.push([item]);
  }
  return rows.map((row) => row.toSorted((a, b) => a.box[0] - b.box[0]));
}

/** Tables without lines: rows whose texts are above each other. Columns of the page that each hold a table are kept as columns. */
function openTables(items: Item[], context: FlowContext): { left: Item[]; tables: Block[] } {
  const others = items.filter((item) => !isPiece(item));
  const rows = rowsOf(items), around = items.map((item) => item.box);
  const tables: Block[] = [];
  const taken = new Set<Item>();
  const between = (row: Item[]): [number, number][] => gaps(row.map((item) => item.box), 0);
  const baseline = (row: Item[]): number => row[0]!.piece!.baseline;
  const hasKey = (row: Item[]): boolean => row.some((item) => isKey(item.piece!) && !item.piece!.glyphs.some((glyph) => glyph.isState));
  const boxes = (row: Item[]): Box[] => row.flatMap((item) => (hasField(item.piece!) ? [item.box] : words(item.piece!).map((word) => word.box)));
  /** Whether a row is too far below the last one of a group, or beyond something else. */
  const isApart = (row: Item[], above: Item[], pitches: number[], covered: Box[]): boolean => {
    if (hasKey(row) !== hasKey(above)) return true;
    const pitch = baseline(row) - baseline(above), all = [...row, ...above].map((item) => item.box);
    // A line from side to side between two rows keeps them together.
    const isRuled = row.length > 1 && above.length > 1 && context.rules.some(({ from, to, at }) => at > baseline(above) && at < baseline(row) && all.every((box) => box[0] > from - 3 && box[2] < to + 3));
    return pitch > Math.max((isRuled ? 6 : 3.4) * Math.max(...row.map((item) => item.piece!.size)), 2 * median([...pitches, 0]))
      || others.some((other) => other.box[1] < baseline(row) && other.box[3] > baseline(above) && meet(other.box, grow(union(covered), 2, 50)));
  };
  const keep = (group: Item[][], table: Block): void => {
    tables.push(table);
    for (const item of group.flat()) taken.add(item);
  };
  let index = 0;
  // The lines of a table can be drawn cell by cell.
  const lines = context.rules.filter((rule) => rule.flat).map((rule) => {
    const beside = context.rules.filter((other) => other.flat && near(other.at, rule.at, 0.5)), [from, to] = [Math.min(...beside.map((other) => other.from)), Math.max(...beside.map((other) => other.to))];
    return beside.reduce((sum, other) => sum + other.to - other.from, 0) > to - from - 2 ? { at: rule.at, from, to } : rule;
  });
  const further = context.previous && goesOn(context.previous);
  if (further) {
    keep(further.group, further.table);
    index = further.group.length;
  }
  while (index < rows.length) {
    const start = index++;
    if (!between(rows[start]!).length || hasKey(rows[start]!)) continue;
    let { group, gutters } = grown(start);
    let strip = betweenColumns(group);
    // The lines above a table, like an address in two parts, may stand in the wrong columns: the table starts where there are more.
    for (let next = start + 1; !strip && next < start + Math.min(group.length, 8); next++) {
      if (rows[next]!.length <= Math.max(...rows.slice(start, next).map((row) => row.length))) continue;
      const other = grown(next);
      if (other.gutters.length <= gutters.length || other.group.length < Math.max(3, 0.6 * (group.length - next + start))) continue;
      const above = rows.slice(start, next);
      while (above.at(-1)!.length < 2 && above.length > 1) above.pop();
      const table = tableOf(above, between(above.reduce((a, b) => (b.length > a.length ? b : a))), context, around);
      if (table && above.every((row) => row.length > 1)) keep(above, table);
      index = next;
      ({ group, gutters } = other);
      strip = betweenColumns(group);
      break;
    }
    const first = index === start + 1 ? start : index;
    if (strip) {
      const [from, to] = strip;
      const clear = (row: Item[]): boolean => boxes(row).every((box) => box[2] <= from + 0.1 || box[0] >= to - 0.1);
      let [top, bottom] = [first, first + group.length];
      while (top > 0 && !taken.has(rows[top - 1]![0]!) && clear(rows[top - 1]!) && !isApart(rows[top]!, rows[top - 1]!, [], boxes(rows[top]!))) top--;
      while (bottom < rows.length && clear(rows[bottom]!) && !isApart(rows[bottom]!, rows[bottom - 1]!, [], boxes(rows[bottom]!))) bottom++;
      const inside = rows.slice(top, bottom).flat();
      const columns = [inside.filter((item) => item.box[2] <= from + 0.1), inside.filter((item) => item.box[0] >= to - 0.1)].map((own) => {
        const box = union(own.map((item) => item.box));
        return { box, blocks: flow(own, box, { ...context, rules: context.rules.filter((rule) => rule.from > box[0] - 9 && rule.to < box[2] + 9 && rule.at > box[1] - 9 && rule.at < box[3] + 9), previous: undefined }) };
      });
      keep([inside], { kind: "columns", box: union(columns.map((column) => column.box)), columns, lines: [], flowing: false });
      index = bottom;
      continue;
    }
    // A sentence in the middle, over the space between the columns, is under the table.
    const full = group.filter((row) => row.length > 1), texts = union(full.flat().map((item) => item.box)), empty = gaps(full.flatMap(boxes), 9);
    const isUnder = ([item]: Item[]): boolean => near(middle(item!.box)[0], middle(texts)[0], 3) && item!.box[0] > texts[0] + 9 && empty.some(([from, to]) => item!.box[0] < from - 9 && item!.box[2] > (from + to) / 2);
    while (full.length > 1 && group.at(-1)!.length === 1 && isUnder(group.at(-1)!)) group.pop();
    while (group.length && group.at(-1)!.length < 2 && !pitchIsTight(group) && !isCloseRow(group)) group.pop();
    // A text of several lines under a table, that starts before or goes over its columns, is not in it.
    const last = group.findLastIndex((row) => row.length > 1), after = group.slice(last + 1);
    if (last > 0 && after.length && baseline(after[0]!) - baseline(group[last]!) > 1.45 * after[0]![0]!.piece!.size && after.every(([item]) => item!.box[0] < Math.min(...group.slice(0, last + 1).flat().map(({ box }) => box[0])) - 30)) group.length = last + 1;
    const edges = divide(group, gutters);
    // A text beside a list of short ones is no column of it: its lines go on, from side to side.
    const final = edges.at(-1), beside = final ? group.flatMap((row) => row.filter((item) => item.box[0] > final[0])) : [];
    const short = group.flat().filter((item) => !beside.includes(item));
    if (final && edges.length > 1 && beside.length > 2 && short.every((item) => width(item.box) < 0.5 * width(union(beside.map((other) => other.box)))) && isRunning(beside)) {
      const columns = [short, beside].map((own) => { const box = union(own.map((item) => item.box)); return { box, blocks: flow(own, box, { ...context, rules: [], previous: undefined }) }; });
      keep([[...short, ...beside]], { kind: "columns", box: union(columns.map((column) => column.box)), columns, lines: [], flowing: false });
      index = first + group.length;
      continue;
    }
    // The meanings beside words are no numbers under titles.
    const titles = edges.length === 1 && isProse(group.flat().filter((item) => item.box[0] > edges[0]![0])) ? [] : titlesAbove(first, edges);
    const table = tableOf([...titles, ...group], edges, context, around);
    if (!table) continue;
    index = first + group.length;
    // Titles with a line under them that goes much further than all the texts are apart, each before a table of its own.
    const [left, right] = [Math.min(...group.flat().map(({ box }) => box[0])), Math.max(...group.flat().map(({ box }) => box[2]))];
    const parts: Item[][][] = [[]];
    for (const row of [...titles, ...group]) {
      const [{ box, piece }] = row as [Item & { piece: Piece }];
      const isTitle = row.length === 1 && near(box[0], left, 1) && context.rules.some(({ from, to, at }) => near(from, box[0], 3) && at > piece.baseline && at < piece.baseline + piece.size && to > right + 3 * piece.size);
      if (isTitle) parts.push([]);
      else parts.at(-1)!.push(row);
    }
    if (parts.length < 2) keep([...titles, ...group], table);
    else for (const part of parts.filter((rows) => rows.some((row) => row.length > 1))) keep(part, tableOf(part, edges, context, around, table.columns)!);
  }
  return { left: items.filter((item) => !taken.has(item)), tables };

  /** The rows at the top of the page that stand in the columns of a table that ends the page before. */
  function goesOn(previous: Table): { group: Item[][]; table: Table } | undefined {
    const edges = previous.columns, inner = edges.slice(1, -1);
    const texts = previous.cells.flatMap((cell) => paragraphsOf(cell.blocks)).map((paragraph) => paragraph.box);
    const group: Item[][] = [];
    for (const row of rows) {
      const fits = boxes(row).every((box) => box[0] > edges[0]! - 6 && box[2] < edges.at(-1)! + 6 && !inner.some((edge) => box[0] < edge - 1 && box[2] > edge + 1));
      if (!fits || (group.length && isApart(row, group.at(-1)!, [], group.flatMap(boxes)))) break;
      group.push(row);
    }
    while (group.length && group.at(-1)!.length < 2 && !pitchIsTight(group)) group.pop();
    const pieces = group.flat();
    const aligned = pieces.filter(({ box }) => texts.some((text) => near(text[0], box[0], 1.5) || near(text[2], box[2], 1.5)));
    if (!group.some((row) => row.length > 1) || aligned.length < 0.7 * pieces.length) return undefined;
    const table = tableOf(group, inner.map((edge) => [edge, edge]), context, around, edges);
    return table && { group, table };
  }

  /** The rows from one on that stand in the same columns, and the spaces between these columns. */
  function grown(start: number): { group: Item[][]; gutters: [number, number][] } {
    let covered = boxes(rows[start]!);
    let gutters = between(rows[start]!).map(([from, to]): [number, number] => [from, to]);
    const group = [rows[start]!];
    const pitches: number[] = [];
    for (let next = start + 1; next < rows.length; next++) {
      const row = rows[next]!;
      if (isApart(row, rows[next - 1]!, pitches, covered)) break;
      const all = gaps([...covered, ...boxes(row)], Math.min(2.2, 0.2 * Math.max(...row.map((item) => item.piece!.size))));
      const own = between(row);
      if (group.length > 2 && isTotal(row, gutters)) break;
      // Nor is a sentence, whose words happen to end where the columns do.
      if (group.length > 2 && row.length === 1 && words(row[0]!.piece!).length > 6 && gutters.filter(([from, to]) => row[0]!.box[0] < from && row[0]!.box[2] > to).length > 1 && gaps(boxes(row), 0).every(([from, to]) => to - from < 0.5 * row[0]!.piece!.size)) break;
      // Smaller letters below a line, further than the rows from each other, are a note.
      const least = Math.min(...group.flat().map((item) => item.piece!.size)), above = baseline(rows[next - 1]!);
      if (group.length > 2 && row.every((item) => item.piece!.size < 0.9 * least) && baseline(row) - above > 1.3 * median(pitches) && context.rules.some(({ from, to, at }) => at > above && at < baseline(row) && from < covered[0]![0] + 3 && to > gutters.at(-1)![1])) break;
      // A title of the page, larger than the rows above it, ends a table when it goes over the columns, has a line under it, or is below the last line of the table.
      const [title] = row;
      const lined = lines.filter(({ from, to, at }) => gutters.length && from < covered[0]![0] + 3 && to > gutters.at(-1)![1] && at > baseline(group[0]!));
      if (group.length > 1 && row.length === 1 && title!.piece!.size > 1.13 * Math.max(context.bodySize, ...group.flat().map((item) => item.piece!.size))
        && (gutters.some(([from, to]) => title!.box[0] < from && title!.box[2] > to) || context.rules.some(({ from, to, at }) => near(from, title!.box[0], 3) && to - from > 2 * width(title!.box) && at > baseline(row) && at < baseline(row) + title!.piece!.size) || (lined.length > 2 && lined.every(({ at }) => at < title!.box[1])))) break;
      // A title may be on the left of its column and the numbers on the right. A row with as many texts tells which is which.
      const same = own.length === gutters.length;
      const kept: ([number, number] | undefined)[] = [];
      const widest = ([from, to]: [number, number], [least, most] = [-Infinity, Infinity]): [number, number] | undefined => {
        const every = all.filter(([a, b]) => a < Math.min(to, most) && b > Math.max(from, least)).toSorted((a, b) => b[1] - b[0] - a[1] + a[0]);
        // The space between two words of a text counts only when there is nothing else.
        const clear = every.filter(([a, b]) => ![...group, row].some((other) => other.some(({ box }) => box[0] < a && box[2] > b)));
        const found = clear.length ? clear : every;
        if (found.length < 2) return found[0];
        // A number stands between two titles: it goes with the numbers that end at the same place.
        const place = gutters.findIndex((gutter) => gutter[0] === from);
        const [left, right] = [kept[place - 1]?.[1] ?? gutters[place - 1]?.[1] ?? -Infinity, gutters[place + 1]?.[1] ?? Infinity];
        const values = rows.slice(start, start + 60).flat().filter(({ box, piece }) => box[0] > left - 1 && box[2] < right + 1 && VALUE.test(textOf(piece!)));
        const aligned = (own: Item[]): number => Math.max(0, ...own.map(({ box }) => own.filter((other) => near(other.box[2], box[2], 1)).length));
        const score = new Map(found.map((gap) => [gap, aligned(values.filter(({ box }) => box[2] <= gap[0] + 0.1)) + aligned(values.filter(({ box }) => box[0] >= gap[1] - 0.1))]));
        return found.toSorted((a, b) => score.get(b)! - score.get(a)!)[0];
      };
      for (const [place, gutter] of gutters.entries()) kept.push((same && widest(gutter, own[place])) || widest(gutter));
      const lost = kept.filter((gutter) => !gutter).length;
      // While the first rows show the columns, one that was only the space of a short text may go.
      if (lost && (group.length > 1 || lost === gutters.length || row.length < 2)) break;
      const more = group.length < 2 ? own.filter(([from, to]) => !gutters.some(([a, b]) => a < to && b > from)).map((gutter) => widest(gutter)) : [];
      gutters = [...new Set([...kept, ...more].filter((gutter) => gutter !== undefined))].toSorted((a, b) => a[0] - b[0]);
      covered = [...covered, ...boxes(row)];
      group.push(row);
      pitches.push(baseline(row) - baseline(rows[next - 1]!));
    }
    return { group, gutters };
  }

  /** The texts of a total stand under the last columns, but its title goes across the space between two of them. */
  function isTotal(row: Item[], gutters: [number, number][]): boolean {
    const [title] = row;
    if (row.length !== 2 || !gutters.length || title!.box[0] < gutters[0]![0] - 60 || !VALUE.test(textOf(row[1]!.piece!)) || VALUE.test(textOf(title!.piece!))) return false;
    return gutters.some(([from, to]) => title!.box[0] < from - 1 && title!.box[2] > to + 1);
  }

  /** The space between two columns of the page, each with its own table, or with a table and a text: almost no row has texts on both sides. */
  function betweenColumns(group: Item[][]): [number, number] | undefined {
    return gaps(group.flatMap(boxes), 9).find(([from, to]) => {
      const sides = group.map((row) => [row.filter((item) => item.box[2] <= from + 0.1).length, row.filter((item) => item.box[0] > from).length] as const);
      const both = sides.filter(([left, right]) => left && right).length / group.length;
      // A line of a text may happen to be as high as a row.
      const isText = both < 0.25 && to - from > 24 && isProse(group.flatMap((row) => row.filter((item) => item.box[0] > from)));
      return sides.filter(([left]) => left > 1).length > 2 && (isText || (both < 0.1 && sides.filter(([, right]) => right > 1).length > 2));
    });
  }

  /** Whether these are the lines of a text. */
  function isProse(lines: Item[]): boolean {
    return lines.length > 2 && median(lines.map((item) => textOf(item.piece!).split(" ").length)) > 4;
  }

  /** Whether these lines, one above the other, are those of one text: each goes to its side, and one at least ends within a sentence. */
  function isRunning(lines: Item[]): boolean {
    const box = union(lines.map((item) => item.box)), pitches = lines.slice(1).map((line, index) => line.piece!.baseline - lines[index]!.piece!.baseline);
    const isRuled = context.rules.some(({ at, from, to }) => at > lines[0]!.piece!.baseline && at < lines.at(-1)!.piece!.baseline && from < box[2] && to > box[0]);
    return !isRuled && spread(pitches) < 1 && pitches[0]! > 0 && width(box) > 18 * lines[0]!.piece!.size && lines.every((line, index) => near(line.box[0], box[0], 1) && (index === lines.length - 1 || line.box[2] > box[2] - 0.1 * width(box)))
      && lines.slice(1).some((line, index) => /^\p{Ll}/u.test(textOf(line.piece!)) && /[\p{L},]$/u.test(textOf(lines[index]!.piece!).trim()));
  }

  /** The rows just above a table that hold the titles of its columns, close to each other and on one or more lines. */
  function titlesAbove(first: number, gutters: [number, number][]): Item[][] {
    const middles = gutters.map(([from, to]) => (from + to) / 2);
    const columnOf = (box: Box): number => middles.filter((edge) => edge < middle(box)[0]).length;
    const found: Item[][] = [];
    for (let index = first - 1; index >= 0 && found.length < 4; index--) {
      const row = rows[index]!, below = rows[index + 1]!, size = Math.max(...row.map((item) => item.piece!.size));
      const all = boxes(row).toSorted((a, b) => a[0] - b[0]);
      const fits = all.every((box, at) => !middles.some((edge) => box[0] < edge && box[2] > edge) && (!at || columnOf(box) === columnOf(all[at - 1]!) || box[0] - all[at - 1]![2] > 0.4 * size));
      if (taken.has(row[0]!) || !fits || isApart(below, row, [], boxes(below)) || (found.length && baseline(below) - baseline(row) > 1.45 * size)) break;
      found.unshift(row);
    }
    return new Set(found.flatMap(boxes).map(columnOf)).size > 0.6 * (gutters.length + 1) ? found : [];
  }

  /** The columns, with those that stand too close to each other to be seen in one row: a price and its discount, a date and what was paid. */
  function divide(group: Item[][], gutters: [number, number][]): [number, number][] {
    // The colors behind the titles, side by side, show where the columns are.
    const behind = context.panels.find((panel) => panel.fill && group[0]!.some((item) => holds(panel.box, middle(item.box))));
    const titles = behind ? context.panels.filter(({ box, fill }) => fill && near(box[1], behind.box[1], 1) && near(box[3], behind.box[3], 1)).map((panel) => panel.box).toSorted((a, b) => a[0] - b[0]) : [];
    const shown = titles.slice(1).map((box, index) => (box[0] + titles[index]![2]) / 2);
    if (shown.length >= gutters.length && titles.slice(1).every((box, index) => near(box[0], titles[index]![2], 2.5)) && !group.flatMap(boxes).some((box) => shown.some((edge) => box[0] < edge - 1 && box[2] > edge + 1))) return shown.map((edge) => [edge, edge]);
    const edges = [-Infinity, ...gutters.map(([from, to]) => (from + to) / 2), Infinity];
    const isAligned = (pieces: Piece[], side: 0 | 2): boolean => {
      const usual = median(pieces.map((piece) => piece.box[side]));
      return pieces.filter((piece) => near(piece.box[side], usual, 1.5)).length >= 0.8 * pieces.length;
    };
    const more = edges.slice(1).flatMap((edge, column) => {
      let start = edges[column]!;
      const parts = (from: number, to: number): Piece[][] => group.map((row) => row.flatMap((item) => cutAt(item.piece!, [from, -Infinity, to, Infinity])));
      return gaps(parts(start, edge).flat().flatMap((piece) => words(piece).map((word) => word.box)), 2.2).filter(([from, to]) => {
        const rows = [parts(start, (from + to) / 2), parts((from + to) / 2, edge)], [left, right] = rows.map((own) => own.flat()) as [Piece[], Piece[]];
        if (left.length < 2 || right.length < 2) return false;
        const beside = rows[0]!.some((row, index) => row.length && rows[1]![index]!.length);
        const spaces = right.flatMap((piece) => gaps(words(piece).map((word) => word.box), 0)).map(([a, b]) => b - a);
        const numbers = left.map(textOf).filter((text) => AMOUNT.test(text) || (VALUE.test(text) && !NUMBERED.test(text))).length;
        const found = beside
          ? to - from > Math.min(0.4 * left[0]!.size, spaces.length ? 1.25 * median(spaces) : Infinity) && numbers > 1 && numbers > 0.6 * left.length && (isAligned(left, 0) || isAligned(left, 2)) && (isAligned(right, 0) || isAligned(right, 2))
          : [left, right].every((side) => side.every((piece) => VALUE.test(textOf(piece))) && spread(side.map((piece) => piece.box[2])) < 2);
        if (found) start = (from + to) / 2;
        return found;
      });
    });
    return [...gutters, ...more].toSorted((a, b) => a[0] - b[0]);
  }

  /** Whether the last row, read as one text, has a space at the start of a column. */
  function isCloseRow(group: Item[][]): boolean {
    const row = group.at(-1)!, starts = group.slice(0, -1).flatMap((other) => other.slice(1).map((item) => item.box[0]));
    return boxes(row).some((box, index, all) => index > 0 && box[0] - all[index - 1]![2] > 0.4 * row[0]!.piece!.size && starts.filter((start) => near(start, box[0], 1)).length > 1);
  }

  function pitchIsTight(group: Item[][]): boolean {
    return group.length > 1 && baseline(group.at(-1)!) - baseline(group.at(-2)!) < 1.4 * group.at(-1)![0]!.piece!.size;
  }
}

/** `known` gives the edges of the columns of a table that goes on. */
function tableOf(group: Item[][], gutters: [number, number][], context: FlowContext, around: Box[], known?: number[]): Table | undefined {
  const count = gutters.length + 1;
  if ((group.length < 2 && !known) || count < 2) return undefined;
  const own = grow(union(group.flat().map((item) => item.box)), 3, 3);
  const box: Box = known ? [known[0]!, own[1], known.at(-1)!, own[3]] : own;
  // Cells with a color are as wide as it.
  const grounds = context.panels.filter((panel) => panel.fill && holds(grow(box, 30, 3), middle(panel.box)) && group.flat().some((item) => holds(panel.box, middle(item.box))));
  const sides = grounds.flatMap((panel) => [panel.box[0], panel.box[2]]);
  // So are those with lines of their own, that meet between two columns and go further than the texts.
  const drawn = context.rules.filter((rule) => rule.flat && rule.at > own[1] && rule.at < own[3] + 6);
  const joints = drawn.filter((rule) => drawn.some((other) => near(other.at, rule.at, 1) && near(other.from, rule.to, 1) && other.to > rule.to)).map((rule) => rule.to);
  const begun = drawn.filter((rule) => rule.from < own[0] + 6), ends = drawn.map((rule) => rule.to).filter((end, index, all) => end > own[2] && all.some((other, at) => at !== index && near(other, end, 1)));
  const isAlone = !around.some((other) => other[0] > own[2] && other[1] < own[3] && other[3] > own[1]);
  const right = !known && isAlone && begun.length > 1 ? Math.max(box[2], ...ends) : box[2];
  const painted = ([from, to]: [number, number]): number | undefined => {
    const texts = group.flat().map((item) => item.box);
    const [left, right] = [Math.max(...texts.filter((text) => text[2] < from + 0.1).map((text) => text[2])), Math.min(...texts.filter((text) => text[0] > to - 0.1).map((text) => text[0]))];
    return joints.find((side, index) => side > left - 0.5 && side < right + 0.5 && joints.some((other, at) => at !== index && near(other, side, 1))) ?? sides.find((side) => side > left - 0.5 && side < right + 0.5 && (grounds.filter((panel) => near(panel.box[0], side, 1) || near(panel.box[2], side, 1)).length > 2 || grounds.some((panel) => near(panel.box[2], side, 1) && height(panel.box) > 0.8 * height(own))));
  };
  const edges = [box[0], ...gutters.map(([from, to]) => painted([from, to]) ?? (from + to) / 2), right];
  // A first column with its texts in the middle is as wide on both sides of them.
  const heads = group.flatMap((row) => row.filter((item) => item.box[2] < edges[1]!)), [centre] = heads.map((item) => middle(item.box)[0]);
  if (!known && centre !== undefined && painted(gutters[0]!) !== undefined && heads.length > 2 && spread(heads.map((item) => middle(item.box)[0])) < 1 && spread(heads.map((item) => item.box[0])) > 2) edges[0] = Math.max(Math.min(box[0], 2 * centre - edges[1]!), box[0] - 40);
  // A text a little outside the table is in its first or its last column.
  const limits = [-Infinity, ...edges.slice(1, -1), Infinity];
  const split = group.map((row) => limits.slice(1).map((limit, column) => row.flatMap((item) => cutAt(item.piece!, [limits[column]!, -Infinity, limit, Infinity]))));
  // Texts on cards beside each other go with their card.
  const cards = limits.slice(1).map((_, column) => context.cards.find((card) => split.every((row) => row[column]!.every((piece) => holds(card, middle(piece.box))))));
  if (!known && !cards.includes(undefined) && new Set(cards).size === count) return undefined;
  const textIn = (cell: Piece[]): string => cell.map(textOf).join(" ");
  const filled = (row: Piece[][]): number => row.filter((cell) => cell.length).length;

  // Lines of one cell are closer to each other than rows are.
  const flat = context.rules.filter((rule) => rule.at > box[1] - 8 && rule.at < box[3] + 8 && rule.from < box[2] && rule.to > box[0]);
  const pitch = (index: number): number => split[index]!.flat()[0]!.baseline - split[index - 1]!.flat()[0]!.baseline;
  const size = (index: number): number => Math.max(...split[index]!.flat().map((piece) => piece.size));
  const ruled = (index: number): boolean => colored(index - 1, 3) || colored(index, 1) || flat.some((rule) => rule.at > split[index - 1]!.flat()[0]!.baseline && rule.at < split[index]!.flat()[0]!.baseline);
  // The titles may have a color of their own behind them, that ends above the next row.
  const colored = (index: number, side: 1 | 3): boolean => split[index]!.flat().every((piece) => context.panels.some((panel) => panel.fill && holds(panel.box, middle(piece.box))
    && split[side === 3 ? index + 1 : index - 1]!.flat().every((other) => (side === 3 ? middle(other.box)[1] > panel.box[3] : middle(other.box)[1] < panel.box[1]))));
  // Texts that are less than a line apart are on one row, in cells with another number of lines.
  const usual = median(split.slice(1).map((_, index) => pitch(index + 1)));
  const close = (index: number): boolean => !ruled(index) && (pitch(index) < 0.9 * size(index) || (!split[index - 1]![0]!.length && pitch(index) < 1.45 * size(index) && (index < 2 || pitch(index) < 0.9 * pitch(index - 1)))
    || (filled(split[index - 1]!) === 1 && pitch(index) < 1.45 * size(index) && pitch(index) < 0.9 * usual));
  // The rows of a list of words, with their meanings beside them, are further from each other than the lines of a meaning.
  const spaces = split.slice(1).map((_, index) => pitch(index + 1)), lines = split.map((row) => row[1]!).filter((cell) => cell.length);
  const explains = !known && count === 2 && spread(spaces) > 0.1 * Math.max(...spaces) && median(lines.map((cell) => textIn(cell).split(" ").length)) > 4;
  const starts = split.map((row, index) => index === 0 || (explains && filled(row) === count ? pitch(index) > 1.1 * Math.min(...spaces) : !close(index) && (ruled(index) || (row[0]!.length > 0 && filled(row) === count) || pitch(index) > 1.45 * size(index))));
  const pitchOf = (index: number): number => (index ? pitch(index) / size(index) : 0);
  const apart = starts.flatMap((begins, index) => (begins && index ? [pitch(index)] : []));
  const rows: Piece[][][] = [];
  for (const [index, row] of split.entries()) {
    // Two amounts one above the other are on two rows, like a price and the total under it.
    const counted = pitchOf(index) >= 0.9 && row.some((cell, column) => column && AMOUNT.test(textIn(cell)) && AMOUNT.test(textIn(rows.at(-1)![column]!)));
    const goesOn = !starts[index] && !counted && (explains || close(index) || !row[0]!.length || (filled(row) < count && apart.length > 0 && median(apart) > 1.25 * pitch(index)));
    if (goesOn) for (const [column, cell] of row.entries()) rows.at(-1)![column]!.push(...cell);
    else rows.push(row);
  }

  const between = flat.some((rule) => rule.at > split[0]!.flat()[0]!.baseline && rule.at < split.at(-1)!.flat()[0]!.baseline);
  const full = rows.filter((row) => filled(row) > 1);
  if (!known && full.length < (count === 2 ? 3 : 2) && !(full.length === 2 && count === 2 && between)) return undefined;
  const texts = rows.map((row) => row.map((cell) => cell.map(textOf).join(" ")));
  const columns = edges.slice(1).map((_, column) => ({
    prose: median(split.map((row) => row[column]!).filter((cell) => cell.length).map((cell) => textOf(cell[0]!).split(" ").length)) >= 5,
    values: texts.map((row) => row[column]!).filter(Boolean),
  }));
  if (!known && columns.filter((column) => column.prose).length > 1) return undefined;
  const isJustified = (column: number): boolean => { const own = rows.flatMap((row) => row[column]!); return own.filter((piece) => piece.justified).length > 0.3 * own.length; };
  if (columns.filter((_, column) => isJustified(column)).length > 1) return undefined;
  const isLabels = !known && count === 2 && !between && rows.length > 2 && rows.every(([label, text]) => label!.length > 0 && text!.length > 0 && label!.every(isBold) && !text!.some(isBold));
  const isGlossary = isLabels || !known && count === 2 && !between && !columns[0]!.prose && columns[1]!.prose && rows.length > 2 && rows.every((row) => row.every((cell) => cell.length)) && spread(spaces) > 0.1 * Math.max(...spaces);
  if (texts.filter((row) => BULLET.test(row[0]!) || NUMBERED.test(row[0]!)).length > 0.6 * columns[0]!.values.length && count === 2) return undefined;
  // Dots that lead to a price in each of two columns: they are columns of the page.
  if (!known && columns.filter((_, column) => rows.filter((row) => row[column]!.some((piece) => hasField(piece) && piece.glyphs.at(-1)!.text !== FIELD)).length > 1).length > 1) return undefined;
  const values = columns.some(({ values: own }) => own.filter((value) => VALUE.test(value)).length > 0.7 * own.length);
  const airy = median(split.slice(1).map((_, index) => pitch(index + 1) / size(index + 1))) > 1.5;
  if (!known && count === 2 && !values && !airy && !between && !isGlossary) return undefined;
  if (!known && count === 2 && columns.some((column) => column.prose) && !between && !isGlossary) return undefined;

  // A text cut between two of its words, two texts side by side in a cell, or two amounts in one, tell that the columns may be wrong.
  const unsure = split.some((row, index) => row.some((cell, column) => {
    const before = row[column - 1]?.at(-1), [first] = cell;
    if (!before || !first || first.box[0] - before.box[2] > 0.45 * first.size) return false;
    return !split.some((other, at) => at !== index && other[column]!.some(({ box }) => near(box[0], first.box[0], 1.5) || near(box[2], first.box[2], 1.5)));
  }))
    || rows.some((row) => row.some((cell) => cell.some((piece, at) => cell.slice(at + 1).some((other) => near(other.baseline, piece.baseline, 1) || (AMOUNT.test(textOf(piece)) && AMOUNT.test(textOf(other)))))));

  // The edges of the rows are the lines between them, or the middle of the space.
  const spans = rows.map((row) => union(row.flat().map((piece) => piece.box)));
  const edgeOf = (above: number, below: number): number => flat.find((rule) => rule.at > above - 2 && rule.at < below + 2)?.at ?? (above + below) / 2;
  const heights = [
    flat.find((rule) => rule.at < spans[0]![1] + 1)?.at ?? box[1],
    ...spans.slice(1).map((span, index) => edgeOf(spans[index]![3], span[1])),
    flat.find((rule) => rule.at > spans.at(-1)![3] - 2)?.at ?? Math.max(box[3], ...grounds.map((panel) => panel.box[3]).filter((bottom) => bottom < box[3] + 6)),
  ];
  const wide = known ? box : union([[edges[0]!, 0, edges.at(-1)!, 0], ...flat.filter((rule) => rule.from > edges[0]! - 30 && rule.to < edges.at(-1)! + 30).map((rule): Box => [rule.from, 0, rule.to, 0]), ...grounds.filter((panel) => panel.box[0] > edges[0]! - 30 && panel.box[2] < edges.at(-1)! + 30).map((panel): Box => [panel.box[0], 0, panel.box[2], 0])]);
  edges[0] = wide[0];
  edges[count] = wide[2];
  keepRanges(rows.flatMap((row) => row.map((pieces, column) => ({ column, pieces }))));
  const cells = rows.flatMap((row, index) => row.map((own, column): Cell => {
    const place: Box = [edges[column]!, heights[index]!, edges[column + 1]!, heights[index + 1]!];
    const line = (at: number): Border | undefined => {
      const rule = flat.find((other) => near(other.at, at, 2) && holds([other.from, 0, other.to, 2], [(place[0] + place[2]) / 2, 1]));
      return rule && { color: rule.color, width: rule.width, dotted: rule.dotted };
    };
    const [x, y] = middle(union(own.length ? own.map((piece) => piece.box) : [place]));
    return {
      row: index, column, rowSpan: 1, columnSpan: 1, box: place,
      fill: context.panels.findLast((panel) => panel.fill && holds(panel.box, [x, y]))?.fill,
      borders: { top: index ? undefined : line(place[1]), bottom: line(place[3]) },
      blocks: stack(own.map((piece) => ({ box: piece.box, piece })), place, context),
    };
  }));
  return { kind: "table", box: [edges[0]!, heights[0]!, edges.at(-1)!, heights.at(-1)!], columns: edges, rows: heights, cells: alignCells(cells), frame: false, rtl: false, radius: 0, unsure: unsure ? "columns" : undefined };
}

/** The texts of a column of cells are above each other by their left, their right or their middle. */
function alignCells(cells: Cell[]): Cell[] {
  const columns = Map.groupBy(cells.filter((cell) => cell.columnSpan === 1), (cell) => cell.column);
  const spots: Align[] = ["left", "right", "center"];
  const place = (box: Box, align: Align): number => (align === "left" ? box[0] : align === "right" ? box[2] : middle(box)[0]);
  for (const cell of cells) {
    const others = columns.get(cell.column)?.filter((other) => other !== cell && cell.columnSpan === 1).flatMap((other) => other.blocks) ?? [];
    for (const block of cell.blocks) {
      if (block.kind !== "paragraph" || block.wraps) continue;
      const votes = spots.map((align) => others.filter((other) => near(place(other.box, align), place(block.box, align), 1)).length);
      const [before, after] = [block.box[0] - cell.box[0], cell.box[2] - block.box[2]];
      const isCentered = near(before, after, 1.5) && before > 4 && votes[2]! >= votes[1]!;
      const isValue = !isCentered && VALUE.test(plain(block)) && votes[1]! > 1 && votes[1]! >= votes[0]!;
      const alone: Align = isValue ? "right" : near(before, after, Math.max(2, 0.06 * width(cell.box))) && (before > 8 || (before > 4 && near(before, after, 1))) ? "center" : after < 0.5 * before && before > 12 ? "right" : "left";
      const best = Math.max(...votes);
      if (block.list) continue;
      const title = cell.row === 0 && alone === "center" && near(before, after, 1);
      const sure = title || votes[spots.indexOf(alone)]! >= 0.6 * best && !(alone === "center" && !near(before, after, 1.5) && Math.max(votes[0]!, votes[1]!) === best);
      block.align = (best > Math.max(1, 0.2 * others.length) || (best > 0 && alone === "right" && !votes[1])) && !sure ? spots[votes.indexOf(best)]! : alone;
      if (block.align !== "left") block.indent = 0;
    }
  }
  return cells;
}

/** MuPDF joins texts beside each other that are not quite at the same height, like those of two cells. Cut from the others, a text has its own. */
function atItsHeight(piece: Piece): Piece {
  const drops = piece.glyphs.filter((glyph) => glyph.text.trim()).map((glyph) => glyph.drop), [drop] = drops as [number];
  if (Math.abs(drop) < 0.1 * piece.size || spread(drops) > 1) return piece;
  const { box: [left, top, right, bottom] } = piece;
  return { ...piece, baseline: piece.baseline + drop, box: [left, top + drop, right, bottom + drop], glyphs: piece.glyphs.map((glyph) => ({ ...glyph, drop: 0 })) };
}

/** Items one under the other: lines become paragraphs. */
function stack(items: Item[], area: Box, context: Context): Block[] {
  const pieces = items.filter(isPiece).map((item) => atItsHeight(item.piece)).toSorted((a, b) => a.baseline - b.baseline || a.box[0] - b.box[0]);
  const rows: Piece[][] = [];
  for (const piece of pieces) {
    const last = rows.at(-1)?.[0];
    if (last && near(last.baseline, piece.baseline, 0.3 * piece.size)) rows.at(-1)!.push(piece);
    else rows.push([piece]);
  }
  const lines = rows.map((row) => joinRow(row));
  const blocks = items.flatMap((item) => (item.block ? [item.block] : []));
  const runs: { rtl: boolean; lines: Piece[] }[] = [];
  for (const line of lines) {
    const rtl = isRtl(line.glyphs) ?? runs.at(-1)?.rtl ?? false;
    if (runs.at(-1)?.rtl !== rtl) runs.push({ rtl, lines: [] });
    runs.at(-1)!.lines.push(line);
  }
  // What is read from right to left is seen in a mirror, so that it goes as the rest.
  const turn = ([left, top, right, bottom]: Box): Box => [area[0] + area[2] - right, top, area[0] + area[2] - left, bottom];
  const paragraphs = runs.flatMap((run) => {
    if (!run.rtl) return paragraphsIn(run.lines.map((line) => ({ ...line, glyphs: inOrder(line.glyphs, false), read: true })), blocks, area, context);
    const mirrored = run.lines.map((line): Piece => {
      const glyphs = read(line.glyphs, true).map((glyph) => ({ ...glyph, left: area[0] + area[2] - glyph.right, right: area[0] + area[2] - glyph.left }));
      return { ...line, glyphs, read: true, box: turn(line.box), tabs: glyphs.flatMap((glyph) => (glyph.text === "\t" ? [{ from: glyph.left, at: glyph.right, align: "left" }] : [])) };
    });
    return paragraphsIn(mirrored, blocks, turn(area), context).map((paragraph): Paragraph => ({
      ...paragraph, rtl: true, box: turn(paragraph.box), right: turn(paragraph.box)[2], lines: paragraph.lines.map((line) => ({ ...line, box: turn(line.box) })),
      align: paragraph.align === "left" ? "right" : paragraph.align === "right" ? "left" : paragraph.align, tabs: paragraph.tabs.map((tab) => ({ ...tab, from: area[0] + area[2] - tab.from, at: area[0] + area[2] - tab.at })),
    }));
  });
  return [...paragraphs, ...blocks].toSorted((a, b) => a.box[1] - b.box[1]);
}

/** Whether so many lines that end with pages make an index. */
const isMostly = (ends: number, lines: number): boolean => ends > 2 && ends > 0.25 * lines;

function paragraphsIn(lines: Piece[], blocks: Block[], area: Box, context: Context): Paragraph[] {
  const groups: Piece[][] = [];
  const ends = new Set(lines.filter((line) => INDEXED.test(textOf(line)))), isIndex = isMostly(ends.size, lines.length);
  for (const [index, line] of lines.entries()) {
    const group = groups.at(-1);
    const apart = group && blocks.some((block) => block.box[1] > group.at(-1)!.baseline - 1 && block.box[1] < line.baseline);
    if (group && !apart && !(isIndex && ends.has(group.at(-1)!)) && continues(group, line, lines[index + 1], lines[index - group.length - 1])) group.push(line);
    else groups.push([line]);
  }
  const paragraphs = groups.flatMap((group) => split(group, area, context)).map(([group, wraps]) => build(group, wraps, lines, area, context, isIndex));
  const listed = paragraphs.filter((paragraph) => paragraph.list);
  const lefts = listed.map((paragraph) => paragraph.box[0]).toSorted((a, b) => a - b).filter((left, index, all) => !index || left - all[index - 1]! > 6);
  for (const paragraph of listed) paragraph.list!.level = lefts.findLastIndex((left) => paragraph.box[0] > left - 6);
  return paragraphs;
}

/** Whether a text starts with the sign of a color key: its color says something, so it is no mark of a list. */
function isKey({ glyphs }: Piece): boolean {
  const first = glyphs.findIndex((glyph) => glyph.text.trim());
  return (glyphs[first]!.text === "■" || glyphs[first]!.isState === true) && glyphs.slice(first + 1).some((glyph) => glyph.text.trim() && glyph.style.color !== glyphs[first]!.style.color);
}

/** The marker at the start of a list item, and how many glyphs it takes with the space after it. */
function markerOf(piece: Piece): { text: string; length: number } | undefined {
  const text = textOf(piece);
  const match = /^(\S+?)([\s\u00a0]+)\S/.exec(text);
  const [stuck] = /^[•◦▪▫‣●➢➤](?=\S)/.exec(text) ?? [];
  if (stuck && !isKey(piece)) return { text: stuck, length: 1 };
  if (!match || match[2]!.length === 0) return undefined;
  const marker = match[1]!;
  if (isKey(piece)) return undefined;
  if (BULLET.test(marker)) return { text: marker, length: [...match[0]].length - 1 };
  return NUMBERED.test(marker) && /[.)°]$/.test(marker) && !/^\d+\.\d/.test(marker) ? { text: marker, length: [...match[0]].length - 1 } : undefined;
}

/** Where the text starts after a number that is not the one of a list, like "1.2", with a space as wide as a tab. */
const afterNumber = (piece: Piece): number | undefined => (piece.tabs.length === 1 && !markerOf(piece) && NUMBERED.test(textOf(piece).split("\t")[0]!) ? piece.tabs[0]!.at : undefined);

const isBold = (piece: Piece): boolean => piece.glyphs.every((glyph) => glyph.style.bold || !glyph.text.trim());

/** Whether a line goes on with the lines above it. */
function continues(group: Piece[], line: Piece, below: Piece | undefined, above: Piece | undefined): boolean {
  const last = group.at(-1)!, slack = 0.2 * line.size;
  const gap = line.baseline - last.baseline;
  const text = textOf(line);
  const widest = group.length > 1 || /^\p{Ll}/u.test(text) ? 2.5 : 1.9;
  if (hasField(line) || hasField(last)) return false;
  if (line.tabs.length || (last.tabs.length && !markerOf(last) && afterNumber(last) === undefined) || markerOf(line)) return false;
  if (ENTRY.test(textOf(last))) return false;
  if (gap < 0.5 * line.size || gap > widest * line.size || !near(line.size, last.size, (CJK.test(text) || CJK.test(textOf(last)) ? 0.2 : 0.1) * line.size)) return false;
  const center = (piece: Piece): number => middle(piece.box)[0];
  const beside = near(line.box[2], last.box[2], slack) || near(center(line), center(last), slack);
  // A term, and what it means a little further.
  if (!beside && isBold(line) !== isBold(last) && (isBold(line) ? last.box[0] - line.box[0] : line.box[0] - last.box[0]) > line.size) return false;
  const marker = markerOf(group[0]!), number = afterNumber(group[0]!);
  const start = marker ? group[0]!.glyphs[marker.length]!.left : number ?? group[0]!.box[0];
  if (group.length === 1) {
    if (isBold(last) !== isBold(line) && last.box[2] < line.box[2] - 2 * line.size) return false;
    const closerBelow = below && !isRaised(line) && !isRaised(below) && near(below.size, line.size, 0.1 * line.size) && 1.15 * (below.baseline - line.baseline) < gap;
    if (number !== undefined) return !closerBelow && near(line.box[0], start, 0.6 * line.size);
    // The items of a list are not closer to each other than the lines of one.
    if (marker && above && markerOf(above) && gap > 1.25 * (last.baseline - above.baseline)) return false;
    if (marker) return !closerBelow && (near(line.box[0], start, 0.6 * line.size) || near(line.box[0], last.box[0], slack));
    return !closerBelow && (beside || near(line.box[0], last.box[0], 3 * line.size));
  }
  if (!near(gap, last.baseline - group.at(-2)!.baseline, (isRaised(line) || isRaised(last) || isRaised(group.at(-2)!) ? 0.35 : 0.15) * gap)) return false;
  return near(line.box[0], group[1]!.box[0], slack) || (beside && !flushLeft(group));
}

/** Whether the lines start together, except perhaps the first one. */
function flushLeft(group: Piece[]): boolean {
  const [first, second] = group;
  const slack = 0.2 * first!.size, indent = first!.box[0] - (second ?? first)!.box[0];
  if (group.length === 2 && !/^[\p{Lu}\d]/u.test(textOf(second!)) && indent > 0.5 * first!.size && indent < 3 * first!.size) return near(first!.box[2], second!.box[2], slack);
  // A long line that starts before the next one, and ends with it, is the first one of a term and what it means.
  if (group.length === 2 && indent < -first!.size && indent > -6 * first!.size && width(first!.box) > 25 * first!.size && near(first!.box[2], second!.box[2], slack)) return true;
  return spread((group.length > 2 ? group.slice(1) : group).map((line) => line.box[0])) < slack;
}
const isRaised = (piece: Piece): boolean => piece.glyphs.some((glyph) => glyph.style.rise);
const startOf = (group: Piece[]): number => Math.min(...(group.length > 1 ? group.slice(1) : group).map((line) => line.box[0]));

/** How wide the first part of a line is that cannot be cut: a word, or two signs of Chinese or Japanese. */
function widthOfFirst(line: Piece): number {
  const [{ box, glyphs }] = words(line) as [Piece];
  const at = glyphs.findIndex((glyph) => CJK.test(glyph.text));
  return (at < 0 ? box[2] : glyphs[Math.min(Math.max(at, 1), glyphs.length - 1)]!.right) - line.box[0];
}

/** The paragraphs of a group, and whether their lines break where they are full. */
function split(group: Piece[], area: Box, context: Context): [Piece[], boolean][] {
  if (group.length === 1) return [[group, false]];
  const flush = flushLeft(group) || (markerOf(group[0]!) ?? afterNumber(group[0]!)) !== undefined;
  const lengths = group.map((line) => line.box[2] - (flush ? startOf(group) : line.box[0]));
  const longest = Math.max(...lengths);
  const titled = group[0]!.size > 1.13 * context.bodySize;
  const isCode = group.every((line) => line.glyphs.every((glyph) => glyph.style.mono || !glyph.text.trim())); // which keeps its lines
  // A line is full when the first word of the next one would not have fitted.
  const full = group.slice(1).map((line, index) => lengths[index]! + 0.25 * line.size + widthOfFirst(line) > longest);
  // Lines that each start anew and end with a number, like the hours of a shop, are a list.
  // So are lines that each start with their name.
  const isList = [/^[\p{Lu}\d].*\d$/u, /^\p{L}+( \p{L}+)?: \S/u].some((kind) => group.every((line) => kind.test(textOf(line))));
  const proven = !isList && full.some((soft, index) => {
    const above = textOf(group[index]!), text = textOf(group[index + 1]!);
    if (!soft || (!flush && above.split(" ").length < 4)) return false;
    if (/^\S*[@/]|^www\./.test(text) && above.split(" ").length < 8) return false;
    const isLong = lengths[index]! > 0.6 * width(area);
    // Without capital letters, only the room left after a sentence tells that the next one starts anew.
    if (RTL.test(text[0]!)) return isLong || !/[.:!?]$/.test(above);
    return /^\p{Ll}/u.test(text) || CJK.test(text[0]!) || CJK.test(above) || (!isCode && /\p{L}/u.test(above) && (flush || titled) && !/[.:!?;]$/.test(above) && above.split(" ").length > 5 && isLong);
  });
  if (!proven) return [[group, false]];
  const parts: Piece[][] = [[group[0]!]];
  for (const [index, soft] of full.entries()) {
    if (soft) parts.at(-1)!.push(group[index + 1]!);
    else parts.push([group[index + 1]!]);
  }
  return parts.map((part) => [part, part.length > 1]);
}

function alignment(group: Piece[], wraps: boolean, lines: Piece[], area: Box): Align {
  const slack = 0.2 * group[0]!.size;
  const number = afterNumber(group[0]!);
  if (ENTRY.test(textOf(group[0]!)) || hasField(group[0]!)) return "left";
  if (group[0]!.tabs.length && (group.length === 1 || number === undefined)) return "left";
  if (group.length > 1) {
    if (!wraps && spread(group.map((line) => line.box[0])) > group[0]!.size && spread(group.map((line) => line.box[2])) < slack) return "right";
    if (flushLeft(group) || markerOf(group[0]!) || number !== undefined) {
      const rights = group.slice(0, -1).map((line) => line.box[2]);
      const even = group.length > 2 ? spread(rights) < (group.length > 3 ? Math.min(slack, 3) * 1.5 : 0.5) : near(rights[0]!, group[1]!.box[2], 0.5);
      // The lines of a large title can end at one place by chance.
      return wraps && even && width(group[0]!.box) > 12 * group[0]!.size ? "justify" : "left";
    }
    if (spread(group.map((line) => line.box[2])) < slack) return "right";
    return spread(group.map((line) => middle(line.box)[0])) < slack ? "center" : "left";
  }
  const { box } = group[0]!;
  const others = lines.filter((line) => line !== group[0]);
  const count = (place: (box: Box) => number): number => others.filter((line) => near(place(line.box), place(box), 0.5)).length;
  const center = near(middle(box)[0] + group[0]!.glyphs[0]!.style.spacing / 2, middle(area)[0], 2) && box[0] - area[0] > 10;
  if (markerOf(group[0]!) && !center) return "left";
  const votes: [Align, number][] = [
    ["left", count((other) => other[0]) + (near(box[0], area[0], 2) ? 1 : 0)],
    ["center", count((other) => middle(other)[0]) + (center ? 1 : 0)],
    ["right", count((other) => other[2]) + (near(box[2], area[2], 2) && box[0] - area[0] > 0.4 * width(area) ? 1.5 : 0)],
  ];
  return votes.reduce((best, vote) => (vote[1] > best[1] ? vote : best))[0];
}

/** The lines to write on as tabs with a line under them, that go from one end of each line to the other. */
function withTabs(piece: Piece): Piece {
  const tabs: Piece["tabs"] = [];
  const glyphs = piece.glyphs.flatMap((glyph, index): Glyph[] => {
    if (glyph.text === "\t") tabs.push({ from: glyph.left, at: glyph.right, align: "left" });
    if (glyph.text !== FIELD) return [glyph];
    const before = piece.glyphs[index - 1], { left, right, style } = glyph;
    const isApart = before && /\S/.test(before.text) && left - before.right > 1.5, isWide = isApart && left - before.right > 0.6 * piece.size;
    if (isWide) tabs.push({ from: before.right, at: left, align: "left" });
    tabs.push({ from: left, at: right, align: "left" });
    // With wider letters a text would go over a place that is a space away, and take the one of the line.
    return [...(isApart ? [{ ...glyph, text: isWide ? "\t" : " ", left: before.right, right: left, style: { ...style, underline: false } }] : []), { ...glyph, text: "\t" }];
  });
  return { ...piece, glyphs, tabs };
}

function build(group: Piece[], wraps: boolean, lines: Piece[], area: Box, context: Context, isIndex: boolean): Paragraph {
  const align = isIndex && group.length > 1 ? "left" : alignment(group, wraps, lines, area);
  const marker = markerOf(group[0]!);
  const isForm = hasField(group[0]!);
  if (isForm) group = [withTabs(group[0]!)];
  const first = marker ? { ...group[0]!, glyphs: group[0]!.glyphs.slice(marker.length), tabs: group[0]!.tabs.slice(/\t/.test(textOf(group[0]!).slice(0, marker.length + 1)) ? 1 : 0) } : group[0]!;
  const glyphs: Glyph[] = [];
  const parts = [first, ...group.slice(1)];
  for (const [index, line] of parts.entries()) {
    const following = parts[index + 1];
    const { style, right } = line.glyphs.at(-1)!;
    glyphs.push(...line.glyphs);
    if (!following) break;
    const add = (text: string) => glyphs.push({ text, left: right, right, style, drop: 0 });
    if (!wraps) add("\n" + (style.mono ? " ".repeat(Math.max(0, Math.round((following.box[0] - group[0]!.box[0]) / (0.6 * line.size)))) : ""));
    else if (/[-\u00ad\u2010]$/.test(line.glyphs.at(-1)!.text)) {
      if (isCut(textOf(line), textOf(following), context.words)) glyphs.pop();
    } else add(joint(line.glyphs.at(-1)!.text, following.glyphs[0]!.text));
  }
  const box = union(group.map((line) => line.box));
  if (first.tabs.length && group.length === 1 && !isForm && near(box[2], area[2], 3)) first.tabs = [...first.tabs.slice(0, -1), { from: first.tabs.at(-1)!.from, at: box[2], align: "right" }];
  const left = marker ? Math.min(...first.glyphs.map((glyph) => glyph.left)) : startOf(group);
  // The lines end somewhere between the longest one and the place where one more word would have fitted.
  const needed = wraps && align !== "justify" ? Math.min(...group.slice(1).map((line, index) => group[index]!.box[2] + 0.25 * line.size + widthOfFirst(line))) : box[2];
  const paragraph: Paragraph = {
    kind: "paragraph", align, wraps, box, right: Math.max(box[2], (box[2] + needed) / 2), angle: 0, level: 0,
    runs: runsOf(glyphs),
    lines: group.map((line) => ({ box: line.box, baseline: line.baseline, size: line.size, runs: runsOf(line.glyphs) })),
    indent: (align === "left" || align === "justify") && !first.glyphs[0]!.style.mono ? group[0]!.box[0] - left : 0,
    leading: group.length > 1 ? Math.max(group[0]!.size, (group.at(-1)!.baseline - group[0]!.baseline) / (group.length - 1)) : 1.2 * group[0]!.size, // letters never stand over those of the line above
    tabs: first.tabs,
  };
  if (marker) paragraph.list = { marker: marker.text, ordered: !BULLET.test(marker.text), level: 0 };
  // A title with its page number, or a smaller text, on the other side of the page is no heading.
  const [begin, end] = [first.glyphs[0]!, first.glyphs.at(-1)!].map(({ style }) => style.size) as [number, number];
  const isSpread = group.length === 1 && (/^\d+\t|\t\d+$/.test(textOf(first)) || (!near(begin, end, 0.2 * begin) && /\t.*\d[^\t]*$/.test(textOf(first)))) && first.glyphs.some(({ text, left, right }) => text === "\t" && right - left > 10 * first.size);
  paragraph.level = isSpread || isForm ? 0 : headingLevel(paragraph, context);
  if (paragraph.level && paragraph.list?.ordered) {
    paragraph.runs = runsOf(parts.length === 1 ? group[0]!.glyphs : [...group[0]!.glyphs.slice(0, marker!.length), ...glyphs]);
    delete paragraph.list;
    paragraph.indent = 0;
  }
  if (paragraph.level) for (const run of paragraph.runs) run.text = run.text.replace(/\t/g, " ");
  if (paragraph.level) paragraph.tabs = [];
  return paragraph;
}

/** The ends of words like "data-driven". */
const COMPOUND = /^(based|level|oriented|driven|like|related|specific|free|aware|wide|scale|term|time|world|trained|known|defined|made|quality|friendly|dependent)$/;

/** Whether a word was cut by the end of the line, and is not written with a hyphen. */
function isCut(line: string, following: string, known: Set<string>): boolean {
  const before = /([\p{L}]+)[-\u00ad\u2010]$/u.exec(line)?.[1], after = /^\p{L}+/u.exec(following)?.[0];
  if (!before || !after) return false;
  if (line.endsWith("\u00ad") || known.has((before + after).toLowerCase())) return true;
  if (!/^\p{Ll}/u.test(after)) return false;
  if (known.has(`${before}-${after}`.toLowerCase()) || COMPOUND.test(after) || (before.length > 2 && after.length > 2 && known.has(before.toLowerCase()) && known.has(after))) return false;
  return known.has("\u00ad");
}

const COMMON: [string, RegExp][] = [
  ["en", /^(the|of|and|to|is|that|with|for|by|this|are|from)$/], ["fr", /^(le|les|des|et|une|du|est|dans|pour|qui|au|sur|vous)$/], ["es", /^(el|los|las|y|del|una|por|con|que|es|para|se)$/],
  ["de", /^(der|die|das|und|ist|mit|von|den|zu|ein|eine|nicht|auf)$/], ["it", /^(il|di|che|della|e|per|una|sono|con|gli|nel|non)$/], ["pt", /^(o|os|as|e|da|do|uma|com|para|que|em|não)$/], ["nl", /^(het|een|van|de|en|dat|op|te|zijn|voor|met|niet)$/],
];

/** The language of a text by its most common words. What the file says about itself is often wrong. */
function guessLanguage(sketches: Sketch[]): string | undefined {
  const counts = new Map(COMMON.map(([code]) => [code, 0]));
  for (const { lines } of sketches.slice(0, 20)) for (const line of lines) for (const word of line.text.toLowerCase().split(/[^\p{L}]+/u)) for (const [code, usual] of COMMON) if (usual.test(word)) counts.set(code, counts.get(code)! + 1);
  const [first, second] = [...counts].toSorted((a, b) => b[1] - a[1]);
  return first![1] > 3 && first![1] > second![1] ? first![0] : undefined;
}

const normal = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function headingLevel(paragraph: Paragraph, context: Context): number {
  const text = plain(paragraph).trim();
  if (text.length > 200 || paragraph.lines.length > 4 || !/\p{L}{2}/u.test(text) || paragraph.runs.some((run) => run.style.mono) || paragraph.list?.ordered === false) return 0;
  const marked = context.outline.get(normal((paragraph.list ? `${paragraph.list.marker} ` : "") + text));
  if (marked) return Math.min(6, marked);
  const size = paragraph.lines[0]!.size;
  const rank = context.headings.findIndex((other) => near(other, size, 0.3));
  if (rank >= 0 && !(paragraph.wraps && paragraph.lines.length > 2)) return Math.min(6, rank + 1);
  const strong = paragraph.runs.every((run) => run.style.bold || !run.text.trim());
  const alone = !/[.:,;]$/.test(text) && paragraph.lines.length < 3 && paragraph.tabs.length < 2 && !text.includes("\n") && size >= context.bodySize * 0.98;
  return strong && alone && text.length < 120 ? Math.min(6, context.headings.length + 1) : 0;
}

/** Headings are not found in tables, where bold is only for the first row. */
function calm(blocks: Block[], inTable = false): void {
  for (const block of blocks) {
    if (block.kind === "paragraph" && inTable) block.level = 0;
    if (block.kind === "table") for (const cell of block.cells) calm(cell.blocks, inTable || !block.frame);
    if (block.kind === "columns") for (const column of block.columns) calm(column.blocks, inTable || (!block.flowing && height(block.box) < 100));
  }
}

interface Sketch {
  height: number;
  lines: { text: string; box: Box; size: number; bold: boolean }[];
}

/** A quick look at the lines of a page. */
function sketch(page: mupdf.PDFPage): Sketch {
  const [, top, , bottom] = page.getBounds();
  const lines: Sketch["lines"] = [];
  let text = "", size = 0, bold = true, box: Box = [0, 0, 0, 0], flat = true;
  const walked = page.toStructuredText("preserve-whitespace");
  walked.walk({
    beginLine(bounds, _mode, direction) { text = ""; size = 0; box = bounds as Box; bold = true; flat = Math.abs(direction[1]) < 0.01; },
    onChar(character, _origin, font, letter) { text += character; size = Math.max(size, letter); if (!text.trim()) return; bold &&= font.isBold(); },
    endLine() { if (text.trim() && flat) lines.push({ text: text.trim(), box, size: Math.round(size * 2) / 2, bold }); },
  });
  walked.destroy();
  return { height: bottom - top, lines };
}

/** Where the header and the footer of a page are. */
interface Margins {
  header: Box[];
  footer: Box[];
}

type SketchLine = Sketch["lines"][number];
const NUMBERS = /\d+/g;
/** A line without its numbers, at its height. */
const pattern = (line: SketchLine): string => `${line.text.replace(NUMBERS, "#")} ${Math.round(line.box[1] / 3)}`;

/** Lines side by side, from top to bottom. */
function sideBySide(lines: SketchLine[]): SketchLine[][] {
  const rows: SketchLine[][] = [];
  let bottom = -Infinity;
  for (const line of lines.toSorted((a, b) => a.box[1] - b.box[1])) {
    if (line.box[1] < bottom - 0.25 * line.size) rows.at(-1)!.push(line);
    else rows.push([line]);
    bottom = Math.max(...rows.at(-1)!.map((other) => other.box[3]));
  }
  return rows;
}

/** The lines at the top and at the bottom that come back from page to page, with only the page number changing. What belongs to a table or a text beside them is not one of those. */
function findMargins(sketches: Sketch[]): (index: number) => Margins {
  const seen = new Map<string, { page: number; numbers: number[] }[]>();
  const pages = sketches.map(({ height: tall, lines }, page) => {
    const rows = sideBySide(lines);
    const header = rows.filter((row) => row.every((line) => line.box[3] < 0.13 * tall)), footer = rows.filter((row) => row.every((line) => line.box[1] > 0.87 * tall));
    for (const line of [...header, ...footer].flat()) {
      const key = pattern(line), places = seen.get(key) ?? [];
      places.push({ page, numbers: (line.text.match(NUMBERS) ?? []).map(Number) });
      seen.set(key, places);
    }
    return { rows, header, footer, tall, lines };
  });
  const apart = new Set<string>(); // lines that stand alone on one page at least, so they do on the others
  const read = (index: number): Margins => {
    const { rows, header, footer, tall, lines } = pages[index]!;
    const comesBack = (line: SketchLine): boolean => {
      const numbers = (line.text.match(NUMBERS) ?? []).map(Number);
      return seen.get(pattern(line))!.some((other) => other.page !== index && other.numbers.every((number, at) => number === numbers[at] || number - numbers[at]! === other.page - index))
        && lines.filter((other) => other.text === line.text).length < 3;
    };
    const isNumber = (row: SketchLine[]): boolean => row.length === 1 && row[0]!.box[1] > 0.9 * tall && /^(page|p\.|-|–)?\s*\d{1,4}\s*(-|–|(\/|of|sur|de|von)\s*\d+)?$/i.test(row[0]!.text);
    /** Whether a row goes on in the one beside it, as the rows of a table and the lines of a text do. */
    const joined = (row: SketchLine[], beside: SketchLine[] | undefined): boolean => {
      if (!beside) return false;
      const [a, b] = [union(row.map((line) => line.box)), union(beside.map((line) => line.box))];
      const gap = Math.max(a[1] - b[3], b[1] - a[3]), size = Math.max(...row.map((line) => line.size));
      const above = row.filter((line) => beside.some((other) => other.box[0] < line.box[2] && line.box[0] < other.box[2]));
      return gap < 0.35 * size && near(size, Math.max(...beside.map((line) => line.size)), 0.6) || (above.length > 1 && beside.length > 1 && gap < 1.5 * size);
    };
    /** From the row that is the nearest to the text to the edge of the page. */
    const keep = (candidates: SketchLine[][], step: 1 | -1): Box[] => {
      const found: Box[][] = [];
      let body: SketchLine[] | undefined = rows[rows.indexOf(candidates[0]!) + step];
      for (const row of candidates) {
        const repeated = row.filter(comesBack);
        // The pages between two of them may have been left out: the number is still at its place, beside words that come back.
        const isNumbered = repeated.some((line) => /\p{L}/u.test(line.text)) && row.every((line) => repeated.includes(line) || (/^\d{1,4}$/.test(line.text) && seen.get(pattern(line))!.length > 1)) && !joined(row, body);
        const own = isNumber(row) || isNumbered ? row : row.some((line) => !repeated.includes(line) && /\d/.test(line.text)) ? [] : repeated.some((line) => /^\d+$/.test(line.text)) && !joined(row, body) ? row : repeated; // a title beside the page number goes with it
        if (!own.length || (!own.every((line) => apart.has(pattern(line))) && joined(row, body))) { body = row; found.push([]); continue; }
        body = undefined;
        for (const line of own) apart.add(pattern(line));
        found.push(own.length === row.length ? [union(row.map((line) => line.box))] : own.map((line) => line.box));
      }
      // A line with another text between it and the edge of the page, like a title under another one, belongs to the text.
      return found.slice(found.findLastIndex((boxes) => !boxes.length) + 1).flat();
    };
    return { header: keep(header.toReversed(), 1), footer: keep(footer, -1) };
  };
  for (const index of pages.keys()) read(index);
  return read;
}

const isSame = (one: { text: string; box: Box }, other: { text: string; box: Box }): boolean => normal(one.text) === normal(other.text) && [0, 1].every((side) => near(middle(one.box)[side]!, middle(other.box)[side]!, 20));

function learn(document: Pdf, sketches: Sketch[]): Context {
  const sizes = new Map<number, number>();
  const large = new Map<number, number>();
  const known = new Set<string>();
  let cuts = 0;
  for (const { lines } of sketches) {
    for (const [index, line] of lines.entries()) {
      sizes.set(line.size, (sizes.get(line.size) ?? 0) + line.text.length);
      if (line.text.length < 120 && /\p{L}{2}/u.test(line.text)) large.set(line.size, (large.get(line.size) ?? 0) + 1);
      const cutAbove = /\p{Ll}[-\u00ad\u2010]$/u.test(lines[index - 1]?.text ?? "");
      const whole = line.text.toLowerCase().replace(/\p{L}+[-\u00ad\u2010]$/u, "").replace(cutAbove ? /^\p{L}+/u : "", "");
      for (const word of whole.match(/\p{L}+(?:-\p{L}+)*(?=\P{L}|$)/gu) ?? []) known.add(word);
      if (/\p{Ll}[-\u00ad\u2010]$/u.test(line.text) && /^\p{Ll}/u.test(lines[index + 1]?.text ?? "")) cuts++;
    }
  }
  if (cuts > 2) known.add("\u00ad"); // the document cuts its words
  const bodySize = [...sizes].reduce((best, entry) => (entry[1] > best[1] ? entry : best), [11, 0])[0];
  const titles = [...large.keys()].filter((size) => size > 1.13 * bodySize).toSorted((a, b) => b - a);
  const headings = titles.filter((size, index) => !index || titles[index - 1]! - size > 0.5).slice(0, 5);
  const outline = new Map<string, number>();
  const visit = (items: NonNullable<ReturnType<Pdf["loadOutline"]>>, depth: number): void => {
    for (const item of items) {
      if (item.title && !outline.has(normal(item.title))) outline.set(normal(item.title), depth);
      if (item.down) visit(item.down, depth + 1);
    }
  };
  visit(document.loadOutline() ?? [], 1);
  const enlarged = sketches.flatMap(({ lines }) => lines).filter((line) => line.size > 2.5 * bodySize);
  const stamps = enlarged.filter((line) => enlarged.filter((other) => isSame(line, other)).length > 2);
  return { bodySize, headings, words: known, outline, stamps };
}

/** Text drawn sideways on most of a page: the page is turned, to read it as usual. */
function straighten(document: Pdf, index: number): mupdf.PDFPage {
  const page = document.loadPage(index);
  const turns = new Map<number, number>();
  page.toStructuredText("preserve-whitespace").walk({
    beginLine(_box, _mode, [x, y]) { const turn = (Math.round(Math.atan2(y, x) / (Math.PI / 2)) * 90 + 360) % 360; turns.set(turn, (turns.get(turn) ?? 0) + 1); },
  });
  const [turn, count] = [...turns].reduce((best, entry) => (entry[1] > best[1] ? entry : best), [0, 0]);
  if (!turn || count < 4) return page;
  const object = page.getObject();
  const now = object.getInheritable("Rotate");
  object.put("Rotate", ((now.isNumber() ? now.asNumber() : 0) + 360 - turn) % 360);
  return document.loadPage(index);
}

/** Two boxes side by side, or one over the other, that share an edge. */
const share = (a: Box, b: Box): boolean => ([[0, 1], [1, 0]] as const).some(([along, across]) => near(a[along], b[along], 1.5) && near(a[along + 2]!, b[along + 2]!, 1.5) && (near(a[across + 2]!, b[across]!, 1.5) || near(b[across + 2]!, a[across]!, 1.5)));

/** The lines to write on after a label, perhaps with a text on them already, go with the label. Gives the lines that it used, and the texts. */
function joinFields(texts: Piece[], rules: Rule[]): { fields: Rule[]; pieces: Piece[] } {
  let pieces = texts;
  const flat = rules.filter((rule) => rule.flat).toSorted((a, b) => a.from - b.from);
  const touches = (rule: Rule): boolean => rules.some((other) => !other.flat && other.at > rule.from - 3 && other.at < rule.to + 3 && other.from < rule.at + 3 && other.to > rule.at - 3);
  const fields = flat.filter((rule) => {
    const { from, to, at } = rule;
    const row = pieces.filter(({ baseline, size }) => at - baseline > -0.1 * size && at - baseline < 0.6 * size);
    const over = row.filter(({ box }) => box[2] > from + 1 && box[0] < to), [written] = over;
    const label = row.filter(({ box, size }) => box[0] < from && from - box[2] < 3 * size && from > box[2] - 1).toSorted((a, b) => b.box[2] - a.box[2])[0]
      ?? (written && written.box[0] < from - written.size ? written : undefined);
    // One between two texts may be short.
    const isBetween = label && !written && from - label.box[2] < 0.55 * label.size && row.some(({ box, size }) => box[0] > to - 1 && box[0] - to < 0.55 * size);
    if (!label || over.length > 1 || to - from < (isBetween ? 1.5 : 3) * label.size || touches(rule) || flat.some((other) => other !== rule && near(other.at, at, 1) && holds([other.from, 0, other.to, 2], [label.box[0] + 1, 1]))) return false;
    if (written && (to - written.box[2] < 2 * written.size || (written !== label && written.box[0] - from > 1.5 * written.size))) return false;
    const line = written && written !== label ? joinRow([label, written]) : label, isClose = rule.dotted && from > line.box[2] && from - line.box[2] < 2 * line.size;
    const start = isClose ? line.box[2] + 0.25 * line.size : Math.max(from, line.box[2]);
    // Dots lead from a name to its price or its page, and a sentence may go on after a gap to fill in.
    const next = row.find(({ box, size }) => box[0] > to - 1 && box[0] - to < (rule.dotted ? 1 : 0.55) * size), end = line.glyphs.at(-1)!, last = rule.dotted ? next?.box[0] ?? to : to;
    const lined = (glyph: Glyph): Glyph => ({ ...glyph, style: { ...glyph.style, underline: rule.dotted ? "dotted" : true } });
    const glyphs = [...line.glyphs.map((glyph) => (written && glyph.text !== "\t" && glyph.left > from - 1 ? lined(glyph) : glyph)), ...(isClose && line.glyphs.at(-1)!.text !== " " ? [{ ...line.glyphs.at(-1)!, text: " ", left: line.box[2], right: start }] : []), lined({ text: FIELD, left: start, right: last, style: { ...end.style, link: "" }, drop: 0 })];
    if (next && next.box[0] - last > 0.15 * next.size) glyphs.push({ text: " ", left: last, right: next.box[0], style: next.glyphs[0]!.style, drop: 0 });
    if (next) glyphs.push(...next.glyphs.slice(next.glyphs.findIndex((glyph) => glyph.text.trim())));
    pieces = pieces.flatMap((piece) => (piece === label ? [{ ...line, glyphs, box: [line.box[0], line.box[1], next ? next.box[2] : to, line.box[3]] }] : piece === written || piece === next ? [] : [piece]));
    return true;
  });
  return { fields, pieces };
}

/** Dots with spaces between them, from a title to its page, are one dotted line. */
function joinLeaders(piece: Piece): Piece {
  const ink = piece.glyphs.filter((glyph) => glyph.text.trim() && glyph.text !== "\u2060"), end = ink.findLastIndex((glyph) => glyph.text === "."), start = ink.findLastIndex((glyph, index) => index < end && glyph.text !== ".") + 1;
  const [first, last, next] = [ink[start], ink[end], ink[end + 1]];
  if (end - start < 7 || !start || ink[start + 1]!.left - first!.right < 0.1 * piece.size || !first || !last || !next || ink.length - end > 9 || piece.glyphs.slice(piece.glyphs.indexOf(next)).some((glyph) => glyph.text === " ")) return piece;
  const before = piece.glyphs.slice(0, piece.glyphs.indexOf(ink[start - 1]!) + 1);
  return { ...piece, tabs: [], glyphs: [...before, { ...first, text: FIELD, right: next.left, style: { ...first.style, underline: "dotted" } }, ...piece.glyphs.slice(piece.glyphs.indexOf(next))] };
}

/** The formulas with fractions, a short line with a text over it and one under its middle, and those with a matrix, a large bracket with several lines in it. No line of text can hold them. */
function formulasOf(pieces: Piece[], rules: Rule[]): { box: Box; texts: { piece: Piece }[] }[] {
  const found: { box: Box; texts: { piece: Piece }[] }[] = [];
  // The side of a cell goes on in the side of the next one, or meets the line between two columns. The line of a fraction stands alone.
  const isSide = (rule: Rule): boolean => rules.some((other) => other.flat === rule.flat ? near(other.at, rule.at, 1) && (near(other.from, rule.to, 1) || near(other.to, rule.from, 1)) : (near(other.at, rule.from, 1.5) || near(other.at, rule.to, 1.5)) && other.from < rule.at + 1.5 && other.to > rule.at - 1.5);
  for (const rule of rules) {
    const { flat, at, from, to } = rule;
    if (!flat || to - from > 150 || isSide(rule) || found.some(({ box }) => holds(box, [(from + to) / 2, at]))) continue;
    // What is under it may be read with the sign after it.
    const below = pieces.filter(({ size, baseline, glyphs }) => {
      const own = glyphs.filter((glyph) => glyph.text.trim() && glyph.left > from - 1 && glyph.right < to + 1);
      return own.length > 0 && own[0] === glyphs.find((glyph) => glyph.text.trim()) && baseline > at + 0.4 * size && baseline < at + 1.6 * size && near((own[0]!.left + own.at(-1)!.right) / 2, (from + to) / 2, 2);
    });
    const above = pieces.filter(({ box, size, baseline, glyphs }) => box[1] < at - 0.5 * size && baseline > at - 0.8 * size && baseline < at + 0.5 * size && glyphs.some((glyph) => glyph.left > from - 1 && glyph.right < to + 1));
    if (below.length && above.length) take([...above, ...below]);
  }
  for (const piece of pieces) if (/[([|{]/.test(textOf(piece)) && !found.some(({ box }) => holds(box, middle(piece.box))) && piece.glyphs.some((glyph) => glyph.text.trim() && Math.abs(glyph.drop) > 0.4 * piece.size)) take([piece]);

  /** Everything that touches them is in the formula. */
  function take(own: Piece[]): void {
    let box = union(own.map((piece) => piece.box));
    for (;;) {
      const next = pieces.find((piece) => !own.includes(piece) && meet(piece.box, grow(box, 1.5 * own[0]!.size, 0.3 * own[0]!.size)));
      if (!next) break;
      own.push(next);
      box = union([box, next.box]);
    }
    if (own.every((piece) => words(piece).length < 9) && own.some((piece) => /[=≤≥≈]/.test(textOf(piece)))) found.push({ box: grow(union([box, ...own.map(({ box: [left, top, right, bottom], glyphs }): Box => { const drops = [0, ...glyphs.map((glyph) => glyph.drop)]; return [left, top + Math.min(...drops), right, bottom + Math.max(...drops)]; })]), 1), texts: pieces.filter((piece) => own.includes(piece)).map((piece) => ({ piece })) });
  }
  return found;
}

/** A large first letter, as high as two lines or more, goes back to the first of the lines beside it. They start where it does. */
function joinInitials(pieces: Piece[]): Piece[] {
  let found = pieces;
  for (const piece of pieces) {
    const ink = piece.glyphs.filter((glyph) => glyph.text.trim()), [initial] = ink;
    if (!initial || !/^\p{Lu}$/u.test(initial.text)) continue;
    const after = piece.glyphs.slice(piece.glyphs.indexOf(initial) + 1), next = ink[1], large = initial.style.size;
    if (next && next.style.size > 0.6 * large) continue;
    const rest = next && pieceOf(after.slice(after.indexOf(next)), piece.baseline, next.style.size);
    const lines = [...found.filter((other) => other !== piece), ...(rest ? [rest] : [])].filter(({ box, size, baseline }) => size < 0.6 * large && box[0] > initial.right - 0.1 * large && box[0] < initial.right + size && baseline > piece.baseline - 0.8 * large && baseline < piece.baseline + 0.5 * size).toSorted((a, b) => a.baseline - b.baseline);
    if (lines.length < 2 || !near(lines.at(-1)!.baseline, piece.baseline, 0.5 * lines[0]!.size)) continue;
    // More lines may stand beside its foot.
    const [{ box: [left], size }] = lines as [Piece, ...Piece[]];
    for (const other of found.toSorted((a, b) => a.baseline - b.baseline)) {
      const below = other.baseline - lines.at(-1)!.baseline;
      if (other !== piece && near(other.box[0], left, 1) && near(other.size, size, 0.5) && below > 0.5 * size && below < 1.6 * size) lines.push(other);
    }
    const moved = new Map(lines.map((line, index): [Piece, Piece] => {
      const [first, ...others] = line.glyphs as [Glyph, ...Glyph[]];
      const glyphs = index ? [{ ...first, left: initial.left }, ...others] : [{ ...first, text: initial.text, left: initial.left, right: first.left }, first, ...others];
      return [line, { ...line, glyphs, box: [initial.left, line.box[1], line.box[2], line.box[3]] }];
    }));
    found = found.flatMap((other) => (other === piece ? (rest ? [moved.get(rest) ?? rest] : []) : [moved.get(other) ?? other]));
  }
  return found;
}

/** The boxes to tick become signs, before the texts that they stand beside. Gives the boxes that it used, and the texts. */
function readTicks(pieces: Piece[], panels: Panel[], arts: Box[], alone: (box: Box) => boolean): { ticks: Box[]; pieces: Piece[] } {
  const ticks: Box[] = [];
  let found = pieces;
  for (const { box, border, fill } of panels) {
    if (!border || fill || height(box) < 5 || height(box) > 16 || !near(width(box), height(box), 1.5) || panels.some((other) => other.box !== box && share(other.box, box))) continue;
    const row = found.filter((piece) => middle(box)[1] > piece.box[1] - 2 && middle(box)[1] < piece.box[3] + 2);
    const isIn = (glyph: Glyph): boolean => glyph.text.trim() !== "" && holds(box, [(glyph.left + glyph.right) / 2, middle(box)[1]]);
    const marks = row.flatMap((piece) => piece.glyphs.filter(isIn));
    if (marks.length > 1 || marks.some(({ text }) => !/[xX✓✔✗✘•■×]/.test(text))) continue;
    const beside = row.flatMap((piece) => piece.glyphs.filter((glyph) => glyph.text.trim() && glyph.left > box[2] - 1 && glyph.left - box[2] < 1.5 * piece.size).map((glyph) => ({ piece, glyph }))).toSorted((a, b) => a.glyph.left - b.glyph.left)[0];
    if (!beside && !alone(box)) continue;
    const text = !marks.length && !arts.some((art) => holds(box, middle(art))) ? "☐" : /[✓✔]/.test(marks[0]?.text ?? "") ? "☑" : "☒";
    const size = height(box), plainStyle: Style = { font: "Arial", size, bold: false, italic: false, mono: false, serif: false, color: border.color, underline: false, strike: false, spacing: 0, rise: 0, link: "" };
    const sign: Glyph = { text, left: box[0], right: box[2], style: beside ? { ...beside.glyph.style, bold: false, italic: false, link: "", underline: false } : plainStyle, drop: 0 };
    ticks.push(box);
    const place = (piece: Piece): Box => [Math.min(piece.box[0], box[0]), piece.box[1], Math.max(piece.box[2], box[2]), piece.box[3]];
    const holder = marks[0] && row.find((piece) => piece.glyphs.includes(marks[0]!));
    if (holder) found = found.map((piece) => (piece === holder ? { ...piece, box: place(piece), glyphs: piece.glyphs.map((glyph) => (glyph === marks[0] ? sign : glyph)) } : piece));
    else if (beside) found = found.map((piece) => (piece === beside.piece ? { ...piece, box: place(piece), glyphs: piece.glyphs.toSpliced(piece.glyphs.indexOf(beside.glyph), 0, sign, { ...sign, text: " ", left: box[2], right: beside.glyph.left }) } : piece));
    else found = [...found, pieceOf([sign], box[3] - 0.1 * size, size)!];
  }
  return { ticks, pieces: found };
}

const inkOf = (piece: Piece): number => piece.glyphs.filter((glyph) => glyph.text.trim()).length;

function readPage(page: mupdf.PDFPage, number: number, context: Context, margins: Margins, withPictures: boolean): PageLayout {
  const [x0, y0, x1, y1] = page.getBounds();
  const area: Box = [x0, y0, x1, y1];
  const drawings = readDrawings(page, area);
  const raw = readLetters(page, drawings.rules, drawings);
  const loose = drawings.rules.filter((rule) => !raw.used.has(rule)), { fields, pieces: labelled } = joinFields(raw.pieces, loose), lines = loose.filter((rule) => !fields.includes(rule));
  // An outlined box with lines from side to side in it is the edge of a table, and those that share an edge are its cells.
  const outlines = drawings.panels.filter(({ box, border, radius }, index) => border && !radius && drawings.panels.some((other, at) => at !== index && other.border && !other.radius && share(other.box, box)) || border && !radius && lines.some(({ flat, at, from, to }) => {
    const [start, end, top, bottom] = flat ? [box[0], box[2], box[1], box[3]] : [box[1], box[3], box[0], box[2]];
    return near(from, start, 2) && near(to, end, 2) && at > top + 3 && at < bottom - 3;
  }));
  let rules = [...lines, ...outlines.flatMap(({ box: [left, top, right, bottom], border }): Rule[] => [
    ...[top, bottom].map((at) => ({ ...border!, flat: true, at, from: left, to: right })), ...[left, right].map((at) => ({ ...border!, flat: false, at, from: top, to: bottom })),
  ])];
  // Four lines around a text are a box.
  const boxed = rules.filter((rule) => rule.flat).flatMap((top) => {
    const isEnd = (value: number, end: number): boolean => near(value, end, 3);
    const bottom = rules.find((rule) => rule.flat && rule.at > top.at + 8 && isEnd(rule.from, top.from) && isEnd(rule.to, top.to));
    const [left, right] = [top.from, top.to].map((end) => bottom && rules.find((rule) => !rule.flat && isEnd(rule.at, end) && isEnd(rule.from, top.at) && isEnd(rule.to, bottom.at)));
    if (!bottom || !left || !right) return [];
    const box: Box = [left.at, top.at, right.at, bottom.at], own = [top, bottom, left, right];
    const others = rules.filter((rule) => !own.includes(rule) && meet(grow(box, 3), rule.flat ? [rule.from, rule.at, rule.to, rule.at + 0.1] : [rule.at, rule.from, rule.at + 0.1, rule.to]));
    return others.length ? [] : [{ box, border: top, own }];
  });
  rules = rules.filter((rule) => !boxed.some(({ own }) => own.includes(rule)));
  for (const { box, border } of boxed) {
    // Its ground may be painted apart from them.
    const ground = drawings.panels.find((panel) => panel.fill && !panel.border && panel.box.every((edge, index) => near(edge, box[index]!, 3)));
    if (ground) ground.border = border;
    else drawings.panels.push({ box, border, radius: 0 });
  }
  const { ticks, pieces: ticked } = readTicks(labelled, drawings.panels, drawings.arts.map((art) => art.box), (box) => gridOf(lines).some((grid) => holds(grid.box, middle(box))));
  let pieces: Piece[] = joinInitials(ticked).map(joinLeaders);
  const wholePage = (box: Box): boolean => width(box) * height(box) > 0.85 * width(area) * height(area);
  // The lines around a whole page are only drawn.
  const around = drawings.panels.filter((panel) => panel.border && wholePage(panel.box)).flatMap(({ box: [left, top, right, bottom], border }) => {
    const { color, width: thick } = border!;
    return ([[left, top, right, top + thick], [left, bottom - thick, right, bottom], [left, top, left + thick, bottom], [right - thick, top, right, bottom]] as Box[]).map((box) => ({ box, color }));
  });
  const background = drawings.panels.findLast((panel) => panel.fill && wholePage(panel.box))?.fill ?? "";
  const panels = joinStrips(drawings.panels.filter((panel) => !wholePage(panel.box) && !highlights(panel)), drawings.order);

  /** Whether a color is only behind some words of a line. They keep it. */
  function highlights({ box, fill, border }: Panel): boolean {
    if (!fill || border) return false;
    const line = pieces.find((piece) => piece.baseline - 0.3 * piece.size > box[1] && piece.baseline - 0.3 * piece.size < box[3] && height(box) < 1.9 * piece.size && piece.box[0] < box[2] && piece.box[2] > box[0]);
    const behind = (glyph: Glyph): boolean => (glyph.left + glyph.right) / 2 > box[0] && (glyph.left + glyph.right) / 2 < box[2];
    const under = line?.glyphs.filter(behind) ?? [], marked = under.slice(0, under.findLastIndex((glyph) => glyph.text.trim()) + 1); // not the space after them
    // Colors side by side that meet in a wide space of the line are cells of a table.
    const spaces = line ? gaps(words(line).map((word) => word.box), 0.4 * line.size) : [];
    const level = drawings.panels.filter((other) => other.fill && near(other.box[1], box[1], 1) && near(other.box[3], box[3], 1));
    const isSentence = line?.glyphs.some((glyph) => glyph.text.trim() && !level.some((other) => glyph.left > other.box[0] - 1 && glyph.right < other.box[2] + 1));
    const isCell = !isSentence && drawings.panels.some((other) => other.fill && near(other.box[1], box[1], 1) && near(other.box[3], box[3], 1) && [[box[2], other.box[0]], [other.box[2], box[0]]].some(([from, to]) => near(from!, to!, 6) && spaces.some(([start, end]) => start < to! && end > from!)));
    if (isCell || !marked.some((glyph) => glyph.text.trim()) || line!.glyphs.every((glyph) => behind(glyph) || !glyph.text.trim())) return false;
    for (const glyph of marked) glyph.style = { ...glyph.style, highlight: fill };
    // A badge is wider than its word: a space at each side keeps its color, and another one stands before the text.
    const glyphs = line!.glyphs, [first, last] = [marked.find((glyph) => glyph.text.trim())!, marked.at(-1)!], enough = 0.25 * line!.size;
    if (first.left - box[0] > enough && box[2] - last.right > enough) {
      const end = glyphs.indexOf(last) + 1, next = glyphs.findIndex((glyph, index) => index >= end && glyph.text.trim());
      const space = (left: number, right: number, style: Style): Glyph => ({ text: " ", left, right, style, drop: 0 });
      const side = (left: number, right: number, style: Style): Glyph => ({ ...space(left, right, style), text: " ".repeat(Math.min(4, Math.max(1, Math.round((right - left) / (0.27 * style.size))))) });
      glyphs.splice(end, Math.max(0, next - end), side(last.right, box[2], last.style), ...(next < 0 ? [] : [space(box[2], glyphs[next]!.left, glyphs[next]!.style)]));
      const start = glyphs.indexOf(first), before = glyphs.slice(0, start).findLastIndex((glyph) => glyph.text.trim());
      glyphs.splice(before + 1, start - before - 1, ...(before < 0 ? [] : [space(glyphs[before]!.right, box[0], glyphs[before]!.style)]), side(box[0], first.left, first.style));
      line!.box = [Math.min(line!.box[0], box[0]), line!.box[1], Math.max(line!.box[2], next < 0 ? box[2] : 0), line!.box[3]];
    }
    return true;
  }

  // A large text under others, like "DRAFT" across the page, is not one of their lines.
  const watermarks = pieces.filter((piece) => {
    const { box, size } = piece;
    return size > 2.5 * context.bodySize && (context.stamps.some((stamp) => isSame(stamp, { text: textOf(piece), box })) || pieces.some((other) => other.size < 0.5 * size && holds(box, middle(other.box))));
  });
  pieces = pieces.filter((piece) => !watermarks.includes(piece));
  let turned = [...raw.turned, ...watermarks.map((piece): Paragraph => ({ kind: "paragraph", box: piece.box, lines: [{ box: piece.box, baseline: piece.baseline, size: piece.size, runs: runsOf(piece.glyphs) }], runs: runsOf(piece.glyphs), align: "left", wraps: false, right: piece.box[2], indent: 0, leading: 1.2 * piece.size, angle: 0, tabs: [], level: 0 }))];

  const charts = findCharts(drawings, pieces.map((piece) => ({ box: piece.box, size: piece.size, text: textOf(piece), piece })), area);
  const formulas = formulasOf(pieces, drawings.rules);
  // A small box with a drawing and a word or two is a logo or a button.
  const logos = panels.filter(({ box }) => width(box) < 150 && height(box) < 50 && !panels.some((other) => other.box !== box && share(other.box, box))).flatMap(({ box }) => {
    const own = pieces.filter((piece) => holds(box, middle(piece.box))), drawn = [...drawings.arts.map((art) => art.box), ...drawings.images].filter((art) => holds(box, middle(art)));
    const isBeside = drawn.some((art) => own.length === 1 && height(art) > 0.7 * own[0]!.size && width(art) < 0.7 * width(box) && (art[2] < own[0]!.box[0] + 1 || art[0] > own[0]!.box[2] - 1));
    return isBeside && words(own[0]!).length < 3 ? [{ box, texts: own.map((piece) => ({ piece })) }] : [];
  });
  const wholes = [...charts, ...formulas, ...logos]; // one picture each, with its words
  const inChart = (box: Box): boolean => wholes.some((chart) => holds(chart.box, middle(box)));

  // In a narrow column "%" may be under its number. They are read on one line, in the middle of the two.
  for (const sign of pieces.filter((piece) => textOf(piece) === "%")) {
    const number = pieces.find((piece) => /^\d+([.,]\d+)?$/.test(textOf(piece)) && near(piece.box[0], sign.box[0], 1) && sign.baseline > piece.baseline && sign.baseline - piece.baseline < 1.7 * piece.size);
    if (!number) continue;
    const baseline = (number.baseline + sign.baseline) / 2, space = number.box[2] + 0.25 * number.size;
    const moved = pieceOf(sign.glyphs.map((glyph) => ({ ...glyph, left: glyph.left - sign.box[0] + space, right: glyph.right - sign.box[0] + space })), baseline, sign.size)!;
    const whole = joinRow([pieceOf(number.glyphs, baseline, number.size)!, moved], " ");
    pieces = pieces.flatMap((piece) => (piece === number ? [whole] : piece === sign ? [] : [piece]));
  }

  // Bars that show the numbers of their lines, one under the other, perhaps over a bar of the whole length: they stand behind the text.
  const thin = panels.filter((panel) => panel.fill && height(panel.box) < 14 && !inChart(panel.box) && pieces.some((piece) => {
    const [, y] = middle(piece.box);
    return VALUE.test(textOf(piece)) && Math.abs(y - middle(panel.box)[1]) < 0.9 * piece.size && !holds(panel.box, middle(piece.box));
  }));
  const gauges = thin.filter(({ box }) => {
    const column = thin.filter((other) => near(other.box[0], box[0], 1) && near(height(other.box), height(box), 0.5));
    // Grounds of cells are all as wide as their column.
    return column.some((other) => other.box[1] > box[3] || other.box[3] < box[1]) && spread(column.map((other) => width(other.box))) > 1 && column.some((other) => width(other.box) > 4 * height(box));
  });

  // Bullets that are drawn.
  const bullets = new Set<Box>([...ticks, ...drawings.arts.map((art) => art.box).filter((art) => ticks.some((box) => holds(box, middle(art))))]);
  // The squares of a color key become signs of their color, before their names.
  const keys = panels.flatMap((panel) => {
    const { box, fill } = panel;
    const name = pieces.find((piece) => piece.box[0] > box[2] && piece.box[0] - box[2] < 1.2 * piece.size && near(middle(piece.box)[1], middle(box)[1], 0.4 * piece.size) && height(box) > 0.4 * piece.size && height(box) < 1.2 * piece.size);
    return fill && name && near(width(box), height(box), 1) && !inChart(box) && fill !== name.glyphs[0]!.style.color ? [{ box, fill, name }] : [];
  });
  if (new Set(keys.map(({ fill }) => fill)).size > 1) for (const { box, fill, name } of keys) {
    bullets.add(box);
    const style: Style = { ...name.glyphs[0]!.style, color: fill, bold: false, italic: false, link: "", underline: false };
    name.glyphs.unshift({ text: "■", left: box[0], right: box[2], style, drop: 0 }, { text: " ", left: box[2], right: name.box[0], style, drop: 0 });
    name.box = [box[0], name.box[1], name.box[2], name.box[3]];
  }
  const squares = panels.filter(({ box, fill }) => fill && width(box) < 6 && near(width(box), height(box), 0.5));
  const marksOf = (art: Pick<Drawings["arts"][number], "box">): Piece | undefined => {
    const [x, y] = middle(art.box);
    const gap = ({ box, glyphs }: Piece): number => (x > box[2] && glyphs[0]!.fromRight ? x - box[2] : box[0] - x); // from the side where its line starts
    return pieces.toSorted((a, b) => Math.abs(gap(a)) - Math.abs(gap(b))).find((other) => gap(other) > 0 && gap(other) < 2.5 * other.size && y < other.baseline && y > other.baseline - 0.7 * other.size && height(art.box) < 0.75 * other.size && width(art.box) < 0.75 * other.size && height(art.box) > 0.15 * other.size);
  };
  // Dots of several colors, one under the other, say a state: they keep their colors.
  const dots = drawings.arts.filter((art) => art.filled && marksOf(art) && near(width(art.box), height(art.box), 1) && !inChart(art.box));
  const states = new Set(dots.filter((art) => dots.some((other) => near(other.box[0], art.box[0], 1) && other.color !== art.color)).map((art) => art.box));
  for (const art of [...drawings.arts, ...squares.map(({ box, fill }) => ({ box, filled: true, color: fill! }))]) {
    const piece = marksOf(art);
    if (!piece || !near(width(art.box), height(art.box), 1) || inChart(art.box) || (squares.some((square) => square.box === art.box) && art.color !== piece.glyphs[0]!.style.color)) continue;
    bullets.add(art.box);
    const isState = states.has(art.box), style = { ...piece.glyphs[0]!.style, bold: false, italic: false, link: "", underline: false, ...(isState && { color: art.color }) };
    const atRight = art.box[0] > piece.box[2], [from, to] = atRight ? [piece.box[2], art.box[0]] : [art.box[2], piece.box[0]];
    const mark: Glyph = { text: isState ? "●" : art.filled ? "•" : "◦", left: art.box[0], right: art.box[2], style, drop: 0, ...(isState && { isState }), ...(atRight && { fromRight: true }) };
    const space: Glyph = { text: isState ? " " : "\t", left: from, right: to, style, drop: 0 };
    if (atRight) piece.glyphs.push(space, mark);
    else piece.glyphs.unshift(mark, space);
    if (!isState) piece.tabs = [{ from, at: to, align: "left" }];
    piece.box = [Math.min(art.box[0], piece.box[0]), piece.box[1], Math.max(art.box[2], piece.box[2]), piece.box[3]];
  }

  // Drawings and pictures that touch each other are one picture, with the short texts on it.
  const hasText = (box: Box): boolean => pieces.some((piece) => holds(box, middle(piece.box)));
  const grids = gridOf(rules).filter((grid) => grid.cells.length > 1);
  // Lines that start from one side only, with short texts, are those of a chart. So are lines with only numbers and bars that end between them.
  const drawnGrids = grids.filter(({ box, columns, rows, cells }) => {
    const texts = pieces.filter((piece) => holds(box, middle(piece.box))).map(textOf);
    const bars = panels.filter((panel) => panel.fill && holds(box, middle(panel.box)));
    const between = (side: 0 | 1, lines: number[]): boolean => lines.some((line) => {
      const ends = bars.flatMap((bar) => (near(bar.box[side], line, 2) ? [bar.box[side + 2]!] : near(bar.box[side + 2]!, line, 2) ? [bar.box[side]] : [])).filter((end) => !lines.some((other) => near(end, other, 2)));
      return ends.length > 1 && spread(ends) > 2;
    });
    // Squared paper, with a few letters on it.
    const [wide, tall] = [columns, rows].map((edges) => edges.slice(1).map((edge, index) => edge - edges[index]!)) as [number[], number[]];
    if (cells.length > 99 && texts.length < 0.05 * cells.length && spread([...wide, ...tall]) < 0.2 * median(wide)) return true;
    return (columns.length === 2 && rows.length > 3 && cells.some(({ borders }) => !borders.left !== !borders.right) && texts.every((text) => text.split(" ").length < 5))
      || (texts.every((text) => VALUE.test(text)) && (between(0, columns) || between(1, rows)));
  });
  const inTable = (box: Box): boolean => grids.some((grid) => !drawnGrids.includes(grid) && !inChart(grid.box) && holds(grid.box, middle(box)) && hasText(grid.box));
  const plainPanels = panels.filter((panel) => panel.fill && !bullets.has(panel.box) && !gauges.includes(panel) && !hasText(panel.box) && !inTable(panel.box) && height(panel.box) > 3 && !panels.some((other) => other !== panel && near(other.box[1], panel.box[1], 1) && near(other.box[3], panel.box[3], 1) && hasText(other.box) && Math.min(Math.abs(other.box[0] - panel.box[2]), Math.abs(panel.box[0] - other.box[2])) < 6));
  // A strip along a side of the page, beside all its texts, is only drawn.
  const strips = plainPanels.filter(({ box }) => (box[0] < x0 + 2 || box[2] > x1 - 2) && width(box) < 0.15 * (x1 - x0) && height(box) > 0.5 * (y1 - y0));
  // The colors behind some words of a line stay behind them.
  const marks = plainPanels.filter(({ box }) => pieces.some((piece) => height(box) < 2.5 * piece.size && words(piece).some((word) => holds(box, middle(word.box)))));
  const seeds = [...drawings.arts.filter((art) => !bullets.has(art.box)).map((art) => art.box), ...drawings.images, ...drawnGrids.map((grid) => grid.box), ...wholes.map((chart) => chart.box), ...plainPanels.filter((panel) => !marks.includes(panel) && !strips.includes(panel)).map((panel) => panel.box)];
  // A watermark that goes from a chart to the texts around it is not a part of the chart.
  const isBehind = (box: Box): boolean => charts.some((chart) => meet(chart.box, box) && !holds(chart.box, middle(box)) && pieces.some((piece) => holds(box, middle(piece.box)) && !inChart(piece.box)));
  // A page of charts, with no more than their titles and their names, is one picture.
  const plots = charts.length ? union(charts.map((chart) => chart.box)) : undefined;
  const isChart = plots !== undefined && width(plots) * height(plots) > 0.55 * width(area) * height(area) && pieces.every((piece) => words(piece).length < 15) && !grids.some((grid) => inTable(grid.box));
  const drawn = [false, true].flatMap((behind) => cluster(seeds.filter((box) => width(box) > 0.5 && height(box) > 0.5 && isBehind(box) === behind), 3)).filter((box) => width(box) > 4 && height(box) > 4);
  // Dozens of drawings and no letters: the words are drawn as shapes.
  const outlined = raw.pieces.length === 0 && drawn.length > 40;
  const clusters = isChart ? [] : outlined ? [union(drawn)] : drawn;
  const backdrop: Picture[] = [...gauges, ...marks, ...strips].map(({ box, fill, radius }) => ({ ...pictureOf(box, false), shape: { fill: fill!, radius }, order: drawings.order.get(box) }));
  backdrop.push(...around.map(({ box, color }) => ({ ...pictureOf(box, false), shape: { fill: color, radius: 0 } })));
  const pictures: Picture[] = [];
  if (isChart) {
    const own = [...drawn, ...pieces.map((piece) => piece.box), ...turned.map((paragraph) => paragraph.box)];
    pictures.push({ ...pictureOf(overlap(grow(union(own), 1), area), true), words: [...pieces.map(textOf), ...turned.map(plain)].join(" ") });
    pieces = [];
    turned = [];
  }
  const ocr = drawings.hiddenText;
  for (let box of clusters) {
    if (ocr && wholePage(box)) continue;
    const imaged = drawings.images.some((image) => meet(image, box));
    const own = wholes.filter((chart) => holds(grow(box, 1), middle(chart.box))).flatMap((chart) => chart.texts.map(({ piece }) => piece));
    // The outline of a stamp stands over the texts of the page, not around labels.
    const isStamp = raw.turned.some((text) => text.angle % 90 !== 0 && holds(box, middle(text.box)) && width(box) < 2 * width(text.box) && height(box) < 2 * height(text.box) + 20);
    const inside = seeds.filter((seed) => holds(box, middle(seed)));
    const isBadge = inside.length === 1 && drawings.arts.some((art) => art.filled && art.box === inside[0]);
    const labels = pieces.filter((piece) => {
      if (isStamp || isBadge) return false;
      if (own.includes(piece) || imaged) return own.includes(piece);
      const near = width(box) > 100 && height(box) > 60 ? grow(box, 2 * piece.size, 1.5 * piece.size) : box;
      return holds(near, middle(piece.box)) && textOf(piece).split(" ").length < 5 && piece.size <= 1.15 * context.bodySize && width(piece.box) < 0.5 * width(box);
    });
    const within = pieces.filter((piece) => holds(box, middle(piece.box)));
    const drawn = within.every((piece) => labels.includes(piece)) && !wholePage(box);
    if (drawn && labels.length) {
      pieces = pieces.filter((piece) => !labels.includes(piece));
      box = grow(union([box, ...labels.map((piece) => piece.box)]), 1);
    }
    const clipped: Box = [Math.max(box[0], x0), Math.max(box[1], y0), Math.min(box[2], x1), Math.min(box[3], y1)];
    if (width(clipped) < 2 || height(clipped) < 2) continue;
    const panel = inside.length === 1 ? plainPanels.find((other) => other.box.every((edge, index) => near(edge, box[index]!, 0.5))) : undefined;
    const shape = panel && { fill: panel.fill!, radius: panel.radius };
    const painted = plainPanels.filter((other) => inside.includes(other.box)), isPainted = painted.length > 1 && painted.length === inside.length && !labels.length;
    const parts = isPainted ? painted.toSorted((a, b) => drawings.order.get(a.box)! - drawings.order.get(b.box)!).map(({ box, fill, radius }) => ({ box, fill: fill!, radius })) : undefined;
    const picture: Picture = { ...pictureOf(clipped, drawn && labels.length > 0), shape, parts, order: Math.max(...seeds.filter((seed) => holds(box, middle(seed))).flatMap((seed) => drawings.order.get(seed) ?? [])), words: drawn && labels.length ? labels.map(textOf).join(" ") : undefined };
    (drawn ? pictures : backdrop).push(picture);
  }
  /** The picture of a turned or a large text. Over other texts it is alone in it, and its letters may be taller than its size. */
  function pictureOfText({ box, lines: [line] }: Paragraph): Picture {
    const { size } = line!;
    const isOver = raw.pieces.some((piece) => piece.size < 0.5 * size && holds(box, middle(piece.box)));
    return isOver ? pictureOf(grow(box, 0.1 * size, 0.3 * size), size) : pictureOf(box, true);
  }
  function pictureOf(box: Box, text: boolean | number): Picture {
    return { kind: "picture", box, ...(withPictures ? renderRegion(page, box, { text }) : { bytes: new Uint8Array(), type: "image/png" }) };
  }
  const drawnOver = (rule: Rule): boolean => pictures.some((picture) => holds(grow(picture.box, 2), rule.flat ? [(rule.from + rule.to) / 2, rule.at] : [rule.at, (rule.from + rule.to) / 2]));

  // Short lines at both sides of a title, as high as its middle, are only drawn.
  const besideTitles = rules.filter((rule) => rule.flat && !drawnOver(rule) && pieces.some(({ box, baseline, size }) => {
    if (rule.at > baseline - 0.1 * size || rule.at < baseline - 0.7 * size) return false;
    const gap = Math.max(box[0] - rule.to, rule.from - box[2]), mirrored = box[0] + box[2] - rule.from;
    return gap > 0 && gap < 3 * size && rules.some((other) => other.flat && near(other.at, rule.at, 1) && near(other.to, mirrored, 6) && near(other.to - other.from, rule.to - rule.from, 6));
  }));
  const header = pieces.filter((piece) => margins.header.some((box) => holds(box, middle(piece.box))));
  const footer = pieces.filter((piece) => margins.footer.some((box) => holds(box, middle(piece.box))));
  // A color behind the header or the footer only goes with it.
  const bands = panels.filter((panel) => {
    const over = panel.fill ? pieces.filter((piece) => holds(panel.box, middle(piece.box))) : [];
    return over.length > 0 && over.every((piece) => header.includes(piece) || footer.includes(piece));
  });
  pieces = pieces.filter((piece) => !header.includes(piece) && !footer.includes(piece));
  const textArea = pieces.length ? union(pieces.map((piece) => piece.box)) : area;
  const right = Math.max(textArea[2], ...pictures.map((picture) => picture.box[2]));
  // The free margin of a page is where its lines end: on the left when they are read from the right.
  const isMirrored = 2 * pieces.filter((piece) => isRtl(piece.glyphs)).length > pieces.length;
  const body: Box = [isMirrored ? Math.max(x0, Math.min(textArea[0], x0 + x1 - textArea[2])) : textArea[0], textArea[1], Math.min(x1, Math.max(right, x1 - (textArea[0] - x0))), textArea[3]];
  const blocks = region({ pieces, blocks: pictures, panels: panels.filter((panel) => !plainPanels.includes(panel) && !bands.includes(panel) && !gauges.includes(panel) && !ticks.includes(panel.box) && !pictures.some((picture) => picture.words !== undefined && holds(picture.box, middle(panel.box)) && width(panel.box) < width(picture.box) + 4 && height(panel.box) < height(picture.box) + 4)), rules: rules.filter((rule) => !drawnOver(rule) && !besideTitles.includes(rule)) }, body, { ...context, order: drawings.order, cards: backdrop.map((picture) => picture.box) });
  // A thick line beside a text, with no color next to it, is only drawn.
  for (const panel of plainPanels.filter((own) => isBar(own) && width(own.box) <= 4 && !panels.some((other) => other !== own && meet(grow(own.box, 2), other.box)) && !pictures.some((picture) => holds(grow(picture.box, 1), middle(own.box))))) {
    backdrop.push({ ...pictureOf(panel.box, false), shape: { fill: panel.fill!, radius: panel.radius }, order: drawings.order.get(panel.box) });
  }
  // An upright line goes with the columns that it stands between, or is only drawn.
  const beside = columnsIn(blocks);
  for (const { at, from, to, width: thick, color, dotted } of rules.filter((rule) => !rule.flat && rule.to - rule.from > (rule.width < 1.5 ? 60 : 8) && !drawnOver(rule) && !panels.some((panel) => panel.fill && isEdge(rule, panel.box)))) {
    const box: Box = [at - thick / 2, from, at + thick / 2, to];
    if (tablesOf(blocks).some((block) => meet(grow(block.box, 5), box)) || pieces.some((piece) => meet(piece.box, box))) continue;
    const owner = beside.find((block) => from < block.box[3] && to > block.box[1] && block.columns.some((column, index) => index && at > block.columns[index - 1]!.box[2] - 2 && at < column.box[0] + 2));
    if (owner) owner.lines.push({ box, border: { color, width: thick, dotted } });
    else backdrop.push({ ...pictureOf(box, false), shape: { fill: color, radius: 0 } });
  }
  // A line above the first text or below the last one is only drawn: no text stands beside it.
  for (const rule of rules) {
    const place: [number, number] = [(rule.from + rule.to) / 2, rule.at];
    if (!besideTitles.includes(rule) && (!rule.flat || rule.to - rule.from <= 30 || holds(body, place) || drawnOver(rule) || blocks.some((block) => holds(grow(block.box, 5), place)))) continue;
    backdrop.push({ ...pictureOf([rule.from, rule.at - rule.width / 2, rule.to, rule.at + rule.width / 2], false), shape: { fill: rule.color, radius: 0 } });
  }
  const side = (pieces: Piece[]): Block[] => {
    let own = pieces;
    const rows = (pieces: Piece[], area: Box): Block[] => stack(pieces.map((piece) => ({ box: piece.box, piece })), area, context);
    const grounds = bands.flatMap(({ box, fill, radius }): Block[] => {
      const inside = own.filter((piece) => holds(box, middle(piece.box)));
      own = own.filter((piece) => !inside.includes(piece));
      return inside.length ? [{ kind: "table", box, columns: [box[0], box[2]], rows: [box[1], box[3]], cells: [{ row: 0, column: 0, rowSpan: 1, columnSpan: 1, box, fill, borders: {}, blocks: rows(inside, body) }], frame: true, rtl: false, radius, order: drawings.order.get(box) }] : [];
    });
    const found = [...rows(own, body), ...grounds].toSorted((a, b) => a.box[1] - b.box[1]);
    calm(found, true);
    return found;
  };
  calm(blocks);
  const ink = raw.pieces.reduce((sum, piece) => sum + inkOf(piece), 0);
  return { number, width: x1 - x0, height: y1 - y0, background, backdrop: inOrderOf(backdrop), blocks, header: side(header), footer: side(footer), turned: turned.map((paragraph) => ({ paragraph, picture: { ...pictureOfText(paragraph), words: plain(paragraph) } })), scanned: outlined || (ink < 10 && drawings.images.some((image) => width(image) * height(image) > 0.4 * width(area) * height(area))) };
}

/** The drawings as they are painted, from back to front. Those that the page draws after them all have no order. */
export const inOrderOf = <T extends { order?: number }>(drawn: T[]): T[] => [...drawn.filter(({ order }) => order !== undefined).toSorted((a, b) => a.order! - b.order!), ...drawn.filter(({ order }) => order === undefined)];

/** The color behind a text may be painted line by line, each strip a little over the one before. They are one panel. */
function joinStrips(panels: Panel[], order: Map<Box, number>): Panel[] {
  const found: Panel[] = [];
  for (const panel of panels) {
    const { box, fill, border, radius } = panel;
    const last = found.findLast((other) => fill && !border && !radius && other.fill === fill && !other.border && !other.radius && near(other.box[0], box[0], 0.5) && near(other.box[2], box[2], 0.5) && box[1] > other.box[1] + 1 && box[1] < other.box[3] - 1 && box[3] > other.box[3] + 1);
    if (!last) { found.push(panel); continue; }
    const whole = union([last.box, box]);
    order.set(whole, order.get(last.box)!);
    found[found.indexOf(last)] = { ...last, box: whole };
  }
  return found;
}

/** Boxes that touch, together. */
function cluster(boxes: Box[], distance: number): Box[] {
  const found: Box[] = [];
  for (const box of boxes) {
    let joined = box;
    for (;;) {
      const index = found.findIndex((other) => meet(grow(other, distance), joined));
      if (index < 0) break;
      joined = union([joined, found.splice(index, 1)[0]!]);
    }
    found.push(joined);
  }
  return found;
}

export interface ReadOptions {
  pages?: number[]; // from 0, all by default
  pictures?: boolean; // true by default. Without them it is faster, and their bytes are empty
  progress?: (fraction: number) => void;
}

/** What is done with a page. If it fails, the error says which page it was. */
function named<T>(index: number, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw new Error(`Page ${index + 1} could not be read: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

export function readDocument(document: Pdf, { pages, pictures = true, progress }: ReadOptions = {}): DocumentLayout {
  const indexes = pages ?? Array.from({ length: document.countPages() }, (_, index) => index);
  const sketches = indexes.map((index) => named(index, () => sketch(straighten(document, index))));
  const context = learn(document, sketches);
  const margins = findMargins(sketches);
  const fonts = new Map<string, number>();
  let previous: Table | undefined;
  const read = indexes.map((index, place) => {
    const page = document.loadPage(index);
    const layout = named(index, () => readPage(page, index + 1, { ...context, previous }, margins(place), pictures));
    const last = layout.blocks.findLast((block) => block.kind !== "separator");
    previous = last?.kind === "table" && !last.frame ? last : undefined;
    page.destroy();
    for (const paragraph of paragraphsOf(layout.blocks)) for (const run of paragraph.runs) fonts.set(run.style.font, (fonts.get(run.style.font) ?? 0) + run.text.length);
    progress?.((place + 1) / indexes.length);
    return layout;
  });
  setDirections(read);
  return {
    title: cleaned(document.getMetaData("info:Title") ?? ""),
    author: cleaned(document.getMetaData("info:Author") ?? ""),
    language: guessLanguage(sketches) ?? document.getLanguage() ?? "",
    hyphenated: context.words.has("\u00ad"),
    bodyFont: [...fonts].reduce((best, entry) => (entry[1] > best[1] ? entry : best), ["Arial", 0])[0],
    bodySize: context.bodySize,
    pages: read,
  };
}

/** Tables go in the direction of the texts around them, on their page or else in the whole document, apart from those with several columns that are all in the other one. */
function setDirections(pages: PageLayout[]): void {
  const count = (paragraphs: Paragraph[], rtl: boolean): number => paragraphs.reduce((sum, paragraph) => sum + ((paragraph.rtl ?? false) === rtl ? (plain(paragraph).match(/\p{L}/gu)?.length ?? 0) : 0), 0);
  const tables = pages.map((page) => gridsOf(page.blocks)), outside = pages.map((page, index) => {
    const own = new Set(tables[index]!.flatMap((table) => paragraphsOf([table])));
    return paragraphsOf(page.blocks).filter((paragraph) => !own.has(paragraph));
  });
  for (const [index, own] of tables.entries()) for (const table of own) {
    const around = [outside[index]!, outside.flat()].find((texts) => count(texts, true) + count(texts, false) >= 20) ?? paragraphsOf([table]);
    const rtl = count(around, true) > count(around, false);
    const columns = table.columns.slice(1).map((_, column) => table.cells.filter((cell) => cell.column === column).flatMap((cell) => paragraphsOf(cell.blocks)));
    const isOther = columns.every((texts) => !count(texts, rtl)) && columns.filter((texts) => count(texts, !rtl)).length > 1;
    table.rtl = isOther ? !rtl : rtl;
  }
}

/** The tables that are more than a box, also those in boxes and columns. */
const gridsOf = (blocks: Block[]): Table[] => blocks.flatMap((block) => {
  if (block.kind === "columns") return block.columns.flatMap((column) => gridsOf(column.blocks));
  return block.kind === "table" ? [...(block.frame ? [] : [block]), ...block.cells.flatMap((cell) => gridsOf(cell.blocks))] : [];
});

/** Every paragraph in reading order, also those of tables and columns. */
export function paragraphsOf(blocks: Block[]): Paragraph[] {
  return blocks.flatMap((block) => {
    if (block.kind === "paragraph") return [block];
    if (block.kind === "table") return block.cells.flatMap((cell) => paragraphsOf(cell.blocks));
    return block.kind === "columns" ? block.columns.flatMap((column) => paragraphsOf(column.blocks)) : [];
  });
}

function columnsIn(blocks: Block[]): Columns[] {
  return blocks.flatMap((block) => (block.kind === "columns" ? [block, ...block.columns.flatMap((column) => columnsIn(column.blocks))] : []));
}

/** Every table in reading order. */
export function tablesOf(blocks: Block[]): Table[] {
  return blocks.flatMap((block) => {
    if (block.kind === "table") return block.frame ? block.cells.flatMap((cell) => tablesOf(cell.blocks)) : [block];
    return block.kind === "columns" ? block.columns.flatMap((column) => tablesOf(column.blocks)) : [];
  });
}
