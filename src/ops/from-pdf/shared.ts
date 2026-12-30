import { cleaned, holds, joint, middle, paragraphsOf, plain, readDocument, tablesOf, type Block, type Columns, type DocumentLayout, type PageLayout, type Paragraph, type Picture, type Table, UNKNOWN } from "../../engine/layout";
import { mupdf, openPdf, rename } from "../../engine/pdf";
import { UserError, type InputFile, type Op, type Options } from "../../types";

interface Target {
  extension: string;
  type: string; // its media type
  pictures?: boolean; // whether it needs the pictures of the pages, true by default
  flowing?: boolean; // one text without pages, so without their headers and footers
  drawsTurned?: boolean; // whether texts that are not horizontal are pictures in it
  words?: boolean; // whether it writes the words of the drawings too
}

/** One document for each PDF, made from the text of its pages. */
export const documentOp = ({ extension, type, pictures = true, flowing = false, drawsTurned = false, words = false }: Target, make: (layout: DocumentLayout, options: Options, file: InputFile, notes: string[]) => Uint8Array | Promise<Uint8Array>): Op =>
  async (files, options, { progress }) => {
    const notes: string[] = [];
    const made = [];
    for (const [index, file] of files.entries()) {
      const layout = readText(file, pictures, (fraction) => progress((index + 0.9 * fraction) / files.length), notes);
      sayMissing(layout, file, notes, { margins: flowing, words: !words, turned: drawsTurned });
      if (!pictures) dropPictures(layout.pages.flatMap((page) => tablesOf(page.blocks)), words);
      made.push({ name: rename(file.name, "", extension), bytes: await make(layout, options, file, notes), type });
      progress((index + 1) / files.length);
    }
    return { files: made, notes };
  };

const quoted = (texts: string[]): string => texts.map((text) => `“${text.replace(/\s+/g, " ").trim()}”`).join(", ");

const [REGULAR, BOLD] = [new mupdf.Font("Helvetica"), new mupdf.Font("Helvetica-Bold")];

/** The fonts that most computers have, or replace by one as wide. */
const USUAL = /^(arial|helvetica|times|courier|georgia|verdana|calibri|cambria|carlito|caladea|tahoma|trebuchet|liberation|segoe)/i;
export const isUsual = ({ runs }: Paragraph): boolean => runs.every(({ style }) => USUAL.test(style.font) || style.mono);

/** How many lines a text takes in a usual font. */
export function linesIn(runs: { text: string; size: number; bold: boolean }[], room: number): number {
  let [count, across] = [1, 0];
  for (const { text, size, bold } of runs) for (const word of text.split(/(?<=[\s\-\u2e80-\u9fff\uff00-\uffef])|(?=[\u2e80-\u9fff])/)) {
    const font = bold ? BOLD : REGULAR;
    const wide = (letters: string): number => [...letters].reduce((sum, letter) => { const glyph = font.encodeCharacter(letter.codePointAt(0)!); return sum + (/\p{Mn}/u.test(letter) ? 0 : glyph ? font.advanceGlyph(glyph) : letter >= "\u2e80" ? 1 : /\p{Script=Arabic}/u.test(letter) ? 0.45 : 0.56); }, 0) * size;
    const own = wide(word.trimEnd());
    if (across && across + own > room) { count++; across = 0; }
    count += Math.max(0, Math.ceil(own / room) - 1); // a word that is cut, or Chinese and Japanese
    across += own > room ? own % room : wide(word);
    if (word.endsWith("\n")) { count++; across = 0; }
  }
  return count;
}

/** The long words with nearly as many signs as letters and no word among them, that a font without the names of its letters gives. */
const garbled = (text: string): string[] => text.split(/\s+/).filter((word) => word.length >= 15 && !/\p{L}{4}/u.test(word) && new Set(word.match(/[^\p{L}\p{N}\p{M}\ufffd]/gu)).size >= 6 && word.match(/[^\p{L}\p{N}\p{M}]/gu)!.length > 0.4 * word.length);

