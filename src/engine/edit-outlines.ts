import { parse } from "./edit-content";

/** Reads the letters of the three kinds of fonts that PDFs embed, and writes them as one TrueType font. */

export interface Point {
  x: number;
  y: number;
  on: boolean; // on the curve, or the control point of a quadratic curve
}
export type Outline = Point[][];

/** A font that letters can be taken from. */
export interface Source {
  label: string;
  em: number;
  glyph: (character: string) => number | undefined;
  outline: (glyph: number) => Outline;
  width: (glyph: number) => number;
}

export type FontFile = Omit<Source, "label" | "glyph"> & {
  names: Map<string, number>; // the characters that the file itself names
  code: (code: number) => number; // the glyph of a one byte code
  cid: (cid: number) => number; // the glyph of a number in a composite font
};

export const EM = 2048;
const ASCENT = Math.round(0.8 * EM);

const ACCENTS: Record<string, string> = {
  acute: "\u0301", grave: "\u0300", circumflex: "\u0302", tilde: "\u0303", dieresis: "\u0308", ring: "\u030a", cedilla: "\u0327", caron: "\u030c",
  macron: "\u0304", breve: "\u0306", ogonek: "\u0328", hungarumlaut: "\u030b", dotaccent: "\u0307", commaaccent: "\u0327",
};
// The characters that every CFF font can name with a number alone, in this order.
const STANDARD = [
  ..." !\"#$%&’()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_‘abcdefghijklmnopqrstuvwxyz{|}~",
  ..."¡¢£⁄¥ƒ§¤'“«‹›ﬁﬂ–†‡·¶•‚„”»…‰¿`´ˆ˜¯˘˙¨˚¸˝˛ˇ\u2014ÆªŁØŒºæıłøœß",
  ..."¹¬µ™Ð½±Þ¼÷¦°þ¾²®−ð×³©ÁÂÄÀÅÃÇÉÊËÈÍÎÏÌÑÓÔÖÒÕŠÚÛÜÙÝŸŽáâäàåãçéêëèíîïìñóôöòõšúûüùýÿž",
];
const NAMES = new Map(Object.entries({
  space: " ", exclam: "!", quotedbl: '"', numbersign: "#", dollar: "$", percent: "%", ampersand: "&", quoteright: "’", parenleft: "(", parenright: ")", asterisk: "*", plus: "+",
  comma: ",", hyphen: "-", period: ".", slash: "/", zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", colon: ":",
  semicolon: ";", less: "<", equal: "=", greater: ">", question: "?", at: "@", bracketleft: "[", backslash: "\\", bracketright: "]", asciicircum: "^", underscore: "_",
  quoteleft: "‘", braceleft: "{", bar: "|", braceright: "}", asciitilde: "~", exclamdown: "¡", cent: "¢", sterling: "£", fraction: "⁄", yen: "¥", florin: "ƒ", section: "§",
  currency: "¤", quotesingle: "'", quotedblleft: "“", guillemotleft: "«", guilsinglleft: "‹", guilsinglright: "›", endash: "–", dagger: "†", daggerdbl: "‡",
  periodcentered: "·", paragraph: "¶", bullet: "•", quotesinglbase: "‚", quotedblbase: "„", quotedblright: "”", guillemotright: "»", ellipsis: "…", perthousand: "‰",
  questiondown: "¿", emdash: "\u2014", AE: "Æ", ordfeminine: "ª", Lslash: "Ł", Oslash: "Ø", OE: "Œ", ordmasculine: "º", ae: "æ", dotlessi: "ı", lslash: "ł", oslash: "ø",
  oe: "œ", germandbls: "ß", logicalnot: "¬", mu: "µ", trademark: "™", Eth: "Ð", onehalf: "½", plusminus: "±", Thorn: "Þ", onequarter: "¼", divide: "÷", brokenbar: "¦",
  degree: "°", thorn: "þ", threequarters: "¾", registered: "®", minus: "−", eth: "ð", multiply: "×", copyright: "©", Euro: "€", onesuperior: "¹", twosuperior: "²", threesuperior: "³",
}));

// The Cyrillic letters, in the order of the numbers that older fonts give them, from afii10017.
const CYRILLIC = [..."АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯҐЂЃЄЅІЇЈЉЊЋЌЎ  абвгдеёжзийклмнопрстуфхцчшщъыьэюяґђѓєѕіїјљњћќў"];

/** The name of a letter that CFF fonts call by a number alone, for the ones that are known here. */
export function nameOfStandard(identifier: number): string | undefined {
  const character = STANDARD[identifier - 1];
  if (!character || /^[A-Za-z]$/.test(character)) return character;
  const known = [...NAMES].find(([, one]) => one === character)?.[0], [letter, accent] = character.normalize("NFD"), name = Object.entries(ACCENTS).find(([, one]) => one === accent)?.[0];
  return known ?? (name && `${letter}${name}`);
}

