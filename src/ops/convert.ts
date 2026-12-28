import type { Op } from "../types";

// From PDF
const fromPdfOps: Record<string, () => Promise<Op>> = {
  "pdf-to-word": async () => (await import("./from-pdf/word")).word,
  "pdf-to-excel": async () => (await import("./from-pdf/excel")).excel,
  "pdf-to-powerpoint": async () => (await import("./from-pdf/powerpoint")).powerpoint,
  "pdf-to-odt": async () => (await import("./from-pdf/odt")).odt,
  "pdf-to-ods": async () => (await import("./from-pdf/ods")).ods,
  "pdf-to-odp": async () => (await import("./from-pdf/odp")).odp,
  "pdf-to-jpg": async () => (await import("./from-pdf/images")).jpg,
  "pdf-to-png": async () => (await import("./from-pdf/images")).png,
  "pdf-to-webp": async () => (await import("./from-pdf/images")).webp,
  "pdf-to-tiff": async () => (await import("./from-pdf/images")).tiff,
  "pdf-to-bmp": async () => (await import("./from-pdf/images")).bmp,
  "pdf-to-gif": async () => (await import("./from-pdf/images")).gif,
  "pdf-to-svg": async () => (await import("./from-pdf/images")).svg,
  "pdf-to-long-image": async () => (await import("./from-pdf/images")).longImage,
};

export const convertOps: Record<string, () => Promise<Op>> = { ...fromPdfOps };
