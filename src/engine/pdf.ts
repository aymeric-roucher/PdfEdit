import * as mupdf from "mupdf";
import { UserError, type OutputFile } from "../types";

export { parsePages } from "./pages";
export { mupdf };
export type Pdf = mupdf.PDFDocument;

// What is missing has nothing in it. MuPDF fails instead when one looks further.
const nothing = mupdf.PDFObject.Null;
Object.assign(nothing, { get: () => nothing, getInheritable: () => nothing, resolve: () => nothing, forEach: () => {}, delete: () => {} });

const DAMAGED = "This PDF is damaged, so it cannot be used as it is. Repair PDF may recover it.";

/** An error of MuPDF that comes from a damaged file, in words that help. Any other error stays as it is. */
export const explainDamage = (error: unknown): unknown =>
  error instanceof Error && /no objects found|cycle in|page tree|cannot find (page|object|startxref|version)|not in xref|object out of range|invalid (number of )?page|expected (object|'obj')|trailer|corrupt/i.test(error.message) && error.name !== "UserError" ? new UserError(DAMAGED, { cause: error }) : error;

export function openPdf(bytes: Uint8Array): Pdf {
  if (!bytes.length) throw new UserError("This file is empty.");
  try {
    const document = mupdf.Document.openDocument(bytes, "application/pdf").asPDF();
    if (!document) throw new UserError("This file is not a PDF.");
    if (!document.needsPassword()) document.countPages();
    return document;
  } catch (error) {
    const isPdf = new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF");
    throw isPdf ? explainDamage(error) : new UserError("This file is not a PDF, whatever its name says.", { cause: error });
  }
}

/** The bytes of a PDF, without what it no longer uses. They are copied, since MuPDF reuses its memory. */
export function savePdf(document: Pdf, options = "garbage=2,compress=yes"): Uint8Array {
  return document.saveToBuffer(options).asUint8Array().slice();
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
