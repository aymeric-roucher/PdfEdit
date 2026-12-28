import type { Picture } from "../../engine/layout";
import { mupdf } from "../../engine/pdf";
import { bookOf } from "./book";
import { HtmlWriter } from "./html";
import { documentOp, encode, escapeXml } from "./shared";

const RECORD = 4096; // letters in each piece of the text
const NONE = 0xffffffff;
const LANGUAGES: Record<string, number> = { en: 9, fr: 12, de: 7, es: 10, it: 16, pt: 22, nl: 19 };

/** Old Kindles do not read PNG. */
function asJpeg({ bytes, type }: Picture): Uint8Array {
  if (type === "image/jpeg") return bytes;
  const image = new mupdf.Image(bytes);
  const [width, height] = [image.getWidth(), image.getHeight()];
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, width, height], false);
  pixmap.clear(255);
  const device = new mupdf.DrawDevice(mupdf.Matrix.identity, pixmap);
  device.fillImage(image, [width, 0, 0, height, 0, 0], 1);
  device.close();
  const jpeg = pixmap.asJPEG(88, false).slice();
  pixmap.destroy();
  image.destroy();
  return jpeg;
}

/** Bytes with numbers at given places. */
function record(length: number, long: Record<number, number>, short: Record<number, number> = {}, words: Record<number, string | Uint8Array> = {}): Uint8Array {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  for (const [at, value] of Object.entries(long)) view.setUint32(Number(at), value);
  for (const [at, value] of Object.entries(short)) view.setUint16(Number(at), value);
  for (const [at, value] of Object.entries(words)) bytes.set(typeof value === "string" ? encode(value) : value, Number(at));
  return bytes;
}

function join(parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

/** A Mobipocket book, version 6, which every Kindle opens. */
export const mobi = documentOp({ extension: "mobi", type: "application/x-mobipocket-ebook", flowing: true }, (layout, _options, file, notes) => {
  const { title, chapters, cover } = bookOf(layout, file, notes);
  const images = [cover];
  const writer = new HtmlWriter(layout, { simple: true, source: (picture) => `recindex="${String(images.push(asJpeg(picture))).padStart(5, "0")}"` });
  // Written with plain letters only, so that a piece never cuts a letter.
  const plain = (html: string): string => html.replace(/[^\u0000-\u007f]/gu, (letter) => `&#${letter.codePointAt(0)};`);
  const name = (index: number): string => `@${String(index).padStart(9, "0")}`; // becomes a place in the text, of the same length
  let html = plain(`<html><head><guide><reference type="toc" title="Contents" filepos=${name(0)} /></guide></head><body>@@0<h2>${escapeXml(title)}</h2>${chapters.map((chapter, index) => `<p><a filepos=${name(index + 1)}>${escapeXml(chapter.title)}</a></p>`).join("")}${
    chapters.map((chapter, index) => `<mbp:pagebreak/>@@${index + 1}${writer.blocks(chapter.blocks)}`).join("")}</body></html>`);
  for (let index = 0; index <= chapters.length; index++) {
    const mark = `@@${index}<`;
    const place = html.indexOf(mark);
    html = html.replace(mark, "<").replace(`filepos=${name(index)}`, `filepos=${String(place).padStart(10, "0")}`);
  }
  const text = encode(html);
  const texts = Array.from({ length: Math.ceil(text.length / RECORD) }, (_, index) => text.slice(index * RECORD, (index + 1) * RECORD));

  const facts: [number, Uint8Array][] = [[100, encode(layout.author)], [503, encode(title)], [524, encode(layout.language)], [501, encode("EBOK")], [201, record(4, { 0: 0 })], [202, record(4, { 0: 0 })]];
  const known = facts.filter(([, value]) => value.length);
  const written = join(known.map(([type, value]) => join([record(8, { 0: type, 4: value.length + 8 }), value])));
  const padding = (4 - (written.length % 4)) % 4;
  const more = join([record(12, { 4: written.length + 12, 8: known.length }, {}, { 0: "EXTH" }), written, new Uint8Array(padding)]);
  const fullName = encode(title);
  const [firstImage, flis] = [texts.length + 1, texts.length + 1 + images.length];
  const language = LANGUAGES[layout.language.slice(0, 2)] ?? 0;
  const unique = crypto.getRandomValues(new Uint32Array(1))[0]!;
  const nothing = Object.fromEntries([...Array.from({ length: 10 }, (_, index) => 40 + 4 * index), 164, 168, 224, 232, 236, 244].map((at) => [at, NONE]));
  const header = record(248, {
    ...nothing, 4: text.length, 20: 232, 24: 2, 28: 65001, 32: unique, 36: 6, 80: firstImage, 84: 248 + more.length, 88: fullName.length, 92: language, 104: 6, 108: firstImage, 128: 0x50, 196: 1, 200: flis + 1, 204: 1, 208: flis, 212: 1,
  }, { 0: 1, 8: texts.length, 10: RECORD, 192: 1, 194: flis - 1 }, { 16: "MOBI" });
  const first = join([header, more, fullName, new Uint8Array(4 + ((4 - (fullName.length % 4)) % 4))]);
  // Three records that Kindles look for, always the same but for the length of the text.
  const ends = [
    record(36, { 4: 8, 12: 0, 16: NONE, 20: 0x00010003, 24: 3, 28: 1, 32: NONE }, { 8: 65, 10: 0 }, { 0: "FLIS" }),
    record(44, { 4: 20, 8: 16, 12: 1, 20: text.length, 28: 32, 32: 8 }, { 36: 1, 38: 1 }, { 0: "FCIS" }),
    new Uint8Array([0xe9, 0x8e, 0x0d, 0x0a]),
  ];
  const records = [first, ...texts, ...images, ...ends];

  const seconds = Math.floor(Date.now() / 1000);
  const table = record(78 + 8 * records.length + 2, { 36: seconds, 40: seconds, 68: 2 * records.length - 1 }, { 76: records.length }, { 0: file.name.normalize("NFD").replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 31), 60: "BOOKMOBI" });
  const view = new DataView(table.buffer);
  let at = table.length;
  for (const [index, { length }] of records.entries()) {
    view.setUint32(78 + 8 * index, at);
    view.setUint32(82 + 8 * index, 2 * index);
    at += length;
  }
  return join([table, ...records]);
});