/** Says which texts of a PDF its result does not have. */
export function sayMissing({ pages }: DocumentLayout, { name }: InputFile, notes: string[], { margins, words, turned = false }: { margins: boolean; words: boolean; turned?: boolean }): void {
  const edges = new Map<string, string>(); // each line once, whatever its page number
  if (margins) for (const paragraph of pages.flatMap((page) => paragraphsOf([...page.header, ...page.footer]))) {
    const line = plain(paragraph), key = line.replace(/\d+/g, "#");
    if (!edges.has(key)) edges.set(key, line);
  }
  if (edges.size) notes.push(`${name}: the lines that come back at the top or at the bottom of the pages are left out: ${quoted([...edges.values()])}.`);
  const drawn = words ? pages.flatMap((page) => [...page.backdrop, ...picturesOf(page.blocks)]).flatMap((picture) => picture.words ?? []) : [];
  if (turned) drawn.push(...pages.flatMap((page) => page.turned.map(({ paragraph }) => plain(paragraph))));
  const unknown = pages.map((page) => ({ page: page.number, count: paragraphsOf([...page.header, ...page.blocks, ...page.footer]).map(plain).join("").match(UNKNOWN)?.length ?? 0 })).filter(({ count }) => count);
  if (unknown.length) {
    const count = unknown.reduce((sum, own) => sum + own.count, 0);
    notes.push(`${name}: ${count === 1 ? "one letter" : `${count} letters`} on ${unknown.length === 1 ? `page ${unknown[0]!.page}` : `pages ${unknown.map(({ page }) => page).join(", ")}`} ${count === 1 ? "is not identified by the PDF, and shows" : "are not identified by the PDF, and show"} as “\ufffd”. Compare with the PDF.`);
  }
  for (const page of pages) {
    const [wrong] = paragraphsOf([...page.header, ...page.blocks, ...page.footer]).flatMap((paragraph) => garbled(plain(paragraph)));
    if (wrong) notes.push(`${name}: the PDF gives wrong letters for a text of page ${page.number}, like “${wrong.slice(0, 20)}…”, although it draws the right ones. Compare with the PDF.`);
  }
  for (const kind of ["columns", "rows"] as const) {
    const unsure = pages.filter((page) => tablesOf(page.blocks).some((table) => table.unsure === kind)).map((page) => page.number);
    if (unsure.length) notes.push(`${name}: ${unsure.length === 1 ? `a table on page ${unsure[0]} has` : `tables on pages ${unsure.join(", ")} have`} no lines to show the ${kind}, and some texts could be in the wrong ${kind === "rows" ? "row" : "column"}. Compare with the PDF.`);
  }
  if (drawn.length) notes.push(`${name}: some words are part of a drawing, so they are not in the text: ${quoted(drawn)}.`);
}

export const picturesOf = (blocks: Block[]): Picture[] => blocks.flatMap((block) => {
  if (block.kind === "picture") return [block];
  if (block.kind === "table") return block.cells.flatMap((cell) => picturesOf(cell.blocks));
  return block.kind === "columns" ? block.columns.flatMap((column) => picturesOf(column.blocks)) : [];
});

/** A first or a last column with only pictures says nothing in a table of texts, unless their words are kept. */
export function dropPictures(tables: Table[], words: boolean): void {
  for (const table of tables) for (const column of [table.columns.length - 2, 0]) {
    const own = table.cells.filter((cell) => cell.column <= column && cell.column + cell.columnSpan > column);
    if (own.some((cell) => cell.columnSpan > 1 || cell.blocks.some((block) => block.kind !== "picture" || (words && block.words))) || !own.some((cell) => cell.blocks.length)) continue;
    table.columns.splice(column ? -1 : 0, 1);
    table.cells = table.cells.filter((cell) => !own.includes(cell)).map((cell) => ({ ...cell, column: column ? cell.column : cell.column - 1 }));
  }
}

/** Whether all the words of a cell are bold. */
export const isBold = (cell: Table["cells"][number]): boolean => paragraphsOf(cell.blocks).every((paragraph) => paragraph.runs.every((run) => run.style.bold || !run.text.trim()));

/** Whether the first row of a table holds the titles of its columns: they are bold, on a color of their own, or words above numbers. */
export function hasTitles({ cells }: Table): boolean {
  const [first, second, others] = [cells.filter((cell) => cell.row === 0), cells.filter((cell) => cell.row === 1), cells.filter((cell) => cell.row > 0)];
  const hasNumber = (cell: Table["cells"][number]): boolean => /\d/.test(cellText(cell));
  return first.every(isBold) || (first.every((cell) => cell.fill) && !second.some((cell) => cell.fill === first[0]!.fill)) || (!first.some(hasNumber) && 3 * others.filter(hasNumber).length > others.length);
}