/** The character that a glyph name stands for: "eacute" is é, while "a.sc" is only a variant of a. */
export function characterOf(name: string): string | undefined {
  if (name.length === 1) return name;
  const known = NAMES.get(name);
  if (known) return known;
  const code = /^(?:uni([0-9A-F]{4})|u([0-9A-F]{4,6}))$/.exec(name);
  if (code) return String.fromCodePoint(parseInt((code[1] ?? code[2])!, 16));
  const older = Number(/^afii(\d{5})$/.exec(name)?.[1]);
  if (older) return older === 10145 ? "Џ" : older === 10193 ? "џ" : CYRILLIC[older - 10017]?.trim() || undefined;
  const accent = ACCENTS[name.slice(1)], letter = accent && (name[0]! + accent).normalize("NFC");
  return letter?.length === 1 ? letter : undefined;
}

const mean = (a: number, b: number): number => (a + b) / 2;

/** Draws with cubic curves, and gives the quadratic ones of TrueType. */
class Pen {
  outline: Outline = [];
  x = 0;
  y = 0;
  constructor(private readonly tolerance: number) {}

  move(dx: number, dy: number): void {
    this.x += dx;
    this.y += dy;
    this.outline.push([{ x: this.x, y: this.y, on: true }]);
  }

  line(dx: number, dy: number): void {
    this.x += dx;
    this.y += dy;
    this.outline.at(-1)?.push({ x: this.x, y: this.y, on: true });
  }

  curve(dx1: number, dy1: number, dx2: number, dy2: number, dx3: number, dy3: number): void {
    const xs = [this.x, this.x + dx1, this.x + dx1 + dx2, this.x + dx1 + dx2 + dx3] as const;
    const ys = [this.y, this.y + dy1, this.y + dy1 + dy2, this.y + dy1 + dy2 + dy3] as const;
    const error = 0.0481 * Math.hypot(xs[3] - 3 * xs[2] + 3 * xs[1] - xs[0], ys[3] - 3 * ys[2] + 3 * ys[1] - ys[0]);
    const count = Math.max(1, Math.ceil(Math.cbrt(error / this.tolerance)));
    type Four = readonly [number, number, number, number];
    const at = ([a, b, c, d]: Four, t: number) => a * (1 - t) ** 3 + 3 * b * t * (1 - t) ** 2 + 3 * c * t * t * (1 - t) + d * t ** 3;
    const slope = ([a, b, c, d]: Four, t: number) => 3 * ((b - a) * (1 - t) ** 2 + 2 * (c - b) * t * (1 - t) + (d - c) * t * t);
    for (let step = 0; step < count; step++) {
      const from = step / count, to = (step + 1) / count;
      const control = (four: Four) => mean(at(four, from), at(four, to)) + (slope(four, from) - slope(four, to)) / (4 * count);
      this.outline.at(-1)?.push({ x: control(xs), y: control(ys), on: false }, { x: at(xs, to), y: at(ys, to), on: true });
    }
    [this.x, this.y] = [xs[3], ys[3]];
  }
}

const latin = (bytes: Uint8Array, at: number, length: number): string => String.fromCharCode(...bytes.subarray(at, at + length));
export const latinAll = (bytes: Uint8Array): string => { let text = ""; for (let at = 0; at < bytes.length; at += 8192) text += latin(bytes, at, 8192); return text; };

