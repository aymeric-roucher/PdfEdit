import { mupdf, openPdf, pdfFile, rename, savePdf, type Pdf } from "../engine/pdf";
import { UserError, type Op } from "../types";
import { encodeFax } from "./fax";
import { rootOf, type Obj, type Size } from "./objects";
import { encodePicture, firstColor, isGray, readPixels, resample, shownSizes } from "./pictures";
import { qpdf } from "./wasm";

interface Level { dpi: number; quality: number; faxDpi: number }

/** From the gentlest to the harshest. */
const LADDER: Level[] = [
  { dpi: 300, quality: 90, faxDpi: 600 },
  { dpi: 220, quality: 85, faxDpi: 400 },
  { dpi: 150, quality: 75, faxDpi: 300 },
  { dpi: 130, quality: 65, faxDpi: 300 },
  { dpi: 110, quality: 55, faxDpi: 200 },
  { dpi: 90, quality: 45, faxDpi: 200 },
  { dpi: 72, quality: 35, faxDpi: 150 },
  { dpi: 50, quality: 25, faxDpi: 100 },
];
const LEVELS: Record<string, Level> = { light: LADDER[1]!, medium: LADDER[2]!, strong: LADDER[4]! };

const nameOf = (value: Obj): string => (value.isName() ? value.asName() : "");

/** The number of colors of a picture that can be packed again, and whether they come from a list. */
function colorsOf(space: Obj): { colors: number; indexed: boolean } | null {
  const kind = space.isArray() ? nameOf(space.get(0)) : nameOf(space);
  if (kind === "Indexed") {
    const base = colorsOf(space.get(1));
    return base && { colors: base.colors, indexed: true };
  }
  const colors = kind === "ICCBased" ? space.get(1, "N").asNumber() : { DeviceGray: 1, CalGray: 1, DeviceRGB: 3, CalRGB: 3, DeviceCMYK: 4 }[kind];
  return colors === 1 || colors === 3 || colors === 4 ? { colors, indexed: false } : null;
}

/** How many pixels are worth keeping for the size at which the picture is shown. */
function target(width: number, height: number, shown: Size | undefined, dpi: number): Size | null {
  if (!shown) return null;
  const ratio = Math.max(((shown[0] / 72) * dpi) / width, ((shown[1] / 72) * dpi) / height);
  return ratio > 0 && ratio < 0.8 ? [Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio))] : null;
}

function shrinkPicture(pdf: Pdf, object: Obj, shown: Size | undefined, level: Level): void {
  const [width, height] = [object.get("Width").asNumber(), object.get("Height").asNumber()];
  const before = object.readRawStream().getLength();
  const filters = object.get("Filter").toString();
  const mask = object.get("Mask");
  // A list of transparent colors, or a color mixed with the mask, does not survive any change of the pixels.
  if (before < 1500 || mask.isArray() || !object.get("SMask", "Matte").isNull()) return;
  const isMask = object.get("ImageMask").toString() === "true";
  const isFax = isMask || (object.get("BitsPerComponent").asNumber() === 1 && nameOf(object.get("ColorSpace")) === "DeviceGray");
  const jpx = filters.includes("JPXDecode");
  const kind = isMask || (jpx && object.get("ColorSpace").isNull()) ? null : colorsOf(object.get("ColorSpace"));
  if (!isMask && !jpx && !kind) return;
  const size = target(width, height, shown, isFax ? level.faxDpi : level.dpi);
  if (isFax && !size && /CCITTFax|JBIG2/.test(filters)) return;

  const image = pdf.loadImage(object);
  const pixmap = image.toPixmap();
  let pixels = readPixels(pixmap);
  pixmap.destroy();
  image.destroy();
  if (size) pixels = resample(pixels, ...size);

  let bytes: Uint8Array;
  let changes: Record<string, unknown>;
  if (isFax) {
    // A mask is read as how much it covers: its ink is where a gray picture would be black.
    const black = pixels.data.map((value) => ((value < 128) !== isMask ? 1 : 0));
    bytes = encodeFax(black, pixels.width, pixels.height);
    changes = { Width: pixels.width, Height: pixels.height, BitsPerComponent: 1, Filter: pdf.newName("CCITTFaxDecode"), DecodeParms: { K: -1, Columns: pixels.width, Rows: pixels.height } };
  } else {
    const gray = isGray(pixels);
    if (gray) pixels = firstColor(pixels);
    const encoded = encodePicture(pdf, pixels, level.quality);
    bytes = encoded.bytes;
    let space: unknown = object.get("ColorSpace");
    if (gray) space = pdf.newName("DeviceGray");
    else if (kind?.indexed) space = object.get("ColorSpace", 1);
    else if (!kind) space = pdf.newName({ 1: "DeviceGray", 3: "DeviceRGB", 4: "DeviceCMYK" }[pixels.colors]!);
    if (encoded.palette) space = [pdf.newName("Indexed"), space, encoded.palette.length / pixels.colors - 1, pdf.newByteString(encoded.palette)];
    changes = { ...encoded.entries, ColorSpace: space };
  }
  // Packing again costs a little quality each time, so it has to be worth it.
  if (bytes.length > before * (size ? 0.95 : 0.85)) return;
  for (const key of ["Decode", "DecodeParms", "SMaskInData"]) object.delete(key);
  for (const [key, value] of Object.entries(changes)) object.put(key, value);
  object.writeRawStream(bytes);
}

