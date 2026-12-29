import { mupdf, unshared, type Pdf } from "./pdf";

/** What a page draws, read from its content streams, so that a letter or a picture is removed exactly, and nothing else. */

export type Matrix = mupdf.Matrix;
export type Rect = mupdf.Rect;

export class Name {
  constructor(readonly value: string) {}
}
export type Arg = number | string | Name | Uint8Array | Arg[] | Map<string, Arg>;

export interface Op {
  name: string;
  args: Arg[];
  start: number; // where it is written, with its arguments
  end: number;
}

/** A content stream as it is used once: a form drawn twice gives two of them. */
const TAKEN = "FontOfPage";

export interface Stream {
  bytes: Uint8Array;
  ops: Op[];
  resources: mupdf.PDFObject;
  form: mupdf.PDFObject | null; // null for the page itself
  parent: { stream: Stream; op: number } | null;
  lines: Map<number, Matrix>; // where each operator that moves the text puts it
  taken?: { font: number; settings: string }; // what a drawing writes with, when the page that shows it chose it
}

export interface Glyph {
  stream: Stream;
  op: number;
  part: number; // in the array of a TJ
  start: number; // in its string
  end: number;
  advance: number; // in thousandths of the font size, with the spacing after it
  x: number; // on the page as it is shown, from its top left
  y: number;
  size: number;
  font: number; // the number of its object
  hidden: boolean; // like the text that a scanner puts under its image
  opacity: number;
  stroke: number; // the width of the outline that makes it bold
  text: string; // empty when MuPDF does not draw it
  gid: number;
  at: Matrix; // of the text, in its stream
}

export interface Picture {
  stream: Stream;
  op: number;
  matrix: Matrix; // from the unit square to the page
  clip: Rect | null;
  box: Rect; // the visible part
  color: string; // of a stencil
  opacity: number;
}

/** A thin stroke, which may underline a text. */
export interface Stroke {
  stream: Stream;
  from: number;
  to: number;
  box: Rect;
  color: string;
}

/** A painted path or shade. */
export interface Paint {
  stream: Stream;
  op: number;
  box: Rect;
  points: [number, number][]; // on the page, none when it is made of plain rectangles
  pattern: mupdf.PDFObject | null;
}

/** A drawing that says how much is seen of what comes after it. */
export interface Mask {
  stream: Stream;
  name: string; // of the setting that chooses it
  form: mupdf.PDFObject;
  matrix: Matrix; // when it is chosen
}

export interface Content {
  masks: Mask[];
  paints: Paint[];
  streams: Stream[];
  glyphs: Glyph[];
  pictures: Picture[];
  strokes: Stroke[];
}

const SPACES = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITERS = new Set([...SPACES, ...[..."()<>[]{}/%"].map((character) => character.charCodeAt(0))]);
const ESCAPES: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };
const latin1 = new TextDecoder("latin1");
export const toBytes = (text: string): Uint8Array => Uint8Array.from(text, (character) => character.charCodeAt(0));

class Reader {
  at = 0;
  constructor(readonly bytes: Uint8Array) {}

  skipSpaces(): void {
    while (this.at < this.bytes.length) {
      if (this.bytes[this.at] === 37) while (this.at < this.bytes.length && this.bytes[this.at] !== 10 && this.bytes[this.at] !== 13) this.at++;
      else if (SPACES.has(this.bytes[this.at]!)) this.at++;
      else return;
    }
  }

  private word(): string {
    const start = this.at;
    while (this.at < this.bytes.length && !DELIMITERS.has(this.bytes[this.at]!)) this.at++;
    return latin1.decode(this.bytes.subarray(start, this.at));
  }

  private literal(): Uint8Array {
    const bytes: number[] = [];
    this.at++;
    for (let depth = 1; this.at < this.bytes.length; ) {
      let byte = this.bytes[this.at++]!;
      if (byte === 40) depth++;
      else if (byte === 41 && !--depth) break;
      else if (byte === 13) { byte = 10; if (this.bytes[this.at] === 10) this.at++; }
      else if (byte === 92) {
        const next = this.bytes[this.at++]!;
        if (next === 13) { if (this.bytes[this.at] === 10) this.at++; continue; }
        if (next === 10) continue;
        if (next >= 48 && next < 56) {
          let code = next - 48;
          for (let digits = 1; digits < 3 && this.bytes[this.at]! >= 48 && this.bytes[this.at]! < 56; digits++) code = code * 8 + this.bytes[this.at++]! - 48;
          byte = code & 255;
        } else byte = ESCAPES[String.fromCharCode(next)] ?? next;
      }
      bytes.push(byte);
    }
    return Uint8Array.from(bytes);
  }

  private hexadecimal(): Uint8Array {
    const end = this.bytes.indexOf(62, this.at);
    const digits = latin1.decode(this.bytes.subarray(this.at + 1, end)).replace(/[^0-9a-f]/gi, "");
    this.at = end + 1;
    return Uint8Array.from((digits + "0").match(/../g) ?? [], (pair) => parseInt(pair, 16));
  }

