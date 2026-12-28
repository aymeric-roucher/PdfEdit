import type { Op } from "../types";

// From PDF
const fromPdfOps: Record<string, () => Promise<Op>> = {
  "pdf-to-word": async () => (await import("./from-pdf/word")).word,
  "pdf-to-excel": async () => (await import("./from-pdf/excel")).excel,
  "pdf-to-powerpoint": async () => (await import("./from-pdf/powerpoint")).powerpoint,
  "pdf-to-rtf": async () => (await import("./from-pdf/rtf")).rtf,
  "pdf-to-odt": async () => (await import("./from-pdf/odt")).odt,
  "pdf-to-ods": async () => (await import("./from-pdf/ods")).ods,
  "pdf-to-odp": async () => (await import("./from-pdf/odp")).odp,
  "pdf-to-text": async () => (await import("./from-pdf/text")).text,
  "pdf-to-markdown": async () => (await import("./from-pdf/text")).markdown,
  "pdf-to-csv": async () => (await import("./from-pdf/text")).csv,
  "pdf-to-xml": async () => (await import("./from-pdf/xml")).xml,
  "pdf-to-html": async () => (await import("./from-pdf/html")).html,
  "pdf-to-epub": async () => (await import("./from-pdf/epub")).epub,
  "pdf-to-mobi": async () => (await import("./from-pdf/mobi")).mobi,
  "pdf-to-jpg": async () => (await import("./from-pdf/images")).jpg,
  "pdf-to-png": async () => (await import("./from-pdf/images")).png,
  "pdf-to-webp": async () => (await import("./from-pdf/images")).webp,
  "pdf-to-tiff": async () => (await import("./from-pdf/images")).tiff,
  "pdf-to-bmp": async () => (await import("./from-pdf/images")).bmp,
  "pdf-to-gif": async () => (await import("./from-pdf/images")).gif,
  "pdf-to-svg": async () => (await import("./from-pdf/images")).svg,
  "pdf-to-long-image": async () => (await import("./from-pdf/images")).longImage,
};

const imageOps: Record<string, () => Promise<Op>> = {
  "photo-collage": async () => (await import("./image-tools")).collage,
  "compress-images": async () => (await import("./image-tools")).compressImages,
  ...Object.fromEntries((["png-to-jpg", "heic-to-jpg", "webp-to-jpg", "svg-to-jpg", "jpg-to-png", "heic-to-png", "webp-to-png", "svg-to-png", "png-to-webp"]).map((id) => [id, async () => (await import("./image-tools")).imageTo(id.split("-to-")[1] as "jpg" | "png" | "webp")])),
  "xls-to-xlsx": async () => (await import("./xls-to-xlsx")).xlsToXlsx,
  "csv-to-excel": async () => (await import("./csv-to-excel")).csvToExcel,
};

const alone = Object.fromEntries(Object.entries(fromPdfOps).map(([id, load]) => [id, async () => (await import("./from-pdf/batch")).eachAlone(await load())]));
export const convertOps: Record<string, () => Promise<Op>> = { ...alone, ...imageOps, "read-einvoice": async () => (await import("./einvoice")).readEinvoice };
