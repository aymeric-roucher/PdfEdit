/** What the editor and the engine say to each other. Positions are in points, on the page as it is shown, from its top left. */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Align = "left" | "justify" | "right" | "center";

export interface Underline {
  place: number; // of its middle, below the baseline
  width: number;
  color: string;
}

export interface Style {
  font: string; // "doc:3" is a font of the PDF, any other name is a font of the site
  name: string; // for people
  size: number;
  color: string; // like "#1b4d8f"
  opacity: number;
  rise: number; // above the baseline, for superscripts
  spacing: number; // between letters
  stroke: number; // the width of the outline that makes some texts bold
  underline: Underline | null;
  link: string; // the link of the page that it carries, or nothing
}

/** Letters of one style in a line, each at its place. */
export interface Fragment {
  text: string;
  xs: number[]; // the start of each letter, along the writing direction
  right: number;
  line: number;
  style: Style;
}

/** Text of one style, as it is typed. */
export interface Span {
  text: string;
  style: Style;
  stretch: number; // how much wider than usual its spaces are, in a justified line
}

export interface TextBlock {
  kind: "text";
  left: number; // its lines have to fit between left and right
  right: number;
  baseline: number; // of the first line, measured across the writing direction like the other places
  leading: number; // from one line to the next
  indent: number; // of the first line
  angle: number;
  align: Align;
  wraps: boolean; // its lines break where they are full, not where the author chose
  fragments: Fragment[];
  endings: string[]; // what follows each line in the text, before any edit
  spans: Span[] | null; // null until it is edited
  background: string; // a color, or nothing
  locked: boolean; // its letters cannot be told apart in the file, so it is only shown
}

export interface PictureObject {
  kind: "picture";
  box: Box;
  image: string; // of an added or replaced picture: its number among the pictures given to the engine
}

export type ShapeName = "rectangle" | "ellipse" | "line" | "arrow";

export interface ShapeObject {
  kind: "shape";
  shape: ShapeName;
  points: [number, number][]; // two corners, or two ends
  color: string;
  fill: string; // a color, or nothing
  width: number;
  opacity: number;
}

export interface InkObject {
  kind: "ink";
  strokes: [number, number][][];
  color: string;
  width: number;
  opacity: number;
  content: boolean; // a signature is part of the page, a drawing is an annotation
}

export type MarkName = "highlight" | "underline" | "strike";

/** Over a text. */
export interface MarkObject {
  kind: "mark";
  mark: MarkName;
  areas: Box[];
  color: string;
}

export interface SymbolObject {
  kind: "symbol";
  symbol: "check" | "cross" | "dot";
  box: Box;
  color: string;
}

export interface CoverObject {
  kind: "cover"; // whiteout
  box: Box;
  color: string;
}

export interface NoteObject {
  kind: "note";
  box: Box;
  text: string;
  color: string;
}

export interface StampObject {
  kind: "stamp";
  box: Box;
  text: string;
  xs: number[]; // the start of each letter, as a share of the font size
  color: string;
}

export interface LinkObject {
  kind: "link";
  areas: Box[];
  url: string; // empty when it goes to a page
  page: number; // from 0
}

export interface RedactObject {
  kind: "redact";
  areas: Box[];
  bars?: Corners[]; // the black over the words found, one for each line
  term: string; // the text found, also removed from the hidden parts of the file
  texts: { id: string; start: number; end: number }[]; // the letters of the texts that it follows, counted without the spaces: none when it stays where it is
  under: string; // the words that have to be under it when they are not `term`: what they became, or what a zone drawn by hand had before a text changed
  pictures: Covered[]; // that it hid each time it was laid
}

/** A picture, a drawing, a stamp or a note under a zone, as it was when the zone was laid on these areas. */
export interface Covered {
  page: number;
  id: string;
  object: EditorObject;
  areas: Box[];
}

