import * as harfbuzz from "harfbuzzjs";
import { alsoFor, loadFont } from "../engine/fonts";
import { faceFile, marginsOf, mirrored, type Color, type Item, type Round, type Scene, type TextStyle } from "../engine/html";
import { locate } from "../engine/paginate";
import { appendPages } from "../engine/append";
import { subsetFonts } from "../engine/subset";
import { finishPdf, loadPicture, mupdf, openPdf } from "../engine/pdf";
import { pageContent } from "./content";
import { copier } from "./objects";

interface Face {
  name: string;
  bytes: Uint8Array;
  drawn: mupdf.Font;
  shaped: harfbuzz.Font;
  size: number; // units in an em
  letters: Map<number, string>; // what each glyph stands for
}
interface Glyph { face: Face; id: number; x: number; y: number; advance: number; letter: number; said?: string; bold?: boolean }

/** Web pages written in a PDF, the letters that no font has, and how many drawings could not be read. */
export interface Drawn { bytes: Uint8Array; missing: string[]; unread: number }

/** Write web pages laid out by the browser one after the other in a PDF. */
export async function drawScenes([first, ...others]: Scene[]): Promise<Drawn> {
  const lost: Lost = { letters: new Set(), drawings: 0 };
  const pdf = await drawScene(first!, lost);
  if (!others.length) return { bytes: pdf, missing: [...lost.letters], unread: lost.drawings };
  const document = openPdf(pdf);
  for (const scene of others) appendPages(document, openPdf(await drawScene(scene, lost)));
  return { bytes: finishPdf(document, "garbage=4,compress=yes"), missing: [...lost.letters], unread: lost.drawings };
}

/** What the pages leave out, to be told. */
interface Lost { letters: Set<string>; drawings: number }

const PLACE_WIDTH = 7919; // no real picture is one line of this width
/** A strange picture, always small, whose first points write a number: eight figures in light and dark grays, that stay apart however the picture is kept. */
export function placeOf(number: number): mupdf.Image {
  const points = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, PLACE_WIDTH, 1], false);
  points.clear(128);
  points.getPixels().set(Array.from(String(number).padStart(8, "0"), (figure) => 20 + 20 * Number(figure)));
  const image = new mupdf.Image(points);
  points.destroy();
  return image;
}
/** The number of the place that a picture of a PDF keeps, or nothing when it is a real picture. */
export function numberOf(document: mupdf.PDFDocument, picture: mupdf.PDFObject): number | undefined {
  if (picture.get("Width").asNumber() !== PLACE_WIDTH || picture.get("Height").asNumber() !== 1) return undefined;
  const image = loadPicture(document, picture), points = image.toPixmap();
  image.destroy();
  const each = points.getNumberOfComponents();
  const number = Number(Array.from({ length: 8 }, (_, at) => Math.round((points.getPixels()[at * each]! - 20) / 20)).join(""));
  points.destroy();
  return number;
}
/** Signs that change the letters around them and draw nothing. */
const UNSEEN = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe0e\ufe0f\ufeff]/g;
/** Where the page keeps, far outside, the number of the word that starts: its letters are written there at the end. */
const FAR = 20000;
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const layersOf = (scene: Scene): Scene[] => (scene.under ? [scene, scene.under] : [scene]);

