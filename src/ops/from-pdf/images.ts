import { zlibSync } from "fflate";
import { mupdf, openPdf, parsePages, rename, type Pdf } from "../../engine/pdf";
import { UserError, type Op, type Options, type OutputFile } from "../../types";

/** The pixels of a page, without padding between the rows: 1 number each in gray, 3 in color, and 4 with transparency. */
export interface Raster {
  data: Uint8Array;
  width: number;
  height: number;
  parts: 1 | 3 | 4;
}

const dpiOf = (options: Options): number => Number(options.dpi);

export function draw(document: Pdf, page: number, dpi: number, transparent = false): mupdf.Pixmap {
  const loaded = document.loadPage(page);
  const [left, top, right, bottom] = loaded.getBounds();
  if (((right - left) * (bottom - top) * dpi * dpi) / 72 / 72 > 250e6) throw new UserError(`Page ${page + 1} is too large for ${dpi} dpi. Choose a lower quality.`);
  const pixmap = loaded.toPixmap(mupdf.Matrix.scale(dpi / 72, dpi / 72), mupdf.ColorSpace.DeviceRGB, transparent);
  pixmap.setResolution(dpi, dpi);
  loaded.destroy();
  return pixmap;
}

function raster(pixmap: mupdf.Pixmap): Raster {
  const [width, height, parts, stride] = [pixmap.getWidth(), pixmap.getHeight(), pixmap.getNumberOfComponents() + pixmap.getAlpha() as 3 | 4, pixmap.getStride()];
  const pixels = pixmap.getPixels();
  const data = new Uint8Array(width * height * parts);
  for (let y = 0; y < height; y++) data.set(pixels.subarray(y * stride, y * stride + width * parts), y * width * parts);
  return { data, width, height, parts };
}

/** A gray page takes a third of the place. */
function lighten(page: Raster): Raster {
  const { data, width, height } = page;
  for (let at = 0; at < data.length; at += 3) if (data[at] !== data[at + 1] || data[at] !== data[at + 2]) return page;
  return { data: data.filter((_, at) => at % 3 === 0), width, height, parts: 1 };
}

/** A picture of each page. */
const eachPage = (extension: string, type: string, encode: (pixmap: mupdf.Pixmap, options: Options) => Uint8Array | Promise<Uint8Array>): Op =>
  async (files, options, { progress }) => {
    const made: OutputFile[] = [];
    for (const [index, file] of files.entries()) {
      const document = openPdf(file.bytes);
      const pages = parsePages(String(options.pages ?? ""), document.countPages());
      for (const [done, page] of pages.entries()) {
        const pixmap = draw(document, page, dpiOf(options), options.transparent === true);
        const suffix = document.countPages() > 1 ? `-${String(page + 1).padStart(String(document.countPages()).length, "0")}` : "";
        made.push({ name: rename(file.name, suffix, extension), bytes: await encode(pixmap, options), type });
        pixmap.destroy();
        progress((index + (done + 1) / pages.length) / files.length);
      }
      document.destroy();
    }
    return { files: made };
  };

export const jpg = eachPage("jpg", "image/jpeg", (pixmap, options) => pixmap.asJPEG(Number(options.quality), false).slice());
export const png = eachPage("png", "image/png", (pixmap) => pixmap.asPNG().slice());
export const bmp = eachPage("bmp", "image/bmp", (pixmap, options) => writeBmp(raster(pixmap), dpiOf(options)));
export const webp = eachPage("webp", "image/webp", (pixmap) => {
  const { data, width, height } = opaque(raster(pixmap));
  return encodeWebp({ data: new Uint8ClampedArray(data.buffer as ArrayBuffer), width, height, colorSpace: "srgb" } as ImageData, 88);
});

export async function encodeWebp(pixels: ImageData, quality: number): Promise<Uint8Array> {
  webpEncoder ??= loadWebp();
  return new Uint8Array(await (await webpEncoder)(pixels, { quality }));
}

/** Safari cannot write WebP by itself, so the site brings its own encoder. */
async function loadWebp(): Promise<typeof import("@jsquash/webp/encode").default> {
  const [{ default: encode, init }, { default: plainUrl }, { default: fastUrl }] = await Promise.all([import("@jsquash/webp/encode"), import("@jsquash/webp/codec/enc/webp_enc.wasm?url"), import("@jsquash/webp/codec/enc/webp_enc_simd.wasm?url")]);
  await init({ locateFile: (path: string) => (path.includes("simd") ? fastUrl : plainUrl) });
  return encode;
}
let webpEncoder: ReturnType<typeof loadWebp> | undefined;

const stillGif = eachPage("gif", "image/gif", async (pixmap) => writeGif([opaque(raster(pixmap))]));