/** The words of the pictures of a cell, for a format that has them in its text. */
export const wordsOf = (cell: Table["cells"][number]): string => picturesOf(cell.blocks).flatMap((picture) => picture.words ?? []).join(" ");

export function readText(file: InputFile, pictures: boolean, progress: (fraction: number) => void, notes: string[]): DocumentLayout {
  const document = openPdf(file.bytes);
  const hasText = Array.from({ length: document.countPages() }, (_, index) => index).some((index) => /(\S\s*){10}/.test(document.loadPage(index).toStructuredText("preserve-whitespace").asText()));
  // Without a text it may be a scan, and its pictures take long to draw: they are left for later.
  let layout = readDocument(document, { pictures: pictures && hasText, progress });
  const scanned = layout.pages.filter((page) => page.scanned).map((page) => page.number);
  if (scanned.length < layout.pages.length && pictures && !hasText) layout = readDocument(document, { progress });
  document.destroy();
  if (scanned.length === layout.pages.length) throw new UserError(`${file.name} is a scan: its pages are pictures, without text. Recognize its text first, then convert the result.`);
  // Without its color, a badge needs no spaces around its word.
  if (!pictures) for (const { runs } of layout.pages.flatMap((page) => paragraphsOf(page.blocks))) for (const [index, run] of runs.entries()) if (run.style.highlight) {
    if (/\s$/.test(runs[index - 1]?.text ?? " ")) run.text = run.text.trimStart();
    if (/^\s/.test(runs[index + 1]?.text ?? " ")) run.text = run.text.trimEnd();
  }
  if (scanned.length) notes.push(`${file.name}: ${scanned.length === 1 ? `page ${scanned[0]} is a picture` : `pages ${scanned.join(", ")} are pictures`}, without text. Use "OCR PDF" first to get their text too.`);
  return layout;
}

export { RTL } from "../../engine/layout";
const COUNTRIES: Record<string, string> = { en: "US", fr: "FR", es: "ES", de: "DE", it: "IT", pt: "PT", nl: "NL" };
/** A language with its country, as spelling checkers want it: "fr" gives ["fr", "FR"]. */
export function localeOf(language: string): [language: string, country: string] | undefined {
  const [code, country] = language.split(/[-_]/) as [string, string?];
  const known = country ?? COUNTRIES[code];
  return known ? [code, known.toUpperCase()] : undefined;
}

