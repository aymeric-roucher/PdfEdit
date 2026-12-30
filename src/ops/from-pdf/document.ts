/** What the Word, RTF and OpenDocument texts have in common: where everything goes on their pages. */
import { height, holds, middle, paragraphsOf, plain, width, type Align, type Block, type Box, type Columns, type DocumentLayout, type PageLayout, type Paragraph, type Picture, type Style, type Table } from "../../engine/layout";
import { mupdf } from "../../engine/pdf";
import { goesOn, isRoman, isUsual, joinParagraphs, joinTables, linesIn, romanValue, sameTable } from "./shared";
import type { InputFile } from "../../types";

const TALL = /[\u0590-\u109f]/; // the letters from Hebrew to Burmese, with signs above and below them
const NATURAL = 1.17; // the usual height of a line, for a letter size of 1

/** Where a part of the page is written, and how far down it is already. */
export interface Place {
  left: number;
  right: number;
  y: number;
  tight: number; // from 0.85 to 1, for the space between its lines and its paragraphs
  spare: number; // how far a line may go over its sides, when its letters are wider than on the page
}

/** The top of the first line of a paragraph, with the space above its letters. */
const topOf = ({ box, lines, leading }: Paragraph): number => box[1] + lines[0]!.size - (lines.length === 1 ? NATURAL * lines[0]!.size : leading);

/** How far a line may go over the side of its place, that it ends before. */
const beyond = (box: Box, space: number, spare: number): number => Math.max(0, Math.min(Math.max(spare, 4 - space), 0.12 * width(box) + 4 - space));

/** The space around a paragraph, in points. The place moves below it. */
export function settle(paragraph: Paragraph, place: Place): { before: number; left: number; right: number; first: number; line: number; exact: boolean } {
  const { box, lines, align, wraps, indent, rtl } = paragraph;
  const size = lines[0]!.size;
  const single = lines.length === 1;
  const leading = single ? NATURAL * size : paragraph.leading;
  const top = topOf(paragraph);
  const before = place.tight * Math.max(0, top - place.y);
  place.y = Math.max(top, place.y) + leading * lines.length;
  const notable = (length: number): number => (length > 1.5 ? length : 0);
  const [start, end] = rtl ? [place.right - box[2], box[0] - place.left - 0.5 * size] : [box[0] - place.left, place.right - paragraph.right];
  const away = align === (rtl ? "left" : "right");
  // Lines that end where they were cut may use the margin on their free side, instead of becoming two.
  const over = (space: number): number => (!wraps ? -beyond(box, space, place.spare) : 0);
  // The middle of a text can be beside the one of its column.
  const shift = align === "center" && !wraps ? box[0] + box[2] - place.left - place.right : 0, beside = Math.abs(shift) > 8 ? shift : 0;
  const spaces = [beside > 0 ? beside : away ? over(start) : align === "center" && !wraps ? 0 : notable(start - Math.min(0, indent)), beside < 0 ? -beside : wraps ? notable(end) : away ? notable(end) : align === "center" ? 0 : over(end)] as const;
  return {
    before, left: spaces[rtl ? 1 : 0], right: spaces[rtl ? 0 : 1],
    first: paragraph.list || Math.abs(indent) < 1.5 ? 0 : indent, // before the other lines when it is negative
    // A hair less than on the page, so that a text cut in other places does not need one more page.
    line: place.tight * (wraps && lines.length > 2 ? 0.985 * leading : leading),
    exact: place.tight * leading < 1.22 * size && !(single && TALL.test(plain(paragraph))), // the usual height depends on the font, and on that of the bullet
  };
}

/** The side of a text, where "left" is the one where its lines start. */
export const alignOf = ({ align, rtl }: Paragraph): Align => (!rtl || align === "center" || align === "justify" ? align : align === "left" ? "right" : "left");
/** The edges of the columns of a table. Words of Hebrew, Arabic or Thai are wider in another font, so their columns grow when the page has room. */
export function edgesOf({ columns, cells, box }: Table, place: Place): number[] {
  const own = columns.slice(1).map((edge, index) => edge - columns[index]!);
  /** The text of a cell in a wider font, with the space at both of its sides. */
  const needed = ({ box }: Paragraph, cell: Box): number => 1.25 * width(box) + 2 * Math.max(0, Math.min(5.4, box[0] - cell[0], cell[2] - box[2]));
  const more = own.map((wide, column) => Math.max(0, ...cells.filter((cell) => cell.column === column && cell.columnSpan === 1).flatMap((cell) => paragraphsOf(cell.blocks).filter((paragraph) => !paragraph.wraps && TALL.test(plain(paragraph))).map((paragraph) => needed(paragraph, cell.box) - wide))));
  const wanted = more.reduce((sum, one) => sum + one, 0), room = Math.max(0, place.right - place.left - width(box));
  const given = wanted ? Math.min(1, room / wanted) : 0;
  const edges = [Math.min(columns[0]!, Math.max(place.left, place.right - width(box) - given * wanted))];
  for (const [column, wide] of own.entries()) edges.push(edges.at(-1)! + wide + given * more[column]!);
  return edges;
}