/** The same pixels with an opacity, always full. */
function opaque({ data, width, height }: Raster): Raster {
  const full = new Uint8Array(width * height * 4).fill(255);
  for (let from = 0, to = 0; from < data.length; from += 3, to += 4) full.set(data.subarray(from, from + 3), to);
  return { data: full, width, height, parts: 4 };
}

interface GifTools {
  GIFEncoder(): { writeFrame(pixels: Uint8Array, width: number, height: number, options: { palette: number[][]; delay: number }): void; finish(): void; bytes(): Uint8Array };
  quantize(pixels: Uint8Array, colors: number): number[][];
  applyPalette(pixels: Uint8Array, palette: number[][]): Uint8Array;
}

async function writeGif(frames: Raster[]): Promise<Uint8Array> {
  // @ts-expect-error The package has no types.
  const { GIFEncoder, applyPalette, quantize } = (await import("gifenc")) as GifTools;
  const gif = GIFEncoder();
  for (const { data, width, height } of frames) {
    const palette = quantize(data, 256);
    gif.writeFrame(applyPalette(data, palette), width, height, { palette, delay: 1500 });
  }
  gif.finish();
  return gif.bytes();
}

/** Pages of any size, in the middle of white pages that are all as large as the largest. */
function samePaper(pages: Raster[]): Raster[] {
  const width = Math.max(...pages.map((page) => page.width)), height = Math.max(...pages.map((page) => page.height));
  return pages.map((page) => {
    if (page.width === width && page.height === height) return page;
    const data = new Uint8Array(width * height * 4).fill(255);
    const [left, top] = [(width - page.width) >> 1, (height - page.height) >> 1];
    for (let y = 0; y < page.height; y++) data.set(page.data.subarray(4 * y * page.width, 4 * (y + 1) * page.width), 4 * ((y + top) * width + left));
    return { data, width, height, parts: 4 };
  });
}

/** All the pages of each PDF in one file. */
const allPages = (extension: string, type: string, encode: (pages: Raster[], options: Options) => Uint8Array | Promise<Uint8Array>): Op =>
  async (files, options, { progress }) => {
    const made: OutputFile[] = [];
    for (const [index, file] of files.entries()) {
      const document = openPdf(file.bytes);
      const pages = parsePages(String(options.pages ?? ""), document.countPages());
      const rasters = pages.map((page, done) => {
        const pixmap = draw(document, page, dpiOf(options));
        const drawn = raster(pixmap);
        pixmap.destroy();
        progress((index + (0.8 * (done + 1)) / pages.length) / files.length);
        return extension === "gif" ? opaque(drawn) : pack(lighten(drawn));
      });
      document.destroy();
      made.push({ name: rename(file.name, "", extension), bytes: await encode(rasters, options), type });
    }
    return { files: made };
  };

export const gif: Op = (files, options, context) => (options.animated ? allPages("gif", "image/gif", (pages) => writeGif(samePaper(pages))) : stillGif)(files, options, context);

/** Compressed at once, since hundreds of large pages do not fit in memory. */
function pack(page: Raster): Raster {
  const { data, width, height, parts } = page;
  const row = width * parts;
  // Each number becomes its difference from the one before it, which compresses better.
  for (let y = 0; y < height; y++) for (let x = row - 1; x >= parts; x--) data[y * row + x]! -= data[y * row + x - parts]!;
  return { ...page, data: zlibSync(data, { level: 6 }) };
}

export const tiff = allPages("tiff", "image/tiff", (pages, options) => writeTiff(pages, dpiOf(options)));

/** A TIFF with a page after the other, each compressed with Deflate. */
function writeTiff(pages: Raster[], dpi: number): Uint8Array {
  const TAGS = 14;
  const directory = 2 + TAGS * 12 + 4, extra = 6 + 16;
  const even = (size: number): number => size + (size % 2);
  const total = 8 + pages.reduce((sum, page) => sum + even(page.data.length) + directory + extra, 0);
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x49492a00);
  let at = 8, link = 4;
  for (const [index, page] of pages.entries()) {
    const strip = at;
    bytes.set(page.data, at);
    at += even(page.data.length);
    const depths = at, resolution = at + 6;
    for (let part = 0; part < 3; part++) view.setUint16(depths + 2 * part, 8, true);
    for (let axis = 0; axis < 2; axis++) { view.setUint32(resolution + 8 * axis, dpi, true); view.setUint32(resolution + 8 * axis + 4, 1, true); }
    at += extra;
    view.setUint32(link, at, true);
    view.setUint16(at, TAGS, true);
    const [short, long, rational] = [3, 4, 5];
    const tags: [tag: number, kind: number, count: number, value: number][] = [
      [256, long, 1, page.width], [257, long, 1, page.height], page.parts === 3 ? [258, short, 3, depths] : [258, short, 1, 8], [259, short, 1, 8], [262, short, 1, page.parts === 3 ? 2 : 1],
      [273, long, 1, strip], [277, short, 1, page.parts], [278, long, 1, page.height], [279, long, 1, page.data.length], [282, rational, 1, resolution], [283, rational, 1, resolution + 8],
      [296, short, 1, 2], [297, short, 2, index | (pages.length << 16)], [317, short, 1, 2],
    ];
    for (const [place, [tag, kind, count, value]] of tags.entries()) {
      const entry = at + 2 + place * 12;
      view.setUint16(entry, tag, true);
      view.setUint16(entry + 2, kind, true);
      view.setUint32(entry + 4, count, true);
      view.setUint32(entry + 8, value, true);
    }
    link = at + 2 + TAGS * 12;
    at += directory;
  }
  return bytes;
}

