import { zlibSync } from "fflate";
import { mupdf, type Pdf } from "../engine/pdf";
import { pageContent, parseContent } from "./content";
import { concat, entries, rootOf, sizeOf, toNumbers, type Matrix, type Obj, type Size } from "./objects";

/** Eight bits for each color of each pixel, row by row. */
export interface Pixels { data: Uint8Array; width: number; height: number; colors: number }

export function readPixels(pixmap: mupdf.Pixmap): Pixels {
  const [width, height, colors, stride] = [pixmap.getWidth(), pixmap.getHeight(), pixmap.getNumberOfComponents(), pixmap.getStride()];
  const all = pixmap.getPixels();
  if (stride === width * colors) return { data: new Uint8Array(all), width, height, colors };
  const data = new Uint8Array(width * height * colors);
  for (let row = 0; row < height; row++) data.set(all.subarray(row * stride, row * stride + width * colors), row * width * colors);
  return { data, width, height, colors };
}

/** Makes a picture smaller with a Lanczos filter, which keeps edges sharp. */
export function resample({ data, width, height, colors }: Pixels, toWidth: number, toHeight: number): Pixels {
  const shrinkLines = (source: Uint8Array | Float32Array, from: number, to: number, lines: number, step: number, lineStep: number, target: Float32Array, targetStep: number, targetLineStep: number) => {
    const ratio = from / to;
    const reach = 3 * ratio;
    for (let index = 0; index < to; index++) {
      const center = (index + 0.5) * ratio - 0.5;
      const first = Math.max(0, Math.ceil(center - reach));
      const last = Math.min(from - 1, Math.floor(center + reach));
      const weights = new Float32Array(last - first + 1);
      let sum = 0;
      for (let at = first; at <= last; at++) {
        const x = ((at - center) / ratio) * Math.PI;
        const weight = Math.abs(x) < 1e-6 ? 1 : (3 * Math.sin(x) * Math.sin(x / 3)) / (x * x);
        weights[at - first] = weight;
        sum += weight;
      }
      for (let line = 0; line < lines; line++) {
        for (let color = 0; color < colors; color++) {
          let value = 0;
          let place = line * lineStep + first * step + color;
          for (let at = 0; at < weights.length; at++, place += step) value += source[place]! * weights[at]!;
          target[line * targetLineStep + index * targetStep + color] = value / sum;
        }
      }
    }
  };
  const narrow = new Float32Array(toWidth * height * colors);
  shrinkLines(data, width, toWidth, height, colors, width * colors, narrow, colors, toWidth * colors);
  const small = new Float32Array(toWidth * toHeight * colors);
  shrinkLines(narrow, height, toHeight, toWidth, toWidth * colors, colors, small, toWidth * colors, colors);
  return { data: Uint8Array.from(small, (value) => Math.max(0, Math.min(255, Math.round(value)))), width: toWidth, height: toHeight, colors };
}

export function toJpeg({ data, width, height, colors }: Pixels, quality: number): Uint8Array {
  const space = { 1: mupdf.ColorSpace.DeviceGray, 3: mupdf.ColorSpace.DeviceRGB, 4: mupdf.ColorSpace.DeviceCMYK }[colors]!;
  const pixmap = new mupdf.Pixmap(space, [0, 0, width, height], false);
  pixmap.getPixels().set(data);
  const jpeg = pixmap.asJPEG(quality, false).slice();
  pixmap.destroy();
  return jpeg;
}

/** Each byte as its difference with the one on its left and above, which packs better. */
function toPng({ data, width, height, colors }: Pixels): Uint8Array {
  const row = width * colors;
  const filtered = new Uint8Array((row + 1) * height);
  for (let y = 0; y < height; y++) {
    const start = y * row;
    const [left, up] = [new Uint8Array(row), new Uint8Array(row)];
    let [leftSum, upSum] = [0, 0];
    for (let x = 0; x < row; x++) {
      const value = data[start + x]!;
      left[x] = value - (x >= colors ? data[start + x - colors]! : 0);
      up[x] = value - (y ? data[start + x - row]! : 0);
      leftSum += Math.min(left[x]!, 256 - left[x]!);
      upSum += Math.min(up[x]!, 256 - up[x]!);
    }
    filtered[y * (row + 1)] = upSum <= leftSum ? 2 : 1;
    filtered.set(upSum <= leftSum ? up : left, y * (row + 1) + 1);
  }
  return zlibSync(filtered, { level: 9 });
}

export interface Encoded { bytes: Uint8Array; entries: Record<string, unknown>; palette?: Uint8Array }