function readTrueType(bytes: Uint8Array): FontFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = latin(bytes, 0, 4) === "ttcf" ? view.getUint32(12) : 0;
  const tables = new Map<string, { at: number; length: number }>();
  for (let index = 0; index < view.getUint16(start + 4); index++) {
    const entry = start + 12 + 16 * index;
    tables.set(latin(bytes, entry, 4), { at: view.getUint32(entry + 8), length: view.getUint32(entry + 12) });
  }
  const table = (name: string) => tables.get(name)?.at ?? NaN;
  const maps = tables.has("cmap") ? readMaps(view, table("cmap")) : [];
  const unicode = maps.find(({ platform, encoding }) => (platform === 3 && (encoding === 1 || encoding === 10)) || platform === 0);
  const names = new Map([...(unicode?.glyphs ?? [])].map(([code, glyph]) => [String.fromCodePoint(code), glyph]));
  const symbols = maps.find(({ platform, encoding }) => platform === 3 && encoding === 0)?.glyphs, old = maps.find(({ platform }) => platform === 1)?.glyphs;
  const code = (value: number): number => symbols?.get(0xf000 + value) ?? symbols?.get(value) ?? old?.get(value) ?? 0;
  const compact = tables.get("CFF ");
  if (compact) return { ...readCompact(bytes.subarray(compact.at, compact.at + compact.length)), names, code };

  const long = view.getInt16(table("head") + 50) === 1, em = view.getUint16(table("head") + 18), count = view.getUint16(table("maxp") + 4), metrics = view.getUint16(table("hhea") + 34);
  const offset = (glyph: number) => (long ? view.getUint32(table("loca") + 4 * glyph) : 2 * view.getUint16(table("loca") + 2 * glyph));

  function outline(glyph: number, depth = 0): Outline {
    if (glyph >= count || offset(glyph) === offset(glyph + 1) || depth > 5) return [];
    let at = table("glyf") + offset(glyph);
    const contours = view.getInt16(at);
    at += 10;
    if (contours < 0) return compound(at, depth);
    const ends = Array.from({ length: contours }, (_, index) => view.getUint16(at + 2 * index));
    at += 2 * contours;
    at += 2 + view.getUint16(at);
    const total = (ends.at(-1) ?? -1) + 1, flags: number[] = [];
    while (flags.length < total) {
      const flag = bytes[at++]!;
      flags.push(flag);
      if (flag & 8) for (let again = bytes[at++]!; again > 0; again--) flags.push(flag);
    }
    const read = (short: number, same: number) => {
      let value = 0;
      return flags.map((flag) => {
        if (flag & short) value += flag & same ? bytes[at++]! : -bytes[at++]!;
        else if (!(flag & same)) { value += view.getInt16(at); at += 2; }
        return value;
      });
    };
    const xs = read(2, 16), ys = read(4, 32), points = flags.map((flag, index) => ({ x: xs[index]!, y: ys[index]!, on: Boolean(flag & 1) }));
    return ends.map((end, index) => points.slice((ends[index - 1] ?? -1) + 1, end + 1));
  }

  function compound(first: number, depth: number): Outline {
    const result: Outline = [];
    for (let at = first, flags = 32; flags & 32; ) {
      flags = view.getUint16(at);
      const part = outline(view.getUint16(at + 2), depth + 1);
      at += 4;
      let [dx, dy] = flags & 1 ? [view.getInt16(at), view.getInt16(at + 2)] : [view.getInt8(at), view.getInt8(at + 1)];
      at += flags & 1 ? 4 : 2;
      const share = () => { at += 2; return view.getInt16(at - 2) / 16384; };
      let [a, b, c, d] = [1, 0, 0, 1];
      if (flags & 8) a = d = share();
      else if (flags & 64) { a = share(); d = share(); }
      else if (flags & 128) { a = share(); b = share(); c = share(); d = share(); }
      if (!(flags & 2)) { // two points that have to meet
        const mine = result.flat()[dx & 0xffff]!, theirs = part.flat()[dy & 0xffff]!;
        [dx, dy] = [mine.x - a * theirs.x - c * theirs.y, mine.y - b * theirs.x - d * theirs.y];
      }
      result.push(...part.map((contour) => contour.map(({ x, y, on }) => ({ x: a * x + c * y + dx, y: b * x + d * y + dy, on }))));
    }
    return result;
  }
  return { em, names, code, cid: (cid) => cid, outline, width: (glyph) => view.getUint16(table("hmtx") + 4 * Math.min(glyph, metrics - 1)) };
}

export function readMaps(view: DataView, start: number): { platform: number; encoding: number; glyphs: Map<number, number> }[] {
  return Array.from({ length: view.getUint16(start + 2) }, (_, index) => {
    const entry = start + 4 + 8 * index, at = start + view.getUint32(entry + 4), glyphs = new Map<number, number>(), format = view.getUint16(at);
    if (format === 0) for (let code = 0; code < 256; code++) glyphs.set(code, view.getUint8(at + 6 + code));
    if (format === 6) for (let i = 0; i < view.getUint16(at + 8); i++) glyphs.set(view.getUint16(at + 6) + i, view.getUint16(at + 10 + 2 * i));
    if (format === 12) for (let group = at + 16; group < at + 16 + 12 * view.getUint32(at + 12); group += 12) {
      const first = view.getUint32(group);
      for (let code = first; code <= view.getUint32(group + 4); code++) glyphs.set(code, view.getUint32(group + 8) + code - first);
    }
    if (format === 4) {
      const size = view.getUint16(at + 6);
      for (let segment = at + 14; segment < at + 14 + size; segment += 2) {
        const end = view.getUint16(segment), first = view.getUint16(segment + size + 2), delta = view.getUint16(segment + 2 * size + 2), place = segment + 3 * size + 2, range = view.getUint16(place);
        for (let code = first; code <= end && code < 0xffff; code++) {
          const glyph = range ? view.getUint16(place + range + 2 * (code - first)) : code;
          if (glyph || !range) glyphs.set(code, (glyph + delta) & 0xffff);
        }
      }
    }
    for (const [code, glyph] of glyphs) if (!glyph) glyphs.delete(code);
    return { platform: view.getUint16(entry), encoding: view.getUint16(entry + 2), glyphs };
  });
}

export function readIndex(bytes: Uint8Array, start: number): { items: Uint8Array[]; end: number } {
  const count = bytes[start]! * 256 + bytes[start + 1]!;
  if (!count) return { items: [], end: start + 2 };
  const size = bytes[start + 2]!, data = start + 2 + size * (count + 1);
  const offset = (index: number) => bytes.subarray(start + 3 + size * index, start + 3 + size * (index + 1)).reduce((sum, byte) => sum * 256 + byte, 0);
  return { items: Array.from({ length: count }, (_, index) => bytes.subarray(data + offset(index), data + offset(index + 1))), end: data + offset(count) };
}

