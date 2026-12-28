import { paragraphsOf, plain, readDocument, type Block, type Columns, type DocumentLayout, type PageLayout, type Paragraph, type Picture, type Table } from "../../engine/layout";
import { openPdf, rename } from "../../engine/pdf";
import { UserError, type InputFile, type Op, type Options } from "../../types";

interface Target {
  extension: string;
  type: string; // its media type
  pictures?: boolean; // whether it needs the pictures of the pages, true by default
}

/** One document for each PDF, made from the text of its pages. */
export const documentOp = ({ extension, type, pictures = true }: Target, make: (layout: DocumentLayout, options: Options, file: InputFile, notes: string[]) => Uint8Array | Promise<Uint8Array>): Op =>
  async (files, options, { progress }) => {
    const notes: string[] = [];
    const made = [];
    for (const [index, file] of files.entries()) {
      const layout = readText(file, pictures, (fraction) => progress((index + 0.9 * fraction) / files.length), notes);
      made.push({ name: rename(file.name, "", extension), bytes: await make(layout, options, file, notes), type });
      progress((index + 1) / files.length);
    }
    return { files: made, notes };
  };

export function readText(file: InputFile, pictures: boolean, progress: (fraction: number) => void, notes: string[]): DocumentLayout {
  const document = openPdf(file.bytes);
  const layout = readDocument(document, { pictures, progress });
  document.destroy();
  const scanned = layout.pages.filter((page) => page.scanned).map((page) => page.number);
  if (scanned.length === layout.pages.length) throw new UserError(`${file.name} is a scan: its pages are pictures, without text. Use "OCR PDF" first, then convert the result.`);
  if (scanned.length) notes.push(`${file.name}: ${scanned.length === 1 ? `page ${scanned[0]} is a picture` : `pages ${scanned.join(", ")} are pictures`}, without text. Use "OCR PDF" first to get their text too.`);
  return layout;
}

export const RTL = /[\u0590-\u08ff]/; // Hebrew and Arabic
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
export const escapeXml = (text: string): string => text.replace(/[&<>"]/g, (sign) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[sign]!).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");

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
  return !/[.:!?;»”"]\s*$/.test(plain(above)) && Math.abs(end.style.size - start.style.size) <= 0.5 && end.style.font === start.style.font && !/^\s*[•\d(]/.test(plain(below)) && (/^\p{Ll}/u.test(plain(below)) || below.wraps);
}

export function joinParagraphs(above: Paragraph, below: Paragraph): Paragraph {
  const runs = above.runs.map((run) => ({ ...run }));
  const last = runs.at(-1)!;
  const cut = /\p{Ll}[-\u00ad]$/u.test(last.text) && /^\p{Ll}/u.test(plain(below));
  last.text = cut ? last.text.slice(0, -1) : `${last.text} `;
  return { ...above, runs: [...runs, ...below.runs], lines: [...above.lines, ...below.lines] };
}

/** Whether a table is the rest of the one that ends the page before. */
export const sameTable = (above: Block | undefined, below: Block | undefined): boolean =>
  above?.kind === "table" && below?.kind === "table" && !above.frame && !below.frame && above.columns.length === below.columns.length && above.columns.every((edge, index) => Math.abs(edge - below.columns[index]!) < 6);

export const cellText = (cell: Table["cells"][number]): string => paragraphsOf(cell.blocks).map((paragraph) => (paragraph.list ? `${paragraph.list.marker} ` : "") + plain(paragraph)).join("\n").trim();

export const rowText = (table: Table, row: number): string => table.cells.filter((cell) => cell.row === row).map(cellText).join("\t");

/** Two parts of a table, without the titles of the columns when the second repeats them. */
export function joinTables(above: Table, below: Table): Table {
  const skip = rowText(above, 0) === rowText(below, 0) ? 1 : 0;
  const count = above.rows.length - 1;
  const shift = above.rows.at(-1)! - below.rows[skip]!;
  return {
    ...above,
    rows: [...above.rows, ...below.rows.slice(skip + 1).map((edge) => edge + shift)],
    cells: [...above.cells, ...below.cells.filter((cell) => cell.row >= skip).map((cell) => ({ ...cell, row: cell.row - skip + count }))],
  };
}

/** The whole text in reading order, without pages: columns one after the other, and paragraphs and tables cut by a page whole again. */
export function flowOf(pages: PageLayout[]): Block[] {
  const flat = (blocks: Block[]): Block[] => blocks.flatMap((block) => (block.kind === "columns" && block.flowing ? block.columns.flatMap((column) => flat(column.blocks)) : [block]));
  const blocks: Block[] = [];
  for (const page of pages) {
    const own = [...page.backdrop.filter((picture) => !picture.shape && !isWide(picture, page)), ...flat(page.blocks)];
    // Pictures at the edge of a page or a column do not cut a sentence.
    for (const block of own) {
      const place = blocks.findLastIndex((other) => other.kind !== "picture");
      const last = blocks[place];
      if (last && block !== last && sameTable(last, block) && isFirst(page, block)) blocks[place] = joinTables(last as Table, block as Table);
      else if (goesOn(last, block)) blocks[place] = joinParagraphs(last as Paragraph, block as Paragraph);
      else blocks.push(block);
    }
  }
  return blocks;
}

const isWide = (picture: Picture, page: PageLayout): boolean => (picture.box[2] - picture.box[0]) * (picture.box[3] - picture.box[1]) > 0.5 * page.width * page.height;
const isFirst = (page: PageLayout, block: Block): boolean => page.blocks[0] === block;

/** The blocks without the boxes and the columns around them, for formats that cannot show those. */
export const unboxed = (blocks: Block[]): Exclude<Block, Columns>[] => blocks.flatMap((block): Exclude<Block, Columns>[] => {
  if (block.kind === "columns") return block.columns.flatMap((column) => unboxed(column.blocks));
  return block.kind === "table" && block.frame ? block.cells.flatMap((cell) => unboxed(cell.blocks)) : [block];
});

export const isCode = (paragraph: Paragraph): boolean => paragraph.runs.every((run) => run.style.mono || !run.text.trim());

/** The width and height of a PNG or JPEG in pixels. */
export function pixels({ bytes, type }: Pick<Picture, "bytes" | "type">): [number, number] {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  if (type === "image/png") return [view.getUint32(16), view.getUint32(20)];
  let at = 2;
  while (view.getUint8(at + 1) < 0xc0 || view.getUint8(at + 1) > 0xc2) at += 2 + view.getUint16(at + 2);
  return [view.getUint16(at + 7), view.getUint16(at + 5)];
}
