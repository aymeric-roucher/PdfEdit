import { characterOf, checksum, latinAll, nameOfStandard, openType1, orderOf, readCharset, readChoices, readDictionary, readFont, readIndex, readMaps, runCompact, runType1, standardName, Writer, type Needs } from "./edit-outlines";
import { toBytes } from "./edit-content";

/** Font files with only some of their letters. What stays is copied as it was, and nothing tells which letters were there. */

export interface Shrunk {
  bytes: Uint8Array;
  lengths: number[]; // of the parts of a Type 1 font
  names: string[]; // of the letters, when the file gives them one
}

export interface Wanted {
  glyphs: number[]; // the new letters by their number: each one says which letter of the file it was, or -1 when nothing is drawn. The first one is 0.
  codes: Map<number, number> | null; // the only way to call the letters of a TrueType font by one byte codes, instead of what the file said
  rename: (name: string) => string;
}

const text = (bytes: Uint8Array): string => latinAll(bytes);
const join = (parts: Uint8Array[]): Uint8Array => { const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0)); let at = 0; for (const part of parts) { all.set(part, at); at += part.length; } return all; };
const count = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from) }, (_, index) => from + index);

/** A name that says which letter it is can stay. Others are often numbers in the order of the text, like "g12". */
export const isNameOfLetter = (name: string): boolean => name === ".notdef" || /[^\0-\x1f\ue000-\uf8ff]/.test(characterOf(name) ?? "");

export function shrink(bytes: Uint8Array, wanted: Wanted): Shrunk {
  const kind = text(bytes.subarray(0, 4));
  if (kind.startsWith("%!") || bytes[0] === 128) return shrinkType1(bytes, wanted);
  if (!/^(\0\x01\0\0|true|OTTO|ttcf)$/.test(kind)) return shrinkCompact(bytes, wanted);
  const small = { bytes: shrinkTrueType(bytes, wanted), lengths: [], names: [] };
  sameLetters(bytes, small.bytes, wanted.glyphs);
  return small;
}

/** What was written is read again. */
function sameLetters(before: Uint8Array, after: Uint8Array, glyphs: number[]): void {
  const [one, other] = [readFont(before), readFont(after)];
  for (const [to, from] of glyphs.entries()) if (from >= 0 && JSON.stringify([one.outline(from), one.width(from)]) !== JSON.stringify([other.outline(to), other.width(to)])) throw new RangeError("A letter would change.");
}

// TrueType, and what holds a compact font in the same way

const COPIED = ["cvt ", "fpgm", "prep"];