/** A shape on the page: its corners, from the top left of its text, clockwise. */
export type Corners = [[number, number], [number, number], [number, number], [number, number]];
export const cornersOfBox = ({ x, y, w, h }: Box): Corners => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
export const boundsOf = (corners: Corners): Box => { const xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y), x = Math.min(...xs), y = Math.min(...ys); return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }; };

/** Where a letter is along its line, both turned by `angle` on the page. */
export interface Spot {
  from: number;
  to: number;
  baseline: number;
  size: number;
  angle: number;
}

/** One solid bar over letters of the same line, along it. It depends on where they start and end, not on the letters between. */
export function barOver(spots: Spot[]): Corners {
  const { angle } = spots[0]!, side = 0.08 * Math.max(...spots.map(({ size }) => size));
  const from = Math.min(...spots.map((spot) => spot.from)) - side, to = Math.max(...spots.map((spot) => spot.to)) + side, top = Math.min(...spots.map(({ baseline, size }) => baseline - 0.86 * size)), bottom = Math.max(...spots.map(({ baseline, size }) => baseline + 0.28 * size));
  return [rotate(from, top, angle), rotate(to, top, angle), rotate(to, bottom, angle), rotate(from, bottom, angle)];
}

/** What to redact for some lines of letters: `areas` hold the middles of the letters, away from their neighbours, and `bars` are what is drawn. */
export function redactionOver(lines: Spot[][]): { areas: Box[]; bars: Corners[] } {
  const areas = lines.flatMap((spots) => {
    if (spots[0]!.angle) return spots.map(({ from, to, baseline, size, angle }): Box => {
      const [x, y] = rotate((from + to) / 2, baseline - 0.3 * size, angle), isTurned = angle % 90 === 0, along = isTurned ? 0.4 * (to - from) : 0.2 * size, across = isTurned ? 0.35 * size : 0.2 * size, [w, h] = angle % 180 ? [across, along] : [along, across];
      return { x: x - w, y: y - h, w: 2 * w, h: 2 * h };
    });
    const x = Math.min(...spots.map(({ from }) => from)), top = Math.min(...spots.map(({ baseline, size }) => baseline - 0.8 * size)), h = Math.max(...spots.map(({ baseline, size }) => baseline + 0.22 * size)) - top;
    return [{ x, y: top + 0.15 * h, w: Math.max(...spots.map(({ to }) => to)) - x, h: 0.7 * h }];
  });
  return { areas, bars: lines.map(barOver) };
}

/** An annotation that another program made. */
export interface AnnotationObject {
  kind: "annotation";
  type: string;
  box: Box;
  text: string;
}

export type FieldType = "text" | "check" | "radio" | "combo" | "list" | "signature" | "button" | "date";

export interface FieldObject {
  kind: "field";
  type: FieldType;
  name: string;
  box: Box;
  options: string[]; // of a list
  choice: string; // the value that a check box or a radio button gives when it is on
  required: boolean;
  readOnly: boolean;
  multiline: boolean;
  maxLength: number; // 0 without a limit
  size: number; // of its text, 0 when it adapts
}

export type EditorObject =
  | TextBlock | PictureObject | ShapeObject | InkObject | MarkObject | SymbolObject | CoverObject | NoteObject | StampObject
  | LinkObject | RedactObject | AnnotationObject | FieldObject;

/** The objects of a page by their id. In changes, null means that the object is deleted. */
export type Objects = Record<string, EditorObject>;
export type PageChanges = Record<string, EditorObject | null>;

export interface Changes {
  pages: Record<number, PageChanges>;
  values: Record<string, string>; // of the form fields, by name
}

/** A letter that is not shown, as text recognition writes them over a scan. */
export interface HiddenLetter extends Spot {
  text: string;
  box: Box;
  line: string;
  word?: number; // read by text recognition, which knows where a word is, not where each of its letters is
}

export interface PageContent {
  objects: Objects;
  hidden: HiddenLetter[]; // line by line
  values: Record<string, string>;
}

/** What the image of a page leaves out, because the editor draws it. */
export interface Hidden {
  objects: string[];
  lines: Record<string, number[]>; // of the texts that changed
}

