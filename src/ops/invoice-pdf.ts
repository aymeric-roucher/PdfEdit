import { finishPdf, mupdf } from "../engine/pdf";
import { UserError } from "../types";

/** An invoice ready to be printed: everything is already in words. */
export interface PrintedInvoice {
  title: string;
  facts: [label: string, value: string][]; // number, dates
  seller: { label: string; lines: string[] };
  buyer: { label: string; lines: string[] };
  columns: string[]; // description, quantity, price, tax, amount
  lines: string[][];
  sums: { label: string; value: string; strong?: boolean }[];
  notes: { label: string; text: string }[];
  logo?: Uint8Array;
  paper: "a4" | "letter";
  page: (page: number, count: number) => string;
}

interface Typeface { font: mupdf.Font; name: string }
type Color = [number, number, number];
const INK: Color = [0.12, 0.11, 0.1];
const PALE: Color = [0.42, 0.4, 0.37];
const RULE: Color = [0.8, 0.78, 0.74];
const MARGIN = 50;

export function printInvoice(invoice: PrintedInvoice): Uint8Array {
  const document = new mupdf.PDFDocument();
  const [width, height] = invoice.paper === "letter" ? [612, 792] : [595.28, 841.89];
  const regular: Typeface = { font: new mupdf.Font("Helvetica"), name: "F1" };
  const bold: Typeface = { font: new mupdf.Font("Helvetica-Bold"), name: "F2" };
  let asian: Typeface | undefined; // large, so only when a letter needs it
  const used = new Set<Typeface>();

  const glyphs = (text: string, strong: boolean) => {
    const runs: { face: Typeface; codes: string; width: number }[] = [];
    // Spaces that the font does not have become ordinary ones.
    for (const letter of text.replace(/[\u202f\u2009\u00a0\t]/g, " ").replace(/\u2011/g, "-").replace(/[\u200b-\u200f\u2060\ufeff\r]/g, "")) {
      const code = letter.codePointAt(0)!;
      let face = strong ? bold : regular;
      let glyph = face.font.encodeCharacter(code);
      if (!glyph) {
        asian ??= { font: new mupdf.Font("zh-Hans"), name: "F3" };
        face = asian;
        glyph = face.font.encodeCharacter(code);
      }
      if (!glyph) throw new UserError(`"${letter}" cannot be written on the invoice. Latin, Greek, Cyrillic, Chinese, Japanese and Korean letters can.`);
      used.add(face);
      const last = runs.at(-1);
      const advance = face.font.advanceGlyph(glyph);
      const hex = glyph.toString(16).padStart(4, "0");
      if (last?.face === face) { last.codes += hex; last.width += advance; }
      else runs.push({ face, codes: hex, width: advance });
    }
    return runs;
  };
  const widthOf = (text: string, size: number, strong = false) => glyphs(text, strong).reduce((sum, run) => sum + run.width, 0) * size;
  const wrap = (text: string, size: number, room: number, strong = false): string[] => text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [""];
    for (const word of paragraph.split(/(?<=\s)/)) {
      if (widthOf(lines.at(-1)! + word.trimEnd(), size, strong) <= room) { lines[lines.length - 1] += word; continue; }
      if (lines.at(-1)) lines.push("");
      for (const letter of word) {
        if (widthOf(lines.at(-1)! + letter, size, strong) > room) lines.push("");
        lines[lines.length - 1] += letter;
      }
    }
    return lines.map((line) => line.trimEnd());
  });

  const pages: string[][] = [[]];
  let y = MARGIN; // from the top
  const put = (operation: string) => pages.at(-1)!.push(operation);
  const text = (content: string, x: number, top: number, { size = 10, strong = false, color = INK, align = "left" }: { size?: number; strong?: boolean; color?: Color; align?: "left" | "right" } = {}) => {
    const runs = glyphs(content, strong);
    if (!runs.length) return;
    const start = align === "right" ? x - runs.reduce((sum, run) => sum + run.width, 0) * size : x;
    put(`BT ${color.join(" ")} rg 1 0 0 1 ${start.toFixed(2)} ${(height - top - size * 0.8).toFixed(2)} Tm ${runs.map(({ face, codes }) => `/${face.name} ${size} Tf <${codes}> Tj`).join(" ")} ET`);
  };
  const rule = (top: number, from = MARGIN, to = width - MARGIN, weight = 0.6) => put(`${RULE.join(" ")} RG ${weight} w ${from} ${(height - top).toFixed(2)} m ${to} ${(height - top).toFixed(2)} l S`);
  const room = width - 2 * MARGIN;
  const right = width - MARGIN;
  const bottom = height - MARGIN - 20;

  // Heading
  let image: mupdf.Image | undefined;
  let logoBottom = MARGIN;
  if (invoice.logo) {
    image = new mupdf.Image(invoice.logo);
    const scale = Math.min(170 / image.getWidth(), 64 / image.getHeight());
    const [w, h] = [image.getWidth() * scale, image.getHeight() * scale];
    put(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${MARGIN} ${(height - MARGIN - h).toFixed(2)} cm /Logo Do Q`);
    logoBottom = MARGIN + h;
  }
  text(invoice.title, right, y, { size: 24, strong: true, align: "right" });
  y += 36;
  for (const [label, value] of invoice.facts) {
    text(label, right - 120, y, { color: PALE, align: "right" });
    text(value, right, y, { align: "right" });
    y += 15;
  }
  y = Math.max(y, logoBottom) + 26;

  const half = room / 2 - 12;
  const blocks = [invoice.seller, invoice.buyer].map(({ label, lines }) => ({ label, lines: lines.flatMap((line, index) => wrap(line, 10, half, !index).map((part) => ({ part, strong: !index }))) }));
  for (const [index, { label, lines }] of blocks.entries()) {
    const x = MARGIN + index * (room / 2 + 12);
    text(label, x, y, { size: 9, color: PALE });
    for (const [row, { part, strong }] of lines.entries()) text(part, x, y + 15 + row * 14, { strong });
  }
  y += 15 + Math.max(...blocks.map(({ lines }) => lines.length)) * 14 + 26;

  // Lines. The figures take the width they need, the description takes the rest.
  const figures = [1, 2, 3, 4].map((column) => Math.max(...[invoice.columns, ...invoice.lines].map((row, index) => widthOf(row[column]!, index ? 10 : 9))) + 16);
  const ends = figures.map((_, index) => right - figures.slice(index + 1).reduce((sum, each) => sum + each, 0));
  const description = Math.max(90, room - figures.reduce((sum, each) => sum + each, 0));
  const heading = () => {
    text(invoice.columns[0]!, MARGIN, y, { size: 9, color: PALE });
    for (const [index, end] of ends.entries()) text(invoice.columns[index + 1]!, end, y, { size: 9, color: PALE, align: "right" });
    y += 15;
    rule(y);
    y += 8;
  };
  const newPage = () => { pages.push([]); y = MARGIN; };
  heading();
  for (const row of invoice.lines) {
    const parts = wrap(row[0]!, 10, description);
    if (y + Math.min(parts.length, 3) * 13 > bottom) { newPage(); heading(); }
    for (const [index, end] of ends.entries()) text(row[index + 1]!, end, y, { align: "right" });
    for (const part of parts) {
      if (y + 13 > bottom) { newPage(); heading(); }
      text(part, MARGIN, y);
      y += 13;
    }
    y += 5;
    rule(y, MARGIN, right, 0.3);
    y += 8;
  }

  // Sums
  y += 6;
  if (y + invoice.sums.length * 18 > bottom) newPage();
  for (const { label, value, strong = false } of invoice.sums) {
    const size = strong ? 12 : 10;
    if (strong) { rule(y, right - 230); y += 8; }
    const space = widthOf(value, size, strong) + 14;
    text(value, right, y, { size, strong, align: "right" });
    for (const part of wrap(label, size, 230 - Math.min(space, 150), strong)) { text(part, right - 230, y, { size, strong, color: strong ? INK : PALE }); y += size * 1.25; }
    y += 4;
  }

  y += 24;
  for (const { label, text: note } of invoice.notes) {
    const parts = wrap(note, 10, room);
    if (y + 28 > bottom) newPage();
    text(label, MARGIN, y, { size: 9, color: PALE });
    y += 14;
    for (const part of parts) {
      if (y + 13 > bottom) newPage();
      text(part, MARGIN, y);
      y += 13;
    }
    y += 10;
  }

  if (pages.length > 1) for (const [index, page] of pages.entries()) {
    pages.push(page); // written on this page, then taken back
    text(invoice.page(index + 1, pages.length - 1), right, height - MARGIN, { size: 8, color: PALE, align: "right" });
    pages.pop();
  }
  const fonts = Object.fromEntries([...used].map((face) => [face.name, document.addFont(face.font)]));
  const pictures = image ? { Logo: document.addImage(image) } : {};
  for (const page of pages) document.insertPage(-1, document.addPage([0, 0, width, height], 0, { Font: fonts, XObject: pictures }, page.join("\n")));
  document.subsetFonts();
  document.setMetaData("info:Title", `${invoice.title} ${invoice.facts[0]?.[1] ?? ""}`.trim());
  return finishPdf(document);
}