/** The line drawn on the left of a column. */
export const lineBefore = ({ columns, lines }: Columns, index: number): Columns["lines"][number] | undefined => lines.find(({ box }) => index > 0 && index < columns.length && box[0] > columns[index - 1]!.box[2] - 3 && box[0] < columns[index]!.box[0] + 3);

/** The edges of texts side by side, as a table without lines. */
export const edgesBeside = (block: Columns, place: Place): number[] => [Math.min(place.left, block.box[0]), ...block.columns.slice(1).map((column, index) => lineBefore(block, index + 1)?.box[0] ?? column.box[0]), Math.max(place.right, block.box[2])];

/** Where a tab goes, from the side where the lines start. */
export const tabPlace = ({ rtl }: Paragraph, at: number, place: Place): number => (rtl ? place.right - at : at - place.left);

/** The style of the text, and the one of each level of titles. */
export function stylesOf(layout: DocumentLayout): { body: Style; titles: Map<number, Style> } {
  const titles = new Map<number, Style>();
  const uses = new Map<string, { count: number; style: Style }>();
  for (const { level, runs } of layout.pages.flatMap((page) => paragraphsOf(page.blocks))) {
    if (level && !titles.has(level)) titles.set(level, runs[0]!.style);
    if (!level) for (const { style, text } of runs) {
      const key = `${style.font} ${style.size} ${style.color}`;
      const entry = uses.get(key) ?? { count: 0, style };
      entry.count += text.length;
      uses.set(key, entry);
    }
  }
  const none: Style = { font: layout.bodyFont, size: layout.bodySize, color: "#000000", bold: false, italic: false, mono: false, serif: false, underline: false, strike: false, spacing: 0, rise: 0, link: "" };
  const { style } = [...uses.values()].reduce((best, entry) => (entry.count > best.count ? entry : best), { count: 0, style: none });
  return { body: { ...style, bold: false, italic: false, underline: false, strike: false, spacing: 0, rise: 0, link: "" }, titles };
}

export interface ListLevel {
  level: number;
  format: "bullet" | "decimal" | "letter" | "roman";
  marker: string; // of its first item
  before: string; // what is around the number
  after: string;
  start: number;
  left: number;
  hanging: number;
  color: string; // of its markers
}

/** The lists of a document. An item goes on with the list whose next number it has. */
export class Lists {
  readonly found: ListLevel[][] = [];
  private readonly open = new Map<number, { list: number; level: ListLevel; next: number }>();

  use(paragraph: Paragraph, place: Place): { list: number; level: number } {
    const { marker, ordered, level } = paragraph.list!;
    const number = ordered ? /\d+|[a-z]+/i.exec(marker)![0] : "";
    const [before, after] = ordered ? [marker.slice(0, marker.indexOf(number)), marker.slice(marker.indexOf(number) + number.length)] : ["", ""];
    const known = this.open.get(level), { color } = paragraph.runs[0]!.style;
    const roman = isRoman(number, known?.level.format === "letter" ? String.fromCharCode(95 + known.next) : undefined);
    const format = !ordered ? "bullet" : /\d/.test(number) ? "decimal" : roman ? "roman" : "letter";
    const left = (paragraph.rtl ? place.right - paragraph.box[2] : paragraph.box[0] - place.left) - paragraph.indent;
    const value = format === "decimal" ? Number(number) : format === "roman" ? romanValue(number) : format === "letter" ? number.toLowerCase().charCodeAt(0) - 96 : 1;
    if (known && known.level.format === format && known.level.color === color && Math.abs(known.level.left - left) < 6 && known.level.before === before && known.level.after === after && (ordered ? known.next === value : known.level.marker === marker)) {
      known.next++;
    } else {
      const parent = this.open.get(level - 1)?.list;
      const joins = parent !== undefined && value === 1 && !this.found[parent]!.some((other) => other.level === level);
      const list = joins ? parent : this.found.push([]) - 1;
      const added: ListLevel = { level, format, marker, before, after, start: value, left, hanging: Math.max(9, -paragraph.indent), color };
      this.found[list]!.push(added);
      this.open.set(level, { list, level: added, next: value + 1 });
    }
    for (const deeper of this.open.keys()) if (deeper > level) this.open.delete(deeper);
    return { list: this.open.get(level)!.list, level };
  }
}