export function base64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 32768) text += String.fromCharCode(...bytes.subarray(at, at + 32768));
  return btoa(text);
}
export const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
export const escapeXml = (text: string): string => cleaned(text).replace(/[&<>"]/g, (sign) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[sign]!);

/** How light a color is, from 0 to 1. */
export const lightness = (color: string): number => (0.299 * parseInt(color.slice(1, 3), 16) + 0.587 * parseInt(color.slice(3, 5), 16) + 0.114 * parseInt(color.slice(5), 16)) / 255;

/** The color of a text, or one that can be read where the color behind it is nearly the same. */
export const readable = (color: string, ground: string): string => (Math.abs(lightness(color) - lightness(ground)) > 0.12 ? color : lightness(ground) > 0.5 ? "#000000" : "#ffffff");

/** The size of a text in its line: that of a superscript is written as if it was not one. */
export const sizeOf = (paragraph: Paragraph, run: Paragraph["runs"][number]): number => (run.style.rise ? Math.round(2 * paragraph.lines[0]!.size) / 2 : run.style.size);

/** A page number in a header or a footer, to be written by the program that opens the document. */
export type Part = { text: string } | { field: "page" | "pages" };

export function withPageNumber(text: string, page: number, pages: number): Part[] {
  const parts: Part[] = [];
  let numbered = false;
  for (const piece of text.split(/(\d+)/)) {
    if (!piece) continue;
    if (!numbered && Number(piece) === page) { parts.push({ field: "page" }); numbered = true; }
    else if (numbered && Number(piece) === pages) parts.push({ field: "pages" });
    else parts.push({ text: piece });
  }
  return parts;
}

/** Whether a text goes on in the next column or on the next page. */
export function goesOn(above: Block | undefined, below: Block | undefined): boolean {
  if (above?.kind !== "paragraph" || below?.kind !== "paragraph" || above.level || below.level || below.list || !above.wraps) return false;
  const [end, start] = [above.runs.at(-1)!, below.runs[0]!];
  return !/[.:!?;»”"。：！？；」』]\s*$/.test(plain(above)) && Math.abs(end.style.size - start.style.size) <= 0.5 && end.style.font === start.style.font && !/^\s*[•\d(]/.test(plain(below)) && (/^\p{Ll}/u.test(plain(below)) || below.wraps);
}

export function joinParagraphs(above: Paragraph, below: Paragraph): Paragraph {
  const runs = above.runs.map((run) => ({ ...run }));
  const last = runs.at(-1)!;
  const cut = /\p{Ll}[-\u00ad]$/u.test(last.text) && /^\p{Ll}/u.test(plain(below));
  last.text = cut ? last.text.slice(0, -1) : last.text + joint(last.text, plain(below));
  return { ...above, runs: [...runs, ...below.runs], lines: [...above.lines, ...below.lines] };
}

/** Whether a table is the rest of the one that ends the page before. */
export const sameTable = (above: Block | undefined, below: Block | undefined): boolean =>
  above?.kind === "table" && below?.kind === "table" && !above.frame && !below.frame && above.columns.length === below.columns.length && above.columns.every((edge, index) => Math.abs(edge - below.columns[index]!) < 6);

export const cellText = (cell: Table["cells"][number]): string => paragraphsOf(cell.blocks).map((paragraph) => (paragraph.list ? `${paragraph.list.marker} ` : "") + plain(paragraph)).join("\n").trim();

export const rowText = (table: Table, row: number): string => table.cells.filter((cell) => cell.row === row).map(cellText).join("\t");

/** Two parts of a table, without the titles of the columns when the second repeats them. The notes say so, once. */
export function joinTables(above: Table, below: Table, { name }: InputFile, notes: string[]): Table {
  const skip = rowText(above, 0) === rowText(below, 0) ? 1 : 0;
  const titles = rowText(above, 0).split("\t").filter(Boolean);
  const note = `${name}: a table goes on over several pages. The titles of its columns, which come back on each page, are written once: ${quoted(titles.slice(0, 6))}${titles.length > 6 ? ` and ${titles.length - 6} more` : ""}.`;
  if (skip && !notes.includes(note)) notes.push(note);
  const count = above.rows.length - 1;
  const shift = above.rows.at(-1)! - below.rows[skip]!;
  return {
    ...above,
    rows: [...above.rows, ...below.rows.slice(skip + 1).map((edge) => edge + shift)],
    cells: [...above.cells, ...below.cells.filter((cell) => cell.row >= skip).map((cell) => ({ ...cell, row: cell.row - skip + count }))],
  };
}

/** Whether most texts of some blocks are read from right to left. */
export function isRtl(blocks: Block[]): boolean {
  const paragraphs = paragraphsOf(blocks).filter((paragraph) => /\p{L}/u.test(plain(paragraph)));
  return paragraphs.filter((paragraph) => paragraph.rtl).length > paragraphs.length / 2;
}

/** A table whose first column is on the right, with its columns in the order of reading. */
export function fromRight(table: Table): Table {
  const count = table.columns.length - 1, [left, right] = [table.columns[0]!, table.columns.at(-1)!];
  return {
    ...table, columns: table.columns.map((edge) => left + right - edge).reverse(),
    cells: table.cells.map((cell) => ({ ...cell, column: count - cell.column - cell.columnSpan })).sort((a, b) => a.row - b.row || a.column - b.column),
  };
}

/** Columns and tables in the order of reading. */
const inOrder = (blocks: Block[]): Block[] => blocks.map((block): Block => {
  if (block.kind === "columns") {
    const columns = block.columns.map((column) => ({ ...column, blocks: inOrder(column.blocks) }));
    return { ...block, columns: isRtl([block]) ? columns.reverse() : columns };
  }
  if (block.kind !== "table") return block;
  const table = { ...block, cells: block.cells.map((cell) => ({ ...cell, blocks: inOrder(cell.blocks) })) };
  return isRtl([block]) ? fromRight(table) : table;
});

/** The turned texts of a page that stand in an empty cell of a table are in it. The others are apart. */
function withTurned({ blocks, turned }: PageLayout): { blocks: Block[]; apart: Paragraph[] } {
  let apart = turned.map(({ paragraph }) => paragraph);
  const placed = blocks.map((block): Block => (block.kind !== "table" || block.frame ? block : { ...block, cells: block.cells.map((cell) => {
    const own = cell.blocks.length ? [] : apart.filter(({ angle, box }) => angle && holds(cell.box, middle(box)));
    if (!own.length) return cell;
    apart = apart.filter((paragraph) => !own.includes(paragraph));
    // The first line is on the left of a text that goes up, and on the right of one that goes down.
    return { ...cell, blocks: own.toSorted((a, b) => (a.angle < 0 ? a.box[0] - b.box[0] : b.box[0] - a.box[0])) };
  }) }));
  return { blocks: placed, apart };
}

/** The whole text in reading order, without pages: columns one after the other, and paragraphs and tables cut by a page whole again. The turned texts are at the end. */
export function flowOf(pages: PageLayout[], file: InputFile, notes: string[]): Block[] {
  const flat = (blocks: Block[]): Block[] => blocks.flatMap((block) => (block.kind === "columns" && block.flowing ? block.columns.flatMap((column) => flat(column.blocks)) : [block]));
  const blocks: Block[] = [], turned: Paragraph[] = [];
  for (const page of pages) {
    const placed = withTurned(page);
    turned.push(...placed.apart);
    const own = [...page.backdrop.filter((picture) => !picture.shape && !isWide(picture, page)), ...flat(inOrder(placed.blocks))];
    // Pictures at the edge of a page or a column do not cut a sentence.
    for (const [index, block] of own.entries()) {
      const place = blocks.findLastIndex((other) => other.kind !== "picture");
      const last = blocks[place];
      if (last && block !== last && sameTable(last, block) && own.slice(0, index).every((other) => other.kind === "picture")) blocks[place] = joinTables(last as Table, block as Table, file, notes);
      else if (goesOn(last, block)) blocks[place] = joinParagraphs(last as Paragraph, block as Paragraph);
      else blocks.push(block);
    }
  }
  return [...blocks, ...turned];
}

const isWide = (picture: Picture, page: PageLayout): boolean => (picture.box[2] - picture.box[0]) * (picture.box[3] - picture.box[1]) > 0.5 * page.width * page.height;

/** The blocks without the boxes and the columns around them, for formats that cannot show those. */
export const unboxed = (blocks: Block[]): Exclude<Block, Columns>[] => blocks.flatMap((block): Exclude<Block, Columns>[] => {
  if (block.kind === "columns") return block.columns.flatMap((column) => unboxed(column.blocks));
  return block.kind === "table" && block.frame ? block.cells.flatMap((cell) => unboxed(cell.blocks)) : [block];
});

/** The text of a paragraph without the lines to write on, that are tabs with a line under them. A gap in a sentence is still shown, and dots to a page or a price are a tab. */
export const withoutLines = ({ runs }: Paragraph): string => {
  const [GAP, DOTS] = ["\ufdd0", "\ufdd1"];
  const text = plain({ runs: runs.map(({ text, style }) => ({ style, text: style.underline ? text.replaceAll("\t", style.underline === "dotted" ? DOTS : GAP) : text })) });
  return text.replace(/ ?\ufdd1(?=\S)/g, "\t").replace(/\ufdd0(?= ?[^\s\ufdd0])/g, "____").replace(/ ?[\ufdd0\ufdd1]/g, "");
};

export const isCode = (paragraph: Paragraph): boolean => paragraph.runs.every((run) => run.style.mono || !run.text.trim());

/** The width and height of a PNG or JPEG in pixels. */
export function pixels({ bytes, type }: Pick<Picture, "bytes" | "type">): [number, number] {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  if (type === "image/png") return [view.getUint32(16), view.getUint32(20)];
  let at = 2;
  while (view.getUint8(at + 1) < 0xc0 || view.getUint8(at + 1) > 0xc2) at += 2 + view.getUint16(at + 2);
  return [view.getUint16(at + 7), view.getUint16(at + 5)];
}

/** Whether the number of an item is a Roman one. One letter is, unless it follows the letter above it, like i after h. */
export const isRoman = (number: string, above: string | undefined): boolean => /^[ivx]+$/.test(number) && (number.length > 1 || above === undefined || above.length > 1 || above.charCodeAt(0) + 1 !== number.charCodeAt(0));

export function romanValue(text: string): number {
  const values = [...text].map((letter) => ({ i: 1, v: 5, x: 10 })[letter] ?? 0);
  return values.reduce((sum, value, index) => sum + (value < (values[index + 1] ?? 0) ? -value : value), 0);
}