function writeBmp({ data, width, height }: Raster, dpi: number): Uint8Array {
  const row = Math.ceil((width * 3) / 4) * 4;
  const bytes = new Uint8Array(54 + row * height);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 0x424d);
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(34, row * height, true);
  for (const place of [38, 42]) view.setInt32(place, Math.round(dpi / 0.0254), true);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const from = 3 * (y * width + x), to = 54 + (height - 1 - y) * row + 3 * x;
    bytes[to] = data[from + 2]!;
    bytes[to + 1] = data[from + 1]!;
    bytes[to + 2] = data[from]!;
  }
  return bytes;
}

const TALLEST = 30000; // most programs do not open a picture taller than 32767 pixels

/** All the pages one under the other, in as few pictures as possible. */
export const longImage: Op = async (files, options, { progress }) => {
  const made: OutputFile[] = [];
  const notes: string[] = [];
  const scale = dpiOf(options) / 72;
  for (const [index, file] of files.entries()) {
    const document = openPdf(file.bytes);
    const pages = parsePages(String(options.pages ?? ""), document.countPages()).map((page) => {
      const [left, top, right, bottom] = document.loadPage(page).getBounds();
      return { page, left, top, width: Math.round((right - left) * scale), height: Math.round((bottom - top) * scale) };
    });
    const parts: (typeof pages)[] = [[]];
    for (const page of pages) {
      const part = parts.at(-1)!;
      if (part.length && part.reduce((sum, other) => sum + other.height, page.height) > TALLEST) parts.push([page]);
      else part.push(page);
    }
    if (parts.length > 1) notes.push(`${file.name} is in ${parts.length} pictures, since most programs do not open a taller one.`);
    for (const [done, part] of parts.entries()) {
      const width = Math.max(...part.map((page) => page.width)), height = part.reduce((sum, page) => sum + page.height, 0);
      const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, width, height], false);
      pixmap.clear(255);
      pixmap.setResolution(dpiOf(options), dpiOf(options));
      const device = new mupdf.DrawDevice(mupdf.Matrix.identity, pixmap);
      let y = 0;
      for (const page of part) {
        document.loadPage(page.page).run(device, [scale, 0, 0, scale, ((width - page.width) >> 1) - page.left * scale, y - page.top * scale]);
        y += page.height;
      }
      device.close();
      made.push({ name: rename(file.name, parts.length > 1 ? `-${done + 1}` : "", "png"), bytes: pixmap.asPNG().slice(), type: "image/png" });
      pixmap.destroy();
      progress((index + (done + 1) / parts.length) / files.length);
    }
    document.destroy();
  }
  return { files: made, notes };
};

/** A page as a drawing. Letters are drawn too, so that it looks the same without the fonts. */
export function pageSvg(document: Pdf, page: number): string {
  const buffer = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buffer, "svg", "text=path");
  const loaded = document.loadPage(page);
  const device = writer.beginPage(loaded.getBounds());
  loaded.run(device, mupdf.Matrix.identity);
  device.close();
  writer.endPage();
  writer.close();
  loaded.destroy();
  const drawing = buffer.asString();
  buffer.destroy();
  return drawing;
}

export const svg: Op = async (files, options, { progress }) => {
  const made: OutputFile[] = [];
  for (const [index, file] of files.entries()) {
    const document = openPdf(file.bytes);
    const count = document.countPages();
    const pages = parsePages(String(options.pages ?? ""), count);
    for (const [done, page] of pages.entries()) {
      const suffix = count > 1 ? `-${String(page + 1).padStart(String(count).length, "0")}` : "";
      made.push({ name: rename(file.name, suffix, "svg"), bytes: new TextEncoder().encode(pageSvg(document, page)), type: "image/svg+xml" });
      progress((index + (done + 1) / pages.length) / files.length);
    }
    document.destroy();
  }
  return { files: made, notes: ["The letters are drawn as shapes, so that they look the same everywhere: their text cannot be searched or copied."] };
};
