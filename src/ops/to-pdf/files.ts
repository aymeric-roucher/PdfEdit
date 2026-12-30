import { fontsFor, loadFont } from "../../engine/fonts";
import { kindOf } from "../../engine/kind";
import { addTextLayer, invisibleFont } from "../../engine/text-layer";
import { finishPdf, mupdf, openPdf } from "../../engine/pdf";
import { UserError, type InputFile, type Options } from "../../types";
import { appendPages } from "../../engine/append";
import { placePages, printDocument, type Place } from "../documents";
import { imageToPdf, pictureNotes } from "../images";
import { PAPERS } from "../objects";
import { ghostscript } from "../wasm";
import { unzip } from "./unzip";

type Convert = (file: InputFile, options: Options, notes: string[]) => Uint8Array | Promise<Uint8Array>;
const PICTURE = /\.(jpe?g|jfif|png|gif|webp|avif|bmp|tiff?|heic|heif)$/i;

/** Turns into PDF the files that do not need the page to be laid out. */
export async function fileToPdf(file: InputFile, options: Options): Promise<{ bytes: Uint8Array; notes: string[] }> {
  const notes: string[] = [];
  return { bytes: await KINDS[kindOf(file)]!(file, options, notes), notes };
}

const image: Convert = async (file, options, notes) => {
  notes.push(...pictureNotes(file));
  const pdf = await imageToPdf(file);
  const margin = Number(options.margin ?? 0);
  const paper = PAPERS[String(options.paper)];
  if (!paper && !margin) return pdf;
  return placed(pdf, onSheet(paper, margin, String(options.orientation ?? "auto")));
};

function placed(bytes: Uint8Array, place: Place): Uint8Array {
  const pdf = openPdf(bytes);
  placePages(pdf, place);
  return finishPdf(pdf);
}

/** In the middle of a sheet, or with a margin around when there is no sheet. */
const onSheet = (paper: [number, number] | undefined, margin: number, orientation: string): Place => (width, height) => {
  if (!paper) return { sheet: [width + 2 * margin, height + 2 * margin], scale: 1, x: margin, y: margin };
  const wide = orientation === "auto" ? width > height : orientation === "landscape";
  const sheet: [number, number] = wide ? [paper[1], paper[0]] : [paper[0], paper[1]];
  const scale = Math.min(Math.max(1, sheet[0] - 2 * margin) / width, Math.max(1, sheet[1] - 2 * margin) / height);
  return { sheet, scale, x: (sheet[0] - width * scale) / 2, y: (sheet[1] - height * scale) / 2 };
};

const pdf: Convert = (file, _options, notes) => {
  const document = openPdf(file.bytes, true);
  if (document.needsPassword()) throw new UserError(`${file.name} is protected with a password. Unlock it first with Unlock PDF.`);
  if (!document.wasRepaired()) return file.bytes;
  notes.push(`${file.name} was damaged. It has been repaired: check that nothing is missing.`);
  return finishPdf(document);
};

const book: Convert = async (file, options) => {
  const pages = Object.values(unzip(file, { filter: ({ name }) => /\.x?html?$/i.test(name) }));
  const fonts = new Map<string, mupdf.Font>();
  for (const { family, file: name } of fontsFor(pages.map((page) => new TextDecoder().decode(page)).join(""))) {
    if (!/(JP|KR|TC|SC)-/.test(name)) fonts.set(family, new mupdf.Font(family.replace(/ /g, ""), await loadFont(name))); // MuPDF has its own for those
  }
  const signs = new mupdf.Font("DejaVuSans", await loadFont("DejaVuSans.ttf")); // the circle of a list in a list is not in the usual fonts
  mupdf.installLoadFontFunction((_name: string, script: string) => fonts.get(`Noto Sans ${script}`) ?? (script === "Latin" ? signs : null));
  mupdf.setUserCSS("@page { margin: 3em 2em }"); // many books leave the margins to the reading program, and their text would touch the edge of the sheet
  const source = mupdf.Document.openDocument(file.bytes, "application/epub+zip");
  const [width, height] = PAPERS[String(options.paper ?? "a5")]!;
  source.layout(width, height, Number(options.size ?? 11));
  const document = openPdf(printDocument(source));
  document.subsetFonts();
  return finishPdf(document);
};

const comic: Convert = async (file) => {
  const { unpack } = await import("../../engine/unpack");
  const pictures = (await unpack(file)).filter(({ name }) => PICTURE.test(name) && !/(^|\/)(\.|__MACOSX)/.test(name));
  if (!pictures.length) throw new UserError(`${file.name} has no picture inside.`);
  const document = new mupdf.PDFDocument();
  for (const picture of pictures) appendPages(document, openPdf(await imageToPdf(picture)));
  return finishPdf(document);
};

