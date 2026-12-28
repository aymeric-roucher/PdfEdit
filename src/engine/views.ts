import * as Comlink from "comlink";
import type { InputFile } from "../types";
import { diff } from "./diff";
import { mupdf, type Pdf } from "./pdf";
import { findPaper, straighten, type Corners, type Look } from "./scan-image";
import type { Part } from "./spoken";

export type Box = [left: number, top: number, right: number, bottom: number];

export interface Line {
  text: string;
  box: Box;
  size: number;
  angle: number; // in degrees, 0 for ordinary text
  bold: boolean; // all of it
}

export interface PageLink {
  box: Box;
  uri: string; // empty when it goes to a page
  page: number; // -1 when it leaves the document
}

/** A bookmark. `uri` keeps its exact target while it is not changed. */
export interface Bookmark {
  title: string;
  page: number; // -1 when it leads nowhere in this document
  uri: string;
  children: Bookmark[];
}

export interface Words {
  text: string;
  boxes: { page: number; box: Box }[];
}
export interface Difference {
  before: Words;
  after: Words;
}
export interface Comparison {
  differences: Difference[];
  pairs: number[]; // for each page of the first PDF, the page of the second that has most of its words, or -1
}

const PDF_DATES = { created: "CreationDate", modified: "ModDate" } as const;
export const PROPERTIES = { title: "Title", author: "Author", subject: "Subject", keywords: "Keywords", creator: "Creator", producer: "Producer" } as const;
export type Properties = Record<keyof typeof PROPERTIES | keyof typeof PDF_DATES | "language" | "xmp", string>;

const round = (rect: ArrayLike<number>): Box => [rect[0]!, rect[1]!, rect[2]!, rect[3]!];

export function pageLines(document: Pdf, page: number): Line[] {
  const lines: Line[] = [];
  let line: Line;
  document.loadPage(page).toStructuredText("preserve-whitespace,preserve-ligatures").walk({
    beginLine: (box, _mode, [x, y]) => { line = { text: "", box: round(box), size: 0, bold: true, angle: Math.round((Math.atan2(y, x) * 180) / Math.PI) }; },
    onChar: (char, _origin, font, size) => {
      line.text += char;
      line.size = Math.max(line.size, size);
      if (char.trim() && !font.isBold() && !/bold|black|heavy|medi/i.test(font.getName())) line.bold = false;
    },
    endLine: () => { if (line.text.trim()) lines.push(line); },
  });
  return lines;
}

interface Word { text: string; page: number; box: Box }

function pageWords(document: Pdf, page: number): Word[] {
  const words: Word[] = [];
  let word: Word | null = null;
  const end = () => { if (word) words.push(word); word = null; };
  document.loadPage(page).toStructuredText("dehyphenate").walk({
    onChar(char, _origin, _font, _size, quad) {
      if (!char.trim()) return end();
      const [left, right] = [Math.min(quad[0], quad[4]), Math.max(quad[2], quad[6])];
      const [top, bottom] = [Math.min(quad[1], quad[3]), Math.max(quad[5], quad[7])];
      word ??= { text: "", page, box: [left, top, right, bottom] };
      word.text += char;
      word.box = [Math.min(word.box[0], left), Math.min(word.box[1], top), Math.max(word.box[2], right), Math.max(word.box[3], bottom)];
    },
    endLine: end,
  });
  return words;
}

const allWords = (document: Pdf): Word[] => Array.from({ length: document.countPages() }, (_, page) => pageWords(document, page)).flat();

/** The words as one text, and one box for each line they are on. */
function gather(words: Word[]): Words {
  const boxes: Words["boxes"] = [];
  for (const { page, box } of words) {
    const last = boxes.at(-1);
    if (last?.page === page && Math.abs(last.box[1] - box[1]) < 3 && box[0] >= last.box[2] - 1) last.box = [last.box[0], Math.min(last.box[1], box[1]), box[2], Math.max(last.box[3], box[3])];
    else boxes.push({ page, box: [...box] });
  }
  return { text: words.map(({ text }) => text).join(" "), boxes };
}

