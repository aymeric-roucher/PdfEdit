import * as mupdf from "mupdf";
import { UserError, type OutputFile } from "../types";

export { parsePages } from "./pages";
export { mupdf };
export type Pdf = mupdf.PDFDocument;

export function openPdf(bytes: Uint8Array): Pdf {
  const document = mupdf.Document.openDocument(bytes, "application/pdf").asPDF();
  if (!document) throw new UserError("This file is not a PDF.");
  return document;
}

/** The bytes of a PDF, without what it no longer uses. They are copied, since MuPDF reuses its memory. */
export function savePdf(document: Pdf, options = "garbage=2,compress=yes"): Uint8Array {
  return document.saveToBuffer(options).asUint8Array().slice();
}

export const pdfFile = (name: string, bytes: Uint8Array): OutputFile => ({ name, bytes, type: "application/pdf" });

/** "report.final.pdf" and "-small" give "report.final-small.pdf". */
export function rename(name: string, suffix: string, extension = "pdf"): string {
  return `${name.replace(/\.[^.]+$/, "")}${suffix}.${extension}`;
}