  /** The next value, or an operator as a string. Undefined at the end. */
  next(): Arg | undefined {
    this.skipSpaces();
    if (this.at >= this.bytes.length) return undefined;
    const byte = this.bytes[this.at]!;
    if (byte === 47) {
      this.at++;
      return new Name(this.word().replace(/#([0-9a-f]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16))));
    }
    if (byte === 40) return this.literal();
    if (byte === 60 && this.bytes[this.at + 1] !== 60) return this.hexadecimal();
    if (byte === 60) {
      this.at += 2;
      const dictionary = new Map<string, Arg>();
      for (let key = this.next(); key !== undefined && key !== ">>"; key = this.next()) dictionary.set((key as Name).value, this.next()!);
      return dictionary;
    }
    if (byte === 62) { this.at += 2; return ">>"; }
    if (byte === 91) {
      this.at++;
      const list: Arg[] = [];
      for (let item = this.next(); item !== undefined && item !== "]"; item = this.next()) list.push(item);
      return list;
    }
    if (DELIMITERS.has(byte)) { this.at++; return String.fromCharCode(byte); }
    const word = this.word();
    return /^[+-]*[\d.]/.test(word) ? Number.parseFloat(word.replace(/^[+-]*(?=[+-])/, "")) || 0 : word;
  }

  /** The end of an inline image, whose data can hold anything. */
  skipImage(): void {
    this.at++;
    for (; this.at < this.bytes.length; this.at++) {
      if (this.bytes[this.at] !== 69 || this.bytes[this.at + 1] !== 73 || !SPACES.has(this.bytes[this.at - 1]!)) continue;
      const after = this.bytes.subarray(this.at + 2, this.at + 12);
      if ((!after.length || SPACES.has(after[0]!)) && after.every((byte) => (byte >= 32 && byte < 127) || SPACES.has(byte))) break;
    }
    this.at += 2;
  }
}

export function parse(bytes: Uint8Array): Op[] {
  const reader = new Reader(bytes);
  const ops: Op[] = [];
  let args: Arg[] = [];
  reader.skipSpaces();
  let start = reader.at;
  for (let arg = reader.next(); arg !== undefined; arg = reader.next()) {
    if (typeof arg !== "string" || ["true", "false", "null"].includes(arg)) { args.push(arg); continue; }
    if (arg === "ID") reader.skipImage();
    if (arg !== "BI") { // its keys are the arguments of the image that follows
      ops.push({ name: arg === "ID" ? "BI" : arg, args, start, end: reader.at });
      args = [];
      reader.skipSpaces();
      start = reader.at;
    }
  }
  return ops;
}

export const multiply = mupdf.Matrix.concat;
export const apply = ([a, b, c, d, e, f]: Matrix, x: number, y: number): [number, number] => [a * x + c * y + e, b * x + d * y + f];
export const around = (points: [number, number][]): Rect => {
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
export const cornersOf = ([x0, y0, x1, y1]: Rect): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
export const transformRect = (matrix: Matrix, rect: Rect): Rect => around(cornersOf(rect).map(([x, y]) => apply(matrix, x, y)));
export const intersect = (a: Rect, b: Rect | null): Rect => (b ? [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])] : a);

export const numbers = (object: mupdf.PDFObject): number[] => Array.from({ length: object.length }, (_, index) => object.get(index).asNumber());
const hex = (rgb: number[]): string => `#${rgb.map((share) => Math.round(255 * Math.min(1, Math.max(0, share))).toString(16).padStart(2, "0")).join("")}`;

function colorOf(args: Arg[]): string {
  const values = args.filter((arg) => typeof arg === "number");
  if (values.length === 1) return hex([values[0]!, values[0]!, values[0]!]);
  if (values.length === 3) return hex(values);
  if (values.length === 4) return hex(values.slice(0, 3).map((ink) => (1 - ink) * (1 - values[3]!)));
  return "#000000";
}

export interface Metrics {
  codes: (text: Uint8Array) => [start: number, end: number, code: number][];
  width: (code: number) => number; // in thousandths
}

const code16 = (text: Uint8Array): [number, number, number][] => Array.from({ length: text.length >> 1 }, (_, index) => [2 * index, 2 * index + 2, text[2 * index]! * 256 + text[2 * index + 1]!]);
const toNumber = (bytes: Uint8Array): number => bytes.reduce((sum, byte) => sum * 256 + byte, 0);

/** The codes of a composite font that brings its own character map. */
function readCharacterMap(data: Uint8Array): { codes: Metrics["codes"]; cid: (code: number) => number } {
  const spaces: { size: number; low: number; high: number }[] = [];
  const ranges: [low: number, high: number, cid: number][] = [];
  for (const { name, args } of parse(data)) {
    const list = args as [Uint8Array, Uint8Array, number];
    if (name === "endcodespacerange") for (let i = 0; i < args.length; i += 2) spaces.push({ size: (args[i] as Uint8Array).length, low: toNumber(args[i] as Uint8Array), high: toNumber(args[i + 1] as Uint8Array) });
    if (name === "endcidrange") for (let i = 0; i < args.length; i += 3) ranges.push([toNumber(list[i] as Uint8Array), toNumber(list[i + 1] as Uint8Array), list[i + 2] as number]);
    if (name === "endcidchar") for (let i = 0; i < args.length; i += 2) ranges.push([toNumber(args[i] as Uint8Array), toNumber(args[i] as Uint8Array), args[i + 1] as number]);
  }
  return {
    codes(text) {
      const found: [number, number, number][] = [];
      for (let start = 0; start < text.length; ) {
        const space = spaces.find(({ size, low, high }) => { const code = toNumber(text.subarray(start, start + size)); return code >= low && code <= high; });
        const end = start + (space?.size ?? 1);
        found.push([start, end, toNumber(text.subarray(start, end))]);
        start = end;
      }
      return found;
    },
    cid(code) {
      const range = ranges.find(([low, high]) => code >= low && code <= high);
      return range ? range[2] + code - range[0] : 0;
    },
  };
}

export function compositeMetrics(font: mupdf.PDFObject): Metrics & { cid: (code: number) => number } {
  const inner = font.get("DescendantFonts", 0), encoding = font.get("Encoding");
  const map = encoding.isStream() ? readCharacterMap(encoding.readStream().asUint8Array()) : { codes: code16, cid: (code: number) => code };
  const usual = inner.get("DW").isNumber() ? inner.get("DW").asNumber() : 1000;
  const widths = new Map<number, number>();
  const list = inner.get("W");
  for (let index = 0; index < list.length; ) {
    const first = list.get(index).asNumber(), second = list.get(index + 1);
    if (second.isArray()) {
      numbers(second).forEach((width, offset) => widths.set(first + offset, width));
      index += 2;
    } else {
      const width = list.get(index + 2).asNumber();
      for (let cid = first; cid <= second.asNumber(); cid++) widths.set(cid, width);
      index += 3;
    }
  }
  return { codes: map.codes, cid: map.cid, width: (code) => widths.get(map.cid(code)) ?? usual };
}

export function simpleMetrics(font: mupdf.PDFObject): Metrics {
  const codes = (text: Uint8Array): [number, number, number][] => Array.from(text, (code, index) => [index, index + 1, code]);
  const widths = font.get("Widths"), first = font.get("FirstChar").valueOf() as number;
  if (widths.isArray()) {
    const values = numbers(widths), missing = font.get("FontDescriptor", "MissingWidth");
    const unit = font.get("Subtype").asName() === "Type3" ? 1000 * font.get("FontMatrix", 0).asNumber() : 1;
    return { codes, width: (code) => (values[code - first] ?? (missing.isNumber() ? missing.asNumber() : 0)) * unit };
  }
  // One of the 14 fonts that every reader knows, so the PDF does not give its widths.
  const known = new mupdf.Font(font.get("BaseFont").asName());
  const letters = new TextDecoder("windows-1252");
  return { codes, width: (code) => 1000 * known.advanceGlyph(known.encodeCharacter(letters.decode(Uint8Array.of(code)))) };
}

/** The codes in a text of a font, or nothing when the font reads them in a way that is not known here. */
export function codesIn(font: mupdf.PDFObject): Metrics["codes"] | null {
  const encoding = font.get("Encoding"), isComposite = font.get("Subtype").toString() === "/Type0";
  if (!isComposite) return (text) => Array.from(text, (code, index) => [index, index + 1, code]);
  if (encoding.isStream() ? !encoding.get("UseCMap").isNull() || latin1.decode(encoding.readStream().asUint8Array()).includes("usecmap") : !/^\/Identity-[HV]$/.test(encoding.toString())) return null;
  return compositeMetrics(font).codes;
}

interface State {
  matrix: Matrix;
  clip: Rect | null;
  font: number;
  metrics: Metrics | null;
  size: number;
  letterSpacing: number;
  wordSpacing: number;
  stretch: number;
  leading: number;
  rise: number;
  mode: number;
  fill: string;
  stroke: string;
  opacity: number;
  lineWidth: number;
  fillPattern: mupdf.PDFObject | null;
  strokePattern: mupdf.PDFObject | null;
}

export function contentsOf(page: mupdf.PDFObject): Uint8Array {
  const contents = page.get("Contents");
  const parts = contents.isArray() ? Array.from({ length: contents.length }, (_, index) => contents.get(index)) : [contents];
  const buffer = new mupdf.Buffer();
  for (const part of parts) if (part.isStream()) { buffer.writeBuffer(part.readStream()); buffer.write("\n"); }
  return buffer.asUint8Array().slice();
}

/** Every letter that MuPDF draws, by its place. */
function trace(page: mupdf.PDFPage): Map<number, { x: number; y: number; gid: number; text: string }[]> {
  const places = new Map<number, { x: number; y: number; gid: number; text: string }[]>();
  const read = (text: mupdf.Text, matrix: Matrix) => {
    let last: { text: string } | undefined;
    text.walk({
      showGlyph(_font, own, gid, unicode) {
        if (gid < 0) { if (last) last.text += String.fromCodePoint(unicode); return; } // the rest of a ligature
        const [, , , , x, y] = multiply(own, matrix);
        const glyph = { x, y, gid, text: unicode > 0 ? String.fromCodePoint(unicode) : "\ufffd" }, key = placeOf(Math.round(x), Math.round(y));
        last = glyph;
        const here = places.get(key);
        if (here) here.push(glyph); else places.set(key, [glyph]);
      },
    });
  };
  const device = new mupdf.Device({
    fillText: read,
    strokeText: (text, _, matrix) => read(text, matrix),
    clipText: read,
    clipStrokeText: (text, _, matrix) => read(text, matrix),
    ignoreText: read,
  });
  page.runPageContents(device, mupdf.Matrix.identity);
  device.close();
  return places;
}

/** The square of a page, one point wide, where things are kept to find them by their place. Two far squares can have the same number: the distance tells them apart. */
export const placeOf = (column: number, row: number): number => 4096 * column + row;

export function nearby<T extends { x: number; y: number }>(places: Map<number, T[]>, x: number, y: number, distance: number): T[] {
  const found: T[] = [], left = Math.round(x) - 1, top = Math.round(y) - 1;
  for (let column = left; column <= left + 2; column++) {
    for (let row = top; row <= top + 2; row++) {
      const here = places.get(placeOf(column, row));
      if (here) for (const item of here) if (Math.hypot(item.x - x, item.y - y) < distance) found.push(item);
    }
  }
  return found;
}

export function readContent(document: Pdf, page: mupdf.PDFPage): Content {
  const found: Content = { masks: [], paints: [], streams: [], glyphs: [], pictures: [], strokes: [] };
  const metrics = new Map<number, Metrics>();
  const places = trace(page);

  function loadMetrics(font: mupdf.PDFObject): Metrics {
    const number = font.asIndirect(), known = metrics.get(number);
    if (known && number) return known;
    const read = font.get("Subtype").asName() === "Type0" ? compositeMetrics(font) : simpleMetrics(font);
    metrics.set(number, read);
    return read;
  }

  function run(stream: Stream, initial: State, depth: number): void {
    found.streams.push(stream);
    const { resources } = stream;
    let state = { ...initial };
    const saved: State[] = [];
    let line: Matrix = mupdf.Matrix.identity, text: Matrix = line;
    let path: { from: number; to: number; points: [number, number][] }[] = [];
    let clipping = false;

    const patternOf = (args: Arg[]) => { const name = args.at(-1); return name instanceof Name ? resources.get("Pattern", name.value) : null; };
    let at = 0;
    const move = (x: number, y: number) => { line = multiply([1, 0, 0, 1, x, y], line); text = line; stream.lines.set(at, line); };
    const advance = (thousandths: number) => { text = multiply([1, 0, 0, 1, (thousandths / 1000) * state.size * state.stretch, 0], text); };

    function show(string: Uint8Array, op: number, part: number): void {
      if (!state.metrics || !state.size) return;
      if (stream.form && !stream.taken) {
        const { font, size, letterSpacing, wordSpacing, stretch, rise, mode } = initial, isSame = font && font === state.font && size === state.size;
        const kept = ([[letterSpacing, state.letterSpacing, 0, "Tc"], [wordSpacing, state.wordSpacing, 0, "Tw"], [100 * stretch, 100 * state.stretch, 100, "Tz"], [rise, state.rise, 0, "Ts"], [mode, state.mode, 0, "Tr"]] as const).filter(([before, now, usual]) => before === now && before !== usual);
        if (isSame || kept.length) stream.taken = { font: isSame ? font : 0, settings: [...(isSame ? [`/${TAKEN} ${writeArg(size)} Tf`] : []), ...kept.map(([value, , , name]) => `${writeArg(value)} ${name}`), ...(initial.leading ? [`${writeArg(initial.leading)} TL`] : [])].join(" ") };
      }
      for (const [start, end, code] of state.metrics.codes(string)) {
        const place = multiply(text, state.matrix);
        const [x, y] = apply(place, 0, state.rise);
        const size = Math.abs(state.size) * Math.hypot(place[2], place[3]);
        const spacing = state.letterSpacing + (end - start === 1 && code === 32 ? state.wordSpacing : 0);
        const width = state.metrics.width(code) + (1000 * spacing) / state.size;
        const [drawn] = nearby(places, x, y, 0.02 * size + 0.02);
        found.glyphs.push({
          stream, op, part, start, end, x, y, size, advance: width, font: state.font,
          hidden: state.mode === 3 || state.mode === 7, opacity: state.opacity,
          stroke: state.mode === 2 ? state.lineWidth * Math.hypot(state.matrix[0], state.matrix[1]) : 0,
          text: drawn?.text ?? "", gid: drawn?.gid ?? -1, at: text,
        });
        advance(width);
      }
    }

    function paint(op: number, fills: boolean, strokes: boolean): void {
      if ((fills || strokes) && path.length) {
        const points = path.flatMap((part) => part.points.map(([x, y]) => apply(state.matrix, x, y))), half = strokes ? (state.lineWidth * Math.hypot(state.matrix[0], state.matrix[1])) / 2 : 0, [x0, y0, x1, y1] = around(points);
        const plain = path.every(({ from }) => stream.ops[from]!.name === "re");
        found.paints.push({ stream, op, box: intersect([x0 - half, y0 - half, x1 + half, y1 + half], state.clip), points: plain ? [] : points, pattern: (fills ? state.fillPattern : null) ?? (strokes ? state.strokePattern : null) });
      }
      if ((fills || strokes) && !clipping) {
        for (const { from, to, points } of path) {
          const box = around(points.map(([x, y]) => apply(state.matrix, x, y)));
          const half = strokes ? (state.lineWidth * Math.hypot(state.matrix[0], state.matrix[1])) / 2 : 0;
          const flat = box[3] - box[1] < box[2] - box[0];
          box[flat ? 1 : 0] -= half;
          box[flat ? 3 : 2] += half;
          if (Math.min(box[3] - box[1], box[2] - box[0]) < 3 && Math.max(box[3] - box[1], box[2] - box[0]) > 3) found.strokes.push({ stream, from, to, box, color: fills ? state.fill : state.stroke });
        }
      }
      if (clipping && path.length) state.clip = intersect(around(path.flatMap(({ points }) => points).map(([x, y]) => apply(state.matrix, x, y))), state.clip);
      path = [];
      clipping = false;
    }

    for (const [index, { name, args }] of stream.ops.entries()) {
      at = index;
      const values = args as number[];
      switch (name) {
        case "q": saved.push({ ...state }); break;
        case "Q": state = saved.pop() ?? state; break;
        case "cm": state.matrix = multiply(values as Matrix, state.matrix); break;
        case "w": state.lineWidth = values[0]!; break;
        case "g": case "rg": case "k": case "sc": case "scn": state.fill = colorOf(args); state.fillPattern = patternOf(args); break;
        case "G": case "RG": case "K": case "SC": case "SCN": state.stroke = colorOf(args); state.strokePattern = patternOf(args); break;
        case "gs": {
          const settings = resources.get("ExtGState", (args[0] as Name).value);
          if (!settings.isDictionary()) break;
          if (settings.get("SMask", "G").isStream()) found.masks.push({ stream, name: (args[0] as Name).value, form: settings.get("SMask", "G"), matrix: state.matrix });
          if (settings.get("ca").isNumber()) state.opacity = settings.get("ca").asNumber();
          if (settings.get("LW").isNumber()) state.lineWidth = settings.get("LW").asNumber();
          const font = settings.get("Font");
          if (font.isArray()) { state.font = font.get(0).asIndirect(); state.metrics = loadMetrics(font.get(0)); state.size = font.get(1).asNumber(); }
          break;
        }
        case "BT": line = text = mupdf.Matrix.identity; break;
        case "Tc": state.letterSpacing = values[0]!; break;
        case "Tw": state.wordSpacing = values[0]!; break;
        case "Tz": state.stretch = values[0]! / 100; break;
        case "TL": state.leading = values[0]!; break;
        case "Ts": state.rise = values[0]!; break;
        case "Tr": state.mode = values[0]!; break;
        case "Tf": {
          const font = resources.get("Font", (args[0] as Name).value);
          state.font = font.asIndirect();
          state.metrics = font.isDictionary() ? loadMetrics(font) : null;
          state.size = values[1]!;
          break;
        }
        case "Td": move(values[0]!, values[1]!); break;
        case "TD": state.leading = -values[1]!; move(values[0]!, values[1]!); break;
        case "Tm": line = text = values as Matrix; stream.lines.set(index, line); break;
        case "T*": move(0, -state.leading); break;
        case "Tj": show(args[0] as Uint8Array, index, 0); break;
        case "'": move(0, -state.leading); show(args[0] as Uint8Array, index, 0); break;
        case '"': state.wordSpacing = values[0]!; state.letterSpacing = values[1]!; move(0, -state.leading); show(args[2] as Uint8Array, index, 0); break;
        case "TJ": (args[0] as Arg[]).forEach((part, number) => (typeof part === "number" ? advance(-part) : show(part as Uint8Array, index, number))); break;
        case "m": path.push({ from: index, to: index, points: [[values[0]!, values[1]!]] }); break;
        case "re": path.push({ from: index, to: index, points: cornersOf([values[0]!, values[1]!, values[0]! + values[2]!, values[1]! + values[3]!]) }); break;
        case "l": case "c": case "v": case "y": case "h": {
          const last = path.at(-1);
          if (!last) break;
          last.to = index;
          for (let i = 0; i < values.length; i += 2) last.points.push([values[i]!, values[i + 1]!]);
          break;
        }
        case "W": case "W*": clipping = true; break;
        case "n": paint(index, false, false); break;
        case "f": case "F": case "f*": paint(index, true, false); break;
        case "S": case "s": paint(index, false, true); break;
        case "B": case "B*": case "b": case "b*": paint(index, true, true); break;
        case "sh": found.paints.push({ stream, op: index, box: state.clip ?? page.getBounds(), points: [], pattern: null }); break;
        case "BI": picture(index); break;
        case "Do": {
          const object = resources.get("XObject", (args[0] as Name).value), kind = object.isStream() ? object.get("Subtype").asName() : "";
          if (kind === "Image") picture(index);
          if (kind === "Form" && depth < 12) {
            const own = object.get("Matrix"), matrix = own.isArray() ? multiply(numbers(own) as Matrix, state.matrix) : state.matrix;
            const box = object.get("BBox"), bytes = object.readStream().asUint8Array().slice(), inside = object.get("Resources");
            const clip = box.isArray() ? intersect(transformRect(matrix, numbers(box) as Rect), state.clip) : state.clip;
            run({ bytes, ops: parse(bytes), resources: inside.isDictionary() ? inside : resources, form: object, parent: { stream, op: index }, lines: new Map() }, { ...state, matrix, clip }, depth + 1);
          }
        }
      }
    }

    function picture(op: number): void {
      const box = intersect(transformRect(state.matrix, [0, 0, 1, 1]), state.clip);
      if (box[2] - box[0] > 0.5 && box[3] - box[1] > 0.5) found.pictures.push({ stream, op, matrix: state.matrix, clip: state.clip, box, color: state.fill, opacity: state.opacity });
    }
  }

  const bytes = contentsOf(page.getObject());
  const resources = page.getObject().getInheritable("Resources");
  run({ bytes, ops: parse(bytes), resources: resources.isDictionary() ? resources : document.newDictionary(), form: null, parent: null, lines: new Map() }, {
    matrix: page.getTransform(), clip: null, font: 0, metrics: null, size: 0, letterSpacing: 0, wordSpacing: 0, stretch: 1, leading: 0, rise: 0,
    mode: 0, fill: "#000000", stroke: "#000000", opacity: 1, lineWidth: 1, fillPattern: null, strokePattern: null,
  }, 0);
  return found;
}

export const hexString = (bytes: Uint8Array): string => `<${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}>`;

export function writeArg(arg: Arg): string {
  if (typeof arg === "number") return String(+arg.toFixed(5));
  if (typeof arg === "string") return arg;
  if (arg instanceof Name) return `/${arg.value.replace(/[^!-~]|[#()<>[\]{}/%]/g, (character) => `#${character.charCodeAt(0).toString(16).padStart(2, "0")}`)}`;
  if (arg instanceof Uint8Array) return hexString(arg);
  if (Array.isArray(arg)) return `[${arg.map(writeArg).join(" ")}]`;
  return `<<${[...arg].map(([key, value]) => `${writeArg(new Name(key))} ${writeArg(value)}`).join(" ")}>>`;
}

/** A text operator without some of its letters: the others stay exactly where they were. */
function withoutLetters({ name, args }: Op, gone: Glyph[]): string {
  const parts = name === "TJ" ? (args[0] as Arg[]) : [args.at(-1)!];
  const kept: Arg[] = parts.flatMap((part, number): Arg[] => {
    const here = gone.filter((glyph) => glyph.part === number);
    if (!(part instanceof Uint8Array) || !here.length) return [part];
    const pieces: Arg[] = [];
    let at = 0;
    for (const glyph of here) {
      if (glyph.start > at) pieces.push(part.subarray(at, glyph.start));
      pieces.push(-glyph.advance);
      at = glyph.end;
    }
    if (at < part.length) pieces.push(part.subarray(at));
    return pieces;
  });
  const before = name === "'" ? "T* " : name === '"' ? `${writeArg(args[0]!)} Tw ${writeArg(args[1]!)} Tc T* ` : "";
  return `${before}${writeArg(kept)} TJ`;
}

export interface Erased {
  glyphs: Set<Glyph>;
  pictures: Set<Picture>;
  strokes: Set<Stroke>;
  paints?: Paint[];
  /** What changes without going away, so that what is said of it in words goes. */
  touched?: { stream: Stream; op: number }[];
  /** Whether what stays must not tell how many letters went away, nor how wide each was. */
  isSecret?: boolean;
}

const MOVES = new Set(["Td", "TD", "Tm", "T*"]), SHOWS = new Set(["Tj", "TJ", "'", '"']), PAINTS = new Set(["S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "sh", "Do", "BI"]);
const FILLS = ["g", "rg", "k", "cs"], STROKES = ["G", "RG", "K", "CS"];
/** The settings that do nothing when one of these comes before the next letter. */
const REPLACED = new Map<string, string[]>([...["Tf", "Tc", "Tw", "Tz", "Ts", "Tr"].map((name): [string, string[]] => [name, [name]]), ...FILLS.map((name): [string, string[]] => [name, FILLS]), ...STROKES.map((name): [string, string[]] => [name, STROKES]), ...["sc", "scn"].map((name): [string, string[]] => [name, [...FILLS, "sc", "scn"]]), ...["SC", "SCN"].map((name): [string, string[]] => [name, [...STROKES, "SC", "SCN"]])]);

/** The texts of a stream without some letters, and without a sign of them: what follows a hole is placed on its own, so that the file only tells where the hole starts and ends. */
function withoutSigns({ ops, lines }: Stream, all: Glyph[], gone: Set<Glyph>, change: (op: number, text: string) => void): Set<number> {
  const byOp = Map.groupBy(all, ({ op }) => op), removed = new Set<number>(), place = (matrix: Matrix): string => `${matrix.map((value) => (Math.abs(value) < 1e-6 ? "0" : String(+value.toFixed(8)))).join(" ")} Tm`;
  for (let from = ops.findIndex(({ name }) => name === "BT"); from >= 0; from = ops.findIndex(({ name }, index) => index > from && name === "BT")) {
    const next = ops.findIndex(({ name }, index) => index > from && name === "ET"), to = next < 0 ? ops.length : next;
    if (!ops.slice(from, to).some((_, index) => byOp.get(from + index)?.some((glyph) => gone.has(glyph)))) continue;
    let waiting: Matrix | null = null, isAfterHole = false;
    for (let index = from + 1; index < to; index++) {
      const { name, args } = ops[index]!, line = lines.get(index);
      if (line) { waiting = line; isAfterHole = false; }
      if (MOVES.has(name)) change(index, name === "TD" ? `${writeArg(-(args[1] as number))} TL` : "");
      if (!SHOWS.has(name)) continue;
      const own = byOp.get(index) ?? [], pieces: string[] = name === '"' ? [`${writeArg(args[0]!)} Tw ${writeArg(args[1]!)} Tc`] : [], parts = name === "TJ" ? (args[0] as Arg[]) : [args.at(-1)!];
      if (own.length && own.every((glyph) => gone.has(glyph))) removed.add(index);
      if (!line && !waiting && !isAfterHole && !own.some((glyph) => gone.has(glyph))) continue;
      let run: Arg[] = [];
      const end = () => { while (typeof run.at(-1) === "number") run.pop(); if (run.length) pieces.push(`${writeArg(run)} TJ`); run = []; };
      parts.forEach((part, number) => {
        if (typeof part === "number") { if (run.length) run.push(part); else isAfterHole = true; return; } // the next letter knows its own place
        for (const glyph of own) {
          if (glyph.part !== number) continue;
          if (gone.has(glyph)) { end(); isAfterHole = true; continue; }
          if (isAfterHole || waiting) { end(); pieces.push(place(isAfterHole ? glyph.at : waiting!)); }
          isAfterHole = false;
          waiting = null;
          const bytes = (part as Uint8Array).subarray(glyph.start, glyph.end), last = run.at(-1);
          if (last instanceof Uint8Array && last.buffer === bytes.buffer && last.byteOffset + last.length === bytes.byteOffset) run[run.length - 1] = (part as Uint8Array).subarray(glyph.start - last.length, glyph.end); else run.push(bytes);
        }
      });
      if (typeof run.at(-1) === "number") isAfterHole = true;
      end();
      change(index, pieces.join(" "));
    }
  }
  return removed;
}

/** Forget what was set or opened for what was removed: it would still count the letters. Says whether something is still drawn. */
function tidy({ ops }: Stream, removed: Set<number>, change: (op: number, text: string) => void): boolean {
  const isDrawn = ({ name }: Op, index: number) => (PAINTS.has(name) || SHOWS.has(name)) && !removed.has(index);
  for (let from = 0; from < ops.length; from++) {
    let to = from;
    while (to < ops.length && !isDrawn(ops[to]!, to)) to++;
    const between = Array.from({ length: to - from }, (_, index) => from + index), open: number[] = [], idle = new Set<number>();
    from = to;
    if (!between.some((index) => removed.has(index))) continue;
    for (const index of between) {
      const { name } = ops[index]!;
      if (["q", "BT", "BDC", "BMC"].includes(name)) open.push(index);
      if (!["Q", "ET", "EMC"].includes(name)) continue;
      const start = open.pop();
      if (start === undefined) continue;
      const first = ops[start]!;
      if (name === "Q" && first.name === "q") for (let inner = start; inner <= index; inner++) { if (!["BDC", "BMC", "EMC", "MP", "DP"].includes(ops[inner]!.name)) idle.add(inner); }
      if (name === "ET" && first.name === "BT") for (let inner = start; inner <= index; inner++) { if (inner === start || inner === index || MOVES.has(ops[inner]!.name)) idle.add(inner); }
      if (name === "EMC" && (first.name === "BMC" || first.name === "BDC")) idle.add(start).add(index);
    }
    const later = new Set<string>();
    for (const index of between.toReversed()) {
      const { name } = ops[index]!;
      if (idle.has(index)) continue;
      if (name === "q" || name === "Q") later.clear();
      if (REPLACED.get(name)?.some((other) => later.has(other))) idle.add(index);
      later.add(name);
    }
    for (const index of idle) change(index, "");
  }
  return ops.some(isDrawn);
}

/** Rewrite a page without some of what it draws. Only the operators concerned change. */
export function erase(document: Pdf, page: mupdf.PDFObject, content: Content, erased: Erased): void {
  const changes = new Map<Stream, Map<number, string>>();
  const change = (stream: Stream, op: number, text: string) => {
    if (!changes.has(stream)) changes.set(stream, new Map());
    changes.get(stream)!.set(op, text);
  };
  for (const { stream, op } of erased.pictures) change(stream, op, "");
  for (const { stream, from, to } of erased.strokes) for (let op = from; op <= to; op++) change(stream, op, "");
  for (const { stream, op } of erased.paints ?? []) change(stream, op, stream.ops[op]!.name === "sh" ? "" : "n");
  const byOp = Map.groupBy(erased.glyphs, ({ stream }) => stream);
  const removed = new Map<Stream, Set<number>>();
  if (erased.isSecret) for (const [stream, glyphs] of Map.groupBy(content.glyphs, ({ stream }) => stream)) { if (byOp.has(stream)) removed.set(stream, withoutSigns(stream, glyphs, erased.glyphs, (op, text) => change(stream, op, text))); }
  else for (const [stream, glyphs] of byOp) {
    for (const [op, gone] of Map.groupBy(glyphs, (glyph) => glyph.op)) change(stream, op, withoutLetters(stream.ops[op]!, gone.sort((a, b) => a.part - b.part || a.start - b.start)));
  }
  for (const [stream, ops] of Map.groupBy([...erased.glyphs, ...(erased.paints ?? []), ...(erased.touched ?? [])], ({ stream }) => stream)) {
    // Some PDFs also say in words what a part of the page means. It goes away with any piece of it.
    for (const { op, number, says } of groupsAround(stream, new Set(ops.map(({ op }) => op)))) if (says && changes.get(stream)?.get(op) !== "") change(stream, op, `${writeArg(stream.ops[op]!.args[0]!)} ${number === null ? "<<>>" : `<</MCID ${number}>>`} BDC`);
  }
  const renamed = new Map<Stream, [name: string, form: mupdf.PDFObject][]>();
  // From the innermost: a form is written after the forms it draws, since it is found before them.
  for (const stream of content.streams.toReversed()) {
    // MuPDF forgets a font that is chosen just before a drawing: the drawing chooses it itself.
    const isTaken = erased.isSecret && !!stream.taken, mine = changes.get(stream) ?? (isTaken ? new Map<number, string>() : undefined);
    if (!mine) continue;
    const isEmpty = removed.has(stream) && !tidy(stream, removed.get(stream)!, (op, text) => change(stream, op, text));
    if (isEmpty && stream.form) { // one form can hold one letter
      const { stream: parent, op } = stream.parent!;
      change(parent, op, "");
      if (!removed.has(parent)) removed.set(parent, new Set());
      removed.get(parent)!.add(op);
      continue;
    }
    const buffer = new mupdf.Buffer();
    let at = 0;
    if (isTaken) buffer.write(`${stream.taken!.settings}\n`);
    for (const [op, text] of [...mine].sort(([a], [b]) => a - b)) {
      const { start, end } = stream.ops[op]!;
      if (start > at) buffer.writeBuffer(stream.bytes.slice(at, start));
      if (text || !erased.isSecret) { buffer.write(erased.isSecret ? `\n${text}` : text); at = end; } // even the spaces between them would count what went away
      else { if (start > at) buffer.write("\n"); at = stream.ops[op + 1]?.start ?? end; }
    }
    buffer.writeBuffer(stream.bytes.slice(at));
    const forms = renamed.get(stream);
    let { resources } = stream;
    if (forms) {
      resources = copyDictionary(document, resources);
      const objects = copyDictionary(document, resources.get("XObject"));
      for (const [name, form] of forms) objects.put(name, form);
      resources.put("XObject", objects);
    }
    if (isTaken && stream.taken!.font) {
      resources = copyDictionary(document, resources);
      const fonts = copyDictionary(document, resources.get("Font"));
      fonts.put(TAKEN, document.newIndirect(stream.taken!.font));
      resources.put("Font", fonts);
    }
    if (!stream.form) {
      page.put("Contents", document.addStream(buffer, {}));
      if (forms) page.put("Resources", resources);
      continue;
    }
    const dictionary = copyDictionary(document, stream.form);
    for (const key of ["Length", "Filter", "DecodeParms"]) dictionary.delete(key);
    dictionary.put("Resources", resources);
    const { stream: parent, op } = stream.parent!, name = `Edited${op}`;
    change(parent, op, `/${name} Do`);
    renamed.set(parent, [...(renamed.get(parent) ?? []), [name, document.addStream(buffer, dictionary)]]);
  }
}

const SILENT = new Set(["MCID", "Type", "Subtype", "BBox", "Attached", "Lang"]); // of a mark: they say nothing of the text

/** What a page says of its letters: for the ones that join or change, programs write next to them the words that they stand for. */
export function spokenIn(document: Pdf, { streams, glyphs }: Content): { text: string; glyphs: Glyph[] }[] {
  const byStream = Map.groupBy(glyphs, ({ stream }) => stream);
  return streams.flatMap((stream) => {
    const open: (string | null)[] = [], said = new Map<number, { text: string; glyphs: Glyph[] }>(), byOp = Map.groupBy(byStream.get(stream) ?? [], ({ op }) => op);
    let group: { text: string; glyphs: Glyph[] } | null = null;
    for (const [index, { name, args }] of stream.ops.entries()) {
      if (name === "BDC" || name === "BMC") {
        const given = args[1], inline = given instanceof Map ? given.get("ActualText") : undefined, listed = given instanceof Name ? stream.resources.get("Properties", given.value) : null;
        const text = inline instanceof Uint8Array ? document.newByteString(inline).asString() : listed?.isDictionary() && listed.get("ActualText").isString() ? listed.get("ActualText").asString() : null;
        open.push(text);
        if (text !== null) said.set(index, (group = { text, glyphs: [] }));
      } else if (name === "EMC") { if (open.pop() != null) group = null; }
      else if (group) group.glyphs.push(...(byOp.get(index) ?? []));
    }
    return [...said.values()].filter((one) => one.glyphs.length);
  });
}

/** The marked groups that hold any of these operators: their number in the structure of the document, and whether they say something in words. */
export function groupsAround(stream: Stream, wanted: Set<number>): { op: number; number: number | null; says: boolean }[] {
  const open: { op: number; wanted: boolean }[] = [], closed: typeof open = [];
  for (const [index, { name }] of stream.ops.entries()) {
    if (name === "BDC" || name === "BMC") open.push({ op: index, wanted: false });
    if (wanted.has(index)) for (const group of open) group.wanted = true;
    if (name === "EMC" && open.length) closed.push(open.pop()!);
  }
  return [...closed, ...open].filter((group) => group.wanted && stream.ops[group.op]!.name === "BDC").map(({ op }) => {
    const given = stream.ops[op]!.args[1], listed = given instanceof Name ? stream.resources.get("Properties", given.value) : null;
    const first = stream.ops[op]!.args[0], tag = first instanceof Name ? first.value : "", keys: string[] = given instanceof Map ? [...given.keys()] : [];
    if (listed?.isDictionary()) listed.forEach((_, key) => { keys.push(String(key)); });
    const number = given instanceof Map ? given.get("MCID") : listed?.isDictionary() && listed.get("MCID").isNumber() ? listed.get("MCID").asNumber() : undefined;
    return { op, number: typeof number === "number" ? number : null, says: tag !== "OC" && keys.some((key) => !SILENT.has(key)) };
  });
}

export function copyDictionary(document: Pdf, source: mupdf.PDFObject): mupdf.PDFObject {
  const copy = document.newDictionary();
  if (source.isDictionary() || source.isStream()) source.forEach((value, key) => copy.put(key, unshared(document, value)));
  return copy;
}