/** Screenshots and drawings pack better, and stay perfect, without loss. Photos and scans need JPEG. */
export function encodePicture(pdf: Pdf, pixels: Pixels, quality: number): Encoded {
  const { data, width, height, colors } = pixels;
  const base = { Width: width, Height: height, BitsPerComponent: 8 };
  const jpeg = toJpeg(pixels, quality);
  const lossy: Encoded = { bytes: jpeg, entries: { ...base, Filter: pdf.newName("DCTDecode") } };
  let same = 0;
  let looked = 0;
  for (let at = colors; at < data.length; at += colors * 7) {
    looked++;
    let equal = true;
    for (let color = 0; color < colors; color++) equal &&= data[at + color] === data[at + color - colors];
    if (equal) same++;
  }
  if (same / looked < 0.5) return lossy;
  const palette = new Map<number, number>();
  const indexes = new Uint8Array(width * height);
  for (let pixel = 0; pixel < indexes.length && palette.size <= 256; pixel++) {
    let key = 0;
    for (let color = 0; color < colors; color++) key = key * 256 + data[pixel * colors + color]!;
    if (!palette.has(key)) palette.set(key, palette.size);
    indexes[pixel] = palette.get(key)!;
  }
  let exact: Encoded;
  if (colors > 1 && palette.size <= 256) {
    const table = Uint8Array.from([...palette.keys()].flatMap((key) => Array.from({ length: colors }, (_, color) => Math.floor(key / 256 ** (colors - 1 - color)) % 256)));
    exact = { bytes: zlibSync(indexes, { level: 9 }), entries: { ...base, Filter: pdf.newName("FlateDecode") }, palette: table };
  } else {
    exact = { bytes: toPng(pixels), entries: { ...base, Filter: pdf.newName("FlateDecode"), DecodeParms: { Predictor: 15, Colors: colors, Columns: width } } };
  }
  return exact.bytes.length <= jpeg.length * 1.1 ? exact : lossy;
}

export function isGray({ data, colors }: Pixels): boolean {
  if (colors !== 3) return false;
  for (let at = 0; at < data.length; at += 3) if (Math.abs(data[at]! - data[at + 1]!) > 1 || Math.abs(data[at]! - data[at + 2]!) > 1) return false;
  return true;
}

export const firstColor = ({ data, width, height, colors }: Pixels): Pixels => ({ data: Uint8Array.from({ length: width * height }, (_, pixel) => data[pixel * colors]!), width, height, colors: 1 });

/** Replaces a page by a picture of it. Its place in the document, and the bookmarks that lead to it, stay. */
export function replaceByPicture(pdf: Pdf, page: mupdf.PDFPage, pixels: Pixels, quality: number): void {
  const [width, height] = sizeOf(page);
  const object = page.getObject();
  const { bytes, entries: dictionary, palette } = encodePicture(pdf, pixels, quality);
  const space = pdf.newName(pixels.colors === 1 ? "DeviceGray" : "DeviceRGB");
  const image = pdf.addRawStream(bytes, { Type: pdf.newName("XObject"), Subtype: pdf.newName("Image"), ColorSpace: palette ? [pdf.newName("Indexed"), space, palette.length / pixels.colors - 1, pdf.newByteString(palette)] : space, ...dictionary });
  for (const key of ["Annots", "Rotate", "Group", "CropBox", "TrimBox", "BleedBox", "ArtBox", "UserUnit", "AA", "StructParents"]) object.delete(key);
  object.put("Rotate", 0);
  object.put("MediaBox", [0, 0, width, height]);
  object.put("CropBox", [0, 0, width, height]);
  object.put("Resources", { XObject: { Page: image } });
  object.put("Contents", pdf.addStream(`${width} 0 0 ${height} 0 0 cm /Page Do`, {}));
}

/** After the pages have become pictures, nothing of these is left to describe. */
export function forgetStructure(pdf: Pdf): void {
  for (const key of ["AcroForm", "StructTreeRoot", "MarkInfo", "OCProperties"]) rootOf(pdf).delete(key);
}

/** The largest size, in points, at which each picture is shown, by object number. */
export function shownSizes(pdf: Pdf): Map<number, Size> {
  const shown = new Map<number, Size>();
  const parsed = new Map<number, ReturnType<typeof parseContent>>();
  const draw = (operations: ReturnType<typeof parseContent>, resources: Obj, start: Matrix, depth: number) => {
    let matrix = start;
    const saved: Matrix[] = [];
    const drawings = new Map(entries(resources.get("XObject")));
    for (const { name, operands } of operations) {
      if (name === "q") saved.push(matrix);
      else if (name === "Q") matrix = saved.pop() ?? matrix;
      else if (name === "cm") matrix = concat(operands.map(Number) as Matrix, matrix);
      else if (name === "Do") {
        const drawing = drawings.get(operands[0]!.slice(1));
        if (!drawing?.isStream()) continue;
        const number = drawing.asIndirect();
        if (drawing.get("Subtype").toString() === "/Image") {
          const [width, height] = shown.get(number) ?? [0, 0];
          shown.set(number, [Math.max(width, Math.hypot(matrix[0], matrix[1])), Math.max(height, Math.hypot(matrix[2], matrix[3]))]);
        } else if (depth < 12) {
          if (!parsed.has(number)) parsed.set(number, parseContent(drawing.readStream().asUint8Array().slice()));
          const own = drawing.get("Matrix");
          draw(parsed.get(number)!, drawing.get("Resources").isNull() ? resources : drawing.get("Resources"), own.isArray() ? concat(toNumbers(own) as Matrix, matrix) : matrix, depth + 1);
        }
      }
    }
  };
  for (let index = 0; index < pdf.countPages(); index++) {
    const page = pdf.findPage(index);
    const unit = page.get("UserUnit").isNumber() ? page.get("UserUnit").asNumber() : 1;
    draw(parseContent(pageContent(page)), page.getInheritable("Resources"), [unit, 0, 0, unit, 0, 0], 0);
  }
  return shown;
}
