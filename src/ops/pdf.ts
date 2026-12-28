import type { Op } from "../types";

export const pdfOps: Record<string, () => Promise<Op>> = {
  "merge-pdf": async () => (await import("./merge")).merge,
  "deskew-pdf": async () => (await import("./deskew")).deskew,
  "clean-scan": async () => (await import("./clean-scan")).cleanScan,
  "ocr-layer": async () => (await import("./ocr-layer")).ocrLayer, // the end of ocr-pdf
};
