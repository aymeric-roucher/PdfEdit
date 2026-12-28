import { mupdf, type Pdf } from "./pdf";
import { wrapContent } from "../ops/content";

/** A word on a page as it is shown: in points, from the top left of the page. */
export interface PlacedWord {
  text: string;
  x: number; // where its baseline starts
  y: number;
  angle: number; // of its baseline in degrees, clockwise
  width: number;
  size: number; // the height of its line
}

// A font of 368 bytes whose only glyph is empty, half as wide as high. Any character uses it: the text cannot be seen, only selected.
const FONT = "AAEAAAAIAIAAAwAAY21hcAAMAHMAAAEQAAAANGdseWYAAAAAAAABTAAAAAFoZWFkXxZA4AAAAIwAAAA2aGhlYQMiAS4AAADEAAAAJGhtdHgB9AAAAAABCAAAAAZsb2NhAAAAAAAAAUQAAAAGbWF4cAADAAIAAADoAAAAIHBvc3QAAwAAAAABUAAAACAAAQAAAAEAAJrSu9FfDzz1AAMD6AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMAAgAAAAAAAAABAAADIP84AAAB9AAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQABAAAAAgAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAAAAfQAAAAAAAAAAAACAAAAAwAAABQAAwABAAAAFAAEACAAAAAEAAQAAQAAACD//wAAACD////hAAEAAAAAAAAAAAAAAAAAAAAAAAMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const ADVANCE = 0.5;

// Each code is a UTF-16 unit, and stands for itself.
const UNICODE = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def
1 begincodespacerange <0000> <FFFF> endcodespacerange
${[0, 100, 200].map((start) => { const count = Math.min(100, 256 - start); return `${count} beginbfrange\n${Array.from({ length: count }, (_, index) => { const high = (start + index).toString(16).padStart(2, "0"); return `<${high}00> <${high}FF> <${high}00>`; }).join("\n")}\nendbfrange`; }).join("\n")}
endcmap CMapName currentdict /CMap defineresource pop end end`;

/** The invisible font, once per document. */
export function invisibleFont(document: Pdf): mupdf.PDFObject {
  const name = (value: string) => document.newName(value);
  const everyGlyph = new Uint8Array(0x20000).map((_, index) => index % 2);
  const file = Uint8Array.from(atob(FONT), (char) => char.charCodeAt(0));
  const descendant = document.addObject({
    Type: name("Font"), Subtype: name("CIDFontType2"), BaseFont: name("GlyphLess"), DW: ADVANCE * 1000,
    CIDSystemInfo: { Registry: document.newString("Adobe"), Ordering: document.newString("Identity"), Supplement: 0 },
    CIDToGIDMap: document.addStream(everyGlyph, {}),
    FontDescriptor: document.addObject({
      Type: name("FontDescriptor"), FontName: name("GlyphLess"), Flags: 4, FontBBox: [0, -200, 500, 800], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 800, StemV: 80,
      FontFile2: document.addStream(file, { Length1: file.length }),
    }),
  });
  return document.addObject({ Type: name("Font"), Subtype: name("Type0"), BaseFont: name("GlyphLess"), Encoding: name("Identity-H"), DescendantFonts: [descendant], ToUnicode: document.addStream(UNICODE, {}) });
}

const number = (value: number): string => String(Number(value.toFixed(4)));
const RIGHT_TO_LEFT = /\p{Script=Arabic}|\p{Script=Hebrew}/u;

/** Write words over a page without showing them, so that they can be selected, copied and searched. */
export function addTextLayer(document: Pdf, page: mupdf.PDFPage, words: PlacedWord[], font: mupdf.PDFObject): void {
  if (!words.length) return;
  const toContent = mupdf.Matrix.invert(page.getTransform());
  const instructions = words.map(({ text, x, y, angle, width, size }) => {
    // Readers expect the letters in the order they are seen, from the left.
    const letters = RIGHT_TO_LEFT.test(text) ? Array.from(text).toReversed().join("") : text;
    const [cosine, sine] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
    const wide = width / (letters.length * ADVANCE);
    const matrix = mupdf.Matrix.concat([cosine * wide, sine * wide, sine * size, -cosine * size, x, y], toContent);
    const codes = Array.from({ length: letters.length }, (_, index) => letters.charCodeAt(index).toString(16).padStart(4, "0")).join("");
    return `${matrix.map(number).join(" ")} Tm <${codes}> Tj`;
  });
  const object = page.getObject();
  let resources = object.getInheritable("Resources");
  if (!resources.isDictionary()) resources = document.newDictionary();
  object.put("Resources", resources);
  if (!resources.get("Font").isDictionary()) resources.put("Font", {});
  resources.get("Font").put("GlyphLess", font);
  wrapContent(document, object, "", `q BT /GlyphLess 1 Tf 3 Tr\n${instructions.join("\n")}\nET Q\n`);
}

/** The words of a page and where they are. */
export function wordsOf(page: mupdf.PDFPage): PlacedWord[] {
  const [left, top] = page.getBounds();
  const words: PlacedWord[] = [];
  let word: PlacedWord | null = null, cosine = 1, sine = 0;
  page.toStructuredText("preserve-whitespace").walk({
    beginLine(_box, _mode, direction) { word = null; [cosine, sine] = direction; },
    onChar(text, [x, y], _font, _size, quad) {
      if (!text.trim()) { word = null; return; }
      if (!word) words.push(word = { text: "", x: x - left, y: y - top, angle: (Math.atan2(sine, cosine) * 180) / Math.PI, width: 0, size: Math.hypot(quad[4] - quad[0], quad[5] - quad[1]) });
      word.text += text;
      // Letters come in the order they are read: in Arabic, each one is on the left of the one before.
      const along = (corner: 4 | 6) => (quad[corner]! - left - word!.x) * cosine + (quad[corner + 1]! - top - word!.y) * sine;
      const start = Math.min(0, along(4), along(6)), end = Math.max(word.width, along(4), along(6));
      word.x += start * cosine;
      word.y += start * sine;
      word.width = end - start;
    },
  });
  return words.filter(({ width }) => width > 0);
}