async function squeeze(bytes: Uint8Array, level: Level | null, progress: (fraction: number) => void): Promise<Uint8Array> {
  const pdf = openPdf(bytes);
  if (level) {
    const shown = shownSizes(pdf);
    const pictures: Obj[] = [];
    for (let number = 1; number < pdf.countObjects(); number++) {
      const object = pdf.newIndirect(number);
      if (!object.isStream() || nameOf(object.get("Subtype")) !== "Image") continue;
      pictures.push(object);
      const mask = [object.get("SMask"), object.get("Mask")].find((mask) => mask.isStream());
      const size = shown.get(number);
      if (mask && size) shown.set(mask.asIndirect(), size);
    }
    for (const [index, picture] of pictures.entries()) {
      shrinkPicture(pdf, picture, shown.get(picture.asIndirect()), level);
      progress((index + 1) / pictures.length);
    }
  }
  // What only the program that made the file uses.
  for (let index = 0; index < pdf.countPages(); index++) for (const key of ["Thumb", "PieceInfo"]) pdf.findPage(index).delete(key);
  rootOf(pdf).delete("PieceInfo");
  pdf.subsetFonts();
  const saved = savePdf(pdf, "garbage=4,compress=yes");
  pdf.destroy();
  mupdf.emptyStore();
  return qpdf(saved, ["--object-streams=generate", "--recompress-flate", "--compression-level=9"]);
}

const megabytes = (size: number): string => (size < 1e6 ? `${Math.max(1, Math.round(size / 1000))} kB` : `${(size / 1e6).toFixed(2)} MB`);

export const compress: Op = async (files, options, { progress }) => {
  const notes: string[] = [];
  const made = [];
  for (const [index, file] of files.entries()) {
    const start = index / files.length;
    const step = (fraction: number) => progress(start + fraction / files.length);
    let best: Uint8Array;
    if (options.level === "target") {
      const wanted = (options.megabytes as number) * 1e6;
      if (!(wanted > 0)) throw new UserError("Write the size to reach.");
      if (file.bytes.length <= wanted) {
        notes.push(`${file.name} is already ${megabytes(file.bytes.length)}, so it was not changed.`);
        made.push(file.bytes);
        continue;
      }
      best = await squeeze(file.bytes, null, () => {});
      let fits = best.length <= wanted;
      // Looks for the gentlest level that is small enough.
      let [low, high] = [0, fits ? 0 : LADDER.length];
      for (let attempt = 0; low < high; attempt++) {
        const middle = (low + high) >> 1;
        const result = await squeeze(file.bytes, LADDER[middle]!, (fraction) => step((attempt + fraction) / 4));
        const small = result.length <= wanted;
        if (small || (!fits && result.length < best.length)) best = result;
        fits ||= small;
        if (small) high = middle;
        else low = middle + 1;
      }
      notes.push(fits
        ? `${file.name} is now ${megabytes(best.length)}, under the ${megabytes(wanted)} you asked for.`
        : `${file.name} cannot go down to ${megabytes(wanted)}. The smallest it gets is ${megabytes(Math.min(best.length, file.bytes.length))}: what is left is text, fonts and drawings, not pictures.`);
    } else {
      best = await squeeze(file.bytes, LEVELS[options.level as string]!, step);
    }
    if (best.length >= file.bytes.length) {
      notes.push(`${file.name} was already as small as it gets, so it was not changed.`);
      best = file.bytes;
    }
    made.push(best);
    progress((index + 1) / files.length);
  }
  return { files: made.map((bytes, index) => pdfFile(rename(files[index]!.name, "-compressed"), bytes)), notes };
};
