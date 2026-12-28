import { paragraphsOf, plain, readDocument, type Block, type Box, type Paragraph } from "./layout";
import type { Pdf } from "./pdf";

/** Some words of a page, and what follows them when they are read aloud. */
export interface Part {
  page: number; // from 0
  box: Box; // of their paragraph
  text: string;
  after: string;
}

/** A paragraph without the numbers of its notes. */
function partsOf(paragraph: Paragraph, page: number): Part[] {
  const part = (text: string, after = ""): Part => ({ page, box: paragraph.box, text, after });
  const parts = paragraph.list?.ordered ? [part(paragraph.list.marker, " ")] : [];
  let text = "";
  const close = () => { parts.push(...text.split(/[\n\t]/).map((one, index, all) => part(one, index + 1 < all.length ? " " : ""))); text = ""; };
  for (const run of paragraph.runs) {
    if (run.style.rise === 1 && /^[\s\d,*†‡]+$/.test(run.text) && /(?:\p{L}{3}|[.,;:!?»”)])$/u.test(text)) { close(); text = run.text.replace(/\S+/g, ""); }
    else text += run.text;
  }
  close();
  return parts;
}

interface Piece { parts: Part[]; begun?: boolean; goesOn?: boolean } // whether it seems to follow another one, or to have more after it

const inTurn = (blocks: Block[], page: number): Piece[] => blocks.flatMap((block): Piece[] => {
  if (block.kind === "paragraph") { const text = plain(block).trim(); return [{ parts: partsOf(block, page), begun: !block.list && /^\p{Ll}/u.test(text), goesOn: text.length > 40 && !/[.!?:;。！？][»”")]*$/.test(text) }]; }
  if (block.kind === "columns") return block.columns.flatMap((column) => inTurn(column.blocks, page));
  if (block.kind !== "table") return [];
  if (block.frame) return block.cells.flatMap((cell) => inTurn(cell.blocks, page));
  // A row is read at once.
  return [...Map.groupBy(block.cells, ({ row }) => row).values()].map((row) => ({ parts: row.flatMap((cell) => paragraphsOf(cell.blocks)).filter((one) => plain(one).trim()).flatMap((one, index, all) => {
    const parts = partsOf(one, page);
    if (index + 1 < all.length) parts.at(-1)!.after = ", ";
    return parts;
  }) }));
});

/** The paragraphs of a document in the order of reading, whole when a column or a page cuts them, without the lines that come back on each page. */
export function paragraphs(document: Pdf): Part[][] {
  const all: Piece[] = [];
  for (const piece of readDocument(document, { pictures: false }).pages.flatMap(({ number, blocks }) => inTurn(blocks, number - 1))) {
    const before = all.at(-1);
    if (before?.goesOn && piece.begun) { before.parts.at(-1)!.after = " "; all[all.length - 1] = { ...piece, parts: [...before.parts, ...piece.parts] }; }
    else all.push(piece);
  }
  return all.map(({ parts }) => parts);
}
