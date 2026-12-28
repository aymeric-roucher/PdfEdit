import { zlibSync } from "fflate";
import { appendPages } from "../engine/append";
import { mupdf, openPdf, pdfFile, savePdf } from "../engine/pdf";
import { UserError, type InputFile, type Op, type OutputFile } from "../types";
import { extension } from "../ui/files";
import { decode, imageToPdf } from "./images";
import { numbers, PAPERS, pageDrawing } from "./objects";

type Format = "jpg" | "png" | "webp";
const TYPES: Record<Format, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

/** The pixels of a picture, no larger than `widest` if it is given. */
async function pixelsOf(file: InputFile, widest = 0): Promise<{ canvas: OffscreenCanvas; context: OffscreenCanvasRenderingContext2D }> {
  const kind = extension(file.name);
  const bitmap = kind === ".svg" ? await drawSvg(file) : /^\.(tiff?|psd)$/.test(kind) ? await readImage(file) : await decode(file);
  const scale = widest ? Math.min(1, widest / Math.max(bitmap.width, bitmap.height)) : 1;
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return { canvas, context };
}

/** The pictures that browsers do not read. */
const readImage = (file: InputFile): Promise<ImageBitmap> => createImageBitmap(new Blob([new mupdf.Image(file.bytes).toPixmap().convertToColorSpace(mupdf.ColorSpace.DeviceRGB, true).asPNG().slice()], { type: "image/png" }));

/** A drawing has no pixels of its own: at least 2000 on its long side. */
async function drawSvg(file: InputFile): Promise<ImageBitmap> {
  const page = openPdf(await imageToPdf(file)).loadPage(0);
  const [left, top, right, bottom] = page.getBounds();
  const scale = Math.max(4 / 3, 2000 / Math.max(right - left, bottom - top));
  const pixmap = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, true);
  return createImageBitmap(new Blob([pixmap.asPNG().slice()], { type: "image/png" }));
}

async function write(canvas: OffscreenCanvas, context: OffscreenCanvasRenderingContext2D, format: Format, quality: number): Promise<Uint8Array> {
  if (format === "webp") {
    const { encodeWebp } = await import("./from-pdf/images");
    return encodeWebp(context.getImageData(0, 0, canvas.width, canvas.height), quality);
  }
  if (format === "jpg") { // it has no transparency: what is clear becomes white
    context.globalCompositeOperation = "destination-over";
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  return new Uint8Array(await (await canvas.convertToBlob({ type: TYPES[format], quality: quality / 100 })).arrayBuffer());
}

const output = (file: InputFile, format: Format, bytes: Uint8Array): OutputFile => ({ name: `${file.name.replace(/\.[^.]+$/, "")}.${format}`, bytes, type: TYPES[format] });

export const imageTo = (format: Format): Op => async (files, options, { progress }) => {
  const made: OutputFile[] = [];
  for (const [index, file] of files.entries()) {
    const { canvas, context } = await pixelsOf(file);
    made.push(output(file, format, await write(canvas, context, format, Number(options.quality ?? 90))));
    progress((index + 1) / files.length);
  }
  return { files: made };
};

export const compressImages: Op = async (files, options, { progress }) => {
  const made: OutputFile[] = [];
  const kept: string[] = [];
  const shortened: string[] = [];
  const quality = Number(options.quality);
  for (const [index, file] of files.entries()) {
    const kind = extension(file.name);
    // A PNG stays a PNG and a WebP a WebP. The kinds that few programs read become JPEG.
    const format = kind === ".png" || kind === ".gif" || kind === ".svg" ? "png" : kind === ".webp" ? "webp" : "jpg";
    if (/^\.(tiff?|gif)$/.test(kind) && mupdf.Document.openDocument(file.bytes, kind === ".gif" ? "image/gif" : "image/tiff").countPages() > 1) shortened.push(file.name);
    const { canvas, context } = await pixelsOf(file, Number(options.widest));
    const bytes = format === "png" ? await smallPng(context.getImageData(0, 0, canvas.width, canvas.height), quality) : await write(canvas, context, format, quality);
    const same = kind === `.${format}` || (kind === ".jpeg" && format === "jpg");
    if (same && bytes.length >= file.bytes.length) {
      kept.push(file.name);
      made.push({ ...file, type: TYPES[format] });
    } else made.push(output(file, format, bytes));
    progress((index + 1) / files.length);
  }
  const notes = [];
  if (kept.length) notes.push(`${kept.join(", ")} ${kept.length === 1 ? "was" : "were"} already as light as possible, and did not change.`);
  if (shortened.length) notes.push(`Only the first picture of ${shortened.join(", ")} is kept.`);
  return { files: made, notes };
};

/** A PNG with a table of at most 256 colors, a third of the weight of the usual one. */
async function smallPng({ data, width, height }: ImageData, quality: number): Promise<Uint8Array> {
  // @ts-expect-error The package has no types.
  const { applyPalette, quantize } = (await import("gifenc")) as {
    quantize(pixels: Uint8ClampedArray, colors: number, options: { format: string }): number[][];
    applyPalette(pixels: Uint8ClampedArray, palette: number[][], format: string): Uint8Array;
  };
  const clear = data.some((value, index) => index % 4 === 3 && value < 255);
  const format = clear ? "rgba4444" : "rgb565";
  const palette = quantize(data, Math.max(16, Math.min(256, Math.round((quality / 75) * 256))), { format });
  const indexes = applyPalette(data, palette, format);
  const rows = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) rows.set(indexes.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head.set([8, 3], 8);
  const chunks: [string, Uint8Array][] = [["IHDR", head], ["PLTE", Uint8Array.from(palette.flatMap((color) => color.slice(0, 3)))], ...(clear ? [["tRNS", Uint8Array.from(palette.map((color) => color[3]!))] as [string, Uint8Array]] : []), ["IDAT", zlibSync(rows, { level: 9 })], ["IEND", new Uint8Array()]];
  const parts = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), ...chunks.map(([name, content]) => {
    const chunk = new Uint8Array(content.length + 12);
    const at = new DataView(chunk.buffer);
    at.setUint32(0, content.length);
    chunk.set(new TextEncoder().encode(name), 4);
    chunk.set(content, 8);
    at.setUint32(content.length + 8, checksum(chunk.subarray(4, content.length + 8)));
    return chunk;
  })];
  return new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
}