function shrinkTrueType(bytes: Uint8Array, wanted: Wanted): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), start = text(bytes.subarray(0, 4)) === "ttcf" ? view.getUint32(12) : 0, tables = new Map<string, Uint8Array>();
  for (const index of count(0, view.getUint16(start + 4))) { const at = start + 12 + 16 * index, from = view.getUint32(at + 8); tables.set(text(bytes.subarray(at, at + 4)), bytes.subarray(from, from + view.getUint32(at + 12))); }
  const table = (name: string): DataView => { const found = tables.get(name); if (!found) throw new RangeError(`This font has no table ${name}.`); return new DataView(found.buffer, found.byteOffset, found.byteLength); };
  const result = new Map<string, Uint8Array>(COPIED.flatMap((name) => { const own = tables.get(name); return own ? [[name, own]] : []; })), compact = tables.get("CFF ");
  const head = Uint8Array.from(tables.get("head")!), hhea = Uint8Array.from(tables.get("hhea")!), maxp = Uint8Array.from(tables.get("maxp")!), order = [...wanted.glyphs];
  const whole = new DataView(head.buffer);
  if (compact) result.set("CFF ", shrinkCompact(compact, wanted, true).bytes);
  else {
    const isLong = whole.getInt16(50) === 1, places = table("loca"), letters = tables.get("glyf")!, offset = (glyph: number) => (isLong ? places.getUint32(4 * glyph) : 2 * places.getUint16(2 * glyph));
    const ends = [0], parts: Uint8Array[] = [], box = [32767, 32767, -32768, -32768];
    for (const glyph of order) { // the parts of accented letters come after them
      const [from, to] = glyph < 0 ? [0, 0] : [offset(glyph), offset(glyph + 1)];
      if (to > from) {
        const letter = letters.slice(from, to), own = new DataView(letter.buffer);
        if (own.getInt16(0) < 0) for (let at = 10, flags = 32; flags & 32; at += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 64 ? 4 : flags & 128 ? 8 : 0)) {
          flags = own.getUint16(at);
          const part = own.getUint16(at + 2);
          own.setUint16(at + 2, order.includes(part) ? order.indexOf(part) : order.push(part) - 1);
        }
        parts.push(letter, new Uint8Array(-letter.length & 3));
        [2, 4, 6, 8].forEach((place, side) => { box[side] = Math[side < 2 ? "min" : "max"](box[side]!, own.getInt16(place)); });
      }
      ends.push(ends.at(-1)! + ((Math.max(0, to - from) + 3) & ~3));
    }
    result.set("glyf", join(parts)).set("loca", Uint8Array.from(new Writer().u32(...ends).bytes));
    whole.setInt16(50, 1);
    if (parts.length) box.forEach((value, side) => whole.setInt16(36 + 2 * side, value)); // it was the one of all the letters
  }
  whole.setUint32(8, 0);
  const metrics = table("hmtx"), long = table("hhea").getUint16(34), widths = new Writer();
  for (const glyph of order) widths.u16(...(glyph < 0 ? [0, 0] : [metrics.getUint16(4 * Math.min(glyph, long - 1)), metrics.getUint16(glyph < long ? 4 * glyph + 2 : 4 * long + 2 * (glyph - long))]));
  new DataView(hhea.buffer).setUint16(34, order.length);
  new DataView(maxp.buffer).setUint16(4, order.length);
  result.set("head", head).set("hhea", hhea).set("maxp", maxp).set("hmtx", Uint8Array.from(widths.bytes));
  const { codes, glyphs } = wanted;
  if (codes) result.set("cmap", writeMaps([{ platform: 1, encoding: 0, glyphs: [...codes] }, { platform: 3, encoding: 0, glyphs: [...codes].map(([code, glyph]) => [0xf000 + code, glyph]) }]));
  else {
    if (tables.has("cmap")) result.set("cmap", writeMaps(readMaps(table("cmap"), 0).map((map) => ({ ...map, glyphs: [...map.glyphs].flatMap(([code, glyph]) => (glyphs.includes(glyph) ? [[code, glyphs.indexOf(glyph)]] : [])) }))));
    if (tables.has("post")) result.set("post", namesOf(tables.get("post")!, order, glyphs.length));
  }

  const all = [...result].sort(([a], [b]) => (a < b ? -1 : 1)), power = 2 ** Math.floor(Math.log2(all.length)), top = new Writer().u8(...bytes.subarray(start, start + 4)).u16(all.length, 16 * power, Math.log2(power), 16 * (all.length - power)), body: Uint8Array[] = [];
  let at = 12 + 16 * all.length, adjustment = 0;
  for (const [name, own] of all) {
    if (name === "head") adjustment = at + 8;
    top.u8(...toBytes(name)).u32(checksum(own), at, own.length);
    body.push(own, new Uint8Array(-own.length & 3));
    at += (own.length + 3) & ~3;
  }
  const file = join([Uint8Array.from(top.bytes), ...body]);
  new DataView(file.buffer).setUint32(adjustment, (0xb1b0afba - checksum(file)) >>> 0);
  return file;
}

/** Each code on its own: ranges would show which ones are missing. */
function writeMaps(maps: { platform: number; encoding: number; glyphs: [number, number][] }[]): Uint8Array {
  const top = new Writer().u16(0, maps.length), parts: number[] = [];
  for (const { platform, encoding, glyphs } of maps) {
    top.u16(platform, encoding).u32(4 + 8 * maps.length + parts.length);
    const all = glyphs.sort(([a], [b]) => a - b), short = all.filter(([code]) => code < 0xffff), part = new Writer();
    if (platform === 1) { const codes = new Map(all); part.u16(0, 262, 0).u8(...count(0, 256).map((code) => { const glyph = codes.get(code) ?? 0; return glyph < 256 ? glyph : 0; })); }
    if (platform === 1 && all.some(([, glyph]) => glyph > 255)) { const codes = new Map(all); part.bytes.length = 0; part.u16(6, 10 + 512, 0, 0, 256, ...count(0, 256).map((code) => codes.get(code) ?? 0)); }
    if (platform !== 1 && all.length > short.length) part.u16(12, 0).u32(16 + 12 * all.length, 0, all.length, ...all.flatMap(([code, glyph]) => [code, code, glyph]));
    else if (platform !== 1) {
      const segments = short.length + 1, power = 2 ** Math.floor(Math.log2(segments));
      part.u16(4, 16 + 8 * segments, 0, 2 * segments, 2 * power, Math.log2(power), 2 * (segments - power), ...short.map(([code]) => code), 0xffff, 0, ...short.map(([code]) => code), 0xffff, ...short.map(([code, glyph]) => glyph - code), 1, ...short.map(() => 0), 0);
    }
    for (const byte of part.bytes) parts.push(byte);
  }
  return join([Uint8Array.from(top.bytes), Uint8Array.from(parts)]);
}