export const SOFT_HYPHEN = "\u00ad"; // only visible when a line breaks on it
export const ASCENT = 0.8; // of every font given to the browser, as a share of its size

const sameStyle = (a: Style, b: Style): boolean => (Object.keys(a) as (keyof Style)[]).every((key) => (key === "underline" ? JSON.stringify(a[key]) === JSON.stringify(b[key]) : a[key] === b[key]));
export { sameStyle };

const lineText = (block: TextBlock, line: number): string => block.fragments.filter((fragment) => fragment.line === line).map(({ text }) => text).join("").trimEnd();

export const countLines = (block: TextBlock): number => block.fragments.reduce((most, { line }) => Math.max(most, line + 1), 0);

/** Lines whose letters stay the ones of the PDF, because neither the text, the style nor the place changed. */
export function keptLines(before: TextBlock, after: TextBlock): Set<number> {
  const kept = new Set<number>();
  if (before.angle !== after.angle || Math.abs(before.baseline - after.baseline) > 0.01 || Math.abs(before.leading - after.leading) > 0.01) return kept;
  for (let line = 0; line < countLines(before); line++) {
    const old = before.fragments.filter((fragment) => fragment.line === line), now = after.fragments.filter((fragment) => fragment.line === line);
    if (!now.length || lineText(before, line) !== lineText(after, line) || Math.abs(old[0]!.xs[0]! - now[0]!.xs[0]!) > 0.6) continue;
    const styles = (fragments: Fragment[]) => fragments.flatMap(({ text, style }) => Array.from(text, () => style)).slice(0, lineText(before, line).length);
    const mine = styles(old), theirs = styles(now);
    if (mine.every((style, index) => theirs[index] && sameStyle(style, theirs[index]))) kept.add(line);
  }
  return kept;
}

/** The lines of the PDF that a changed text replaces. */
export function replacedLines(before: TextBlock, after: TextBlock): number[] {
  const kept = keptLines(before, after);
  return Array.from({ length: countLines(before) }, (_, line) => line).filter((line) => !kept.has(line));
}

export function rotate(x: number, y: number, angle: number): [number, number] {
  const turn = (angle * Math.PI) / 180, cosine = Math.cos(turn), sine = Math.sin(turn);
  return [x * cosine - y * sine, x * sine + y * cosine];
}

