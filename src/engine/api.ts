import * as Comlink from "comlink";
import { OPS } from "../ops";
import type { InputFile, Options, Result } from "../types";
import { checkLetters } from "./asian-font";
import { editApi } from "./edit-api";
import type { Drawn } from "../ops/draw";
import type { Computed } from "../ops/to-pdf/office/formulas";
import type { WorkBook } from "xlsx";
import type { Scene } from "./html";
import { explainDamage, finishPdf, mupdf, openPdf } from "./pdf";
import { viewsApi } from "./views";

export interface PdfSummary {
  pages: { width: number; height: number }[];
  locked: boolean; // it needs a password
  chapters: number; // its bookmarks of the first level
  isForm: boolean;
}

const FEW = 50; // letters: with fewer, a page is a scan with a stamped number

function isPicture(page: mupdf.PDFPage): boolean {
  const [left, top, right, bottom] = page.getBounds();
  let letters = 0, covered = 0;
  const count = (text: mupdf.Text) => text.walk({ showGlyph: () => { letters++; } }), cover = (_image: mupdf.Image, [a, b, c, d]: mupdf.Matrix) => { covered += Math.abs(a * d - b * c); };
  page.run(new mupdf.Device({ fillText: count, ignoreText: count, fillImage: cover, fillImageMask: (image, matrix) => cover(image, matrix) }), mupdf.Matrix.identity);
  return letters < FEW && covered > 0.7 * (right - left) * (bottom - top);
}

/** The text of a page. A page that is not given back keeps its whole file in memory. */
function textOf(document: mupdf.PDFDocument, index: number): string {
  const page = document.loadPage(index), read = page.toStructuredText("preserve-whitespace"), text = read.asText();
  read.destroy();
  page.destroy();
  return text;
}

const opened = new Map<string, mupdf.PDFDocument>();

function get(key: string): mupdf.PDFDocument {
  const document = opened.get(key);
  if (!document) throw new Error(`No PDF is open as ${key}`);
  return document;
}

const api = {
  ...viewsApi(get),
  ...editApi,
  /** The results of the formulas that wait for one in a workbook. */
  compute: async (book: WorkBook): Promise<Computed> => (await import("../ops/to-pdf/office/formulas")).compute(book),
  /** Open a PDF to show its pages. The key is chosen by the caller, who closes it. */
  open(key: string, bytes: Uint8Array): PdfSummary {
    const document = openPdf(bytes);
    opened.set(key, document);
    if (document.needsPassword()) return { pages: [], locked: true, chapters: 0, isForm: false };
    try {
      const pages = Array.from({ length: document.countPages() }, (_, index) => {
        const page = document.loadPage(index), [left, top, right, bottom] = page.getBounds();
        page.destroy();
        return { width: right - left, height: bottom - top };
      });
      return { pages, locked: false, chapters: (document.loadOutline() ?? []).filter(({ page }) => page !== undefined && page >= 0).length, isForm: (document.getTrailer().get("Root", "AcroForm", "Fields").length ?? 0) > 0 };
    } catch (error) {
      throw explainDamage(error);
    }
  },
  /** Whether the first page is a picture, without text. It goes through the whole page, which can be long. */
  isScan: (key: string): boolean => isPicture(get(key).loadPage(0)),
  close(key: string): void {
    opened.get(key)?.destroy();
    opened.delete(key);
  },
  /** The bytes of a PDF without its password, or null when the password is wrong. */
  unlock(bytes: Uint8Array, password: string): Uint8Array | null {
    const document = openPdf(bytes);
    if (document.needsPassword() && !document.authenticatePassword(password)) return null;
    return finishPdf(document, "decrypt=yes");
  },
  render(key: string, page: number, scale: number): ImageBitmap {
    const loaded = get(key).loadPage(page), pixmap = loaded.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, true);
    loaded.destroy();
    const image = new ImageData(new Uint8ClampedArray(pixmap.getPixels()), pixmap.getWidth(), pixmap.getHeight());
    // Pages are transparent: they are put on white paper.
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d")!;
    context.putImageData(image, 0, 0);
    context.globalCompositeOperation = "destination-over";
    context.fillStyle = "white";
    context.fillRect(0, 0, image.width, image.height);
    pixmap.destroy();
    const bitmap = canvas.transferToImageBitmap();
    return Comlink.transfer(bitmap, [bitmap]);
  },
  text(key: string, page: number): string {
    return textOf(get(key), page);
  },
  /** The text of a whole PDF. */
  allText(bytes: Uint8Array): string {
    const document = openPdf(bytes);
    const text = Array.from({ length: document.countPages() }, (_, index) => textOf(document, index)).join("\n");
    document.destroy();
    return text;
  },
  /** Turn a file into PDF. The ones that the browser lays out come as scenes instead. */
  toPdf: async (file: InputFile, options: Options): Promise<{ bytes: Uint8Array; notes: string[] }> => (await import("../ops/to-pdf/files")).fileToPdf(file, options).catch((error: unknown) => { throw explainDamage(error, /\.pdf$/i.test(file.name)); }),
  drawScenes: async (scenes: Scene[]): Promise<Drawn> => (await import("../ops/draw")).drawScenes(scenes),
  unpack: async (file: InputFile): Promise<InputFile[]> => (await import("./unpack")).unpack(file),
  async run(tool: string, files: InputFile[], options: Options, progress: (fraction: number, label?: string) => void): Promise<Result> {
    const load = OPS[tool];
    if (!load) throw new Error(`The tool ${tool} has no operation`);
    const result = await (await load())(files, options, { progress });
    return Comlink.transfer(result, result.files.map((file) => file.bytes.buffer as ArrayBuffer));
  },
};

export type EngineApi = typeof api;
/** Every answer is checked: MuPDF goes on without a font that did not come. Every error is put in plain words. */
const checked = Object.entries(api).map(([name, work]) => [name, (...given: unknown[]) => Promise.resolve().then(() => (work as (...given: unknown[]) => unknown)(...given)).catch((error: unknown) => { throw explainDamage(error); }).finally(checkLetters)]);
Comlink.expose(Object.fromEntries(checked));