/** Ghostscript keeps the text and the shapes. Files made by Illustrator are most often PDFs already. */
const postScript: Convert = async (file) => {
  const start = new TextDecoder("latin1").decode(file.bytes.subarray(0, 1024));
  if (start.includes("%PDF-")) return finishPdf(openPdf(file.bytes));
  // Some EPS files start with 30 bytes that say where the drawing is, since they also hold a preview.
  const view = new DataView(file.bytes.buffer, file.bytes.byteOffset);
  const preview = view.getUint32(0) === 0xc5d0d3c6;
  const bytes = preview ? file.bytes.slice(view.getUint32(4, true), view.getUint32(4, true) + view.getUint32(8, true)) : file.bytes;
  if (!preview && !start.includes("%!")) throw new UserError(`${file.name} is not a PostScript file.`);
  return ghostscript(bytes, ["-sDEVICE=pdfwrite", "-dEPSCrop", "-dAutoRotatePages=/None", "/input"]).catch(() => { throw new UserError(`${file.name} could not be read: its PostScript has an error.`); });
};

const drawing: Convert = async (file, _options, notes) => {
  const { cadToSvg } = await import("./cad");
  const { svgToPdf } = await import("../../engine/svg");
  const drawn = await cadToSvg(file);
  notes.push(...drawn.notes);
  return placed(await svgToPdf(drawn.svg), onSheet(PAPERS.a3!, 28, "auto"));
};

const scanned: Convert = async (file) => {
  // @ts-expect-error The package has no types.
  const { default: DjVuDocument } = await import("djvujs-dist/library/src/DjVuDocument.js") as { default: new (bytes: ArrayBuffer) => DjVu };
  const source = new DjVuDocument(file.bytes.slice().buffer as ArrayBuffer);
  if (!source.isBundled()) throw new UserError(`${file.name} is only the list of a DjVu document whose pages are in other files.`);
  const document = new mupdf.PDFDocument();
  const font = invisibleFont(document);
  for (let number = 1; number <= source.getPagesQuantity(); number++) {
    const page = await source.getPage(number);
    const { data, width, height } = page.getImageData();
    const scale = 72 / page.getDpi();
    const picture = document.addImage(new mupdf.Image(encode(data, width, height)));
    document.insertPage(-1, document.addPage([0, 0, width * scale, height * scale], 0, { XObject: { Page: picture } }, `q ${width * scale} 0 0 ${height * scale} 0 0 cm /Page Do Q`));
    const words = page.getNormalizedTextZones() ?? [];
    addTextLayer(document, document.loadPage(number - 1), words.filter(({ text }) => text.trim()).map(({ text, x, y, width: wide, height: high }) => ({ text: text.trim(), x: x * scale, y: (y + 0.8 * high) * scale, angle: 0, width: wide * scale, size: high * scale })), font);
  }
  return finishPdf(document);
};
interface DjVu {
  isBundled(): boolean;
  getPagesQuantity(): number;
  getPage(number: number): Promise<{ getDpi(): number; getImageData(): ImageData; getNormalizedTextZones(): { x: number; y: number; width: number; height: number; text: string }[] | null }>;
}

/** Black and white pages stay sharp and light as PNG, the others become JPEG. */
function encode(data: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, width, height], false);
  const [pixels, stride] = [pixmap.getPixels(), pixmap.getStride()];
  let plain = true;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [from, to] = [4 * (y * width + x), y * stride + 3 * x];
    for (let color = 0; color < 3; color++) {
      const value = data[from + color]!;
      pixels[to + color] = value;
      plain &&= value === 0 || value === 255;
    }
  }
  return (plain ? pixmap.asPNG() : pixmap.asJPEG(85, false)).slice();
}

const KINDS: Record<string, Convert> = {
  ...Object.fromEntries([".jpg", ".jpeg", ".jfif", ".png", ".webp", ".heic", ".heif", ".avif", ".tif", ".tiff", ".gif", ".bmp", ".svg", ".psd", ".ico", ".jp2", ".jpx", ".j2k"].map((kind) => [kind, image])),
  ".pdf": pdf,
  ".epub": book,
  ".cbz": comic, ".cbr": comic, ".cb7": comic, ".cbt": comic,
  ".ps": postScript, ".eps": postScript, ".ai": postScript,
  ".dxf": drawing, ".dwg": drawing,
  ".djvu": scanned, ".djv": scanned,
  ".xps": async (file) => (await import("./xps")).xps(file), ".oxps": async (file) => (await import("./xps")).xps(file),
  ".dcm": async (file) => (await import("./dicom")).dicom(file), ".dicom": async (file) => (await import("./dicom")).dicom(file),
};