/** The place of some letters on the page. */
export function areaOf(left: number, right: number, baseline: number, size: number, angle: number): Box {
  const corners = [left, right].flatMap((x) => [baseline - 0.8 * size, baseline + 0.22 * size].map((y) => rotate(x, y, angle)));
  const xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export const textOf = (block: TextBlock): string =>
  block.spans ? block.spans.map(({ text }) => text).join("").replaceAll(SOFT_HYPHEN, "")
    : block.endings.map((ending, line) => (ending === SOFT_HYPHEN ? lineText(block, line).replace(/-$/, "") : lineText(block, line) + ending)).join("");

export const lineRight = (block: TextBlock, line: number): number => Math.max(...block.fragments.filter((fragment) => fragment.line === line).map(({ right }) => right));

/** The box around a text, along its writing direction. */
export function extentOf(block: TextBlock): Box {
  const { fragments, left, baseline, leading } = block;
  if (!fragments.length) return { x: left, y: baseline - 0.8 * leading, w: 20, h: leading };
  const x = Math.min(...fragments.map(({ xs }) => xs[0]!)), tops = fragments.map(({ line, style }) => baseline + line * leading - 0.85 * style.size), bottoms = fragments.map(({ line, style }) => baseline + line * leading + 0.25 * style.size);
  const y = Math.min(...tops);
  return { x, y, w: Math.max(...fragments.map(({ right }) => right)) - x, h: Math.max(...bottoms) - y };
}

export type Segment = ["M" | "L", number, number] | ["C", number, number, number, number, number, number] | ["Z"];

/** A smooth curve through the points of a hand drawing. */
export function smooth(points: [number, number][]): Segment[] {
  const [first] = points;
  if (!first) return [];
  if (points.length === 1) return [["M", ...first], ["L", first[0] + 0.01, first[1]]];
  return [["M", ...first], ...points.slice(1).map(([x, y], index): Segment => {
    const [x0, y0] = points[index]!, [bx, by] = points[index - 1] ?? [x0, y0], [ax, ay] = points[index + 2] ?? [x, y];
    return ["C", x0 + (x - bx) / 6, y0 + (y - by) / 6, x - (ax - x0) / 6, y - (ay - y0) / 6, x, y];
  })];
}

const CIRCLE = 0.5523;

export function ellipse({ x, y, w, h }: Box): Segment[] {
  const rx = w / 2, ry = h / 2, cx = x + rx, cy = y + ry, kx = rx * CIRCLE, ky = ry * CIRCLE;
  return [["M", x + w, cy], ["C", x + w, cy + ky, cx + kx, y + h, cx, y + h], ["C", cx - kx, y + h, x, cy + ky, x, cy], ["C", x, cy - ky, cx - kx, y, cx, y], ["C", cx + kx, y, x + w, cy - ky, x + w, cy], ["Z"]];
}

export function rectangle({ x, y, w, h }: Box): Segment[] {
  return [["M", x, y], ["L", x + w, y], ["L", x + w, y + h], ["L", x, y + h], ["Z"]];
}

/** A check mark, a cross or a dot, and the width of its line. */
export function symbolPath({ symbol, box: { x, y, w, h } }: SymbolObject): { path: Segment[]; width: number } {
  const at = (across: number, down: number): [number, number] => [x + across * w, y + down * h];
  if (symbol === "dot") return { path: ellipse({ x: x + 0.2 * w, y: y + 0.2 * h, w: 0.6 * w, h: 0.6 * h }), width: 0 };
  if (symbol === "cross") return { path: [["M", ...at(0.15, 0.15)], ["L", ...at(0.85, 0.85)], ["M", ...at(0.85, 0.15)], ["L", ...at(0.15, 0.85)]], width: 0.12 * w };
  return { path: [["M", ...at(0.1, 0.55)], ["L", ...at(0.38, 0.85)], ["L", ...at(0.9, 0.15)]], width: 0.13 * w };
}

/** Both ends and the head of an arrow, as MuPDF draws it. */
export function arrowPath([[x0, y0], [x1, y1]]: [[number, number], [number, number]], width: number): Segment[] {
  const angle = Math.atan2(y1 - y0, x1 - x0), back = 8.8 * width, side = 4.5 * width;
  const wing = (turn: number): [number, number] => [x1 - back * Math.cos(angle) + turn * side * Math.sin(angle), y1 - back * Math.sin(angle) - turn * side * Math.cos(angle)];
  return [["M", x0, y0], ["L", x1, y1], ["M", ...wing(1)], ["L", x1, y1], ["L", ...wing(-1)]];
}

/** Points along a smooth curve, close enough to join with straight lines. */
export function sample(points: [number, number][]): [number, number][] {
  let from: [number, number] = points[0]!;
  return smooth(points).flatMap((segment): [number, number][] => {
    if (segment[0] !== "C") return segment[0] === "Z" ? [] : [[segment[1], segment[2]]];
    const [, x1, y1, x2, y2, x, y] = segment, [x0, y0] = from, count = Math.min(8, Math.ceil(Math.hypot(x - x0, y - y0) / 2));
    from = [x, y];
    return Array.from({ length: count }, (_, index) => {
      const t = (index + 1) / count, s = 1 - t;
      return [s ** 3 * x0 + 3 * s * s * t * x1 + 3 * s * t * t * x2 + t ** 3 * x, s ** 3 * y0 + 3 * s * s * t * y1 + 3 * s * t * t * y2 + t ** 3 * y];
    });
  });
}

export const boxOf = ([[x0, y0], [x1, y1]]: [number, number][] & { 0: [number, number]; 1: [number, number] }): Box => ({ x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) });
export const touches = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
export const contains = (box: Box, x: number, y: number): boolean => x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;