export function readDictionary(bytes: Uint8Array): Map<number, number[]> {
  const entries = new Map<number, number[]>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let values: number[] = [];
  for (let at = 0; at < bytes.length; ) {
    const byte = bytes[at++]!;
    if (byte < 22) { entries.set(byte === 12 ? 1200 + bytes[at++]! : byte, values); values = []; }
    else if (byte === 28) { values.push(view.getInt16(at)); at += 2; }
    else if (byte === 29) { values.push(view.getInt32(at)); at += 4; }
    else if (byte === 30) {
      let text = "";
      while (!text.endsWith("!")) { const pair = bytes[at++]!; for (const digit of [pair >> 4, pair & 15]) if (!text.endsWith("!")) text += [..."0123456789.", "e", "e-", "", "-", "!"][digit]!; }
      values.push(Number(text.slice(0, -1)));
    }
    else if (byte < 247) values.push(byte - 139);
    else if (byte < 251) values.push((byte - 247) * 256 + bytes[at++]! + 108);
    else values.push(-(byte - 251) * 256 - bytes[at++]! - 108);
  }
  return entries;
}

function readCompact(bytes: Uint8Array): FontFile {
  const top = readIndex(bytes, readIndex(bytes, bytes[2]!).end), strings = readIndex(bytes, top.end), shared = readIndex(bytes, strings.end).items;
  const font = readDictionary(top.items[0]!), programs = readIndex(bytes, font.get(17)![0]!).items, composite = font.has(1230);
  const parts = composite ? readIndex(bytes, font.get(1236)![0]!).items.map(readDictionary) : [font];
  const privates = parts.map((part) => {
    const [size, start] = (part.get(18) ?? [0, 0]) as [number, number], own = readDictionary(bytes.subarray(start, start + size)), local = own.get(19);
    return { local: local ? readIndex(bytes, start + local[0]!).items : [], usual: own.get(20)?.[0] ?? 0, nominal: own.get(21)?.[0] ?? 0 };
  });
  const choices = composite ? readChoices(bytes, font.get(1237)![0]!, programs.length) : [];
  const names = new Map<string, number>(), numbers = new Map<number, number>();
  readCharset(bytes, font.get(15)?.[0] ?? 0, programs.length).forEach((identifier, glyph) => {
    numbers.set(identifier, glyph);
    if (composite || !identifier) return;
    const custom = strings.items[identifier - 391], character = identifier < 391 ? STANDARD[identifier - 1] : custom && characterOf(latinAll(custom));
    if (character && !names.has(character)) names.set(character, glyph);
  });
  const em = 1 / (font.get(1207) ?? parts[0]!.get(1207) ?? [0.001])[0]!;
  const read = (glyph: number) => { const { local, usual, nominal } = privates[choices[glyph] ?? 0]!; return runCompact(programs[glyph]!, shared, local, usual, nominal, em / 2000); };
  return {
    em, names, code: () => 0, cid: (cid) => (composite ? (numbers.get(cid) ?? 0) : cid),
    outline: (glyph) => (programs[glyph] ? read(glyph).outline : []), width: (glyph) => (programs[glyph] ? read(glyph).width : 0),
  };
}

export function readChoices(bytes: Uint8Array, start: number, count: number): number[] {
  if (!bytes[start]) return [...bytes.subarray(start + 1, start + 1 + count)];
  const short = (at: number) => bytes[at]! * 256 + bytes[at + 1]!, choices: number[] = [];
  for (let range = 0; range < short(start + 1); range++) {
    const at = start + 3 + 3 * range;
    for (let glyph = short(at); glyph < short(at + 3); glyph++) choices.push(bytes[at + 2]!);
  }
  return choices;
}

export function readCharset(bytes: Uint8Array, start: number, count: number): number[] {
  if (start < 3) return Array.from({ length: count }, (_, index) => index);
  const short = (at: number) => bytes[at]! * 256 + bytes[at + 1]!, identifiers = [0], format = bytes[start]!;
  for (let at = start + 1; identifiers.length < count; at += 2 + format) {
    const first = short(at), more = format === 0 ? 0 : format === 1 ? bytes[at + 2]! : short(at + 2);
    for (let offset = 0; offset <= more; offset++) identifiers.push(first + offset);
  }
  return identifiers;
}

/** What the program of a letter needs: other programs, and other letters by their standard code. */
export interface Needs {
  shared: Set<number>;
  local: Set<number>;
  letters: Set<number>;
}

type Six = [number, number, number, number, number, number];

