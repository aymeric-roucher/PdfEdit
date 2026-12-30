import "./asian-font"; // before MuPDF
import * as mupdf from "mupdf";
import { UserError, type OutputFile } from "../types";

export { parsePages } from "./pages";
export { mupdf };
export type Pdf = mupdf.PDFDocument;

// What is missing has nothing in it. MuPDF fails instead when one looks further.
const nothing = mupdf.PDFObject.Null;
Object.assign(nothing, { get: () => nothing, getInheritable: () => nothing, resolve: () => nothing, forEach: () => {}, delete: () => {} });

// MuPDF lends the gradients of a page to those who look at its drawings, but its JavaScript part frees them as if they were given. That spoils its memory, and any later work may fail.
Object.assign(mupdf.Shade, { _drop: () => {} });

const NO_MEMORY = "This PDF needs more memory than the browser gives. Split it, or close other tabs and try again.";
/** Whether an explained error says that the memory was not enough. */
export const lacksMemory = (error: unknown): boolean => error instanceof UserError && error.message === NO_MEMORY;

const DAMAGED = "This PDF is damaged and could not be read. Repair PDF may recover it.";
/** Whether an explained error says that the file is damaged. */
export const isDamage = (error: unknown): boolean => error instanceof UserError && error.message === DAMAGED;
/** For an engine that cannot read a PDF: plain words for the person, and its own in the console. */
export function damaged(cause: Error, words = DAMAGED): UserError {
  console.error(cause);
  return new UserError(words, { cause });
}
/** Whether an error comes from inside MuPDF, which throws them all from its compiled part. */
const isFromEngine = (error: Error): boolean => error.constructor === Error && /wasm-function/.test(error.stack ?? "");

/** What MuPDF and the browser say of files that they cannot read, and what it means. */
const EXPLAINED: [RegExp, string][] = [
  [/no objects found|cycle in|page tree|cannot find (page|object|startxref|version)|not in xref|object out of range|invalid (number of )?page|expected (object|'obj')|trailer|corrupt/i, DAMAGED],
  [/maximum call stack|too much recursion|too many nested|nested too deep|stack overflow/i, "This PDF is made of too many parts inside one another, so it cannot be read. It is damaged, or it was made to block readers."],
  [/overly (large|wide|tall)|(image|pixmap|bitmap|dimensions?) too large|too large (image|pixmap)/i, "A page or a picture of this PDF is too large to be drawn. Resize the pages first, or choose a lower quality."],
  [/(malloc|calloc|realloc|allocation|memory).*(failed|out of|exceed|access)|out of memory/i, NO_MEMORY],
];

/** An error that comes from the file, in words that help. Any other error stays as it is. */
export function explainDamage(error: unknown, isPdf = true): unknown {
  if (!(error instanceof Error) || error.name === "UserError") return error;
  const known = EXPLAINED.find(([says]) => says.test(error.message));
  const words = known ? known[1] : isFromEngine(error) ? DAMAGED : null;
  if (words === null) return error;
  return damaged(error, words === DAMAGED && !isPdf ? "This file is damaged and could not be read." : words);
}

/** What pages inherit gets a number of its own. MuPDF gives it to each page as it is, and a list held in several places loses its references when the file is saved. */
function numberInherited(document: Pdf): void {
  const seen = new Set<number>();
  const waiting = [document.getTrailer().get("Root", "Pages")];
  for (let node = waiting.pop(); node; node = waiting.pop()) {
    if (!node.isDictionary() || !node.get("Kids").isArray() || (node.isIndirect() && seen.has(node.asIndirect()))) continue;
    if (node.isIndirect()) seen.add(node.asIndirect());
    for (const key of ["Resources", "MediaBox", "CropBox"]) {
      const value = node.get(key);
      if (!value.isIndirect() && (value.isDictionary() || value.isArray())) node.put(key, document.addObject(value));
    }
    node.get("Kids").forEach((kid) => { waiting.push(kid); });
  }
}

/** With `asWritten`, nothing is prepared for changes: earlier signatures cover the file as it is. */
export function openPdf(bytes: Uint8Array, asWritten = false): Pdf {
  if (!bytes.length) throw new UserError("This file is empty.");
  try {
    const document = mupdf.Document.openDocument(bytes, "application/pdf").asPDF();
    if (!document) throw new UserError("This file is not a PDF.");
    if (document.needsPassword()) return document;
    if (!document.countPages()) throw damaged(new Error("No page was found"));
    if (!asWritten) numberInherited(document);
    return document;
  } catch (error) {
    const isPdf = new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF");
    throw isPdf ? explainDamage(error) : new UserError("This file is not a PDF.", { cause: error });
  }
}

/** A copy of the bytes that MuPDF made, whose memory it gets back. */
export function bytesOf(buffer: mupdf.Buffer): Uint8Array<ArrayBuffer> {
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/** The bytes of a PDF, without what it no longer uses. */
export const savePdf = (document: Pdf, options = "garbage=2,compress=yes"): Uint8Array => bytesOf(document.saveToBuffer(options));

/** The bytes of a PDF that nobody needs any more once it is saved. */
export function finishPdf(document: Pdf, options?: string): Uint8Array {
  const bytes = savePdf(document, options);
  document.destroy();
  return bytes;
}

/** A picture of a PDF. MuPDF 1.28 counts it twice when it loads it, and would keep it for ever: one is given back here, and the other by `destroy`. */
export function loadPicture(document: Pdf, object: mupdf.PDFObject): mupdf.Image {
  const image = document.loadImage(object);
  mupdf.Image._drop(image.pointer);
  return image;
}

/** The same lists and dictionaries for a second place. Kept in two places at once, MuPDF would change their references twice when it numbers the objects anew. */
export function unshared(pdf: Pdf, value: mupdf.PDFObject): mupdf.PDFObject {
  if (value.isIndirect() || (!value.isArray() && !value.isDictionary())) return value;
  const copy = value.isArray() ? pdf.newArray() : pdf.newDictionary();
  value.forEach((item, key) => { if (value.isArray()) copy.push(unshared(pdf, item)); else copy.put(key, unshared(pdf, item)); });
  return copy;
}

export const pdfFile = (name: string, bytes: Uint8Array): OutputFile => ({ name, bytes, type: "application/pdf" });

/** "report.final.pdf" and "-small" give "report.final-small.pdf". */
export function rename(name: string, suffix: string, extension = "pdf"): string {
  return `${name.replace(/\.[^.]+$/, "")}${suffix}.${extension}`;
}
