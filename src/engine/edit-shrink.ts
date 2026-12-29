import { checksum, latinAll, openType1, orderOf, readCharset, readChoices, readDictionary, readFont, readIndex, readMaps, runCompact, runType1, standardName, Writer, type Needs } from "./edit-outlines";
import { toBytes } from "./edit-content";

/** Font files with only some of their letters. What stays is copied as it was, and nothing tells which letters were there. */

export interface Shrunk {
  bytes: Uint8Array;
  lengths: number[]; // of the parts of a Type 1 font
}

export interface Wanted {
  glyphs: Set<number>;
  isNumbered: boolean; // whether the PDF calls the letters by their number in the file, which cannot change then
  rename: (name: string) => string;
}

const text = (bytes: Uint8Array): string => latinAll(bytes);
const join = (parts: Uint8Array[]): Uint8Array => { const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0)); let at = 0; for (const part of parts) { all.set(part, at); at += part.length; } return all; };
const count = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from) }, (_, index) => from + index);

export function shrink(bytes: Uint8Array, wanted: Wanted): Shrunk {
  const kind = text(bytes.subarray(0, 4)), isType1 = kind.startsWith("%!") || bytes[0] === 128;
  const small = isType1 ? shrinkType1(bytes, wanted) : { bytes: /^(\0\x01\0\0|true|OTTO|ttcf)$/.test(kind) ? shrinkTrueType(bytes, wanted) : shrinkCompact(bytes, wanted), lengths: [] };
  if (/^(\0\x01\0\0|true)$/.test(kind)) sameLetters(bytes, small.bytes, [...wanted.glyphs].map((glyph) => [glyph, glyph]));
  return small;
}

/** What was written is read again. */
function sameLetters(before: Uint8Array, after: Uint8Array, glyphs: [before: number, after: number][]): void {
  const [one, other] = [readFont(before), readFont(after)];
  for (const [from, to] of glyphs) if (JSON.stringify([one.outline(from), one.width(from)]) !== JSON.stringify([other.outline(to), other.width(to)])) throw new RangeError("A letter would change.");
}

// TrueType, and what holds a compact font in the same way

const COPIED = ["cvt ", "fpgm", "prep"];