const edgeText = ({ header, footer }: PageLayout): string => paragraphsOf([...header, ...footer]).map(plain).join("\n");
const NUMBERS = /\d+/g;

/** The number written on a page, when it follows the pages without being their own number, as in a part of a longer document. */
export function labelOf(pages: PageLayout[], page: PageLayout): number {
  const text = edgeText(page), numbers = (text.match(NUMBERS) ?? []).map(Number);
  for (const other of pages) {
    if (other === page || edgeText(other).replace(NUMBERS, "#") !== text.replace(NUMBERS, "#")) continue;
    const found = (edgeText(other).match(NUMBERS) ?? []).map(Number).findIndex((number, index) => number - numbers[index]! === other.number - page.number);
    if (found >= 0) return numbers[found]!;
  }
  return page.number;
}

/** Counts the pages as the program that opens the document does, and says when the number written on one is not the next. */
export function numbering(pages: PageLayout[]): (page: PageLayout) => number | undefined {
  let ahead = 0;
  return (page) => {
    const label = labelOf(pages, page);
    if (!page.header.length && !page.footer.length || label - page.number === ahead) return undefined;
    ahead = label - page.number;
    return label;
  };
}

/** What the header and the footer say, whatever the page number. */
function sidesKey(pages: PageLayout[], page: PageLayout): string {
  const label = labelOf(pages, page);
  return edgeText(page).replace(NUMBERS, (number) => (Number(number) === label ? "#" : number));
}

/** Pictures and colors from one side of a page to the other and to its top or its bottom stand behind the text, like those under the footer: they have no place between margins. */
export function withoutEdges(layout: DocumentLayout): DocumentLayout {
  return { ...layout, pages: layout.pages.map((page) => {
    const behind: Picture[] = [];
    const color = (box: Box, fill: string): Picture => ({ kind: "picture", box, bytes: colorPicture(fill), type: "image/png" });
    /** The colors of the sides of a page, from its top or to its bottom, and those under a drawing. */
    const withoutSides = (block: Block): Block[] => {
      if (block.kind === "columns") return [{ ...block, columns: block.columns.map((column) => ({ ...column, blocks: column.blocks.flatMap(withoutSides) })) }];
      const [cell] = block.kind === "table" && block.frame ? block.cells : [];
      const isUnder = cell && page.backdrop.some((picture) => holds(block.box, middle(picture.box)));
      if (!cell?.fill || cell.borders.top || cell.borders.left || (!isUnder && block.box[1] > 2 && block.box[3] < page.height - 2)) return [block];
      behind.push(color(block.box, cell.fill));
      return cell.blocks;
    };
    const end = Math.max(...page.blocks.filter((block) => block.kind !== "picture").map((block) => block.box[3]), 0.85 * page.height);
    // A text on a color at the bottom of the page is its footer: after the others it would not stand on its color.
    const last = page.blocks.at(-1), isFooter = !page.footer.length && last?.kind === "table" && last.frame && last.box[3] > page.height - 2 && width(last.box) > page.width - 4 && height(last.box) < 0.1 * page.height;
    const footer = isFooter ? [last] : page.footer;
    const blocks = page.blocks.flatMap((block): Block[] => {
      if (isFooter && block === last) return [];
      const [left, top, right, bottom] = block.box, fill = block.kind === "table" && block.frame && !block.cells[0]!.borders.top ? block.cells[0]!.fill : undefined;
      if (block.kind === "picture" && (top > end || (page.footer.length && top > Math.max(...page.footer.map((side) => side.box[3]))))) {
        behind.push(block);
        return [];
      }
      if ((block.kind !== "picture" && !fill) || left > 2 || right < page.width - 2 || (top > 2 && bottom < page.height - 2)) return withoutSides(block);
      behind.push(block.kind === "picture" ? block : color(block.box, fill!));
      return block.kind === "table" ? block.cells[0]!.blocks : [];
    });
    return { ...page, blocks, footer, backdrop: [...behind, ...page.backdrop] };
  }) };
}