/** Write a page laid out by the browser as a PDF, with text that can be selected. */
async function drawScene(scene: Scene, left: Lost): Promise<Uint8Array> {
  const faces = new Map<string, Face>();
  const load = async (file: string): Promise<void> => {
    if (faces.has(file)) return;
    const bytes = await loadFont(file);
    const face = new harfbuzz.Face(new harfbuzz.Blob(bytes.slice().buffer as ArrayBuffer));
    const name = file.replace(/\W|[ot]tf$/g, "");
    faces.set(file, { name, bytes, drawn: new mupdf.Font(name, bytes), shaped: new harfbuzz.Font(face), size: face.upem, letters: new Map() });
  };
  const layers = layersOf(scene);
  const everything = layers.flatMap(({ items, pages }) => [...items, ...pages.flat().flatMap((part) => part.items ?? [])]);
  const scripts = [...new Set(layers.flatMap((layer) => layer.scripts))];
  const texts = everything.filter((item) => item.kind === "text");
  const wanted = new Set([...texts.map(({ style }) => faceFile(style.family, style.bold, style.italic)), ...scripts]);
  await Promise.all([...wanted].map(load));
  // Two writings can share letters, such as those of Chinese and Japanese, and a font for one of them does not have all.
  const lost = new Set<string>();
  for (const { text, style } of texts) for (const letter of text.replace(UNSEEN, "")) {
    if (!/\s/.test(letter) && ![faceFile(style.family, style.bold, style.italic), ...scripts].some((file) => faces.get(file)!.drawn.encodeCharacter(letter.codePointAt(0)!) > 0)) lost.add(letter);
  }
  for (const file of alsoFor([...lost].join(""))) {
    if (!lost.size) break;
    if (scripts.includes(file)) continue;
    await load(file);
    const found = [...lost].filter((letter) => faces.get(file)!.drawn.encodeCharacter(letter.codePointAt(0)!) > 0);
    if (found.length) scripts.push(file);
    for (const letter of found) lost.delete(letter);
  }
  for (const letter of lost) left.letters.add(letter);
  const { drawSvg } = await import("../engine/svg");
  const drawings = new Map<Item, mupdf.PDFDocument>();
  for (const item of everything) if (item.kind === "image" && item.svg) {
    const drawn = await drawSvg(item.bytes);
    if (typeof drawn === "string") left.drawings++;
    else drawings.set(item, mupdf.Document.openDocument(drawn, "application/pdf") as mupdf.PDFDocument);
  }
  // Drawings go in the finished PDF as they are, with their text. A strange picture keeps the place of each until then.
  const waiting = new Map<number, mupdf.PDFDocument>(); // those that are on a page
  const places = new Map([...drawings.keys()].map((item, index) => [item, { number: index + 1, image: placeOf(index + 1) }]));
  const images = new Map<Item, mupdf.Image>();
  for (const item of everything) if (item.kind === "image" && !item.svg) images.set(item, new mupdf.Image(item.bytes));

  const others = scripts.map((file) => faces.get(file)!);
  const words: string[] = []; // those whose glyphs do not tell their letters
  function shape(text: string, style: TextStyle): Glyph[] {
    const main = faces.get(faceFile(style.family, style.bold, style.italic))!;
    const runs: { face: Face; text: string }[] = [];
    for (const [part] of text.matchAll(/\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\ufe0f?\u200d\p{Extended_Pictographic}|\ufe0f)+|./gsu)) {
      const letter = part.replace(/(?<=.)\u200d(?=.)/gu, "\0").replace(UNSEEN, "").replaceAll("\0", "\u200d");
      if (!letter) continue;
      const last = runs.at(-1);
      const joins = /^\p{M}/u.test(letter) && last;
      // The parts of a joined emoji come from one font, that knows them all.
      const face = joins ? last.face : [main, ...others].find(({ drawn }) => [...letter].every((one) => one === "\u200d" || drawn.encodeCharacter(one.codePointAt(0)!) > 0));
      if (!face) continue; // no font has this letter
      if (last?.face === face) last.text += letter;
      else runs.push({ face, text: letter });
    }
    // Words are written from right to left in Arabic and Hebrew: so are the signs around them.
    if (RIGHT_TO_LEFT.test(text)) {
      runs.reverse();
      for (const run of runs) if (!/\p{L}|\p{N}/u.test(run.text)) run.text = mirrored(run.text);
    }
    const isRight = RIGHT_TO_LEFT.test(text);
    return runs.flatMap((run) => {
      const buffer = new harfbuzz.Buffer();
      buffer.addText(run.text);
      buffer.guessSegmentProperties();
      harfbuzz.shape(run.face.shaped, buffer);
      const places = buffer.getGlyphPositions();
      const infos = buffer.getGlyphInfos();
      const starts = [...new Set(infos.map(({ cluster }) => cluster))].sort((one, two) => one - two);
      const unit = style.size / run.face.size;
      const glyphs = infos.map(({ codepoint: id, cluster }, index): Glyph => {
        const first = infos.findIndex((info) => info.cluster === cluster) === index;
        const letters = first ? run.text.slice(cluster, starts[starts.indexOf(cluster) + 1]) : "";
        if (!run.face.letters.get(id)) run.face.letters.set(id, letters);
        const { xAdvance, xOffset, yOffset } = places[index]!;
        return { face: run.face, id, x: xOffset * unit, y: yOffset * unit, advance: xAdvance * unit, letter: letters.codePointAt(0) ?? -1, ...(style.bold && run.face !== main && { bold: true }) };
      });
      // In the writings of India and Thailand, several letters give several glyphs in another order: these syllables say their letters.
      if (!isRight) for (const start of starts) {
        const own = glyphs.filter((_, index) => infos[index]!.cluster === start);
        const letters = run.text.slice(start, starts[starts.indexOf(start) + 1]);
        if (own.length > 1 || run.face.letters.get(own[0]!.id) !== letters) for (const glyph of own) glyph.said = `${start} ${letters}`;
      }
      return glyphs;
    });
  }

  const { width, height } = scene.paper;
  const buffer = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buffer, "pdf", "compress=yes");
  const rgb = mupdf.ColorSpace.DeviceRGB;
  function drawPage(device: mupdf.Device, { pages, items, paper, scale }: Scene, index: number): void {
    const [topMargin, rightMargin, , leftMargin] = marginsOf(paper);
    for (const part of pages[index] ?? []) {
      const { from: top, to: bottom } = part;
      const area = new mupdf.Path();
      area.rect(-leftMargin / scale, top, (paper.width - leftMargin + rightMargin) / scale, bottom);
      const shift: mupdf.Matrix = [scale, 0, 0, scale, leftMargin + part.left * scale, topMargin + (part.at - top) * scale];
      if (!part.items) device.clipPath(area, false, shift);
      let line: { text: mupdf.Text; color: Color; key: string; place: mupdf.Matrix; thick: number } | undefined;
      const flush = () => {
        if (line) {
          const color = line.color.slice(0, 3) as mupdf.Color;
          if (line.thick) {
            mark(device, -1, line.color);
            device.strokeText(line.text, new mupdf.StrokeState({ lineWidth: line.thick, lineCap: "Round", lineJoin: "Round", miterLimit: 10 }), line.place, rgb, color, line.color[3]);
          } else device.fillText(line.text, line.place, rgb, color, line.color[3]);
        }
        line = undefined;
      };
      for (const item of part.items ?? items) {
        if (!part.items && (item.y >= bottom || item.y + item.height <= top) && !item.turn) continue;
        const place = item.turn ? mupdf.Matrix.concat(item.turn, shift) : shift;
        if (item.kind === "text") {
          // A line goes with the page that holds its middle.
          const middle = (item.turn ? mupdf.Matrix.concat([1, 0, 0, 1, item.x, item.y + item.height / 2], item.turn)[5] : item.y + item.height / 2);
          if (!part.items && (middle < top || middle >= bottom)) continue;
          const glyphs = shape(item.text, item.style);
          const key = `${item.baseline} ${item.style.color} ${item.turn}`;
          const { clip } = item;
          if (line?.key !== key || clip) flush();
          if (clip) device.clipPath(roundedBox(clip), false, place);
          let said: string | undefined;
          const say = (next: string | undefined): void => {
            if (next === said) return;
            flush();
            if (said !== undefined) mark(device, 0);
            if (next !== undefined) mark(device, words.push(next.replace(/^\d+ /, "")));
            said = next;
          };
          const spread = (item.width - glyphs.reduce((sum, { advance }) => sum + advance, 0)) / Math.max(1, glyphs.filter(({ advance }) => advance > 0).length);
          const isRight = RIGHT_TO_LEFT.test(item.text);
          let x = item.x;
          let gap = 0; // before the next letter: the vowels and tones written above and below stay with theirs
          for (const glyph of glyphs) {
            const { size } = item.style;
            if (glyph.advance > 0 && !isRight) [x, gap] = [x + gap, spread];
            if (clip && (x >= clip.x + clip.width || x + glyph.advance <= clip.x)) { // not seen at all: it is not in the file either
              x += glyph.advance + (glyph.advance > 0 && isRight ? spread : 0);
              continue;
            }
            say(glyph.said);
            // The fonts of the other writings have no bold letters: their lines are drawn thicker, as browsers do.
            const thick = glyph.bold ? size / 30 : 0;
            if (line && line.thick !== thick) flush();
            line ??= { text: new mupdf.Text(), color: item.style.color, key, place, thick };
            line.text.showGlyph(glyph.face.drawn, [size, 0, 0, -size, x + glyph.x, item.baseline - glyph.y], glyph.id, glyph.letter);
            x += glyph.advance + (glyph.advance > 0 && isRight ? spread : 0);
          }
          say(undefined);
          if (clip) {
            flush();
            device.popClip();
          }
          continue;
        }
        flush();
        const isAtCut = !part.items && item.kind === "box" && Boolean(item.isBetween) && item.height < 12 && (item.y < top || item.y + item.height > bottom);
        if (isAtCut) device.popClip();
        if (item.clip) {
          device.clipPath(roundedBox(item.clip), false, place);
        }
        if (item.kind === "box" && item.border) {
          const [thick, [across, down]] = [item.border, item.radius!];
          const middle: Round = { x: item.x + thick / 2, y: item.y + thick / 2, width: item.width - thick, height: item.height - thick, radius: [Math.max(0, across - thick / 2), Math.max(0, down - thick / 2)] };
          device.strokePath(roundedBox(middle), new mupdf.StrokeState({ lineWidth: thick, lineCap: "Butt", lineJoin: "Miter", miterLimit: 10 }), place, rgb, item.fill.slice(0, 3) as mupdf.Color, item.fill[3]);
        } else if (item.kind === "box") device.fillPath(roundedBox(item), false, place, rgb, item.fill.slice(0, 3) as mupdf.Color, item.fill[3]);
        else {
          const kept = places.get(item);
          if (kept) waiting.set(kept.number, drawings.get(item)!);
          const image = kept?.image ?? images.get(item);
          if (image) device.fillImage(image, mupdf.Matrix.concat([item.width, 0, 0, item.height, item.x, item.y], place), 1); // a drawing that cannot be read leaves its place empty
        }
        if (item.clip) device.popClip();
        if (isAtCut) device.clipPath(area, false, shift);
      }
      flush();
      if (!part.items) device.popClip();
    }
  }
  for (let index = 0; index < scene.pages.length; index++) {
    const device = writer.beginPage([0, 0, width, height]);
    if (scene.under) drawPage(device, scene.under, index);
    drawPage(device, scene, index);
    writer.endPage();
  }
  writer.close();
  return finish(buffer, scene, [...faces.values()], waiting, words);
}

