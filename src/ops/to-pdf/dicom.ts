import type { DataSet } from "dicom-parser";
import { finishPdf, mupdf } from "../../engine/pdf";
import { UserError, type InputFile } from "../../types";

const JPEG = ["1.2.840.10008.1.2.4.50", "1.2.840.10008.1.2.4.51"];
const JPEG_2000 = ["1.2.840.10008.1.2.4.90", "1.2.840.10008.1.2.4.91"];
const PLAIN = ["1.2.840.10008.1.2", "1.2.840.10008.1.2.1", "1.2.840.10008.1.2.1.99", "1.2.840.10008.1.2.2"];

/** The pictures of a medical file, one on each page, with the contrast that the file asks for. */
export async function dicom(file: InputFile): Promise<Uint8Array> {
  const parser = (await import("dicom-parser")).default;
  if (new TextDecoder("latin1").decode(file.bytes.subarray(128, 132)) !== "DICM") throw new UserError(`${file.name} is not a DICOM file.`);
  const data = parser.parseDicom(file.bytes);
  const element = data.elements.x7fe00010;
  if (!element) throw new UserError(`${file.name} has no picture inside.`);
  const syntax = data.string("x00020010") ?? PLAIN[0]!;
  const count = data.intString("x00280008") ?? 1;
  const document = new mupdf.PDFDocument();
  for (let frame = 0; frame < count; frame++) {
    let picture: mupdf.Image;
    if (PLAIN.includes(syntax)) picture = new mupdf.Image(gray(data, element.dataOffset, frame, syntax === PLAIN[3]).asPNG());
    else if (JPEG.includes(syntax) || JPEG_2000.includes(syntax)) {
      const encoded = element.basicOffsetTable?.length ? parser.readEncapsulatedImageFrame(data, element, frame) : parser.readEncapsulatedPixelDataFromFragments(data, element, count === 1 ? 0 : frame, count === 1 ? element.fragments!.length : 1);
      picture = new mupdf.Image(encoded.slice());
    } else throw new UserError(`${file.name} is compressed in a way that cannot be read here.`);
    const [width, height] = [picture.getWidth(), picture.getHeight()];
    const scale = Math.min(1, 800 / Math.max(width, height));
    document.insertPage(-1, document.addPage([0, 0, width * scale, height * scale], 0, { XObject: { Picture: document.addImage(picture) } }, `q ${width * scale} 0 0 ${height * scale} 0 0 cm /Picture Do Q`));
  }
  return finishPdf(document);
}

function gray(data: DataSet, start: number, frame: number, bigEndian: boolean): mupdf.Pixmap {
  const [rows, columns, samples, bits] = [data.uint16("x00280010")!, data.uint16("x00280011")!, data.uint16("x00280002") ?? 1, data.uint16("x00280100")!];
  const kind = data.string("x00280004") ?? "MONOCHROME2";
  if (![8, 16].includes(bits) || (samples === 3 && (kind !== "RGB" || bits !== 8)) || kind.startsWith("PALETTE")) throw new UserError("This DICOM picture has colors written in a way that cannot be read here.");
  const pixmap = new mupdf.Pixmap(samples === 3 ? mupdf.ColorSpace.DeviceRGB : mupdf.ColorSpace.DeviceGray, [0, 0, columns, rows], false);
  const [pixels, stride] = [pixmap.getPixels(), pixmap.getStride()];
  const size = rows * columns;
  const bytes = data.byteArray;
  const from = start + (frame * size * samples * bits) / 8;
  if (samples === 3) {
    const planes = data.uint16("x00280006") === 1;
    for (let pixel = 0; pixel < size; pixel++) for (let color = 0; color < 3; color++) pixels[Math.floor(pixel / columns) * stride + (pixel % columns) * 3 + color] = bytes[from + (planes ? color * size + pixel : pixel * 3 + color)]!;
    return pixmap;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + from);
  const signed = data.uint16("x00280103") === 1;
  const [slope, intercept] = [data.floatString("x00281053") ?? 1, data.floatString("x00281052") ?? 0];
  const values = Float32Array.from({ length: size }, (_, pixel) => (bits === 8 ? view.getUint8(pixel) : signed ? view.getInt16(pixel * 2, !bigEndian) : view.getUint16(pixel * 2, !bigEndian)) * slope + intercept);
  let [center, width] = [data.floatString("x00281050"), data.floatString("x00281051")];
  if (center === undefined || !width) {
    const [low, high] = values.reduce(([least, most], value) => [Math.min(least, value), Math.max(most, value)], [Infinity, -Infinity]);
    [center, width] = [(low + high) / 2, Math.max(1, high - low)];
  }
  for (let pixel = 0; pixel < size; pixel++) {
    const light = Math.max(0, Math.min(255, ((values[pixel]! - center) / width + 0.5) * 255));
    pixels[Math.floor(pixel / columns) * stride + (pixel % columns)] = kind === "MONOCHROME1" ? 255 - light : light;
  }
  return pixmap;
}