export const STAMP_FONT = "site:LiberationSans-Bold";
export const STAMP_HEIGHT = 1.9; // of its box, in font sizes

/** The words of a stamp, as a text in its box. */
export function stampText({ box, text, xs, color }: StampObject): TextBlock {
  const size = box.h / STAMP_HEIGHT, left = box.x + 0.7 * size, right = box.x + box.w - 0.7 * size;
  const style: Style = { font: STAMP_FONT, name: "Arial", size, color, opacity: 1, rise: 0, spacing: 0, stroke: 0, underline: null, link: "" };
  return {
    kind: "text", left, right, baseline: box.y + box.h / 2 + 0.36 * size, leading: size, indent: 0, angle: 0, align: "left", wraps: false, endings: [""], spans: null, background: "", locked: false,
    fragments: [{ text, xs: xs.map((x) => left + x * size), right, line: 0, style }],
  };
}

/** Where the links of a text are, after it was edited. A link is on several lines, or gone. */
export function linkAreas(block: TextBlock): Map<string, Box[]> {
  const areas = new Map<string, Box[]>();
  for (const [index, { text, xs, right, line, style }] of block.fragments.entries()) {
    if (!style.link || !text.trim()) continue;
    const end = text.trimEnd().length, last = end < text.length ? xs[end]! : right, before = block.fragments[index - 1];
    const area = areaOf(xs[0]!, last, block.baseline + line * block.leading, style.size, block.angle);
    const all = areas.get(style.link) ?? [];
    // The same line in another style goes on with the same link.
    if (before?.style.link === style.link && before.line === line && !block.angle) { const previous = all.at(-1)!; previous.w = area.x + area.w - previous.x; }
    else all.push(area);
    areas.set(style.link, all);
  }
  return areas;
}

/** What else changes on a page with a text: the links that it carries. */
export function withLinks(objects: Objects, before: TextBlock | undefined, after: TextBlock | null): PageChanges {
  if (!before) return {};
  const old = linkAreas(before), now = after ? linkAreas(after) : new Map<string, Box[]>(), changes: PageChanges = {};
  for (const id of old.keys()) {
    const link = objects[id];
    if (link?.kind === "link" && JSON.stringify(old.get(id)) !== JSON.stringify(now.get(id))) changes[id] = now.has(id) ? { ...link, areas: now.get(id)! } : null;
  }
  return changes;
}

/** What the person should know about a saved file. */
export interface Told {
  warnings: string[]; // to look at first
  notes: string[]; // what was done
  quiet: string[]; // what was looked at and what was not, read as one text
  details: string[]; // for those who want to know all of it
}

/** Where a page has some words, or some kinds of numbers and addresses. */
export interface Found {
  found: { word: string; text: string; areas: Box[]; bars: Corners[]; isKind: boolean }[]; // with the text around them
  isUnsure: boolean; // whether other words of the page may be read wrongly
  isPicture: boolean; // whether it may show words that are not text
  isRecognized: boolean; // whether its words come from text recognition
}

/** Some pages, counted from 1 and in their order, in words: the ones in a row are told by the first and the last. */
export function pagesOf(pages: number[], most = Infinity): string {
  const rows: [number, number][] = [];
  for (const page of pages) { const last = rows.at(-1); if (last?.[1] === page - 1) last[1] = page; else rows.push([page, page]); }
  const parts = rows.slice(0, most).flatMap(([first, last]) => (last > first + 1 ? [`${first} to ${last}`] : last > first ? [`${first}`, `${last}`] : [`${first}`])), more = rows.slice(most).reduce((sum, [first, last]) => sum + last - first + 1, 0);
  if (more) parts.push(`${more} more`);
  return `page${pages.length > 1 ? "s" : ""} ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]}`;
}