/** Leave a small square out of the page, that becomes the start of a word, or its end when the number is 0. With -1 it only gives the color that fills the thick letters after it. */
function mark(device: mupdf.Device, number: number, [red, green, blue, alpha]: Color = [0, 0, 0, 1]): void {
  const path = new mupdf.Path();
  path.rect(-FAR - number, -FAR, 1 - FAR - number, 1 - FAR);
  device.fillPath(path, false, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [red, green, blue], alpha);
}

function roundedBox({ x, y, width, height, radius: [rx, ry] = [0, 0] }: Round): mupdf.Path {
  const path = new mupdf.Path();
  if (rx <= 0 || ry <= 0) {
    path.rect(x, y, x + width, y + height);
    return path;
  }
  const [cx, cy] = [rx * 0.448, ry * 0.448]; // how far the handle of a curve that draws a quarter of a circle stays from the corner
  const [right, bottom] = [x + width, y + height];
  path.moveTo(x + rx, y);
  path.lineTo(right - rx, y);
  path.curveTo(right - cx, y, right, y + cy, right, y + ry);
  path.lineTo(right, bottom - ry);
  path.curveTo(right, bottom - cy, right - cx, bottom, right - rx, bottom);
  path.lineTo(x + rx, bottom);
  path.curveTo(x + cx, bottom, x, bottom - cy, x, bottom - ry);
  path.lineTo(x, y + ry);
  path.curveTo(x, y + cy, x + cx, y, x + rx, y);
  path.closePath();
  return path;
}

