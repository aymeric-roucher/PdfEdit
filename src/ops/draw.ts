import * as harfbuzz from "harfbuzzjs";
import { loadFont } from "../engine/fonts";
import { faceFile, marginsOf, type Color, type Item, type Scene, type TextStyle } from "../engine/html";
import { locate } from "../engine/paginate";
import { appendPages } from "../engine/append";
import { subsetFonts } from "../engine/subset";
import { mupdf, openPdf, savePdf } from "../engine/pdf";
import { copier, pageDrawing } from "./objects";

interface Face {
  name: string;
  bytes: Uint8Array;
  drawn: mupdf.Font;
  shaped: harfbuzz.Font;
  size: number; // units in an em
  letters: Map<number, string>; // what each glyph stands for
}
interface Glyph { face: Face; id: number; x: number; y: number; advance: number; letter: number }

/** Write web pages laid out by the browser one after the other in a PDF. */
export async function drawScenes([first, ...others]: Scene[]): Promise<Uint8Array> {
  const pdf = await drawScene(first!);
  if (!others.length) return pdf;
  const document = openPdf(pdf);
  for (const scene of others) appendPages(document, openPdf(await drawScene(scene)));
  return savePdf(document, "garbage=4,compress=yes");
}

const PLACE_WIDTH = 7919; // no real picture has this width
const layersOf = (scene: Scene): Scene[] => (scene.under ? [scene, scene.under] : [scene]);