export function runCompact(program: Uint8Array, shared: Uint8Array[], local: Uint8Array[], usual: number, nominal: number, tolerance: number, needs?: Needs): { outline: Outline; width: number } {
  const pen = new Pen(tolerance), stack: number[] = [], memory: number[] = [];
  let hints = 0, width: number | null = null;
  const bias = (list: Uint8Array[]) => (list.length < 1240 ? 107 : list.length < 33900 ? 1131 : 32768);
  const takeWidth = (extra: boolean) => { if (width === null) width = extra ? nominal + stack.shift()! : usual; };
  const curve = (from: number) => pen.curve(...(stack.slice(from, from + 6) as Six));

  /** Whether the letter is finished. */
  function run(code: Uint8Array): boolean {
    for (let at = 0; at < code.length; ) {
      const byte = code[at++]!;
      if (byte === 28) { stack.push(((code[at]! << 24) >> 16) | code[at + 1]!); at += 2; continue; }
      if (byte === 255) { stack.push(((code[at]! << 24) | (code[at + 1]! << 16) | (code[at + 2]! << 8) | code[at + 3]!) / 65536); at += 4; continue; }
      if (byte >= 251) { stack.push(-(byte - 251) * 256 - code[at++]! - 108); continue; }
      if (byte >= 247) { stack.push((byte - 247) * 256 + code[at++]! + 108); continue; }
      if (byte >= 32) { stack.push(byte - 139); continue; }
      const { length } = stack;
      switch (byte) {
        case 1: case 3: case 18: case 23: takeWidth(length % 2 === 1); hints += length >> 1; break;
        case 19: case 20: takeWidth(length % 2 === 1); hints += length >> 1; at += (hints + 7) >> 3; break;
        case 21: takeWidth(length > 2); pen.move(stack[0]!, stack[1]!); break;
        case 22: takeWidth(length > 1); pen.move(stack[0]!, 0); break;
        case 4: takeWidth(length > 1); pen.move(0, stack[0]!); break;
        case 5: for (let i = 0; i + 1 < length; i += 2) pen.line(stack[i]!, stack[i + 1]!); break;
        case 6: case 7: stack.forEach((value, index) => ((index % 2 === 0) === (byte === 6) ? pen.line(value, 0) : pen.line(0, value))); break;
        case 8: for (let i = 0; i + 5 < length; i += 6) curve(i); break;
        case 24: { let i = 0; for (; i + 7 < length; i += 6) curve(i); pen.line(stack[i]!, stack[i + 1]!); break; }
        case 25: { let i = 0; for (; i + 7 < length; i += 2) pen.line(stack[i]!, stack[i + 1]!); curve(i); break; }
        case 26: case 27: {
          let first = length % 4 ? stack.shift()! : 0;
          for (let i = 0; i + 3 < stack.length; i += 4, first = 0) {
            const [a, b, c, d] = stack.slice(i, i + 4) as [number, number, number, number];
            if (byte === 26) pen.curve(first, a, b, c, 0, d); else pen.curve(a, first, b, c, d, 0);
          }
          break;
        }
        case 30: case 31: {
          let flat = byte === 31;
          for (let i = 0; i + 3 < length; i += 4, flat = !flat) {
            const [a, b, c, d] = stack.slice(i, i + 4) as [number, number, number, number], last = length - i === 5 ? stack[i + 4]! : 0;
            if (flat) pen.curve(a, 0, b, c, last, d); else pen.curve(0, a, b, c, d, last);
          }
          break;
        }
        case 10: case 29: {
          const list = byte === 10 ? local : shared, index = stack.pop()! + bias(list), called = list[index];
          needs?.[byte === 10 ? "local" : "shared"].add(index);
          if (called && run(called)) return true;
          continue;
        }
        case 11: return false;
        case 14: takeWidth(length === 1 || length === 5); if (length > 3) for (const code of stack.slice(-2)) needs?.letters.add(code); return true;
        case 12: if (escape(code[at++]!)) break; continue;
      }
      stack.length = 0;
    }
    return false;
  }

  /** Whether the operator empties the stack. */
  function escape(byte: number): boolean {
    const s = stack, pop = () => s.pop()!;
    if (byte === 34) { pen.curve(s[0]!, 0, s[1]!, s[2]!, s[3]!, 0); pen.curve(s[4]!, 0, s[5]!, -s[2]!, s[6]!, 0); return true; }
    if (byte === 35) { curve(0); curve(6); return true; }
    if (byte === 36) { pen.curve(s[0]!, s[1]!, s[2]!, s[3]!, s[4]!, 0); pen.curve(s[5]!, 0, s[6]!, s[7]!, s[8]!, -(s[1]! + s[3]! + s[7]!)); return true; }
    if (byte === 37) {
      const dx = s[0]! + s[2]! + s[4]! + s[6]! + s[8]!, dy = s[1]! + s[3]! + s[5]! + s[7]! + s[9]!, flat = Math.abs(dx) > Math.abs(dy);
      curve(0);
      pen.curve(s[6]!, s[7]!, s[8]!, s[9]!, flat ? s[10]! : -dx, flat ? -dy : s[10]!);
      return true;
    }
    if (byte === 9) s.push(Math.abs(pop()));
    else if (byte === 10) s.push(pop() + pop());
    else if (byte === 11) s.push(-pop() + pop());
    else if (byte === 12) { const divisor = pop(); s.push(pop() / divisor); }
    else if (byte === 14) s.push(-pop());
    else if (byte === 18) pop();
    else if (byte === 20) { const place = pop(); memory[place] = pop(); }
    else if (byte === 21) s.push(memory[pop()] ?? 0);
    else if (byte === 24) s.push(pop() * pop());
    else if (byte === 27) s.push(s.at(-1)!);
    else if (byte === 28) s.push(pop(), pop());
    return false;
  }
  run(program);
  return { outline: pen.outline, width: width ?? usual };
}

/** Type 1 fonts hide their letters under a simple cipher. */
export function decrypt(bytes: Uint8Array, key: number, skip: number): Uint8Array {
  let state = key;
  return bytes.map((byte) => {
    const plain = byte ^ (state >> 8);
    state = ((byte + state) * 52845 + 22719) & 0xffff;
    return plain;
  }).subarray(skip);
}