export function compareWords(first: Pdf, second: Pdf): Comparison {
  const [a, b] = [allWords(first), allWords(second)];
  const { changes, same } = diff(a.map(({ text }) => text), b.map(({ text }) => text));
  const votes = Array.from({ length: first.countPages() }, () => new Map<number, number>());
  for (const [i, j] of same) {
    const vote = votes[a[i]!.page]!;
    vote.set(b[j]!.page, (vote.get(b[j]!.page) ?? 0) + 1);
  }
  const written = new Set(a.map(({ page }) => page));
  const pairs = votes.map((vote, page) => {
    const best = [...vote].sort((x, y) => y[1] - x[1])[0];
    // A page without words, like a scan, goes with the page of the same number.
    return best ? best[0] : !written.has(page) && page < second.countPages() ? page : -1;
  });
  return { differences: changes.map(({ before, after }) => ({ before: gather(a.slice(...before)), after: gather(b.slice(...after)) })), pairs };
}

function bookmarks(document: Pdf): Bookmark[] {
  type Items = NonNullable<ReturnType<Pdf["loadOutline"]>>;
  const convert = (items: Items): Bookmark[] => items.map(({ title, uri, page, down }) => ({ title: title ?? "", uri: uri ?? "", page: page ?? -1, children: convert(down ?? []) }));
  return convert(document.loadOutline() ?? []);
}

/** Lines larger than the ordinary text, or bold and short, as bookmarks nested by their size. */
export function headings(document: Pdf): Bookmark[] {
  const lines = Array.from({ length: document.countPages() }, (_, page) => pageLines(document, page).map((line) => ({ ...line, page, size: Math.round(line.size * 2) / 2 }))).flat().filter(({ angle }) => !angle);
  const letters = new Map<number, number>();
  for (const { size, text } of lines) letters.set(size, (letters.get(size) ?? 0) + text.length);
  const body = [...letters].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;

  const large: typeof lines = [];
  for (const [index, line] of lines.entries()) {
    const stands = line.size >= body * 1.12 || (line.bold && line.size >= body && line.text.length < 90 && !/[.,;:]\s*$/.test(line.text));
    if (!stands || !/\p{L}/u.test(line.text)) continue;
    const last = large.at(-1);
    const follows = last && lines[index - 1]?.page === line.page && last.page === line.page && last.size === line.size && line.box[1] - last.box[3] < line.size && line.box[1] > last.box[1];
    if (follows) { last.text += ` ${line.text.trim()}`; last.box[3] = line.box[3]; }
    else large.push({ ...line, box: [...line.box], text: line.text.trim() });
  }
  const titles = large.filter(({ text }) => text.length > 1 && text.length <= 150);
  const sizes = [...new Set(titles.map(({ size }) => size))].sort((a, b) => b - a).slice(0, 4);

  const root: Bookmark[] = [];
  const open: { level: number; children: Bookmark[] }[] = [{ level: -1, children: root }];
  for (const { text, page, size, box } of titles) {
    const level = sizes.indexOf(size);
    if (level < 0) continue;
    while (open.at(-1)!.level >= level) open.pop();
    const bookmark: Bookmark = { title: text.replace(/\s+/g, " "), page, uri: document.formatLinkURI({ type: "XYZ", chapter: 0, page, x: 0, y: Math.max(0, box[1] - 8), width: 0, height: 0, zoom: 0 }), children: [] };
    open.at(-1)!.children.push(bookmark);
    open.push({ level, children: bookmark.children });
  }
  return root;
}

/** The part of a page that is not white or has form fields, in points, or null when there is nothing. */
export function inkBox(document: Pdf, page: number): Box | null {
  const scale = 1.5;
  const loaded = document.loadPage(page);
  const [left, top] = loaded.getBounds();
  const pixmap = loaded.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceGray, false);
  const [width, height, stride, pixels] = [pixmap.getWidth(), pixmap.getHeight(), pixmap.getStride(), pixmap.getPixels()];
  let [x0, y0, x1, y1] = [width, height, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[y * stride + x]! > 243) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
    }
  }
  const shift = [pixmap.getX() / scale - left, pixmap.getY() / scale - top] as const;
  pixmap.destroy();
  const boxes = loaded.getWidgets().map((widget) => widget.getBounds()).map(([a, b, c, d]): Box => [a - left, b - top, c - left, d - top]);
  if (x1) boxes.push([x0 / scale + shift[0], y0 / scale + shift[1], x1 / scale + shift[0], y1 / scale + shift[1]]);
  return boxes.length ? [0, 1, 2, 3].map((side) => (side < 2 ? Math.min : Math.max)(...boxes.map((box) => box[side]!))) as Box : null;
}