function checksum(bytes: Uint8Array): number {
  let sum = 0xffffffff;
  for (const byte of bytes) {
    sum ^= byte;
    for (let bit = 0; bit < 8; bit++) sum = sum & 1 ? (sum >>> 1) ^ 0xedb88320 : sum >>> 1;
  }
  return (sum ^ 0xffffffff) >>> 0;
}

/** Several pictures on each page, in rows and columns. */
export const collage: Op = async (files, options, { progress }) => {
  const [columns, rows, gap] = [Number(options.columns), Number(options.rows), Number(options.gap)];
  const [width, height] = PAPERS[String(options.paper)]!;
  const [wide, high] = [(width - gap * (columns + 1)) / columns, (height - gap * (rows + 1)) / rows];
  if (wide < 10 || high < 10) throw new UserError("There is no place left for the pictures. Choose less space between them, or fewer on each page.");
  const pdf = new mupdf.PDFDocument();
  for (const [index, file] of files.entries()) {
    appendPages(pdf, openPdf(await imageToPdf(file)));
    progress((index + 1) / files.length);
  }
  const count = pdf.countPages(); // some files hold several pictures
  for (let start = 0; start < count; start += columns * rows) {
    const drawings: Record<string, mupdf.PDFObject> = {};
    let content = "";
    for (let index = 0; index < columns * rows && start + index < count; index++) {
      const page = pdf.loadPage(start + index);
      const [left, top, right, bottom] = page.getBounds();
      const [across, down] = [wide / (right - left), high / (bottom - top)];
      const scale = options.crop ? Math.max(across, down) : Math.min(across, down);
      const [x, y] = [gap + (index % columns) * (wide + gap), height - (Math.floor(index / columns) + 1) * (high + gap)];
      drawings[`Picture${index}`] = pageDrawing(pdf, page);
      content += `q ${numbers([x, y, wide, high])} re W n ${numbers([scale, 0, 0, scale, x + (wide - (right - left) * scale) / 2, y + (high - (bottom - top) * scale) / 2])} cm /Picture${index} Do Q\n`;
    }
    pdf.insertPage(-1, pdf.addPage([0, 0, width, height], 0, { XObject: drawings }, content));
  }
  for (let index = 0; index < count; index++) pdf.deletePage(0);
  return { files: [pdfFile("collage.pdf", savePdf(pdf))] };
};