/** The parts of a Type 1 font: what is in clear, then its programs, with their place in what is hidden. */
export function openType1(data: Uint8Array): { text: string; body: Uint8Array; inside: string; skip: number; programs: { name: string | null; number: number; start: number; from: number; end: number; code: Uint8Array }[] } {
  const bytes = data[0] === 128 ? withoutSegments(data) : data, text = latinAll(bytes);
  let start = text.indexOf("eexec") + 5;
  while ([9, 10, 13, 32].includes(bytes[start]!)) start++;
  let hidden = bytes.subarray(start);
  if (/^[0-9a-f\s]{8}/i.test(latin(hidden, 0, 8))) hidden = Uint8Array.from(latinAll(hidden).replace(/[^0-9a-f]/gi, "").match(/../g)!, (pair) => parseInt(pair, 16));
  const body = decrypt(hidden, 55665, 4), inside = latinAll(body), skip = Number(/\/lenIV\s+(\d+)/.exec(inside)?.[1] ?? 4);
  const programs: ReturnType<typeof openType1>["programs"] = [];
  const letters = inside.indexOf("/CharStrings"), program = /(?:dup\s+(\d+)|\/([^\s/{}()[\]<>%]+))\s+(\d+)\s+(?:RD|-\||\S+)\s/g;
  program.lastIndex = Math.max(0, inside.indexOf("/Subrs"));
  for (let match = program.exec(inside); match; match = program.exec(inside)) {
    const [, number, name, length] = match, from = program.lastIndex, end = from + Number(length);
    if (name !== undefined && match.index <= letters) { program.lastIndex = match.index + 1; continue; }
    const code = decrypt(body.subarray(from, end), 4330, skip);
    programs.push({ name: name ?? null, number: Number(number ?? -1), start: match.index, from, end, code });
    program.lastIndex = end;
  }
  return { text: text.slice(0, start), body, inside, skip, programs };
}

/** The letters of a Type 1 font, by their number. */
export function orderOf(programs: ReturnType<typeof openType1>["programs"]): [string, Uint8Array][] {
  const order = programs.flatMap(({ name, code }): [string, Uint8Array][] => (name === null ? [] : [[name, code]]));
  const blank = order.findIndex(([name]) => name === ".notdef");
  if (blank > 0) [order[0], order[blank]] = [order[blank]!, order[0]!]; // MuPDF swaps them, for it to be number 0
  return order;
}