/** What is drawn at its place on a page, apart from the texts. Turned texts stand over the colors of the cells that they are in. */
export const drawnOn = (page: PageLayout): { picture: Picture; behind: boolean }[] => [
  ...page.backdrop.map((picture) => ({ picture, behind: true })), ...page.turned.map(({ paragraph, picture }) => ({ picture, behind: paragraph.angle === 0 })),
];

/** One pixel of a color, to be stretched over a page. */
export function colorPicture(color: string): Uint8Array {
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 1, 1], false);
  pixmap.getPixels().set([1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)));
  const bytes = pixmap.asPNG().slice();
  pixmap.destroy();
  return bytes;
}

/** Pages of the same size share their margins. */
export interface Frame {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function frameOf(pages: PageLayout[]): Frame {
  const boxes = pages.flatMap((page) => page.blocks.filter((block) => block.kind === "columns" || width(block.box) < page.width).map((block) => block.box));
  const [{ width: wide, height: tall }] = pages as [PageLayout];
  if (!boxes.length) return { left: 36, right: wide - 36, top: 36, bottom: tall - 36 };
  const top = Math.max(0, Math.min(...boxes.map((box) => box[1])) - 4);
  const bottom = Math.max(...boxes.map((box) => box[3]));
  const footer = Math.min(tall, ...pages.flatMap((page) => page.footer.map((block) => block.box[1])));
  const free = bottom + 0.5 * (tall - bottom); // a text that goes lower than the footers is on a page without one
  const left = Math.max(0, Math.min(...boxes.map((box) => box[0])));
  return {
    left, right: Math.min(wide, Math.max(wide - Math.max(left, 18), ...boxes.map((box) => box[2]))), top,
    // Room for letters that are a little larger on another computer.
    bottom: footer - 6 < bottom ? free : Math.min(footer - 6, free),
  };
}

/** How many lines a paragraph takes when its font is replaced by the usual one. */
function linesOf(paragraph: Paragraph, limit: number, spare: number): number {
  const { runs, lines, box, right, wraps } = paragraph;
  if (isUsual(paragraph)) return lines.length;
  const room = (wraps ? Math.min(right, limit) : Math.max(right, limit + (paragraph.align === "left" ? beyond(box, limit - right, spare) : 0))) - box[0];
  return Math.max(linesIn(runs.map(({ text, style }) => ({ text, size: style.size, bold: style.bold })), room), lines.length);
}

/** How much lower the end of some blocks goes when their fonts are replaced. */
const growth = (blocks: Block[], limit: number, spare: number): number => blocks.reduce((sum, block) => {
  if (block.kind === "paragraph") return sum + (linesOf(block, limit, spare) - block.lines.length) * block.leading;
  if (block.kind === "table") return sum + block.rows.slice(1).reduce((all, _, row) => all + Math.max(0, ...block.cells.filter((cell) => cell.row === row && cell.blocks.length).map((cell) => {
    const free = height(cell.box) - Math.max(...cell.blocks.map((own) => own.box[3])) + Math.min(...cell.blocks.map((own) => own.box[1]));
    return growth(cell.blocks, cell.box[2], 0) - (block.frame ? 0 : free);
  })), 0);
  return block.kind === "columns" ? sum + Math.max(...block.columns.map((column) => growth(column.blocks, column.box[2], 0))) : sum;
}, 0);

/** The lines of a page are closer to each other when it would not hold them all with another font. */
function tightnessOf({ blocks, width: wide }: PageLayout, { top, bottom, right }: Frame): number {
  const more = growth(blocks, right, Math.max(0, wide - right - 4)), room = bottom - top - 14, // a line that breaks elsewhere than expected must fit too
    needed = Math.max(...blocks.map((block) => block.box[3])) - top + more;
  // The tables in a box each take a hair more than on the page.
  const isNested = blocks.some((block) => block.kind === "table" && block.frame && block.cells[0]!.blocks.filter((own) => own.kind === "table").length > 1);
  if ((!more && !isNested) || needed <= room) return 1;
  const fixed = blocks.reduce((sum, block) => ((block.kind === "table" && !block.frame) || block.kind === "picture" ? sum + block.box[3] - block.box[1] : sum), 0);
  return Math.max(0.85, (room - fixed) / (needed - fixed));
}

/** Texts that share the number of columns, on one page. */
export interface Part {
  page: PageLayout;
  frame: Frame;
  columns?: Columns;
  key: string; // the same for parts that can be in one section
  sides: string; // what its header and its footer say
  first: boolean; // on its page
  gap: number; // above columns. The programs leave out the space above a text that starts a column, so it goes before them all
  groups: { blocks: Block[]; place: Place; break?: "page" | "column" }[];
}

/** A last line far below the others, or the notes under a line at the foot of a page, leave some of the space above them, so that they do not go to the next page when the texts take a little more. */
function withRoom({ blocks, backdrop }: PageLayout, bottom: number): Block[] {
  const last = blocks.at(-1), rule = blocks.findLastIndex((block) => block.kind === "separator");
  const from = rule > 0 && blocks.slice(rule + 1).every((block) => block.kind === "paragraph") && blocks[rule]!.box[1] - blocks[rule - 1]!.box[3] >= 60 ? rule : blocks.length - 1;
  const end = Math.max(0, ...blocks.slice(0, from).map((block) => block.box[3])), start = blocks[from]?.box[1] ?? 0;
  if (last?.kind !== "paragraph" || !end || start - end < 60 || last.box[3] < bottom - 20 || backdrop.some((picture) => picture.box[3] > start - 20)) return blocks;
  const up = Math.min(12, (start - end) / 8);
  return blocks.map((block, index) => (index < from ? block : { ...block, box: [block.box[0], block.box[1] - up, block.box[2], block.box[3] - up] }));
}

/** Cut the pages where the number of columns changes, and join what a page or a column has cut. */
export function partsOf(pages: PageLayout[], file: InputFile, notes: string[]): Part[] {
  const sameSize = (a: PageLayout, b: PageLayout): boolean => Math.abs(a.width - b.width) < 2 && Math.abs(a.height - b.height) < 2;
  const parts: Part[] = [];
  for (const page of pages) {
    const shared = frameOf(pages.filter((other) => sameSize(other, page)));
    // A page that starts much lower than the others gets a margin of its own.
    const start = Math.min(page.height, ...page.blocks.map((block) => Math.min(block.box[1] - 4, block.kind === "paragraph" ? topOf(block) : Infinity)));
    const frame = { ...shared, top: start < page.height / 2 && start > shared.top + 24 ? start : shared.top };
    const own: { columns?: Columns; blocks: Block[] }[] = [];
    for (const block of withRoom(page, frame.bottom)) {
      if (block.kind === "columns" && block.flowing) own.push({ columns: block, blocks: [] });
      else if (own.length && !own.at(-1)!.columns) own.at(-1)!.blocks.push(block);
      else own.push({ blocks: [block] });
    }
    if (!own.length) own.push({ blocks: [] });
    const sides = sidesKey(pages, page), tight = tightnessOf(page, frame);
    let y = frame.top;
    for (const [index, { columns, blocks }] of own.entries()) {
      const gap = columns && index ? Math.max(0, Math.min(...columns.columns.flatMap(({ blocks: own }) => own.slice(0, 1).map((block) => block.box[1]))) - y - 2) : 0;
      y += gap;
      const edges = columns?.columns.flatMap(({ box }) => [Math.round(box[0] / 6), Math.round(box[2] / 6)]) ?? [];
      const part: Part = {
        page, frame, columns, sides, gap, first: index === 0, key: [Math.round(page.width), Math.round(page.height), Math.round(frame.top), ...edges, sides].join(" "),
        groups: columns ? columns.columns.map(({ blocks, box }, at) => ({ blocks: [...blocks], place: { left: box[0], right: box[2], y, tight, spare: Math.max(0, (columns.columns[at + 1]?.box[0] ?? page.width) - box[2] - 6) } })) : [{ blocks, place: { left: frame.left, right: frame.right, y, tight, spare: Math.max(0, page.width - frame.right - 4) } }],
      };
      const previous = parts.at(-1);
      const goes = part.first && previous?.key === part.key;
      for (const [at, group] of part.groups.entries()) {
        const above = at ? part.groups[at - 1] : goes ? previous!.groups.at(-1) : undefined;
        if (!above) continue;
        const [last, next] = [above.blocks.at(-1), group.blocks[0]];
        const full = last !== undefined && last.box[3] > frame.bottom - 0.15 * page.height;
        const table = full && sameTable(last, next), text = full && goesOn(last, next);
        if (!table && !text) {
          group.break = at ? "column" : "page";
          continue;
        }
        above.blocks[above.blocks.length - 1] = table ? joinTables(last as Table, next as Table, file, notes) : joinParagraphs(last as Paragraph, next as Paragraph);
        group.blocks = group.blocks.slice(1);
        group.place.y = next!.box[3];
      }
      parts.push(part);
      y = (columns?.box ?? blocks.at(-1)?.box ?? [0, 0, 0, y])[3];
    }
  }
  return parts;
}