function readProperties(document: Pdf): Properties {
  const info = document.getTrailer().get("Info");
  const read = (name: string) => { const value = info.get(name); return value.isString() ? value.asString() : ""; };
  const xmp = document.getTrailer().get("Root", "Metadata");
  const all = Object.fromEntries(Object.entries({ ...PROPERTIES, ...PDF_DATES }).map(([key, name]) => [key, read(name)]));
  return { ...all, language: document.getTrailer().get("Root", "Lang").isString() ? document.getTrailer().get("Root", "Lang").asString() : "", xmp: xmp.isStream() ? new TextDecoder().decode(xmp.readStream().asUint8Array()) : "" } as Properties;
}

function picture(document: Pdf, page: number, scale: number) {
  if (page < 0) return { width: 1, height: 1, stride: 3, pixels: new Uint8ClampedArray([255, 255, 255]) };
  const pixmap = document.loadPage(page).toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false);
  const copy = { width: pixmap.getWidth(), height: pixmap.getHeight(), stride: pixmap.getStride(), pixels: pixmap.getPixels().slice() };
  pixmap.destroy();
  return copy;
}

/** What the screens ask about an open PDF, besides the picture of its pages. */
export const viewsApi = (get: (key: string) => Pdf) => ({
  lines: (key: string, page: number): Line[] => pageLines(get(key), page),
  links(key: string, page: number): PageLink[] {
    const document = get(key);
    return document.loadPage(page).getLinks().map((link) => {
      const outside = link.isExternal();
      return { box: round(link.getBounds()), uri: outside ? link.getURI() : "", page: outside ? -1 : document.resolveLink(link) };
    });
  },
  /** The places of a text on one page, one list of boxes for each. */
  find: (key: string, page: number, text: string): Box[][] =>
    get(key).loadPage(page).search(text, "ignore-case,ignore-diacritics").map((quads) => quads.map((quad) => [Math.min(quad[0], quad[4]), Math.min(quad[1], quad[3]), Math.max(quad[2], quad[6]), Math.max(quad[5], quad[7])])),
  paragraphs: async (key: string): Promise<Part[][]> => (await import("./spoken")).paragraphs(get(key)),
  bookmarks: (key: string): Bookmark[] => bookmarks(get(key)),
  headings: (key: string): Bookmark[] => headings(get(key)),
  inkBox: (key: string, page: number): Box | null => inkBox(get(key), page),
  properties: (key: string): Properties => readProperties(get(key)),
  compare: (first: string, second: string): Comparison => compareWords(get(first), get(second)),
  /** Two pages on top of each other, -1 being an empty one: what only the first has in red, what only the second has in green, the rest in light gray. */
  overlay(first: string, firstPage: number, second: string, secondPage: number, scale: number): { image: ImageBitmap; changed: number } {
    const [a, b] = [picture(get(first), firstPage, scale), picture(get(second), secondPage, scale)];
    const [width, height] = [Math.max(a.width, b.width), Math.max(a.height, b.height)];
    const image = new ImageData(width, height);
    let changed = 0;
    const at = (from: typeof a, x: number, y: number, channel: number) => (x < from.width && y < from.height ? from.pixels[y * from.stride + x * 3 + channel]! : 255);
    const light = (from: typeof a, x: number, y: number) => 0.3 * at(from, x, y, 0) + 0.59 * at(from, x, y, 1) + 0.11 * at(from, x, y, 2);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const difference = Math.max(Math.abs(at(a, x, y, 0) - at(b, x, y, 0)), Math.abs(at(a, x, y, 1) - at(b, x, y, 1)), Math.abs(at(a, x, y, 2) - at(b, x, y, 2)));
        const [before, after] = [light(a, x, y), light(b, x, y)];
        let color: [number, number, number];
        if (difference > 40) {
          changed++;
          color = before < after ? [214, 50, 32] : [18, 135, 84];
        } else {
          const pale = 175 + (after * 80) / 255;
          color = [pale, pale, pale];
        }
        const place = (y * width + x) * 4;
        [image.data[place], image.data[place + 1], image.data[place + 2], image.data[place + 3]] = [...color, 255];
      }
    }
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d")!.putImageData(image, 0, 0);
    const bitmap = canvas.transferToImageBitmap();
    return Comlink.transfer({ image: bitmap, changed: changed / (width * height) }, [bitmap]);
  },
  findPaper: (photo: ImageData): Corners => findPaper(photo),
  straighten(photo: ImageData, corners: Corners, width: number, height: number, look: Look): ImageData {
    const flat = straighten(photo, corners, width, height, look);
    return Comlink.transfer(flat, [flat.data.buffer]);
  },
  /** A picture as a PDF of one page. */
  imageToPdf: async (file: InputFile): Promise<Uint8Array> => (await import("../ops/images")).imageToPdf(file),
});