/** Add the links, the bookmarks and what each glyph means, and keep only the letters used of each font. */
async function finish(buffer: mupdf.Buffer, scene: Scene, faces: Face[], drawings: Map<number, mupdf.PDFDocument>, words: string[]): Promise<Uint8Array> {
  const document = mupdf.Document.openDocument(buffer, "application/pdf") as mupdf.PDFDocument;
  buffer.destroy();
  const hex = (value: number) => value.toString(16).padStart(4, "0");
  const coded = (text: string) => Array.from({ length: text.length }, (_, index) => hex(text.charCodeAt(index))).join("");
  for (let page = 0; page < document.countPages(); page++) {
    const contents = document.findPage(page).get("Contents");
    contents.writeStream(contents.readStream().asString().replace(new RegExp(`-(\\d+) -${FAR} 1 1 re\\s+f\\s`, "g"), (_, place: string) => (Number(place) < FAR ? "" : Number(place) === FAR ? "EMC\n" : `/Span <</ActualText <feff${coded(words[Number(place) - FAR - 1]!)}>>> BDC\n`)).replace(/\b1 Tr\b/g, "2 Tr")); // thick letters are drawn and filled at once
  }
  const pageAt = (y: number): number => locate(scene.pages, y).page;
  for (const { links, pages, paper, scale } of layersOf(scene)) {
    const [topMargin, , , leftMargin] = marginsOf(paper);
    for (const link of links) {
      const { page, part } = locate(pages, link.y);
      if (page >= document.countPages()) continue;
      const x = leftMargin + (link.x + part.left) * scale;
      const y = topMargin + (link.y - part.from + part.at) * scale;
      const uri = typeof link.to === "string" ? link.to : `#page=${pageAt(link.to) + 1}`;
      document.loadPage(page).createLink([x, y, x + link.width * scale, y + link.height * scale], uri);
    }
  }
  const forms = new Map<number, mupdf.PDFObject>();
  for (let page = 0; page < document.countPages(); page++) {
    const pictures = document.findPage(page).get("Resources", "XObject");
    pictures.forEach((picture, name) => {
      const number = numberOf(document, picture);
      if (number === undefined || !drawings.has(number)) return; // a real picture
      if (!forms.has(number)) {
        // Read from the page itself: MuPDF takes a page thinner than a point for a square of one point.
        const drawing = drawings.get(number)!.findPage(0);
        const box = drawing.get("MediaBox").asJS() as mupdf.Rect;
        forms.set(number, document.addStream(pageContent(drawing), {
          Type: document.newName("XObject"),
          Subtype: document.newName("Form"),
          BBox: box,
          Matrix: [1 / box[2], 0, 0, 1 / box[3], 0, 0], // as large as a picture: 1 by 1
          Resources: copier(document)(drawing.get("Resources")),
        }));
      }
      pictures.put(name, forms.get(number)!);
    });
  }
  if (forms.size !== drawings.size) throw new Error(`${drawings.size} drawings were put on the pages, and ${forms.size} were found there`);
  const outline = document.outlineIterator();
  let depth = 0;
  const top = Math.min(...scene.headings.map(({ level }) => level));
  for (const { title, level, y } of scene.headings) {
    const wanted = Math.min(level - top, depth + 1);
    while (depth > wanted) { outline.up(); outline.next(); depth--; }
    if (wanted > depth) { outline.prev(); outline.down(); depth++; }
    outline.insert({ title, uri: `#page=${pageAt(y) + 1}`, open: true });
  }
  if (scene.title) document.setMetaData("info:Title", scene.title);
  const used = faces.filter(({ letters }) => letters.size);
  const small = await subsetFonts(used.map(({ bytes, letters }) => ({ bytes, glyphs: letters.keys() })));
  const mark = Array.from(crypto.getRandomValues(new Uint8Array(6)), (value) => String.fromCharCode(65 + (value % 26))).join(""); // says that the font is not whole
  const fonts = new Map<number, mupdf.PDFObject>();
  for (let page = 0; page < document.countPages(); page++) document.findPage(page).get("Resources", "Font").forEach((font) => fonts.set(font.asIndirect(), font));
  for (const font of fonts.values()) {
    const face = used.find(({ name }) => font.get("BaseFont").asName() === name);
    if (!face) continue; // from a drawing
    const descendant = font.get("DescendantFonts").get(0);
    const descriptor = descendant.get("FontDescriptor");
    for (const [key, holder] of [["BaseFont", font], ["BaseFont", descendant], ["FontName", descriptor]] as const) holder.put(key, document.newName(`${mark}+${face.name}`));
    for (const key of ["FontFile2", "FontFile3"]) if (!descriptor.get(key).isNull()) descriptor.get(key).writeStream(small[used.indexOf(face)]!);
    const lines = [...face.letters].filter(([, letters]) => letters).map(([id, letters]) => `<${hex(id)}> <${coded(letters)}>`);
    const blocks = Array.from({ length: Math.ceil(lines.length / 100) }, (_, index) => lines.slice(index * 100, index * 100 + 100)).map((block) => `${block.length} beginbfchar\n${block.join("\n")}\nendbfchar`);
    font.put("ToUnicode", document.addStream(`/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Letters def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n${blocks.join("\n")}\nendcmap\nend\nend`, {}));
  }
  return finishPdf(document, "garbage=3,compress=yes");
}