/** The names of the letters that stay, which some readers go by. */
function namesOf(post: Uint8Array, order: number[], own: number): Uint8Array {
  const view = new DataView(post.buffer, post.byteOffset, post.byteLength), result = new Writer().u8(...post.subarray(0, 32));
  if (view.getUint32(0) !== 0x20000) { result.bytes.splice(0, 4, 0, 3, 0, 0); return Uint8Array.from(result.bytes); }
  const names: string[] = [], mine: Uint8Array[] = [], length = view.getUint16(32);
  for (let at = 34 + 2 * length; at < post.length; at += 1 + post[at]!) names.push(text(post.subarray(at + 1, at + 1 + post[at]!)));
  result.u16(order.length, ...order.map((glyph, number) => {
    if (glyph < 0 || glyph >= length || number >= own) return 0;
    const place = view.getUint16(34 + 2 * glyph), name = names[place - 258] ?? "";
    return place < 258 ? place : 257 + mine.push(toBytes(isNameOfLetter(name) ? name : `g${number}`));
  }));
  return join([Uint8Array.from(result.bytes), ...mine.flatMap((name) => [Uint8Array.of(name.length), name])]);
}

// Compact fonts (CFF)

const integer = (value: number): number[] => [29, (value >> 24) & 255, (value >> 16) & 255, (value >> 8) & 255, value & 255];

/** A dictionary as it is written, with other numbers for some keys, always as long. Without the keys that have none. */
function rewritten(bytes: Uint8Array, changes: Map<number, number[] | null>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (let at = 0, start = 0; at < bytes.length; ) {
    const byte = bytes[at++]!;
    if (byte === 28) at += 2;
    else if (byte === 29) at += 4;
    else if (byte === 30) { while ((bytes[at]! & 15) !== 15 && bytes[at]! >> 4 !== 15) { if (at >= bytes.length) throw new RangeError("A number has no end."); at++; } at++; }
    else if (byte > 246) at++;
    if (byte > 21) continue;
    const key = byte === 12 ? 1200 + bytes[at++]! : byte, change = changes.get(key);
    if (change) parts.push(Uint8Array.from([...change.flatMap(integer), ...(key < 1200 ? [key] : [12, key - 1200])])); else if (change === undefined) parts.push(bytes.subarray(start, at));
    start = at;
  }
  return join(parts);
}

function writeIndex(items: Uint8Array[]): Uint8Array {
  if (!items.length) return Uint8Array.of(0, 0);
  let at = 1;
  return join([Uint8Array.from(new Writer().u16(items.length).u8(4).u32(1, ...items.map(({ length }) => (at += length))).bytes), ...items]);
}

const TEXTS = [0, 1, 2, 3, 4, 1200, 1221, 1222, 1238]; // the keys whose value is a text of the font