function shrinkTrueType(bytes: Uint8Array, wanted: Wanted): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), start = text(bytes.subarray(0, 4)) === "ttcf" ? view.getUint32(12) : 0, tables = new Map<string, Uint8Array>();
  for (const index of count(0, view.getUint16(start + 4))) { const at = start + 12 + 16 * index, from = view.getUint32(at + 8); tables.set(text(bytes.subarray(at, at + 4)), bytes.subarray(from, from + view.getUint32(at + 12))); }
  const table = (name: string): DataView => { const found = tables.get(name); if (!found) throw new RangeError(`This font has no table ${name}.`); return new DataView(found.buffer, found.byteOffset, found.byteLength); };
  const result = new Map<string, Uint8Array>(COPIED.flatMap((name) => { const own = tables.get(name); return own ? [[name, own]] : []; })), compact = tables.get("CFF ");
  const head = Uint8Array.from(tables.get("head")!), hhea = Uint8Array.from(tables.get("hhea")!), maxp = Uint8Array.from(tables.get("maxp")!), total = table("maxp").getUint16(4), kept = new Set([0, ...wanted.glyphs].filter((glyph) => glyph < total));
  const whole = new DataView(head.buffer);
  if (compact) result.set("CFF ", shrinkCompact(compact, { ...wanted, isNumbered: true }, true));
  else {
    const isLong = whole.getInt16(50) === 1, places = table("loca"), letters = tables.get("glyf")!, glyf = table("glyf"), offset = (glyph: number) => (isLong ? places.getUint32(4 * glyph) : 2 * places.getUint16(2 * glyph));
    for (const glyph of kept) { // the parts of accented letters come with them
      if (offset(glyph) >= offset(glyph + 1) || glyf.getInt16(offset(glyph)) >= 0) continue;
      for (let at = offset(glyph) + 10, flags = 32; flags & 32; at += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 64 ? 4 : flags & 128 ? 8 : 0)) { flags = glyf.getUint16(at); if (glyf.getUint16(at + 2) < total) kept.add(glyf.getUint16(at + 2)); }
    }
    const ends = [0], parts: Uint8Array[] = [], box = [32767, 32767, -32768, -32768];
    for (const glyph of count(0, Math.max(...kept) + 1)) {
      const from = offset(glyph), to = offset(glyph + 1), isDrawn = kept.has(glyph) && to > from;
      if (isDrawn) { parts.push(letters.subarray(from, to), new Uint8Array(-(to - from) & 3)); [2, 4, 6, 8].forEach((place, side) => { box[side] = Math[side < 2 ? "min" : "max"](box[side]!, glyf.getInt16(from + place)); }); }
      ends.push(ends.at(-1)! + (isDrawn ? (to - from + 3) & ~3 : 0));
    }
    result.set("glyf", join(parts)).set("loca", Uint8Array.from(new Writer().u32(...ends).bytes));
    whole.setInt16(50, 1);
    if (parts.length) box.forEach((value, side) => whole.setInt16(36 + 2 * side, value)); // it was the one of all the letters
  }
  whole.setUint32(8, 0);
  const last = compact ? total : Math.max(...kept) + 1, metrics = table("hmtx"), long = table("hhea").getUint16(34), widths = new Writer();
  for (const glyph of count(0, last)) widths.u16(...(kept.has(glyph) ? [metrics.getUint16(4 * Math.min(glyph, long - 1)), metrics.getUint16(glyph < long ? 4 * glyph + 2 : 4 * long + 2 * (glyph - long))] : [0, 0]));
  new DataView(hhea.buffer).setUint16(34, last);
  new DataView(maxp.buffer).setUint16(4, last);
  result.set("head", head).set("hhea", hhea).set("maxp", maxp).set("hmtx", Uint8Array.from(widths.bytes));
  if (!wanted.isNumbered) {
    if (tables.has("cmap")) result.set("cmap", writeMaps(readMaps(table("cmap"), 0).map((map) => ({ ...map, glyphs: [...map.glyphs].filter(([, glyph]) => wanted.glyphs.has(glyph)) }))));
    if (tables.has("post")) result.set("post", namesOf(tables.get("post")!, wanted.glyphs, last));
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
function namesOf(post: Uint8Array, kept: Set<number>, total: number): Uint8Array {
  const view = new DataView(post.buffer, post.byteOffset, post.byteLength), result = new Writer().u8(...post.subarray(0, 32));
  if (view.getUint32(0) !== 0x20000) { result.bytes.splice(0, 4, 0, 3, 0, 0); return Uint8Array.from(result.bytes); }
  const names: Uint8Array[] = [], mine: Uint8Array[] = [], length = view.getUint16(32);
  for (let at = 34 + 2 * length; at < post.length; at += 1 + post[at]!) names.push(post.subarray(at, at + 1 + post[at]!));
  result.u16(total, ...count(0, total).map((glyph) => {
    if (!kept.has(glyph) || glyph >= length) return 0;
    const own = view.getUint16(34 + 2 * glyph), name = names[own - 258];
    return own < 258 || !name ? Math.min(own, 257) : 257 + mine.push(name);
  }));
  return join([Uint8Array.from(result.bytes), ...mine]);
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

function shrinkCompact(bytes: Uint8Array, { glyphs, isNumbered, rename }: Wanted, isHeld = false): Uint8Array {
  const names = readIndex(bytes, bytes[2]!), tops = readIndex(bytes, names.end), strings = readIndex(bytes, tops.end), shared = readIndex(bytes, strings.end), top = readDictionary(tops.items[0]!);
  const programs = readIndex(bytes, top.get(17)![0]!).items, isComposite = top.has(1230), place = top.get(15)?.[0] ?? 0, identifiers = readCharset(bytes, place, programs.length);
  if (!isComposite && (place === 1 || place === 2)) throw new RangeError("This font has a list of letters that is not known here.");
  const parts = isComposite ? readIndex(bytes, top.get(1236)![0]!).items : [tops.items[0]!], choices = isComposite ? readChoices(bytes, top.get(1237)![0]!, programs.length) : [];
  const privates = parts.map((part) => {
    const [size, start] = (readDictionary(part).get(18) ?? [0, 0]) as [number, number], own = bytes.subarray(start, start + size), local = readDictionary(own).get(19);
    return { own, local: local ? readIndex(bytes, start + local[0]!).items : [], used: new Set<number>() };
  });
  // A PDF calls the letters of a composite font by their identifier, not by their place.
  const places = new Map(identifiers.map((identifier, glyph) => [identifier, glyph])), own = isComposite && !isHeld ? [...glyphs].map((glyph) => places.get(glyph) ?? 0) : [...glyphs];
  const used = new Set([0, ...own].filter((glyph) => glyph < programs.length)), everywhere = new Set<number>();
  for (const glyph of used) {
    const { local, used: mine } = privates[choices[glyph] ?? 0]!, needs: Needs = { shared: everywhere, local: mine, letters: new Set() };
    runCompact(programs[glyph]!, shared.items, local, 0, 0, 1, needs);
    if (needs.letters.size) throw new RangeError("A letter is made of others."); // an old way, which compact fonts dropped
  }
  // A letter that the PDF does not call by its number goes away with its place. The others leave an empty one.
  if (isHeld && isComposite && identifiers.some((identifier, glyph) => identifier !== glyph)) throw new RangeError("The numbers of the letters are not known for certain.");
  const isPlaced = isHeld || (isNumbered && !isComposite), kept = isPlaced ? count(0, programs.length) : [...used].sort((a, b) => a - b), texts = [...strings.items], called = new Set([...used].map((glyph) => identifiers[glyph]!));
  if (!isComposite) for (const [glyph, identifier] of identifiers.entries()) if (!used.has(glyph) && identifier > 390 && !called.has(identifier)) texts[identifier - 391] = new Uint8Array();
  const charset = new Writer().u8(0).u16(...kept.slice(1).map((glyph) => (used.has(glyph) || isComposite ? identifiers[glyph]! : 390 + texts.push(toBytes(`g${glyph}`)))));
  const encoding = top.get(16)?.[0] ?? 0, hasEncoding = encoding > 1 && !isPlaced && !isComposite;
  const blank = (items: Uint8Array[], needed: Set<number>) => items.map((item, index) => (needed.has(index) ? item : Uint8Array.of(11)));
  const sections: [key: number, bytes: Uint8Array][] = [
    [15, Uint8Array.from(charset.bytes)], ...(hasEncoding ? [[16, codesOf(bytes, encoding, kept, identifiers)] as [number, Uint8Array]] : []),
    ...(isComposite ? [[1237, Uint8Array.from([0, ...kept.map((glyph) => choices[glyph]!)])] as [number, Uint8Array]] : []), [17, writeIndex(kept.map((glyph) => (used.has(glyph) ? programs[glyph]! : Uint8Array.of(14))))],
  ];
  const owned = privates.map(({ own, local, used: mine }) => { const { length } = rewritten(own, new Map([[19, [0]]])); return { length, bytes: join([rewritten(own, new Map([[19, [length]]])), ...(local.length ? [writeIndex(blank(local, mine))] : [])]) }; });

  const build = (offsets: Map<number, number[] | null>, places: number[]): { start: number; before: Uint8Array; after: Uint8Array } => {
    const before = join([bytes.subarray(0, bytes[2]), writeIndex(names.items.map((name) => toBytes(rename(text(name))))), writeIndex([rewritten(tops.items[0]!, offsets)]), writeIndex(texts), writeIndex(blank(shared.items, everywhere))]);
    const listed = isComposite ? writeIndex(parts.map((part, index) => rewritten(part, new Map([[18, [owned[index]!.length, places[index]!]]])))) : new Uint8Array();
    return { start: before.length, before, after: listed };
  };
  const zeros = new Map<number, number[] | null>([...sections.map(([key]): [number, number[]] => [key, [0]]), ...(isComposite ? [[1236, [0]] as [number, number[]]] : [[18, [0, 0]] as [number, number[]]]), ...(hasEncoding || encoding < 2 ? [] : [[16, null] as [number, null]])]);
  if (!top.has(15)) throw new RangeError("This font does not list its letters.");
  let at = build(zeros, parts.map(() => 0)).start;
  const offsets = new Map(zeros);
  for (const [key, own] of sections) { offsets.set(key, [at]); at += own.length; }
  if (isComposite) { offsets.set(1236, [at]); at += build(zeros, parts.map(() => 0)).after.length; }
  const starts = owned.map((own) => { const start = at; at += own.bytes.length; return start; });
  if (!isComposite) offsets.set(18, [owned[0]!.length, starts[0]!]);
  const { before, after } = build(offsets, starts);
  const file = join([before, ...sections.map(([, own]) => own), after, ...owned.map(({ bytes: own }) => own)]);
  sameLetters(bytes, file, kept.flatMap((glyph, index) => (used.has(glyph) ? [[glyph, index]] : [])));
  return file;
}

/** The codes that a compact font gives to its letters, for the ones that stay. */
function codesOf(bytes: Uint8Array, start: number, kept: number[], identifiers: number[]): Uint8Array {
  const format = bytes[start]!, codes: number[] = [0], size = bytes[start + 1]!, result = new Writer();
  let at = start + 2;
  if ((format & 127) === 0) { codes.push(...bytes.subarray(at, at + size)); at += size; }
  else for (let range = 0; range < size; range++, at += 2) for (let more = 0; more <= bytes[at + 1]!; more++) codes.push(bytes[at]! + more);
  const mine = kept.slice(1).filter((glyph) => glyph < codes.length), names = new Set(kept.map((glyph) => identifiers[glyph]!)), others: number[][] = [];
  if (format & 128) for (let index = 0; index < bytes[at]!; index++) { const more = bytes.subarray(at + 1 + 3 * index, at + 4 + 3 * index); if (names.has(more[1]! * 256 + more[2]!)) others.push([...more]); }
  return Uint8Array.from(result.u8(others.length ? 128 : 0, mine.length, ...mine.map((glyph) => codes[glyph]!), ...(others.length ? [others.length, ...others.flat()] : [])).bytes);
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
  const kept = new Set([".notdef", ...[...glyphs].flatMap((glyph) => order[glyph]?.[0] ?? [])]);
  for (const name of kept) {
    if (byName.has(name)) runType1(byName.get(name)!, subroutines, (code) => byName.get(standardName(code)) ?? new Uint8Array(), 1, needs);
    for (const code of needs.letters) kept.add(standardName(code));
  }
  if ([...kept].some((name) => !byName.has(name) && name !== ".notdef") || !inside.includes("/CharStrings")) throw new RangeError("A letter is made of others that are missing.");
  const parts: Uint8Array[] = [], letters = programs.filter(({ name }) => name !== null), first = letters[0]!.start;
  let at = 0;
  const copy = (to: number) => { parts.push(body.subarray(at, to)); at = to; };
  for (const [index, { name, number, start, from, end }] of programs.entries()) {
    if (name === null) {
      if (needs.local.has(number)) { copy(end); continue; }
      copy(start);
      const empty = encrypt(Uint8Array.from([...new Uint8Array(skip), 11]), 4330);
      parts.push(toBytes(inside.slice(start, from).replace(/(\d+)(\s+\S+\s)$/, `${empty.length}$2`)), empty);
      at = end;
    } else {
      if (start === first) { copy(inside.lastIndexOf("/CharStrings", first)); const head = inside.slice(at, first); parts.push(toBytes(head.replace(/\d+/, String(letters.filter(({ name: one }) => kept.has(one!)).length)))); at = first; }
      const next = programs[index + 1]?.start ?? end + /^\s*(?:\|-|ND|noaccess\s+def|\S+)\s*/.exec(inside.slice(end, end + 40))![0].length;
      if (kept.has(name)) copy(next); else at = next;
    }
  }
  copy(body.length);
  const own = /\/FontName\s*\/(\S+)/.exec(clear)?.[1];
  let top = clear.replace(/dup\s+\d+\s*\/(\S+)\s+put\s*/g, (line, name: string) => (kept.has(name) ? line : ""));
  if (own) top = top.replaceAll(own, rename(own));
  top = top.replace(/eexec\s*$/, "eexec\n");
  const hidden = encrypt(join([Uint8Array.of(0, 0, 0, 0), ...parts]), 55665), head = toBytes(top);
  // Read again, every letter has to be the same.
  const bytes = join([head, hidden]), again = new Map(orderOf(openType1(bytes).programs));
  for (const name of kept) if (byName.has(name) && text(again.get(name) ?? new Uint8Array()) !== text(byName.get(name)!)) throw new RangeError("A letter would change.");
  return { bytes, lengths: [head.length, hidden.length, 0] };
}