function readType1(data: Uint8Array): FontFile {
  const { text, programs } = openType1(data), order = orderOf(programs), subroutines: Uint8Array[] = [];
  for (const { name, number, code } of programs) if (name === null) subroutines[number] = code;
  const matrix = /\/FontMatrix\s*\[\s*([\d.eE+-]+)/.exec(text), em = matrix ? 1 / Number(matrix[1]) : 1000;
  const names = new Map<string, number>(), byName = new Map(order.map(([name], glyph) => [name, glyph]));
  for (const [name, glyph] of byName) { const character = characterOf(name); if (character && !names.has(character)) names.set(character, glyph); }
  const read = (glyph: number) => runType1(order[glyph]![1], subroutines, (code) => order[byName.get(standardName(code)) ?? 0]![1], em / 2000);
  return { em, names, code: () => 0, cid: (cid) => cid, outline: (glyph) => (order[glyph] ? read(glyph).outline : []), width: (glyph) => (order[glyph] ? read(glyph).width : 0) };
}

/** The names of the parts of an accented letter, by their number. */
export function standardName(code: number): string {
  const accents: Record<number, string> = { 193: "grave", 194: "acute", 195: "circumflex", 196: "tilde", 197: "macron", 198: "breve", 199: "dotaccent", 200: "dieresis", 202: "ring", 203: "cedilla", 205: "hungarumlaut", 206: "ogonek", 207: "caron", 245: "dotlessi" };
  return accents[code] ?? String.fromCharCode(code);
}

export function withoutSegments(data: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  for (let at = 0; data[at] === 128 && data[at + 1]! < 3; ) {
    const length = data[at + 2]! + data[at + 3]! * 256 + data[at + 4]! * 65536;
    parts.push(data.subarray(at + 6, at + 6 + length));
    at += 6 + length;
  }
  return Uint8Array.from(parts.flatMap((part) => [...part]));
}

export function runType1(program: Uint8Array, subroutines: Uint8Array[], standard: (code: number) => Uint8Array, tolerance: number, needs?: Needs): { outline: Outline; width: number } {
  const pen = new Pen(tolerance), s: number[] = [], pushed: number[] = [];
  let width = 0, side = 0, flex: number[] | null = null;
  const move = (dx: number, dy: number) => { if (flex) flex.push(dx, dy); else pen.move(dx, dy); };

  function run(code: Uint8Array): boolean {
    for (let at = 0; at < code.length; ) {
      const byte = code[at++]!;
      if (byte === 255) { s.push((code[at]! << 24) | (code[at + 1]! << 16) | (code[at + 2]! << 8) | code[at + 3]!); at += 4; continue; }
      if (byte >= 251) { s.push(-(byte - 251) * 256 - code[at++]! - 108); continue; }
      if (byte >= 247) { s.push((byte - 247) * 256 + code[at++]! + 108); continue; }
      if (byte >= 32) { s.push(byte - 139); continue; }
      switch (byte) {
        case 13: side = s[0]!; width = s[1]!; pen.x += side; break;
        case 21: move(s[0]!, s[1]!); break;
        case 22: move(s[0]!, 0); break;
        case 4: move(0, s[0]!); break;
        case 5: pen.line(s[0]!, s[1]!); break;
        case 6: pen.line(s[0]!, 0); break;
        case 7: pen.line(0, s[0]!); break;
        case 8: pen.curve(...(s.slice(0, 6) as Six)); break;
        case 30: pen.curve(0, s[0]!, s[1]!, s[2]!, s[3]!, 0); break;
        case 31: pen.curve(s[0]!, 0, s[1]!, s[2]!, 0, s[3]!); break;
        case 10: { const index = s.pop()!, called = subroutines[index]; needs?.local.add(index); if (called && run(called)) return true; continue; }
        case 11: return false;
        case 14: return true;
        case 12: {
          const kind = code[at++]!;
          if (kind === 12) { const divisor = s.pop()!; s.push(s.pop()! / divisor); continue; }
          if (kind === 17) { s.push(pushed.pop() ?? 0); continue; }
          if (kind === 16) { routine(s.pop()!, s.pop()!); continue; }
          if (kind === 7) { side = s[0]!; width = s[2]!; pen.x += side; pen.y += s[1]!; }
          if (kind === 6) { // a letter and its accent
            const [accentSide, dx, dy, letter, accent] = s as [number, number, number, number, number], whole = width, origin = side;
            for (const [part, x, y] of [[letter, 0, 0], [accent, origin - accentSide + dx, dy]] as const) {
              s.length = 0;
              [pen.x, pen.y] = [x, y];
              needs?.letters.add(part);
              run(standard(part));
            }
            width = whole;
            return true;
          }
        }
      }
      s.length = 0;
    }
    return false;
  }

  function routine(number: number, count: number): void {
    const args = s.splice(s.length - count, count);
    if (number === 1) flex = [];
    else if (number === 0 && flex) {
      const [rx, ry, ax, ay, ...rest] = flex as [number, number, number, number, ...number[]];
      flex = null;
      pen.curve(rx + ax, ry + ay, ...(rest.slice(0, 4) as [number, number, number, number]));
      pen.curve(...(rest.slice(4, 10) as Six));
      pushed.push(args[2]!, args[1]!);
    } else if (number === 3) { needs?.local.add(args[0]!); pushed.push(3); }
    else if (number !== 2) pushed.push(...args.reverse());
  }
  run(program);
  return { outline: pen.outline, width };
}

export function readFont(bytes: Uint8Array): FontFile {
  const kind = latin(bytes, 0, 4);
  if (kind === "\0\x01\0\0" || kind === "true" || kind === "OTTO" || kind === "ttcf") return readTrueType(bytes);
  return kind.startsWith("%!") || bytes[0] === 128 ? readType1(bytes) : readCompact(bytes);
}

/** What the codes of a font mean, as the PDF says it. */
export function readMeanings(data: Uint8Array): Map<number, string> {
  const meanings = new Map<number, string>(), number = (bytes: Uint8Array) => bytes.reduce((sum, byte) => sum * 256 + byte, 0);
  const text = (bytes: Uint8Array, offset = 0) => {
    const units = Array.from({ length: bytes.length >> 1 }, (_, index) => bytes[2 * index]! * 256 + bytes[2 * index + 1]!);
    return String.fromCharCode(...units.map((unit, index) => (index === units.length - 1 ? unit + offset : unit)));
  };
  for (const { name, args } of parse(data)) {
    const list = args as Uint8Array[];
    if (name === "endbfchar") for (let i = 0; i + 1 < list.length; i += 2) meanings.set(number(list[i]!), text(list[i + 1]!));
    if (name === "endbfrange") for (let i = 0; i + 2 < list.length; i += 3) {
      const first = number(list[i]!), to = list[i + 2]! as Uint8Array | Uint8Array[];
      for (let code = first; code <= number(list[i + 1]!) && code < first + 65536; code++) {
        const meaning = Array.isArray(to) ? to[code - first] && text(to[code - first]!) : text(to, code - first);
        if (meaning) meanings.set(code, meaning);
      }
    }
  }
  return meanings;
}

/** A TrueType font with these characters, each one drawn as in the first source that has it. The characters that none has are left out. */
export function compose(name: string, sources: Source[], characters: Iterable<string>): Uint8Array {
  const glyphs: { outline: Outline; width: number; code: number }[] = [{ outline: [], width: 0, code: 0 }];
  for (const code of [...new Set(Array.from(characters, (character) => character.codePointAt(0)!))].sort((a, b) => a - b)) {
    const character = String.fromCodePoint(code), source = sources.find((candidate) => candidate.glyph(character) !== undefined);
    if (!source) continue;
    const glyph = source.glyph(character)!, scale = EM / source.em;
    const outline = source.outline(glyph).filter((contour) => contour.length > 1).map((contour) => contour.map(({ x, y, on }) => ({ x: Math.round(x * scale), y: Math.round(y * scale), on })));
    glyphs.push({ code, width: Math.round(source.width(glyph) * scale), outline });
  }
  return writeFont(name, glyphs);
}

export class Writer {
  bytes: number[] = [];
  u8(...values: number[]): this { for (const value of values) this.bytes.push(value & 255); return this; }
  u16(...values: number[]): this { for (const value of values) this.bytes.push((value >> 8) & 255, value & 255); return this; }
  u32(...values: number[]): this { for (const value of values) this.bytes.push((value >>> 24) & 255, (value >> 16) & 255, (value >> 8) & 255, value & 255); return this; }
}

export function checksum(bytes: ArrayLike<number>): number {
  let total = 0;
  for (let at = 0; at < bytes.length; at += 4) total = (total + (((bytes[at]! << 24) | ((bytes[at + 1] ?? 0) << 16) | ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0)) >>> 0)) >>> 0;
  return total;
}

