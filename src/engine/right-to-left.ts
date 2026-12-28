/** The reading of Arabic and Hebrew, which are drawn from right to left. */

export interface Placed {
  text: string;
  left: number;
  right: number;
}

export const RTL = /[\u0590-\u08ff]/; // Hebrew and Arabic
export const FORMS = /[\ufb1d-\ufdff\ufe70-\ufefc]/; // their letters as they look in a word
const MIRROR: Record<string, string> = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "«": "»", "»": "«", "<": ">", ">": "<" };
type Side = "right" | "left" | "number" | "";
const sideOf = (text: string): Side => (/\p{Nd}/u.test(text) ? "number" : RTL.test(text) ? "right" : /\p{L}/u.test(text) ? "left" : "");

/** Whether letters are read from right to left, or undefined when only signs and numbers are there. */
export function isRtl(glyphs: Placed[]): boolean | undefined {
  const sides = glyphs.map((glyph) => sideOf(glyph.text));
  const [right, left] = [sides.filter((side) => side === "right").length, sides.filter((side) => side === "left").length];
  return right || left ? right > left : undefined;
}

/** The glyphs of a line in the order of reading, from their order on the page: the reverse of what a program does to draw Arabic and Hebrew. */
export function inOrder<Glyph extends Placed>(glyphs: Glyph[], rtl: boolean): Glyph[] {
  if (!rtl && !glyphs.some((glyph) => RTL.test(glyph.text))) return glyphs;
  const sides = glyphs.map((glyph) => sideOf(glyph.text));
  /** After an Arabic letter, a sign beside a number is not a part of it: "2026-42" is drawn "42-2026" and "12%" is drawn "%12". */
  const isLoose = (index: number): boolean => {
    const strong = glyphs.slice(index + 1).find((glyph) => ["right", "left"].includes(sideOf(glyph.text)));
    return rtl && strong !== undefined && /[\u0600-\u08ff]/.test(strong.text);
  };
  for (const [index, { text }] of glyphs.entries()) {
    const [before, after] = [sides[index - 1] === "number", sides[index + 1] === "number"];
    const loose = /^[%€$£+\u2212-]$/.test(text) && isLoose(index);
    const joined = /^[.,:/+\u2212-]$/.test(text) && before && after && !loose;
    const sign = /^[+\u2212-]$/.test(text) && after && (!rtl || !glyphs[index - 1]?.text.trim());
    const unit = /^[%€$£]$/.test(text) && (loose ? text === "%" && before : before || after);
    // Some programs draw the sign that ends a sentence as a part of its last number.
    const ends = rtl && before && /^[.,:;]$/.test(text) && !glyphs[index + 1]?.text.trim();
    if (!sides[index] && (ends || joined || sign || unit)) sides[index] = "number";
  }
  const beside = (index: number, step: 1 | -1, numbers = false): Side => {
    for (let at = index + step; at >= 0 && at < glyphs.length && glyphs[at]!.text !== "\t"; at += step) if (sides[at] && (numbers || sides[at] !== "number")) return sides[at]!;
    return rtl ? "right" : "left";
  };
  // 0 for a text that goes to the right, 1 for one that goes to the left, 2 for a number or a foreign word in it.
  const levels = sides.map((side, index) => {
    if (side === "right") return 1;
    if (side === "left") return rtl ? 2 : 0;
    if (glyphs[index]!.text === "\t") return rtl ? 1 : 0;
    const [before, after] = [beside(index, -1), beside(index, 1)];
    if (rtl) return side || (before === "left" && beside(index, 1, true) !== "right" && beside(index, -1, true) !== "") ? 2 : 1;
    return before === "right" && after === "right" ? (side ? 2 : 1) : 0;
  });
  const read: Glyph[] = [];
  for (let from = 0; from < glyphs.length; ) {
    if (!levels[from]) { read.push(glyphs[from++]!); continue; }
    let to = from;
    while (levels[to]) to++;
    const turned: Glyph[] = [];
    for (let at = to - 1; at >= from; at--) {
      const end = at;
      while (levels[at] === 2 && at > from && levels[at - 1] === 2) at--;
      turned.push(...glyphs.slice(at, end + 1));
    }
    // A bracket is drawn turned, and most files say what is drawn.
    const brackets = turned.flatMap(({ text }) => (text === "(" || text === ")" ? [text] : []));
    const right = brackets.length > 1 && brackets.every((bracket, index) => bracket === "()"[index % 2]);
    read.push(...(right ? turned : turned.map((glyph) => (MIRROR[glyph.text] ? { ...glyph, text: MIRROR[glyph.text]! } : glyph))));
    from = to;
  }
  return read;
}

/** The glyphs from left to right, for a line with Arabic or Hebrew. MuPDF gives the letters of a word as they are read, and turns those of a sign that stands for several letters: the ones without width come before it. */
export function asDrawn<Glyph extends Placed>(glyphs: Glyph[]): Glyph[] {
  const signs: Glyph[] = [];
  let waiting = "";
  for (const [index, glyph] of glyphs.entries()) {
    const last = signs.at(-1), next = glyphs.slice(index + 1).find((other) => other.right - other.left > 0.01);
    const text = FORMS.test(glyph.text) ? glyph.text.normalize("NFKC") : glyph.text;
    if (last?.text.trim() && /^\p{M}/u.test(text)) last.text += text;
    else if (glyph.right - glyph.left > 0.01 || !RTL.test(text)) { signs.push({ ...glyph, text: text + waiting }); waiting = ""; }
    else if (next && Math.abs(next.right - glyph.left) < 0.05) waiting = text + waiting;
    else if (last) last.text += text;
  }
  return signs.toSorted((a, b) => a.left - b.left);
}
