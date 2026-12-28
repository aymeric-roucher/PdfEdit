import { mupdf } from "../engine/pdf";
import { UserError, type InputFile } from "../types";
import { printDocument, scaled } from "./documents";

const NATIVE: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", jfif: "image/jpeg", png: "image/png", gif: "image/gif", bmp: "image/bmp",
  tif: "image/tiff", tiff: "image/tiff", psd: "image/vnd.adobe.photoshop",
};
const A4 = 842; // the long side, in points

export const imageKind = (name: string): string => name.split(".").at(-1)!.toLowerCase();

/** The pixels of a picture that is not a drawing. */
export async function decode(file: InputFile): Promise<ImageBitmap> {
  const blob = new Blob([file.bytes as BlobPart]);
  if (/^hei[cf]$/.test(imageKind(file.name))) return (await import("heic-to/next")).heicTo({ blob, type: "bitmap" });
  return createImageBitmap(blob).catch(() => { throw new UserError(`${file.name} is damaged, or is not a picture.`); });
}

/** A picture in a format that a PDF can hold: PNG when it is transparent, otherwise a fine JPEG. */
async function reencode(file: InputFile): Promise<Uint8Array> {
  const bitmap = await decode(file);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d")!;
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const clear = data.some((value, index) => index % 4 === 3 && value < 255);
  return new Uint8Array(await (await canvas.convertToBlob({ type: clear ? "image/png" : "image/jpeg", quality: 0.95 })).arrayBuffer());
}

/** One page per picture, at its own size. JPEG files are kept as they are, turned upright if the camera says so. */
export async function imageToPdf(file: InputFile): Promise<Uint8Array> {
  const kind = imageKind(file.name);
  if (kind === "svg") return (await import("../engine/svg")).svgToPdf(file.bytes);
  const native = NATIVE[kind];
  const bytes = native ? file.bytes : await reencode(file);
  const source = mupdf.Document.openDocument(bytes, native ?? (bytes[0] === 0xff ? "image/jpeg" : "image/png"));
  // Screens and cameras do not know a real size: without this, a photo would make a page as large as a wall.
  const real = ![72, 96].includes(new mupdf.Image(bytes).getXResolution());
  return printDocument(source, (width, height) => scaled(real ? 1 : Math.min(1, A4 / Math.max(width, height)))(width, height));
}