function writeFont(name: string, glyphs: { outline: Outline; width: number; code: number }[]): Uint8Array {
  const letters = new Writer(), places = new Writer(), widths = new Writer(), whole = [0, 0, 0, 0] as [number, number, number, number];
  let points = 0, contours = 0;
  for (const { outline, width } of glyphs) {
    places.u32(letters.bytes.length);
    const all = outline.flat(), xs = all.map(({ x }) => x), ys = all.map(({ y }) => y);
    if (!all.length) { widths.u16(width, 0); continue; }
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
    widths.u16(width, box[0]);
    whole.splice(0, 4, Math.min(whole[0], box[0]), Math.min(whole[1], box[1]), Math.max(whole[2], box[2]), Math.max(whole[3], box[3]));
    points = Math.max(points, all.length);
    contours = Math.max(contours, outline.length);
    letters.u16(outline.length, ...box);
    let end = -1;
    for (const contour of outline) letters.u16((end += contour.length));
    letters.u16(0).u8(...all.map(({ on }) => Number(on)));
    letters.u16(...xs.map((x, index) => x - (xs[index - 1] ?? 0)), ...ys.map((y, index) => y - (ys[index - 1] ?? 0)));
    while (letters.bytes.length % 4) letters.u8(0);
  }
  places.u32(letters.bytes.length);

  const coded = glyphs.map(({ code }, glyph) => ({ code, glyph })).slice(1), short = coded.filter(({ code }) => code < 0xffff);
  const segments = short.length + 1, power = 2 ** Math.floor(Math.log2(segments));
  const map = new Writer().u16(0, 2, 3, 1).u32(20).u16(3, 10).u32(20 + 16 + 8 * segments);
  map.u16(4, 16 + 8 * segments, 0, 2 * segments, 2 * power, Math.log2(power), 2 * (segments - power));
  map.u16(...short.map(({ code }) => code), 0xffff, 0, ...short.map(({ code }) => code), 0xffff, ...short.map(({ code, glyph }) => glyph - code), 1, ...short.map(() => 0), 0);
  map.u16(12, 0).u32(16 + 12 * coded.length, 0, coded.length, ...coded.flatMap(({ code, glyph }) => [code, code, glyph]));

  const label = new Writer(), records = [1, 2, 3, 4, 6], zeros = (count: number) => Array<number>(count).fill(0), descent = EM - ASCENT;
  label.u16(0, records.length, 6 + 12 * records.length);
  for (const record of records) label.u16(3, 1, 0x409, record, 2 * name.length, 0);
  label.u16(...Array.from(name, (character) => character.charCodeAt(0)));
  const tables: [string, Writer][] = [
    ["OS/2", new Writer().u16(4, EM / 2, 400, 5, 0, ...zeros(11)).u8(...zeros(10)).u32(0, 0, 0, 0, 0x20202020)
      .u16(64, short[0]?.code ?? 0, short.at(-1)?.code ?? 0, ASCENT, -descent, 0, ASCENT, descent).u32(1, 0).u16(EM / 2, 0.7 * EM, 0, 32, 1)],
    ["cmap", map],
    ["glyf", letters],
    ["head", new Writer().u32(0x10000, 0x10000, 0, 0x5f0f3cf5).u16(3, EM).u32(0, 0, 0, 0).u16(...whole, 0, 8, 2, 1, 0)],
    ["hhea", new Writer().u32(0x10000).u16(ASCENT, -descent, 0, Math.max(...glyphs.map(({ width }) => width)), 0, 0, whole[2], 1, ...zeros(7), glyphs.length)],
    ["hmtx", widths],
    ["loca", places],
    ["maxp", new Writer().u32(0x10000).u16(glyphs.length, points, contours, 0, 0, 1, ...zeros(8))],
    ["name", label],
    ["post", new Writer().u32(0x30000, ...zeros(7))],
  ];
  const head = new Writer().u32(0x10000).u16(tables.length, 128, 3, 16 * tables.length - 128);
  let at = 12 + 16 * tables.length, adjustment = 0;
  for (const [tag, { bytes }] of tables) {
    if (tag === "head") adjustment = at + 8;
    head.u8(...Array.from(tag, (character) => character.charCodeAt(0))).u32(checksum(bytes), at, bytes.length);
    at += (bytes.length + 3) & ~3;
  }
  const file = new Uint8Array(at);
  file.set(head.bytes);
  at = head.bytes.length;
  for (const [, { bytes }] of tables) {
    file.set(bytes, at);
    at += (bytes.length + 3) & ~3;
  }
  new DataView(file.buffer).setUint32(adjustment, (0xb1b0afba - checksum(file)) >>> 0);
  return file;
}
