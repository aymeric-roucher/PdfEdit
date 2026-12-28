import type { Op } from "../types";

const TO_PDF = [
  "convert-to-pdf", "word-to-pdf", "excel-to-pdf", "powerpoint-to-pdf", "rtf-to-pdf", "odt-to-pdf", "ods-to-pdf", "odp-to-pdf", "odg-to-pdf", "pages-to-pdf", "numbers-to-pdf", "keynote-to-pdf",
  "jpg-to-pdf", "png-to-pdf", "heic-to-pdf", "webp-to-pdf", "tiff-to-pdf", "svg-to-pdf", "gif-to-pdf", "bmp-to-pdf", "psd-to-pdf", "text-to-pdf", "markdown-to-pdf", "csv-to-pdf",
  "xml-to-pdf", "epub-to-pdf", "comic-to-pdf", "xps-to-pdf", "djvu-to-pdf", "ps-to-pdf", "ai-to-pdf", "dxf-to-pdf", "email-to-pdf", "chm-to-pdf", "dicom-to-pdf", "zip-to-pdf",
];

/** The tools that need the page itself, to lay out HTML or start workers of their own. */
export const MAIN_OPS: Record<string, () => Promise<Op>> = {
  "ocr-pdf": async () => (await import("./ocr")).ocr,
  "html-to-pdf": async () => (await import("./to-pdf")).htmlToPdf,
  "webpage-to-pdf": async () => (await import("./to-pdf")).webPageToPdf,
  ...Object.fromEntries(TO_PDF.map((id) => [id, async () => (await import("./to-pdf")).toPdf])),
};