function shrinkCompact(bytes: Uint8Array, { glyphs, rename }: Wanted, isHeld = false): Shrunk {
  const labels = readIndex(bytes, bytes[2]!), tops = readIndex(bytes, labels.end), strings = readIndex(bytes, tops.end), shared = readIndex(bytes, strings.end), top = readDictionary(tops.items[0]!);
  const programs = readIndex(bytes, top.get(17)![0]!).items, isComposite = top.has(1230), place = top.get(15)?.[0] ?? 0, identifiers = readCharset(bytes, place, programs.length);
  if (!isComposite && (place === 1 || place === 2)) throw new RangeError("This font has a list of letters that is not known here.");
  const parts = isComposite ? readIndex(bytes, top.get(1236)![0]!).items : [tops.items[0]!], choices = isComposite ? readChoices(bytes, top.get(1237)![0]!, programs.length) : [];
  const privates = parts.map((part) => {
    const [size, start] = (readDictionary(part).get(18) ?? [0, 0]) as [number, number], own = bytes.subarray(start, start + size), local = readDictionary(own).get(19);
    return { own, local: local ? readIndex(bytes, start + local[0]!).items : [], used: new Set<number>() };
  });
  const everywhere = new Set<number>();
  for (const glyph of glyphs) {
    if (glyph < 0) continue;
    const { local, used: mine } = privates[choices[glyph] ?? 0]!, needs: Needs = { shared: everywhere, local: mine, letters: new Set() };
    runCompact(programs[glyph]!, shared.items, local, 0, 0, 1, needs);
    if (needs.letters.size) throw new RangeError("A letter is made of others."); // an old way, which compact fonts dropped
  }
  // The texts are listed again, for their order and their number to say nothing: first the ones about the font, then the names of its letters.
  const texts: Uint8Array[] = [], moved = (identifier: number): number => (identifier < 391 ? identifier : 390 + texts.push(strings.items[identifier - 391]!));
  const listed = (own: Uint8Array): Map<number, number[]> => new Map([...readDictionary(own)].flatMap(([key, values]): [number, number[]][] => (TEXTS.includes(key) ? [[key, [moved(values[0]!)]]] : key === 1230 ? [[key, [moved(values[0]!), moved(values[1]!), values[2]!]]] : [])));
  const said = listed(tops.items[0]!), saidOf = isComposite ? parts.map(listed) : [], names = [".notdef"];
  const charset = new Writer().u8(0).u16(...glyphs.slice(1).map((glyph, index) => {
    if (isComposite) return index + 1;
    const identifier = glyph < 0 ? 0 : identifiers[glyph]!, name = identifier < 391 ? nameOfStandard(identifier) : text(strings.items[identifier - 391]!), isKept = name !== undefined && isNameOfLetter(name) && !names.includes(name);
    names.push(isKept ? name : `g${index + 1}`);
    return isKept && identifier < 391 ? identifier : 390 + texts.push(toBytes(names.at(-1)!));
  }));
  const blank = (items: Uint8Array[], needed: Set<number>) => items.map((item, index) => (needed.has(index) ? item : Uint8Array.of(11)));
  const sections: [key: number, bytes: Uint8Array][] = [
    [15, Uint8Array.from(charset.bytes)], ...(isComposite ? [[1237, Uint8Array.from([0, ...glyphs.map((glyph) => choices[glyph] ?? 0)])] as [number, Uint8Array]] : []),
    [17, writeIndex(glyphs.map((glyph) => programs[glyph] ?? Uint8Array.of(14)))],
  ];
  const owned = privates.map(({ own, local, used: mine }) => { const { length } = rewritten(own, new Map([[19, [0]]])); return { length, bytes: join([rewritten(own, new Map([[19, [length]]])), ...(local.length ? [writeIndex(blank(local, mine))] : [])]) }; });

  const build = (offsets: Map<number, number[] | null>, places: number[]): { start: number; before: Uint8Array; after: Uint8Array } => {
    const before = join([bytes.subarray(0, bytes[2]), writeIndex(labels.items.map((name) => toBytes(rename(text(name))))), writeIndex([rewritten(tops.items[0]!, offsets)]), writeIndex(texts), writeIndex(blank(shared.items, everywhere))]);
    const listed = isComposite ? writeIndex(parts.map((part, index) => rewritten(part, new Map([...saidOf[index]!, [18, [owned[index]!.length, places[index]!]]])))) : new Uint8Array();
    return { start: before.length, before, after: listed };
  };
  const zeros = new Map<number, number[] | null>([...said, ...sections.map(([key]): [number, number[]] => [key, [0]]), ...(isComposite ? [[1236, [0]] as [number, number[]]] : [[18, [0, 0]] as [number, number[]]]), [16, null]]);
  if (!top.has(15)) throw new RangeError("This font does not list its letters.");
  let at = build(zeros, parts.map(() => 0)).start;
  const offsets = new Map(zeros);
  for (const [key, own] of sections) { offsets.set(key, [at]); at += own.length; }
  if (isComposite) { offsets.set(1236, [at]); at += build(zeros, parts.map(() => 0)).after.length; }
  const starts = owned.map((own) => { const start = at; at += own.bytes.length; return start; });
  if (!isComposite) offsets.set(18, [owned[0]!.length, starts[0]!]);
  const { before, after } = build(offsets, starts);
  const file = join([before, ...sections.map(([, own]) => own), after, ...owned.map(({ bytes: own }) => own)]);
  sameLetters(bytes, file, glyphs);
  return { bytes: file, lengths: [], names: isComposite || isHeld ? [] : names };
}

