import { explainDamage, mupdf } from "../engine/pdf";
import { kindOf } from "../engine/kind";
import { UserError, type InputFile } from "../types";
import { printDocument, scaled } from "./documents";

const NATIVE: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", jfif: "image/jpeg", png: "image/png", bmp: "image/bmp", jp2: "image/jp2", jpx: "image/jpx", j2k: "image/jpx",
  tif: "image/tiff", tiff: "image/tiff", psd: "image/vnd.adobe.photoshop",
};
const A4 = 842; // the long side, in points

const imageKind = (file: InputFile): string => kindOf(file).slice(1);

/** The pixels of a picture that is not a drawing. */
export async function decode(file: InputFile): Promise<ImageBitmap> {
  const blob = new Blob([file.bytes as BlobPart]);
  if (/^hei[cf]$/.test(imageKind(file))) return (await import("heic-to/csp")).heicTo({ blob, type: "bitmap" });
  return createImageBitmap(blob).catch(() => { throw new UserError(`${file.name} is damaged, or is not a picture.`); });
}

/** A picture in a format that a PDF can hold: PNG when it is transparent or has few colors, otherwise a fine JPEG. */
async function reencode(file: InputFile): Promise<Uint8Array> {
  const bitmap = await decode(file);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d")!;
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const clear = data.some((value, index) => index % 4 === 3 && value < 255);
  return new Uint8Array(await (await canvas.convertToBlob({ type: clear || /^(gif|ico)$/.test(imageKind(file)) ? "image/png" : "image/jpeg", quality: 0.95 })).arrayBuffer());
}

/** What the PDF of a picture does not show of it. */
export function pictureNotes(file: InputFile): string[] {
  const { bytes } = file;
  const kind = imageKind(file);
  if (kind === "gif" && framesOf(bytes) > 1) return [`${file.name} is animated: the PDF shows its first picture.`];
  return /^(jpe?g|jfif)$/.test(kind) && isCut(bytes) ? [`${file.name} is cut: its end is missing, so a part of the picture is gray or blank.`] : [];
}

/** How many pictures a GIF holds. */
function framesOf(bytes: Uint8Array): number {
  const palette = (flags: number): number => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let frames = 0;
  let at = 13 + palette(bytes[10]!);
  const skipBlocks = (): void => { while (bytes[at]) at += bytes[at]! + 1; at++; };
  while (at < bytes.length && bytes[at] !== 0x3b) {
    if (bytes[at] === 0x2c) { frames++; at += 11 + palette(bytes[at + 9]!); } else at += 2;
    skipBlocks();
  }
  return frames;
}

/** Whether a JPEG has no end after its first scan. Before it, a small preview may have its own end. */
function isCut(bytes: Uint8Array): boolean {
  let at = 2;
  while (at < bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda) at += bytes[at + 1] === 0xff ? 1 : 2 + bytes[at + 2]! * 256 + bytes[at + 3]!;
  while (at < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] === 0xd9)) at++;
  return at >= bytes.length;
}

/** One page per picture, at its own size. JPEG files are kept as they are, turned upright if the camera says so. */
export const imageToPdf = (file: InputFile): Promise<Uint8Array> => toPages(file).catch((error: unknown) => { throw explainDamage(error, false); });
async function toPages(file: InputFile): Promise<Uint8Array> {
  const kind = imageKind(file);
  if (kind === "svg") return (await import("../engine/svg")).svgToPdf(file.bytes);
  const native = NATIVE[kind];
  const bytes = native ? file.bytes : await reencode(file);
  const source = mupdf.Document.openDocument(bytes, native ?? (bytes[0] === 0xff ? "image/jpeg" : "image/png"));
  // Screens and cameras do not know a real size: without this, a photo would make a page as large as a wall.
  const real = ![72, 96].includes(new mupdf.Image(bytes).getXResolution());
  return printDocument(source, (width, height) => scaled(real ? 1 : Math.min(1, A4 / Math.max(width, height)))(width, height));
}