/** Write a page laid out by the browser as a PDF, with text that can be selected. */
async function drawScene(scene: Scene): Promise<Uint8Array> {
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
  const { svgToPdf } = await import("../engine/svg");
  const drawings = new Map<Item, mupdf.Document>();
  for (const item of everything) if (item.kind === "image" && item.svg) drawings.set(item, mupdf.Document.openDocument(await svgToPdf(item.bytes), "application/pdf"));
  // Drawings go in the finished PDF as they are, with their text. A strange picture keeps the place of each until then.
  const waiting = new Map([...drawings.values()].map((drawing, index) => [index + 1, drawing as mupdf.PDFDocument]));
  const places = new Map([...drawings.keys()].map((item, index) => [item, new mupdf.Image(new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, PLACE_WIDTH, index + 1], false))]));
  const images = new Map<Item, mupdf.Image>();
  for (const item of everything) if (item.kind === "image" && !item.svg) images.set(item, new mupdf.Image(item.bytes));

  const others = scripts.map((file) => faces.get(file)!);
  function shape(text: string, style: TextStyle): Glyph[] {
    const main = faces.get(faceFile(style.family, style.bold, style.italic))!;
    const runs: { face: Face; text: string }[] = [];
    for (const letter of text.replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe0e\ufe0f\ufeff]/g, "")) {
      const last = runs.at(-1);
      const joins = /\p{M}|\u200d/u.test(letter) && last;
      const face = joins ? last.face : [main, ...others].find(({ drawn }) => drawn.encodeCharacter(letter.codePointAt(0)!) > 0);
      if (!face) continue; // no font has this letter
      if (last?.face === face) last.text += letter;
      else runs.push({ face, text: letter });
    }
    // Words are written from right to left in Arabic and Hebrew: so are the signs around them.
    if (/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(text)) {
      runs.reverse();
      for (const run of runs) if (!/\p{L}|\p{N}/u.test(run.text)) run.text = [...run.text].reverse().map((sign) => ({ "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "«": "»", "»": "«", "<": ">", ">": "<" })[sign] ?? sign).join("");
    }
    return runs.flatMap((run) => {
      const buffer = new harfbuzz.Buffer();
      buffer.addText(run.text);
      buffer.guessSegmentProperties();
      harfbuzz.shape(run.face.shaped, buffer);
      const places = buffer.getGlyphPositions();
      const infos = buffer.getGlyphInfos();
      const starts = [...new Set(infos.map(({ cluster }) => cluster))].sort((one, two) => one - two);
      const unit = style.size / run.face.size;
      return infos.map(({ codepoint: id, cluster }, index): Glyph => {
        const first = infos.findIndex((info) => info.cluster === cluster) === index;
        const letters = first ? run.text.slice(cluster, starts[starts.indexOf(cluster) + 1]) : "";
        if (!run.face.letters.get(id)) run.face.letters.set(id, letters);
        const { xAdvance, xOffset, yOffset } = places[index]!;
        return { face: run.face, id, x: xOffset * unit, y: yOffset * unit, advance: xAdvance * unit, letter: letters.codePointAt(0) ?? -1 };
      });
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
      const shift: mupdf.Matrix = [scale, 0, 0, scale, leftMargin + part.left * scale, topMargin + (part.at - top) * scale];
      if (!part.items) {
        const area = new mupdf.Path();
        area.rect(-leftMargin / scale, top, (paper.width - leftMargin + rightMargin) / scale, bottom);
        device.clipPath(area, false, shift);
      }
      let line: { text: mupdf.Text; color: Color; key: string; place: mupdf.Matrix } | undefined;
      const flush = () => {
        if (line) device.fillText(line.text, line.place, rgb, line.color.slice(0, 3) as mupdf.Color, line.color[3]);
        line = undefined;
      };
      for (const item of part.items ?? items) {
        if (!part.items && (item.y >= bottom || item.y + item.height <= top) && !item.turn) continue;
        const place = item.turn ? mupdf.Matrix.concat(item.turn, shift) : shift;
        if (item.kind === "text") {
          // A line goes with the page that holds its middle.
          const middle = (item.turn ? mupdf.Matrix.concat([1, 0, 0, 1, item.x, item.y + item.height / 2], item.turn)[5] : item.y + item.height / 2);
          if (!part.items && (middle < top || middle >= bottom)) continue;
          const key = `${item.baseline} ${item.style.color} ${item.turn}`;
          if (line?.key !== key) flush();
          line ??= { text: new mupdf.Text(), color: item.style.color, key, place };
          const glyphs = shape(item.text, item.style);
          const spread = (item.width - glyphs.reduce((sum, { advance }) => sum + advance, 0)) / Math.max(1, glyphs.length);
          let x = item.x;
          for (const glyph of glyphs) {
            const { size } = item.style;
            line.text.showGlyph(glyph.face.drawn, [size, 0, 0, -size, x + glyph.x, item.baseline - glyph.y], glyph.id, glyph.letter);
            x += glyph.advance + spread;
          }
          continue;
        }
        flush();
        if (item.clip) {
          const clip = new mupdf.Path();
          clip.rect(item.clip.x, item.clip.y, item.clip.x + item.clip.width, item.clip.y + item.clip.height);
          device.clipPath(clip, false, place);
        }
        if (item.kind === "box") device.fillPath(roundedBox(item, item.radius), false, place, rgb, item.fill.slice(0, 3) as mupdf.Color, item.fill[3]);
        else device.fillImage((item.svg ? places : images).get(item)!, mupdf.Matrix.concat([item.width, 0, 0, item.height, item.x, item.y], place), 1);
        if (item.clip) device.popClip();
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
  return finish(buffer, scene, [...faces.values()], waiting);
}

function roundedBox({ x, y, width, height }: Item, radius: number): mupdf.Path {
  const path = new mupdf.Path();
  const r = Math.min(radius, width / 2, height / 2);
  if (r <= 0) {
    path.rect(x, y, x + width, y + height);
    return path;
  }
  const c = r * 0.448; // how far the handle of a curve that draws a quarter of a circle stays from the corner
  const [right, bottom] = [x + width, y + height];
  path.moveTo(x + r, y);
  path.lineTo(right - r, y);
  path.curveTo(right - c, y, right, y + c, right, y + r);
  path.lineTo(right, bottom - r);
  path.curveTo(right, bottom - c, right - c, bottom, right - r, bottom);
  path.lineTo(x + r, bottom);
  path.curveTo(x + c, bottom, x, bottom - c, x, bottom - r);
  path.lineTo(x, y + r);
  path.curveTo(x, y + c, x + c, y, x + r, y);
  path.closePath();
  return path;
}

/** Add the links, the bookmarks and what each glyph means, and keep only the letters used of each font. */
async function finish(buffer: mupdf.Buffer, scene: Scene, faces: Face[], drawings: Map<number, mupdf.PDFDocument>): Promise<Uint8Array> {
  const document = mupdf.Document.openDocument(buffer, "application/pdf") as mupdf.PDFDocument;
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
      const number = picture.get("Height").asNumber();
      if (picture.get("Width").asNumber() !== PLACE_WIDTH || !drawings.has(number)) return;
      if (!forms.has(number)) {
        const drawing = drawings.get(number)!.loadPage(0);
        const [left, up, right, down] = drawing.getBounds();
        const form = pageDrawing(document, drawing, copier(document));
        form.put("Matrix", mupdf.Matrix.concat(form.get("Matrix").asJS() as mupdf.Matrix, [1 / (right - left), 0, 0, 1 / (down - up), 0, 0])); // as large as a picture: 1 by 1
        forms.set(number, form);
      }
      pictures.put(name, forms.get(number)!);
    });
  }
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
  const hex = (value: number) => value.toString(16).padStart(4, "0");
  const fonts = new Map<number, mupdf.PDFObject>();
  for (let page = 0; page < document.countPages(); page++) document.findPage(page).get("Resources", "Font").forEach((font) => fonts.set(font.asIndirect(), font));
  for (const font of fonts.values()) {
    const face = used.find(({ name }) => font.get("BaseFont").asName() === name);
    if (!face) continue; // from a drawing
    const descendant = font.get("DescendantFonts").get(0);
    const descriptor = descendant.get("FontDescriptor");
    for (const [key, holder] of [["BaseFont", font], ["BaseFont", descendant], ["FontName", descriptor]] as const) holder.put(key, document.newName(`${mark}+${face.name}`));
    for (const key of ["FontFile2", "FontFile3"]) if (!descriptor.get(key).isNull()) descriptor.get(key).writeStream(small[used.indexOf(face)]!);
    const lines = [...face.letters].filter(([, letters]) => letters).map(([id, letters]) => `<${hex(id)}> <${Array.from({ length: letters.length }, (_, index) => hex(letters.charCodeAt(index))).join("")}>`);
    const blocks = Array.from({ length: Math.ceil(lines.length / 100) }, (_, index) => lines.slice(index * 100, index * 100 + 100)).map((block) => `${block.length} beginbfchar\n${block.join("\n")}\nendbfchar`);
    font.put("ToUnicode", document.addStream(`/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Letters def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n${blocks.join("\n")}\nendcmap\nend\nend`, {}));
  }
  return savePdf(document, "garbage=3,compress=yes");
}