// Type 1

/** The cipher of Type 1 fonts, the other way. */
function encrypt(bytes: Uint8Array, key: number): Uint8Array {
  let state = key;
  return bytes.map((byte) => { const coded = byte ^ (state >> 8); state = ((coded + state) * 52845 + 22719) & 0xffff; return coded; });
}

function shrinkType1(data: Uint8Array, { glyphs, rename }: Wanted): Shrunk {
  const { text: clear, body, inside, skip, programs } = openType1(data), order = orderOf(programs), byName = new Map(order), subroutines: Uint8Array[] = [], needs: Needs = { shared: new Set(), local: new Set([0, 1, 2, 3]), letters: new Set() };
  for (const { name, number, code } of programs) if (name === null) subroutines[number] = code;
  // The parts of accented letters are called by their name.
  const old = glyphs.map((glyph) => order[glyph]?.[0] ?? ""), parted = new Set<string>();
  for (const name of old) {
    if (byName.has(name)) runType1(byName.get(name)!, subroutines, (code) => byName.get(standardName(code)) ?? new Uint8Array(), 1, needs);
    for (const code of needs.letters) { const part = standardName(code); parted.add(part); if (!old.includes(part)) old.push(part); }
  }
  if (old[0] !== ".notdef" || old.some((name) => !byName.has(name)) || !inside.includes("/CharStrings")) throw new RangeError("A letter is missing.");
  const names = old.map((name, index) => (isNameOfLetter(name) || parted.has(name) ? name : `g${index}`));
  const parts: Uint8Array[] = [], letters = programs.filter(({ name }) => name !== null), first = letters[0]!.start;
  let at = 0;
  const copy = (to: number) => { parts.push(body.subarray(at, to)); at = to; };
  for (const { name, number, start, from, end } of programs) {
    if (name !== null || needs.local.has(number)) continue;
    copy(start);
    const empty = encrypt(Uint8Array.from([...new Uint8Array(skip), 11]), 4330);
    parts.push(toBytes(inside.slice(start, from).replace(/(\d+)(\s+\S+\s)$/, `${empty.length}$2`)), empty);
    at = end;
  }
  copy(inside.lastIndexOf("/CharStrings", first));
  parts.push(toBytes(inside.slice(at, first).replace(/\d+/, String(old.length))));
  const tail = (end: number): number => end + /^\s*(?:\|-|ND|noaccess\s+def|\S+)\s*/.exec(inside.slice(end, end + 40))![0].length;
  for (const [index, name] of old.entries()) {
    const { start, from, end } = letters.find((letter) => letter.name === name)!;
    parts.push(toBytes(`/${names[index]!}${inside.slice(start + 1 + name.length, from)}`), body.subarray(from, tail(end)));
  }
  at = tail(letters.at(-1)!.end);
  copy(body.length);
  const own = /\/FontName\s*\/(\S+)/.exec(clear)?.[1];
  let top = clear.replace(/dup\s+\d+\s*\/\S+\s+put\s*/g, ""); // the PDF gives the codes
  if (own) top = top.replaceAll(own, rename(own));
  top = top.replace(/eexec\s*$/, "eexec\n");
  const hidden = encrypt(join([Uint8Array.of(0, 0, 0, 0), ...parts]), 55665), head = toBytes(top);
  // Read again, every letter has to be the same.
  const bytes = join([head, hidden]), again = new Map(orderOf(openType1(bytes).programs));
  for (const [index, name] of old.entries()) if (text(again.get(names[index]!) ?? new Uint8Array()) !== text(byName.get(name)!)) throw new RangeError("A letter would change.");
  return { bytes, lengths: [head.length, hidden.length, 0], names };
}
