import type { Rect } from "./edit-content";
import { mupdf } from "./pdf";
import type { Letter } from "./edit-traces";

/** Letters that the reader sees in a picture or a drawing, under the ones of the text: they go away by zones of the page, not letter by letter. */

export interface Ink {
  hidesText: boolean;
  has: (letter: Letter) => boolean; // whether there may be ink of a letter that is not text
  isHidden: (letter: Letter) => boolean; // whether the letter itself is not shown, as after text recognition
}

export const MARGIN = 0.25; // of the size of the letters: text recognition does not place them exactly
const placeOf = ([x, y]: mupdf.Point): string => `${Math.round(x)} ${Math.round(y)}`;

export function inkOn(page: mupdf.PDFPage): Ink {
  const pictures: Rect[] = [], hidden = new Set<string>();
  const place = (_image: mupdf.Image, [a, b, c, d, e, f]: mupdf.Matrix): void => { pictures.push([e + Math.min(0, a, c, a + c), f + Math.min(0, b, d, b + d), e + Math.max(0, a, c, a + c), f + Math.max(0, b, d, b + d)]); };
  const device = new mupdf.Device({ fillImage: place, fillImageMask: place, clipImageMask: place, ignoreText(text, [a, b, c, d, e, f]) { text.walk({ showGlyph: (_font, matrix) => { const [x, y] = [matrix[4], matrix[5]]; hidden.add(placeOf([a * x + c * y + e, b * x + d * y + f])); } }); } });
  page.run(device, mupdf.Matrix.identity);
  device.close();
  const isHidden = ({ origin }: Letter): boolean => hidden.has(placeOf(origin));
  const isOver = (letter: Letter): boolean => { const [x0, y0, x1, y1] = boxOf(letter); return pictures.some((box) => x0 < box[2] && box[0] < x1 && y0 < box[3] && box[1] < y1); };
  return { hidesText: hidden.size > 0, isHidden, has: (letter) => isHidden(letter) || isOver(letter) };
}

export const boxOf = ({ quad }: Letter): Rect => { const xs = [quad[0], quad[2], quad[4], quad[6]], ys = [quad[1], quad[3], quad[5], quad[7]]; return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
/** Where the ink of a letter can be. */
export const inkOf = (letter: Letter): Rect => { const [x0, y0, x1, y1] = boxOf(letter), more = MARGIN * letter.size; return [x0 - more, y0 - more, x1 + more, y1 + more]; };
const around = (a: Rect, b: Rect): Rect => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

const keysOf = (letters: Letter[]): Set<string> => new Set(letters.map(({ quad }) => quad.join()));

// The letters of these scripts are all as wide.
export const EVEN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

/** The whole words of the letters that are not shown: text recognition knows where a word is, not where each of its letters is. */
export function wholeWords(ordered: Letter[], chosen: Letter[], { isHidden }: Ink): Letter[] {
  const all = new Set(chosen), keys = keysOf(chosen);
  let word: Letter[] = [];
  const end = () => { if (word.some(({ quad }) => keys.has(quad.join()))) for (const letter of word) all.add(letter); word = []; };
  for (const letter of ordered) if (letter.isAdded || !letter.text.trim() || EVEN.test(letter.text) || !isHidden(letter)) end(); else word.push(letter);
  end();
  return [...all];
}

/** One zone for the chosen letters of each line, with no gap between them, from the places of these letters. Along a slanted line, the zones are steps that share a letter. */
export function bandsOf(ordered: Letter[], chosen: Letter[], place: (letter: Letter) => Rect): Rect[] {
  const bands: Rect[] = [], keys = keysOf(chosen), known = keysOf(ordered);
  let band: Rect | null = null, last: Rect | null = null;
  const end = () => { if (band) bands.push(band); band = null; };
  for (const letter of ordered) {
    if (letter.isAdded ? letter.text === "\n" : letter.text.trim() && !keys.has(letter.quad.join())) { end(); continue; }
    if (!letter.text.trim()) continue;
    const own = place(letter), next: Rect = band ? around(band, own) : own, across = Math.abs(letter.quad[6] - letter.quad[4]) >= Math.abs(letter.quad[7] - letter.quad[5]) ? 1 : 0;
    if (band && next[across + 2]! - next[across]! > own[across + 2]! - own[across]! + 0.2 * letter.size) { end(); band = around(last!, own); } else band = next;
    last = own;
  }
  end();
  // A letter drawn twice has only one place in the line.
  for (const letter of chosen) if (letter.text.trim() && !known.has(letter.quad.join())) bands.push(place(letter));
  return bands;
}
