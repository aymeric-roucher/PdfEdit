import { strToU8, zipSync } from "fflate";
import { CFB } from "xlsx";
import { UserError, type InputFile } from "../../../types";
import { docx } from "./docx";
import { escape, type Flow } from "./flow";

/**
 * Word 97 to 2003 documents, read from the public specification:
 * https://learn.microsoft.com/en-us/openspecs/office_file_formats/ms-doc/
 * They are rewritten with the parts of a .docx, that the .docx reader then turns into pages.
 */

/** One change to a setting: its code in the specification, and its value. */
interface Change { code: number; data: DataView }
interface Paragraph { start: number; end: number; style: number; changes: Change[]; depth: number }
interface Range { start: number; end: number; style: number; changes: Change[] } // places in the file, not in the text
interface Piece { cp: number; end: number; fc: number; wide: boolean; changes: Change[] }
interface Art { type: number; instance: number; container: boolean; start: number; end: number; view: DataView }
interface Shape { id: number; kind: number; props: Map<number, number>; words: Map<number, string>; box: number[]; space?: number[]; inside: Shape[] }

const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const part = (view: DataView, start: number, length = view.byteLength - start): DataView => new DataView(view.buffer, view.byteOffset + start, length);
const u16 = (view: DataView, at: number): number => view.getUint16(at, true);
const i16 = (view: DataView, at: number): number => view.getInt16(at, true);
const u32 = (view: DataView, at: number): number => view.getUint32(at, true);
const i32 = (view: DataView, at: number): number => view.getInt32(at, true);
const wide = (view: DataView, start: number, letters: number): string => Array.from({ length: letters }, (_, at) => String.fromCharCode(u16(view, start + at * 2))).join("");
const even = (value: number): number => value + (value % 2);

/** The changes written one after the other. */
function changesIn(view: DataView): Change[] {
  const changes: Change[] = [];
  for (let at = 0; at + 2 < view.byteLength;) {
    const code = u16(view, at);
    at += 2;
    let size = [1, 1, 2, 4, 2, 2, 0, 3][code >> 13]!;
    if (code === 0xd608) { size = u16(view, at) - 1; at += 2; }
    else if (code === 0xc615 && view.getUint8(at) === 255) { const cleared = view.getUint8(at + 1); size = 2 + cleared * 4 + view.getUint8(at + 2 + cleared * 4) * 3; at++; }
    else if (code >> 13 === 6) { size = view.getUint8(at); at++; }
    if (at + size > view.byteLength) break; // the end of a list can be cut short, by the size of its page
    changes.push({ code, data: part(view, at, size) });
    at += size;
  }
  return changes;
}
const last = (changes: Change[], ...codes: number[]): DataView | undefined => changes.findLast(({ code }) => codes.includes(code))?.data;
const isOn = (changes: Change[], ...codes: number[]): boolean => Boolean(last(changes, ...codes)?.getUint8(0));

/** The changes that a piece of a quickly saved file writes in two bytes, by their short number. */
const SHORT: Record<number, number> = { 5: 0x2461, 7: 0x2405, 8: 0x2406, 9: 0x2407, 12: 0x260a, 24: 0x2416, 25: 0x2417, 65: 0x0800, 77: 0x2a0c, 83: 0x2a33, 85: 0x0835, 86: 0x0836, 87: 0x0837, 90: 0x083a, 91: 0x083b, 92: 0x083c, 94: 0x2a3e, 98: 0x2a42, 104: 0x2a48, 115: 0x2a53, 117: 0x0855, 120: 0x2640 };

const COLORS = ["", "000000", "0000FF", "00FFFF", "00FF00", "FF00FF", "FF0000", "FFFF00", "FFFFFF", "000080", "008080", "008000", "800080", "800000", "808000", "808080", "C0C0C0"];
const MARKERS = ["none", "black", "blue", "cyan", "green", "magenta", "red", "yellow", "white", "darkBlue", "darkCyan", "darkGreen", "darkMagenta", "darkRed", "darkYellow", "darkGray", "lightGray"];
const NUMBERS: Record<number, string> = { 0: "decimal", 1: "upperRoman", 2: "lowerRoman", 3: "upperLetter", 4: "lowerLetter", 5: "ordinal", 10: "ideographDigital", 11: "japaneseCounting", 12: "aiueo", 13: "iroha", 14: "decimalFullWidth", 16: "japaneseLegal", 17: "japaneseDigitalTenThousand", 18: "decimalEnclosedCircle", 20: "aiueoFullWidth", 21: "irohaFullWidth", 0x16: "decimalZero", 0x17: "bullet", 24: "ganada", 25: "chosung", 26: "decimalEnclosedFullstop", 27: "decimalEnclosedParen", 28: "decimalEnclosedCircleChinese", 29: "ideographEnclosedCircle", 30: "ideographTraditional", 31: "ideographZodiac", 32: "ideographZodiacTraditional", 33: "taiwaneseCounting", 34: "ideographLegalTraditional", 35: "taiwaneseCountingThousand", 36: "taiwaneseDigital", 37: "chineseCounting", 38: "chineseLegalSimplified", 39: "chineseCountingThousand", 41: "koreanDigital", 42: "koreanCounting", 43: "koreanLegal", 44: "koreanDigital2", 45: "hebrew1", 46: "arabicAlpha", 47: "hebrew2", 48: "arabicAbjad", 53: "thaiLetters", 54: "thaiNumbers", 57: "numberInDash", 58: "russianLower", 59: "russianUpper", 0xff: "none" };
const SIDES = ["top", "left", "bottom", "right"];
const ALIGNS = ["left", "center", "right", "both", "distribute", "both", "", "both", "both", "both"];
/** How much of a pattern is ink, in percent. */
const INK: Record<number, number> = { 1: 100, 2: 5, 3: 10, 4: 20, 5: 25, 6: 30, 7: 40, 8: 50, 9: 60, 10: 70, 11: 75, 12: 80, 13: 90, 35: 2.5, 36: 7.5, 37: 12.5, 38: 15, 39: 17.5, 40: 22.5, 41: 27.5, 42: 32.5, 43: 35, 44: 37.5, 45: 42.5, 46: 45, 47: 47.5, 48: 52.5, 49: 55, 50: 57.5, 51: 62.5, 52: 65, 53: 67.5, 54: 72.5, 55: 77.5, 56: 82.5, 57: 85, 58: 87.5, 59: 92.5, 60: 95, 61: 97.5, 62: 97 };
const PARTS: Record<number, string> = { 1: "firstRow", 2: "lastRow", 4: "firstCol", 8: "lastCol", 0x10: "band1Vert", 0x20: "band2Vert", 0x40: "band1Horz", 0x80: "band2Horz" };
const KINDS: Record<number, string> = { 1: "rect", 2: "roundRect", 3: "ellipse", 20: "line", 32: "straightConnector1", 75: "rect", 202: "rect" };

const hex = (color: number): string => [color, color >> 8, color >> 16].map((value) => (value & 255).toString(16).padStart(2, "0")).join("").toUpperCase();
const colorOf = (color: number): string | undefined => (color >>> 24 ? undefined : hex(color));
/** A color behind text: a plain one, or a pattern of two, that is drawn as their mix. */
function shade(front: string | undefined, back: string | undefined, pattern: number): string {
  const ink = INK[pattern] ?? 0;
  if (!ink) return back ? `<shd val="clear" fill="${back}"/>` : "";
  const mixed = [0, 2, 4].map((at) => Math.round((Number.parseInt((front || "000000").slice(at, at + 2), 16) * ink + Number.parseInt((back || "FFFFFF").slice(at, at + 2), 16) * (100 - ink)) / 100).toString(16).padStart(2, "0"));
  return `<shd val="clear" fill="${mixed.join("")}"/>`;
}
const oldShade = (value: number): string => (value === 0xffff ? "" : shade(COLORS[value & 31], COLORS[(value >> 5) & 31], value >> 10));
const newShade = (view: DataView, at = 0): string => shade(colorOf(u32(view, at)), colorOf(u32(view, at + 4)), u16(view, at + 8));

interface Border { width: number; kind: number; color?: string; space: number }
const oldBorder = (view: DataView, at = 0): Border => ({ width: view.getUint8(at), kind: u32(view, at) === 0xffffffff ? 255 : view.getUint8(at + 1), color: COLORS[view.getUint8(at + 2)], space: view.getUint8(at + 3) & 31 });
const newBorder = (view: DataView, at = 0): Border => ({ width: view.getUint8(at + 4), kind: view.getUint8(at + 5), color: colorOf(u32(view, at)), space: view.getUint8(at + 6) & 31 });
const borderXml = (side: string, { width, kind, color, space }: Border): string => `<${side} val="${kind === 0 || kind === 255 ? "nil" : kind === 6 ? "dotted" : [7, 8, 9, 22].includes(kind) ? "dashed" : kind === 3 || (kind >= 10 && kind <= 19) || kind === 21 ? "double" : "single"}" sz="${width}" space="${space}" color="${color || "auto"}"/>`;

/** The records of a drawing, one after the other. */
function artIn(view: DataView, start = 0, end = view.byteLength): Art[] {
  const found: Art[] = [];
  for (let at = start; at + 8 <= end;) {
    const [head, type, size] = [u16(view, at), u16(view, at + 2), u32(view, at + 4)];
    if (type < 0xf000 || at + 8 + size > end) break;
    found.push({ type, instance: head >> 4, container: (head & 15) === 15, start: at + 8, end: at + 8 + size, view });
    at += 8 + size;
  }
  return found;
}
const artOf = (art: Art, type: number): Art[] => artIn(art.view, art.start, art.end).filter((one) => one.type === type);

function shapeOf(art: Art): Shape {
  if (art.type === 0xf003) {
    const [own, ...inside] = artIn(art.view, art.start, art.end).filter(({ type }) => type === 0xf003 || type === 0xf004).map(shapeOf);
    return { ...own!, inside };
  }
  const shape: Shape = { id: 0, kind: 0, props: new Map(), words: new Map(), box: [], inside: [] };
  const four = (start: number): number[] => [0, 4, 8, 12].map((at) => i32(art.view, start + at));
  for (const { type, instance, start, end, view } of artIn(art.view, art.start, art.end)) {
    if (type === 0xf00a) { shape.id = u32(view, start); shape.kind = instance; }
    if (type === 0xf009) shape.space = four(start);
    if (type === 0xf00f) shape.box = four(start);
    if (type !== 0xf00b && type !== 0xf122) continue;
    let more = start + instance * 6; // long values follow the short ones
    for (let index = 0; index < instance && start + index * 6 + 6 <= end; index++) {
      const [name, value] = [u16(view, start + index * 6), u32(view, start + index * 6 + 2)];
      shape.props.set(name & 0x3fff, value);
      if (!(name & 0x8000)) continue;
      if (more + value <= end) shape.words.set(name & 0x3fff, wide(view, more, value >> 1).replace(/\0[^]*$/, ""));
      more += value;
    }
  }
  return shape;
}

/** Read a Word 97 to 2003 document. */
export function doc(file: InputFile): Flow {
  const again = "Open it in Word, Pages or Google Docs, save it as .docx, then convert it here.";
  if (file.bytes.length < 512 || file.bytes[0] !== 0xd0 || file.bytes[1] !== 0xcf) throw new UserError(`${file.name} is not a document of Word 97 or later. ${again}`);
  const box = CFB.read(file.bytes, { type: "array" });
  const stream = (name: string): DataView | undefined => { const content = CFB.find(box, name)?.content; return content && viewOf(Uint8Array.from(content)); };
  const word = stream("/WordDocument");
  if (!word) throw new UserError(`${file.name} is protected with a password, or is not a Word document. ${again}`);
  if (u16(word, 0) !== 0xa5ec || u16(word, 2) < 193) throw new UserError(`${file.name} is older than Word 97. ${again}`);
  const flags = u16(word, 10);
  if (flags & 0x100) throw new UserError(`${file.name} is protected with a password. Open it in Word, take the password off, save it, then convert it here.`);
  const table = stream(flags & 0x200 ? "/1Table" : "/0Table");
  if (!table) throw new UserError(`${file.name} is damaged: a part of it is missing.`);
  const data = stream("/Data");
  const notes = new Set<string>();
  if (box.FullPaths.some((name: string) => /\/Macros\/$/i.test(name))) notes.add("The macros are left out.");

  /** A part of the table stream, by its number in the specification. */
  const block = (index: number): DataView => part(table, u32(word, 154 + index * 8), u32(word, 158 + index * 8));
  const places = (view: DataView, count: number): number[] => Array.from({ length: count }, (_, at) => u32(view, at * 4));
  /** A list of places in the text, each with `size` bytes about what is there. */
  function list(index: number, size: number): { cp: number; end: number; data: DataView }[] {
    const view = block(index);
    if (!view.byteLength) return [];
    const count = Math.floor((view.byteLength - 4) / (4 + size));
    const cps = places(view, count + 1);
    return Array.from({ length: count }, (_, at) => ({ cp: cps[at]!, end: cps[at + 1]!, data: part(view, (count + 1) * 4 + at * size, size) }));
  }

  // The text, in pieces

  const texts: string[] = [];
  const pieces: Piece[] = [];
  const clx = block(33);
  const extra: Change[][] = [];
  let at = 0;
  for (; clx.getUint8(at) === 1; at += 3 + u16(clx, at + 1)) extra.push(changesIn(part(clx, at + 3, u16(clx, at + 1))));
  const pieceTable = part(clx, at + 5, u32(clx, at + 1));
  const count = (pieceTable.byteLength - 4) / 12;
  const cps = places(pieceTable, count + 1);
  const latin = new TextDecoder("windows-1252", { ignoreBOM: true });
  const unicode = new TextDecoder("utf-16le", { ignoreBOM: true });
  for (let index = 0; index < count; index++) {
    const own = part(pieceTable, (count + 1) * 4 + index * 8, 8);
    const [place, prm] = [u32(own, 2), u16(own, 6)];
    const isWide = !(place & 0x40000000);
    const fc = isWide ? place : (place & 0x3fffffff) >> 1;
    const [cp, end] = [cps[index]!, cps[index + 1]!];
    const short = SHORT[(prm >> 1) & 127];
    pieces.push({ cp, end, fc, wide: isWide, changes: prm & 1 ? extra[prm >> 1] ?? [] : short ? [{ code: short, data: viewOf(Uint8Array.of(prm >> 8)) }] : [] });
    texts.push((isWide ? unicode : latin).decode(part(word, fc, (end - cp) * (isWide ? 2 : 1))));
  }
  const text = texts.join("");
  const lengths = [76, 80, 84, 88, 92, 96, 100, 104].map((place) => i32(word, place));
  const starts = lengths.map((_, index) => lengths.slice(0, index).reduce((sum, length) => sum + length, 0));
  const [, footStart, headStart, , , endStart, boxStart, headBoxStart] = starts as [number, number, number, number, number, number, number, number];
  if (lengths[4]) notes.add("The comments are not shown.");

  // The settings of letters and paragraphs, on pages of 512 bytes

  function* pagesOf(index: number): Generator<{ page: DataView; count: number }> {
    for (const { data } of list(index, 4)) { const page = part(word!, (u32(data, 0) & 0x3fffff) * 512, 512); yield { page, count: page.getUint8(511) }; }
  }
  const huge = (changes: Change[]): Change[] => changes.flatMap((change) => {
    if (change.code !== 0x6646 && change.code !== 0x6645) return [change];
    const place = u32(change.data, 0);
    return changesIn(part(data!, place + 2, u16(data!, place)));
  });
  const letterRanges: Range[] = [];
  for (const { page, count } of pagesOf(12)) for (let index = 0; index < count; index++) {
    const place = page.getUint8((count + 1) * 4 + index) * 2;
    letterRanges.push({ start: u32(page, index * 4), end: u32(page, index * 4 + 4), style: 0, changes: place ? changesIn(part(page, place + 1, page.getUint8(place))) : [] });
  }
  const paragraphRanges: Range[] = [];
  for (const { page, count } of pagesOf(13)) for (let index = 0; index < count; index++) {
    const place = page.getUint8((count + 1) * 4 + index * 13) * 2;
    const long = place > 0 && page.getUint8(place) === 0;
    const own = place ? part(page, place + (long ? 2 : 1), long ? page.getUint8(place + 1) * 2 : page.getUint8(place) * 2 - 1) : undefined;
    paragraphRanges.push({ start: u32(page, index * 4), end: u32(page, index * 4 + 4), style: own ? u16(own, 0) : 0, changes: own ? huge(changesIn(part(own, 2))) : [] });
  }
  for (const ranges of [letterRanges, paragraphRanges]) ranges.sort((one, other) => one.start - other.start);

  /** The last of a sorted list that starts at or before a place. */
  function lastBefore<T>(sorted: T[], start: (one: T) => number, place: number): T | undefined {
    let [low, high] = [0, sorted.length];
    while (low < high) { const middle = (low + high) >> 1; if (start(sorted[middle]!) <= place) low = middle + 1; else high = middle; }
    return sorted[low - 1];
  }
  const pieceAt = (cp: number): Piece => lastBefore(pieces, (piece) => piece.cp, cp)!;
  const placeOf = (piece: Piece, cp: number): number => piece.fc + (cp - piece.cp) * (piece.wide ? 2 : 1);
  const group = (code: number): number => (code >> 10) & 7;
  /** The settings of the letters at a place, and where they stop. */
  function lettersAt(cp: number): { changes: Change[]; end: number } {
    const piece = pieceAt(cp);
    const place = placeOf(piece, cp);
    const range = lastBefore(letterRanges, ({ start }) => start, place);
    const known = range && place < range.end;
    const end = known ? cp + Math.max(1, Math.ceil((range.end - place) / (piece.wide ? 2 : 1))) : piece.end;
    return { changes: [...(known ? range.changes : []), ...piece.changes.filter(({ code }) => group(code) === 2)], end: Math.min(end, piece.end) };
  }
  const sectionEnds = new Set(list(6, 12).map(({ end }) => end));
  function paragraphsIn(from: number, to: number): Paragraph[] {
    const found: Paragraph[] = [];
    let start = from;
    for (let cp = from; cp < to; cp++) {
      const letter = text.charCodeAt(cp);
      if (letter !== 13 && letter !== 7 && letter !== 12 && cp !== to - 1) continue;
      const piece = pieceAt(cp);
      const place = placeOf(piece, cp);
      const range = lastBefore(paragraphRanges, (one) => one.start, place);
      if (letter === 12 && !sectionEnds.has(cp + 1) && range?.end !== place + (piece.wide ? 2 : 1) && cp !== to - 1) continue; // a page break inside a paragraph
      const changes = [...(range?.changes ?? []), ...piece.changes.filter(({ code }) => group(code) !== 2)];
      const deep = last(changes, 0x6649);
      found.push({ start, end: cp + 1, style: last(changes, 0x4600) ? u16(last(changes, 0x4600)!, 0) : range?.style ?? 0, changes, depth: isOn(changes, 0x2416) ? Math.max(1, deep ? i32(deep, 0) : 1) : 0 });
      start = cp + 1;
    }
    return found;
  }

  // Fonts and styles

  const fonts: string[] = [];
  const fontTable = block(15);
  for (let index = 0, at = 4; index < (fontTable.byteLength ? u16(fontTable, 0) : 0); index++) {
    const size = fontTable.getUint8(at);
    fonts.push(wide(fontTable, at + 40, (size - 39) >> 1).replace(/\0[^]*$/, ""));
    at += size + 1;
  }
  interface Style { type: number; base: number; name: string; paragraph: Change[]; letters: Change[] }
  const styles: (Style | undefined)[] = [];
  const sheet = block(1);
  const nameAt = u16(sheet, 4); // what comes before the name of a style
  for (let index = 0, at = 2 + u16(sheet, 0); index < u16(sheet, 2); index++) {
    const size = u16(sheet, at);
    const own = part(sheet, at + 2, size);
    at += 2 + even(size);
    if (!size) { styles.push(undefined); continue; }
    const [known, kind, sets] = [u16(own, 0) & 0xfff, u16(own, 2), u16(own, 4) & 15];
    const type = kind & 15;
    const letters = u16(own, nameAt);
    let next = nameAt + 4 + letters * 2;
    const blocks = Array.from({ length: sets }, () => { const length = next + 2 <= size ? u16(own, next) : 0; const found = part(own, Math.min(size, next + 2), length); next = even(next + 2 + length); return found; });
    const paragraph = blocks[type === 1 ? 0 : type === 3 ? 1 : 9];
    const run = blocks[type === 1 ? 1 : type === 2 ? 0 : type === 3 ? 2 : 9];
    styles.push({ type, base: kind >> 4, name: known >= 1 && known <= 9 ? `heading ${known}` : wide(own, nameAt + 2, letters), paragraph: paragraph && paragraph.byteLength > 2 ? huge(changesIn(part(paragraph, 2))) : [], letters: run ? changesIn(run) : [] });
  }
  const chain = (style: number): Style[] => { const found: Style[] = []; for (let one = styles[style]; one && !found.includes(one); one = styles[one.base]) found.unshift(one); return found; };
  const styled = new Map<string, boolean>();
  /** Whether a style turns a setting on: some settings only say "as the style" or "not as the style". */
  function turnedOn(style: number, code: number): boolean {
    const key = `${style} ${code}`;
    if (!styled.has(key)) styled.set(key, chain(style).reduce((on, { letters }) => { const value = last(letters, code)?.getUint8(0); return value === undefined || value === 0x80 ? on : value === 0x81 ? !on : value === 1; }, false));
    return styled.get(key)!;
  }

  const TOGGLES: Record<number, string> = { 0x0835: "b", 0x0836: "i", 0x0837: "strike", 0x2a53: "dstrike", 0x083a: "smallCaps", 0x083b: "caps", 0x083c: "vanish", 0x085a: "rtl", 0x085c: "bCs", 0x085d: "iCs" };
  const FONTS: Record<number, string> = { 0x4a4f: "ascii", 0x4a50: "eastAsia", 0x4a51: "hAnsi", 0x4a5e: "cs" };
  function lettersXml(changes: Change[], style: number): string {
    const xml: string[] = [];
    const own = last(changes, 0x4a30);
    const from = changes.findLastIndex(({ code }) => code === 0x2a33) + 1;
    if (own) xml.push(`<rStyle val="${u16(own, 0)}"/>`);
    for (const { code, data } of changes.slice(from)) {
      const toggle = TOGGLES[code];
      const value = data.byteLength ? data.getUint8(0) : 0;
      if (toggle) { if (value !== 0x80) xml.push(`<${toggle} val="${value === 0x81 ? Number(!(turnedOn(style, code) || (own && turnedOn(u16(own, 0), code)))) : value}"/>`); continue; }
      if (FONTS[code]) { const font = fonts[u16(data, 0)]; if (font) xml.push(`<rFonts ${FONTS[code]}="${escape(font)}"/>`); continue; }
      switch (code) {
        case 0x0800: if (value) xml.push("<del/>"); break;
        case 0x2a3e: xml.push(`<u val="${value ? "single" : "none"}"/>`); break;
        case 0x4a43: xml.push(`<sz val="${u16(data, 0)}"/>`); break;
        case 0x4a61: xml.push(`<szCs val="${u16(data, 0)}"/>`); break;
        case 0x4845: xml.push(`<position val="${i16(data, 0)}"/>`); break;
        case 0x6870: xml.push(`<color val="${colorOf(u32(data, 0)) ?? "auto"}"/>`); break;
        case 0x2a42: xml.push(`<color val="${COLORS[value] || "auto"}"/>`); break;
        case 0x2a0c: xml.push(`<highlight val="${MARKERS[value] ?? "none"}"/>`); break;
        case 0x8840: xml.push(`<spacing val="${i16(data, 0)}"/>`); break;
        case 0x2a48: xml.push(`<vertAlign val="${["baseline", "superscript", "subscript"][value]}"/>`); break;
        case 0x4866: xml.push(oldShade(u16(data, 0))); break;
        case 0xca71: xml.push(newShade(data) || `<shd val="nil"/>`); break;
      }
    }
    return `<rPr>${xml.join("")}</rPr>`;
  }

  /** The tab stops that a paragraph adds and takes away. */
  function tabsXml(code: number, view: DataView): string {
    const cleared = view.getUint8(0);
    const added = 1 + cleared * (code === 0xc615 ? 4 : 2);
    const total = view.getUint8(added);
    return Array.from({ length: cleared }, (_, at) => `<tab val="clear" pos="${i16(view, 1 + at * 2)}"/>`).join("") + Array.from({ length: total }, (_, at) => {
      const look = view.getUint8(added + 1 + total * 2 + at);
      return `<tab val="${["left", "center", "right", "decimal", "bar"][look & 7] ?? "left"}" pos="${i16(view, added + 1 + at * 2)}" leader="${["none", "dot", "hyphen", "underscore", "underscore", "middleDot"][(look >> 3) & 7] ?? "none"}"/>`;
    }).join("");
  }
  function paragraphXml(changes: Change[], style?: number): string {
    const xml: string[] = [];
    const [indent, spacing, borders]: [Record<string, number | string>, Record<string, number | string>, Record<string, string>] = [{}, {}, {}];
    let tabs = "";
    for (const { code, data } of changes) {
      const value = data.byteLength ? data.getUint8(0) : 0;
      switch (code) {
        case 0x2403: case 0x2461: xml.push(`<jc val="${ALIGNS[value] || "left"}"/>`); break;
        case 0x2405: xml.push(`<keepLines val="${value}"/>`); break;
        case 0x2406: xml.push(`<keepNext val="${value}"/>`); break;
        case 0x2407: xml.push(`<pageBreakBefore val="${value}"/>`); break;
        case 0x246d: xml.push(`<contextualSpacing val="${value}"/>`); break;
        case 0x2441: xml.push(`<bidi val="${value}"/>`); break;
        case 0x2640: if (value < 9) xml.push(`<outlineLvl val="${value}"/>`); break;
        case 0x840f: case 0x845e: indent.left = i16(data, 0); break;
        case 0x4610: case 0x465f: indent.left = Math.max(0, Number(indent.left ?? 0) + i16(data, 0)); break;
        case 0x840e: case 0x845d: indent.right = i16(data, 0); break;
        case 0x8411: case 0x8460: { const first = i16(data, 0); delete indent.hanging; delete indent.firstLine; indent[first < 0 ? "hanging" : "firstLine"] = Math.abs(first); break; }
        case 0x6412: { const line = i16(data, 0); Object.assign(spacing, { line: Math.abs(line), lineRule: u16(data, 2) ? "auto" : line < 0 ? "exact" : "atLeast" }); break; }
        case 0xa413: spacing.before = u16(data, 0); break;
        case 0xa414: spacing.after = u16(data, 0); break;
        case 0x245b: spacing.beforeAutospacing = value; break;
        case 0x245c: spacing.afterAutospacing = value; break;
        case 0xc60d: case 0xc615: tabs += tabsXml(code, data); break;
        case 0x6424: case 0x6425: case 0x6426: case 0x6427: { const side = SIDES[code - 0x6424]!; borders[side] = borderXml(side, oldBorder(data)); break; }
        case 0xc64e: case 0xc64f: case 0xc650: case 0xc651: { const side = SIDES[code - 0xc64e]!; borders[side] = borderXml(side, newBorder(data)); break; }
        case 0x442d: xml.push(oldShade(u16(data, 0))); break;
        case 0xc64d: xml.push(newShade(data) || `<shd val="nil"/>`); break;
      }
    }
    const [direct, level] = [last(changes, 0x460b), last(changes, 0x260a)];
    if (direct || level) {
      // The list, or the level alone, can come from the style.
      const before = style === undefined ? [] : chain(style).flatMap(({ paragraph }) => paragraph);
      const number = u16(direct ?? last(before, 0x460b) ?? viewOf(new Uint8Array(2)), 0);
      if (number === 2047) notes.add("The numbers of lists made in Word 6 or 95 are not shown.");
      xml.push(`<numPr><numId val="${number < 2047 ? number : 0}"/><ilvl val="${(level ?? last(before, 0x260a))?.getUint8(0) ?? 0}"/></numPr>`);
    }
    const attributes = (all: Record<string, number | string>): string => Object.entries(all).map(([name, value]) => ` ${name}="${value}"`).join("");
    if (Object.keys(indent).length) xml.push(`<ind${attributes(indent)}/>`);
    if (Object.keys(spacing).length) xml.push(`<spacing${attributes(spacing)}/>`);
    if (tabs) xml.push(`<tabs>${tabs}</tabs>`);
    if (Object.keys(borders).length) xml.push(`<pBdr>${Object.values(borders).join("")}</pBdr>`);
    return xml.join("");
  }

  // Lists

  const lists: string[] = [];
  const levelXml = (view: DataView, at: number, index: number): { xml: string; end: number } => {
    const [letters, paragraph] = [view.getUint8(at + 24), view.getUint8(at + 25)];
    const start = at + 28 + paragraph + letters;
    const text = wide(view, start + 2, u16(view, start)).replace(/[\0-\x08]/g, (sign) => `%${sign.charCodeAt(0) + 1}`);
    const look = view.getUint8(at + 5);
    return {
      end: start + 2 + u16(view, start) * 2,
      xml: `<lvl ilvl="${index}"><start val="${i32(view, at)}"/><numFmt val="${NUMBERS[view.getUint8(at + 4)] ?? "decimal"}"/><lvlText val="${escape(clean(text))}"/><lvlJc val="${["left", "center", "right"][look & 3]}"/>${look & 4 ? "<isLgl/>" : ""}<suff val="${["tab", "space", "nothing"][view.getUint8(at + 15)] ?? "tab"}"/><pPr>${paragraphXml(changesIn(part(view, at + 28, paragraph)))}</pPr>${lettersXml(changesIn(part(view, at + 28 + paragraph, letters)), 0)}</lvl>`,
    };
  };
  if (block(73).byteLength) {
    const [first, start] = [block(73), u32(word, 154 + 73 * 8)];
    const total = u16(first, 0);
    let at = start + 2 + total * 28; // the levels follow the lists
    for (let index = 0; index < total; index++) {
      const levels: string[] = [];
      for (let depth = 0; depth < (first.getUint8(2 + index * 28 + 26) & 1 ? 1 : 9); depth++) { const { xml, end } = levelXml(table, at, depth); levels.push(xml); at = end; }
      lists.push(`<abstractNum abstractNumId="${i32(first, 2 + index * 28)}">${levels.join("")}</abstractNum>`);
    }
    const uses = block(74);
    const used = uses.byteLength ? u32(uses, 0) : 0;
    let more = 4 + used * 16;
    for (let index = 0; index < used; index++) {
      const changed: string[] = [];
      more += 4;
      for (let other = 0; other < uses.getUint8(4 + index * 16 + 12); other++) {
        const [begin, look] = [i32(uses, more), u32(uses, more + 4)];
        more += 8;
        let own = "";
        if (look & 32) { const { xml, end } = levelXml(uses, more, look & 15); own = xml; more = end; }
        changed.push(`<lvlOverride ilvl="${look & 15}">${look & 16 && !own ? `<startOverride val="${begin}"/>` : ""}${own}</lvlOverride>`);
      }
      lists.push(`<num numId="${index + 1}"><abstractNumId val="${i32(uses, 4 + index * 16)}"/>${changed.join("")}</num>`);
    }
  }

  // Pictures and drawings

  const parts: Record<string, Uint8Array> = {};
  const links: string[] = [];
  const link = (type: string, target: string): string => { links.push(`<Relationship Id="r${links.length}" Type="x/${type}" Target="${target}"/>`); return `r${links.length - 1}`; };
  /** Keep a picture, and give its name. */
  function picture({ type, instance, start, end, view }: Art): string {
    const bitmap = type >= 0xf01d;
    const bytes = new Uint8Array(view.buffer, view.byteOffset + start, end - start).slice(instance & 1 ? 32 : 16).slice(bitmap ? 1 : 0);
    const kind = { 0xf01a: "emf", 0xf01b: "wmf", 0xf01c: "pict", 0xf01e: "png", 0xf01f: "bmp", 0xf029: "tiff" }[type] ?? "jpg";
    let whole = bytes;
    if (kind === "bmp") { // the head of the file is left out in documents
      const own = viewOf(bytes);
      const colors = u32(own, 32) || (u16(own, 14) <= 8 ? 1 << u16(own, 14) : 0);
      whole = new Uint8Array(14 + bytes.length);
      whole.set([0x42, 0x4d]);
      viewOf(whole).setUint32(2, whole.length, true);
      viewOf(whole).setUint32(10, 14 + u32(own, 0) + colors * 4, true);
      whole.set(bytes, 14);
    }
    const name = `media/image${links.length}.${kind}`;
    parts[`word/${name}`] = whole;
    return link("image", name);
  }
  /** A picture in the list of a drawing. It can be written elsewhere in the document. */
  function stored(art: Art): string | undefined {
    if (art.type !== 0xf007) return picture(art);
    const inside = artIn(art.view, art.start + 36 + art.view.getUint8(art.start + 33), art.end)[0];
    const place = u32(art.view, art.start + 28);
    const found = inside ?? (place < word!.byteLength ? artIn(word!, place, Math.min(word!.byteLength, place + 8 + u32(word!, place + 4)))[0] : undefined);
    return found && found.type >= 0xf01a ? picture(found) : undefined;
  }
  const blips: Art[] = [];
  const shapes = new Map<number, Shape>();
  if (block(50).byteLength) {
    const art = block(50);
    const [all] = artIn(art);
    for (const store of artOf(all!, 0xf001)) blips.push(...artIn(store.view, store.start, store.end));
    // One byte before each drawing says whether it is of the text or of the headers.
    for (let at = all!.end; at + 9 <= art.byteLength;) {
      const [drawing] = artIn(art, at + 1);
      if (!drawing) break;
      for (const top of artOf(drawing, 0xf003)) for (const one of artIn(top.view, top.start, top.end).slice(1)) if (one.type === 0xf003 || one.type === 0xf004) { const shape = shapeOf(one); shapes.set(shape.id, shape); }
      at = drawing.end;
    }
  }
  const kept = new Map<Art, string | undefined>();
  const keep = (art: Art | undefined): string | undefined => { if (!art) return undefined; if (!kept.has(art)) kept.set(art, stored(art)); return kept.get(art); };
  const EMU = 635; // in a twip

  const boxes = { 56: list(56, 22), 58: list(58, 22) };
  /** A drawing, with its size in any unit: a .docx asks for the same in the space of a group. */
  function shapeXml(shape: Shape, [left, top, right, bottom]: number[], header: boolean, pictures = blips): string {
    const { props, kind } = shape;
    const own = `<off x="${left}" y="${top}"/><ext cx="${right! - left!}" cy="${bottom! - top!}"/>`;
    const frame = (more = ""): string => `<xfrm rot="${((props.get(4) ?? 0) | 0) / 65536 * 60000}">${own}${more}</xfrm>`;
    if (shape.space) {
      const [west, north, east, south] = shape.space;
      return `<grpSp><grpSpPr>${frame(`<chOff x="${west}" y="${north}"/><chExt cx="${east! - west!}" cy="${south! - north!}"/>`)}</grpSpPr>${shape.inside.map((one) => shapeXml(one, one.box, header, pictures)).join("")}</grpSp>`;
    }
    const color = (id: number, usual: string): string => { const value = props.get(id); return value === undefined ? usual : value >>> 24 ? usual : hex(value); };
    /** Whether a choice is made, and which. */
    const choice = (id: number, bit: number, usual: boolean): boolean => { const value = props.get(id) ?? 0; return value & (bit << 16) ? Boolean(value & bit) : usual; };
    const lined = choice(0x1ff, 8, kind !== 75);
    const line = lined ? `<ln w="${props.get(0x1cb) ?? 9525}"><solidFill><srgbClr val="${color(0x1c0, "000000")}"/></solidFill></ln>` : "<ln><noFill/></ln>";
    const image = props.get(0x104);
    if (image) {
      const id = keep(pictures[image - 1] ?? (pictures === blips ? undefined : pictures[0])); // in the line, the number can be that of another list
      if (!id) notes.add("A picture that is not inside the file is not shown.");
      const crop = (at: number): number => Math.round((((props.get(at) ?? 0) | 0) / 65536) * 100000);
      return id ? `<pic><blipFill><blip embed="${id}"/><srcRect t="${crop(0x100)}" b="${crop(0x101)}" l="${crop(0x102)}" r="${crop(0x103)}"/></blipFill><spPr>${frame()}${lined ? line : ""}</spPr></pic>` : "";
    }
    const story = props.get(0x80);
    const words = story !== undefined && !(story & 0xffff) ? boxes[header ? 58 : 56][(story >>> 16) - 1] : undefined;
    const base = header ? headBoxStart : boxStart;
    const filled = choice(0x1bf, 16, true) && kind !== 20 && kind !== 32;
    return `<wsp><spPr>${frame()}<prstGeom prst="${KINDS[kind] ?? (kind >= 33 && kind <= 40 ? "connector" : "other")}"/>${filled ? `<solidFill><srgbClr val="${color(0x181, "FFFFFF")}"/></solidFill>` : "<noFill/>"}${line}</spPr>${words ? `<txbx><txbxContent>${blocks(paragraphsIn(base + words.cp, base + words.end - 1), 0, true)}</txbxContent></txbx>` : ""}<bodyPr lIns="${props.get(0x81) ?? 91440}" tIns="${props.get(0x82) ?? 45720}" rIns="${props.get(0x83) ?? 91440}" bIns="${props.get(0x84) ?? 45720}" anchor="${["t", "ctr", "b"][props.get(0x87) ?? 0] ?? "t"}"/></wsp>`;
  }
  const graphic = (xml: string): string => `<docPr/><graphic><graphicData>${xml.replace(/^<grpSp>([^]*)<\/grpSp>$/, "<wgp>$1</wgp>")}</graphicData></graphic>`;

  /** A drawing in the line, that the letter 1 stands for. */
  function inlineXml(place: number): string {
    const [size, head] = [u32(data!, place), u16(data!, place + 4)];
    const [width, height] = [(u16(data!, place + 28) * u16(data!, place + 32)) / 1000, (u16(data!, place + 30) * u16(data!, place + 34)) / 1000];
    const start = place + head + (u16(data!, place + 6) === 0x66 ? 1 + data!.getUint8(place + head) : 0);
    const [first, ...pictures] = artIn(data!, start, place + size);
    if (!first) { notes.add("A picture in an old format is not shown."); return ""; }
    const xml = shapeXml(shapeOf(first), [0, 0, width * EMU, height * EMU], false, pictures);
    return xml && `<drawing><inline><extent cx="${width * EMU}" cy="${height * EMU}"/>${graphic(xml)}</inline></drawing>`;
  }
  const anchors = { 40: new Map(list(40, 26).map(({ cp, data }) => [cp, data])), 41: new Map(list(41, 26).map(({ cp, data }) => [headStart + cp, data])) };
  /** A drawing placed on the page, that the letter 8 stands for. */
  function placedXml(cp: number, header: boolean): string {
    const anchor = anchors[header ? 41 : 40].get(cp);
    const shape = anchor && shapes.get(u32(anchor, 0));
    if (!anchor || !shape) return "";
    const box = [4, 8, 12, 16].map((at) => i32(anchor, at)) as [number, number, number, number];
    const [width, height, look] = [box[2] - box[0], box[3] - box[1], u16(anchor, 20)];
    const { props, words } = shape;
    const [sideH, sideV] = [["", "left", "center", "right", "left", "right"][props.get(0x38f) ?? 0] ?? "", ["", "top", "center", "bottom", "top", "bottom"][props.get(0x391) ?? 0] ?? ""];
    const [fromH, fromV] = [["margin", "page", "column", "column"][props.get(0x390) ?? (look >> 1) & 3]!, ["margin", "page", "paragraph", "paragraph"][props.get(0x392) ?? (look >> 3) & 3]!];
    if (words.has(0xc0)) { // letters drawn as a picture, such as "DRAFT" across the page
      const at = (side: string, from: string, start: number): string => `mso-position-${side}-relative:${from};margin-${side === "horizontal" ? "left" : "top"}:${start / 20}pt`;
      return `<pict><shape style="position:absolute;width:${width / 20}pt;height:${height / 20}pt;rotation:${((props.get(4) ?? 0) | 0) / 65536};${at("horizontal", fromH, box[0])};${at("vertical", fromV === "paragraph" ? "text" : fromV, box[1])}${sideH ? `;mso-position-horizontal:${sideH}` : ""}${sideV ? `;mso-position-vertical:${sideV}` : ""}" fillcolor="#${hex(props.get(0x181) ?? 0xc0c0c0)}"><fill opacity="${(props.get(0x182) ?? 65536) / 65536}"/><textpath string="${escape(clean(words.get(0xc0)!))}"/></shape></pict>`;
    }
    const wrap = ["wrapSquare", "wrapTopAndBottom", "wrapSquare", "wrapNone", "wrapTight", "wrapThrough"][(look >> 5) & 15] ?? "wrapNone";
    const put = (name: string, from: string, side: string, start: number): string => `<${name} relativeFrom="${from}">${side ? `<align>${side}</align>` : `<posOffset>${start * EMU}</posOffset>`}</${name}>`;
    return `<drawing><anchor behindDoc="${(look >> 14) & 1}">${put("positionH", fromH, sideH, box[0])}${put("positionV", fromV, sideV, box[1])}<extent cx="${width * EMU}" cy="${height * EMU}"/><${wrap}/>${graphic(shapeXml(shape, box.map((side) => side * EMU), header))}</anchor></drawing>`;
  }

  /** What a box to tick or a list to choose from holds. */
  function formXml(place: number): string {
    let at = place + u16(data!, place + 4) + 4;
    const look = u16(data!, at);
    const [type, chosen] = [look & 3, (look >> 2) & 31];
    const skip = (): void => { at += 4 + u16(data!, at) * 2; };
    at += 6;
    skip();
    if (type === 0) return "";
    const usual = u16(data!, at);
    at += 2;
    const value = chosen === 25 ? usual : chosen;
    if (type === 1) return `<t>${value ? "☒" : "☐"}</t>`;
    for (let times = 0; times < 5; times++) skip();
    const total = u16(data!, at + 2);
    at += 6;
    const choices = Array.from({ length: total }, () => { const letters = u16(data!, at); const text = wide(data!, at + 2, letters); at += 2 + letters * 2; return text; });
    return `<t>${escape(clean(choices[value] ?? ""))}</t>`;
  }

  // Text

  function clean(words: string): string { return words.replace(/[\0-\x08\x0b-\x1f\ufffe\uffff]/g, ""); }
  const noteCalls = new Map<number, { kind: "footnote" | "endnote"; id: number; own: boolean }>();
  for (const [kind, index] of [["footnote", 2], ["endnote", 46]] as const) for (const [id, { cp, data }] of list(index, 2).entries()) noteCalls.set(cp, { kind, id, own: u16(data, 0) === 0 });
  const bookmarks = new Map<number, string[]>();
  {
    const names = block(21);
    let at = 6;
    for (const { cp } of names.byteLength ? list(22, 4) : []) {
      const letters = u16(names, at);
      bookmarks.set(cp, [...(bookmarks.get(cp) ?? []), wide(names, at + 2, letters)]);
      at += 2 + letters * 2;
    }
  }
  const marks = [...bookmarks.keys()].sort((one, other) => one - other);

  interface Field { code: string; reading: boolean; form: string }
  const fields: Field[] = [];
  function runsXml(from: number, to: number, style: number, header: boolean): string {
    let xml = "";
    for (let cp = from; cp < to;) {
      const { changes, end } = lettersAt(cp);
      const stop = Math.min(end, to);
      const look = lettersXml(changes, style);
      const place = last(changes, 0x6a03);
      const symbol = last(changes, 0x6a09);
      let words = "";
      const flush = (): void => {
        const field = fields.at(-1);
        const kept = clean(words);
        if (kept && field?.reading) { field.code += kept; xml += `<r><instrText>${escape(kept)}</instrText></r>`; }
        else if (kept) xml += `<r>${look}<t>${escape(kept)}</t></r>`;
        words = "";
      };
      const put = (inner: string): void => { flush(); if (inner) xml += `<r>${look}${inner}</r>`; };
      for (; cp < stop; cp++) {
        const letter = text[cp]!;
        const field = fields.at(-1);
        const call = noteCalls.get(cp);
        if (call) { put(`<${call.kind}Reference id="${call.id}"${call.own ? ` customMarkFollows="1"` : ""}/>`); if (!call.own) continue; }
        if (symbol && letter === "(") { put(`<sym font="${escape(fonts[u16(symbol, 0)] ?? "")}" char="${u16(symbol, 2).toString(16)}"/>`); continue; }
        switch (letter) {
          case "\x01":
            if (!place || !data) break;
            if (isOn(changes, 0x0806)) { if (field && /^\s*FORM/.test(field.code + words)) field.form = formXml(u32(place, 0)); }
            else if (isOn(changes, 0x080a)) notes.add("An embedded object is not shown.");
            else if (!field?.reading) put(inlineXml(u32(place, 0)));
            break;
          case "\x02": put("<footnoteRef/>"); break;
          case "\ufffc": notes.add("A picture that is not inside the file is not shown."); break; // the sign that other programs leave in its place
          case "\x08": put(placedXml(cp, header)); break;
          case "\t": put(field?.reading ? "" : "<tab/>"); break;
          case "\x0b": put("<br/>"); break;
          case "\x0c": if (cp < to - 1 || !sectionEnds.has(cp + 1)) put(`<br type="page"/>`); break;
          case "\x0e": put(`<br type="column"/>`); break;
          case "\x1e": put("<noBreakHyphen/>"); break;
          case "\x1f": put("<softHyphen/>"); break;
          case "\x13": put(`<fldChar fldCharType="begin"/>`); fields.push({ code: "", reading: true, form: "" }); break;
          case "\x14": if (field) { put(`<fldChar fldCharType="separate"/>`); field.reading = false; if (/^\s*(EMBED|LINK)\b/.test(field.code)) notes.add("An embedded object is shown as its picture, when it has one."); } break;
          case "\x15": if (field) { put(`<fldChar fldCharType="end"/>`); fields.pop(); if (/^\s*FORM(CHECKBOX|DROPDOWN)/.test(field.code)) put(field.form); } break;
          default: words += letter;
        }
      }
      flush();
    }
    return xml;
  }

  // Tables

  interface TableCell { across: number; down: number; upright: number; borders: (Border | undefined)[]; shade: string; padding: Record<string, number> }
  interface Row { edges: number[]; cells: TableCell[]; contents: Paragraph[][]; changes: Change[]; padding: Record<string, number>; borders: string }
  function rowOf(contents: Paragraph[][], changes: Change[]): Row {
    const row: Row = { edges: [], cells: [], contents, changes, padding: {}, borders: "" };
    const gap = last(changes, 0x9602);
    row.padding.left = row.padding.right = gap ? Math.max(0, i16(gap, 0)) : 0;
    const each = (view: DataView, change: (cell: TableCell) => void): void => row.cells.slice(view.getUint8(0), view.getUint8(1)).forEach(change);
    const pad = (into: Record<string, number>, view: DataView): void => { const sides = view.getUint8(2); for (const [bit, side] of SIDES.entries()) if (sides & (1 << bit) && view.getUint8(3) !== 0) into[side] = u16(view, 4); };
    const borderEach = (view: DataView, border: Border): void => { const sides = view.getUint8(2); each(view, (cell) => { for (const bit of [0, 1, 2, 3]) if (sides & (1 << bit)) cell.borders[bit] = border; }); };
    for (const { code, data: view } of changes) switch (code) {
      case 0xd608: {
        const total = view.getUint8(0);
        row.edges = Array.from({ length: total + 1 }, (_, at) => i16(view, 1 + at * 2));
        row.cells = Array.from({ length: total }, (_, index) => {
          const at = 3 + total * 2 + index * 20;
          const known = at + 20 <= view.byteLength;
          const look = known ? u16(view, at) : 0;
          // Four zeros leave the border to the table, and four times 255 say that there is none.
          return { across: look & 3, down: (look >> 5) & 3, upright: (look >> 7) & 3, borders: [4, 8, 12, 16].map((side) => (known && u32(view, at + side) ? oldBorder(view, at + side) : undefined)), shade: "", padding: {} };
        });
        break;
      }
      case 0xd605: case 0xd613: row.borders = ["top", "left", "bottom", "right", "insideH", "insideV"].map((side, index) => borderXml(side, code === 0xd605 ? oldBorder(view, index * 4) : newBorder(view, index * 8))).join(""); break;
      case 0xd609: row.cells.forEach((cell, index) => { if (index * 2 + 2 <= view.byteLength) cell.shade = oldShade(u16(view, index * 2)); }); break;
      case 0xd612: case 0xd616: case 0xd60c: row.cells.slice({ 0xd612: 0, 0xd616: 22, 0xd60c: 44 }[code]).forEach((cell, index) => { if (index * 10 + 10 <= view.byteLength) cell.shade = newShade(view, index * 10); }); break;
      case 0xd61a: case 0xd61b: case 0xd61c: case 0xd61d: row.cells.forEach((cell, index) => { const border = cell.borders[code - 0xd61a]; if (border && index * 4 + 4 <= view.byteLength) border.color = colorOf(u32(view, index * 4)); }); break;
      case 0xd620: borderEach(view, oldBorder(view, 3)); break;
      case 0xd62f: borderEach(view, newBorder(view, 3)); break;
      case 0xd62b: { const cell = row.cells[view.getUint8(0)]; if (cell) cell.down = view.getUint8(1); break; }
      case 0xd62c: each(view, (cell) => { cell.upright = view.getUint8(2); }); break;
      case 0xd62d: each(view, (cell) => { cell.shade = newShade(view, 2); }); break;
      case 0x5624: { const [first, ...rest] = row.cells.slice(view.getUint8(0), view.getUint8(1)); if (first) first.across = 2; for (const cell of rest) cell.across = 1; break; }
      case 0xd632: each(view, (cell) => pad(cell.padding, view)); break;
      case 0xd634: pad(row.padding, view); break;
    }
    return row;
  }
  const paddingXml = (name: string, padding: Record<string, number>): string => (Object.keys(padding).length ? `<${name}>${Object.entries(padding).map(([side, width]) => `<${side} w="${width}" type="dxa"/>`).join("")}</${name}>` : "");

  function tableXml(rows: Row[], level: number, header: boolean): string {
    const edges = [...new Set(rows.flatMap(({ edges }) => edges))].sort((one, other) => one - other).filter((edge, index, all) => index === 0 || edge - all[index - 1]! > 10);
    const at = (edge: number): number => edges.findLastIndex((one) => one <= edge);
    const { changes, padding, borders } = rows[0]!;
    const [style, look, align] = [last(changes, 0x563a), last(changes, 0x740a), last(changes, 0x548a, 0x5400)];
    const body = rows.map((row) => {
      const cells = row.cells.map((cell, index) => {
        if (cell.across === 1 && index > 0) return "";
        let end = index + 1;
        if (cell.across > 1) while (row.cells[end]?.across === 1) end++;
        const contents = row.contents.slice(index, index === row.cells.length - 1 ? undefined : index + 1).flat();
        const span = Math.max(1, at(row.edges[end]!) - at(row.edges[index]!));
        return `<tc><tcPr><gridSpan val="${span}"/>${cell.down ? `<vMerge val="${cell.down & 2 ? "restart" : "continue"}"/>` : ""}<tcBorders>${cell.borders.map((border, side) => (border ? borderXml(SIDES[side]!, side === 3 ? row.cells[end - 1]!.borders[3] ?? border : border) : "")).join("")}</tcBorders>${cell.shade}<vAlign val="${["top", "center", "bottom"][cell.upright] ?? "top"}"/>${paddingXml("tcMar", cell.padding)}</tcPr>${blocks(contents, level, header)}</tc>`;
      }).join("");
      const height = last(row.changes, 0x9407);
      return `<tr><trPr><gridBefore val="${at(row.edges[0]!)}"/>${isOn(row.changes, 0x3404) ? "<tblHeader/>" : ""}${height ? `<trHeight val="${Math.abs(i16(height, 0))}"/>` : ""}</trPr>${cells}</tr>`;
    }).join("");
    return `<tbl><tblPr>${style ? `<tblStyle val="${u16(style, 0)}"/>` : ""}<tblW type="dxa" w="${edges.at(-1)! - edges[0]!}"/><jc val="${["left", "center", "right"][align ? u16(align, 0) : 0] ?? "left"}"/><tblInd w="${edges[0]! + (padding.left ?? 0)}"/>${isOn(changes, 0x560b, 0x5664) ? "<bidiVisual/>" : ""}<tblBorders>${borders}</tblBorders>${paddingXml("tblCellMar", padding)}<tblLook val="${(look ? u16(look, 2) : 0x600).toString(16)}"/></tblPr><tblGrid>${edges.slice(1).map((edge, index) => `<gridCol w="${edge - edges[index]!}"/>`).join("")}</tblGrid>${body}</tbl>`;
  }

  /** Paragraphs, with those that are deeper gathered in tables. */
  function blocks(paragraphs: Paragraph[], level: number, header: boolean): string {
    let xml = "";
    for (let index = 0; index < paragraphs.length;) {
      const one = paragraphs[index]!;
      if (one.depth <= level) { xml += blockXml(one, header); index++; continue; }
      const rows: Row[] = [];
      let contents: Paragraph[][] = [];
      let cell: Paragraph[] = [];
      for (; paragraphs[index] && paragraphs[index]!.depth > level; index++) {
        const next = paragraphs[index]!;
        const own = next.depth === level + 1;
        if (own && isOn(next.changes, level ? 0x244c : 0x2417)) { rows.push(rowOf(contents, next.changes)); contents = []; cell = []; continue; }
        cell.push(next);
        if (own && (level ? isOn(next.changes, 0x244b) : text[next.end - 1] === "\x07")) { contents.push(cell); cell = []; }
      }
      const drawn = rows.filter(({ cells }) => cells.length);
      if (drawn.length) xml += tableXml(drawn, level + 1, header);
      // A row without its end has no shape: only its text is kept.
      for (const rest of [...rows.filter(({ cells }) => !cells.length).flatMap((row) => row.contents.flat()), ...contents.flat(), ...cell]) xml += blockXml(rest, header);
    }
    return xml;
  }
  function blockXml({ start, end, style, changes }: Paragraph, header: boolean, section = ""): string {
    const own = marks.filter((cp) => cp >= start && cp < end).flatMap((cp) => bookmarks.get(cp)!);
    return `<p><pPr><pStyle val="${style}"/>${paragraphXml(changes, style)}${lettersXml(lettersAt(end - 1).changes, style)}${section}</pPr>${own.map((name) => `<bookmarkStart name="${escape(clean(name))}"/>`).join("")}${runsXml(start, end, style, header)}</p>`;
  }

  // Sections

  const linked: Record<string, string> = {};
  const headers = block(11);
  const headerPlaces = places(headers, headers.byteLength >> 2).map((cp) => headStart + cp);
  let body = "";
  const sections = list(6, 12);
  for (const [index, { cp, end, data: own }] of sections.entries()) {
    const place = u32(own, 2);
    const changes = place === 0xffffffff ? [] : changesIn(part(word, place + 2, u16(word, place)));
    const value = (usual: number, ...codes: number[]): number => { const found = last(changes, ...codes); return !found ? usual : found.byteLength === 1 ? found.getUint8(0) : i16(found, 0); };
    let xml = "";
    for (const [which, [kind, type]] of ([["header", "even"], ["header", "default"], ["footer", "even"], ["footer", "default"], ["header", "first"], ["footer", "first"]] as const).entries()) {
      const [from, to] = [headerPlaces[6 + index * 6 + which], headerPlaces[7 + index * 6 + which]];
      if (from === undefined || to === undefined || to <= from) continue; // as in the section before
      const name = `${kind}${index}${type}.xml`;
      fields.length = 0;
      linked[name] = `<x>${blocks(paragraphsIn(from, to - 1), 0, true)}</x>`;
      xml += `<${kind}Reference type="${type}" id="${link(kind, name)}"/>`;
    }
    const columns = value(0, 0x500b) + 1;
    xml = `<sectPr>${xml}<type val="${value(2, 0x3009) === 0 ? "continuous" : "nextPage"}"/><pgSz w="${value(12240, 0xb01f)}" h="${value(15840, 0xb020)}"/><pgMar top="${value(1440, 0x9023)}" right="${value(1800, 0xb022)}" bottom="${value(1440, 0x9024)}" left="${value(1800, 0xb021)}" gutter="${value(0, 0xb025)}" header="${value(720, 0xb017)}" footer="${value(720, 0xb018)}"/><cols num="${columns}" space="${value(720, 0x900c)}"/>${value(0, 0x300a) ? "<titlePg/>" : ""}<pgNumType fmt="${NUMBERS[value(0, 0x300e)] ?? "decimal"}"${value(0, 0x3011) ? ` start="${value(1, 0x7044, 0x501c)}"` : ""}/></sectPr>`;
    const paragraphs = paragraphsIn(cp, Math.min(end, lengths[0]!));
    const ending = index < sections.length - 1 ? paragraphs.pop() : undefined;
    fields.length = 0;
    body += blocks(paragraphs, 0, false) + (ending ? blockXml(ending, false, xml) : xml);
  }
  for (const [kind, index, start] of [["footnote", 3, footStart], ["endnote", 47, endStart]] as const) {
    const cps = places(block(index), block(index).byteLength >> 2);
    linked[`${kind}s.xml`] = `<x>${cps.slice(0, -2).map((cp, id) => { fields.length = 0; return `<${kind} id="${id}">${blocks(paragraphsIn(start + cp, start + cps[id + 1]!), 0, false)}</${kind}>`; }).join("")}</x>`;
    link(`${kind}s`, `${kind}s.xml`);
  }

  // The parts of a .docx

  const styleXml = styles.map((style, id) => {
    if (!style) return "";
    const conditions = [...style.paragraph.filter(({ code }) => code === 0xc666), ...style.letters.filter(({ code }) => code === 0xca85)].flatMap(({ code, data }) => {
      const name = PARTS[u16(data, 0)];
      const changes = changesIn(part(data, 2));
      return name ? [`<tblStylePr type="${name}">${code === 0xca85 ? lettersXml(changes, 0) : `<pPr>${paragraphXml(changes)}</pPr>`}</tblStylePr>`] : [];
    });
    return `<style type="${["", "paragraph", "character", "table", "numbering"][style.type]}" styleId="${id}"${id === 0 ? ` default="1"` : ""}><name val="${escape(clean(style.name))}"/>${style.base === 0xfff ? "" : `<basedOn val="${style.base}"/>`}<pPr>${paragraphXml(style.paragraph, style.base)}</pPr>${lettersXml(style.letters, style.base)}${conditions.join("")}</style>`;
  }).join("");
  const usual = (at: number): string => escape(fonts[u16(sheet, 2 + at)] ?? "Times New Roman");
  linked["styles.xml"] = `<x><docDefaults><rPrDefault><rPr><rFonts ascii="${usual(12)}" hAnsi="${usual(16)}"/></rPr></rPrDefault></docDefaults>${styleXml}</x>`;
  linked["numbering.xml"] = `<x>${lists.join("")}</x>`;
  const settings = block(31);
  linked["settings.xml"] = `<x><defaultTabStop val="${u16(settings, 10)}"/>${settings.getUint8(0) & 1 ? "<evenAndOddHeaders/>" : ""}</x>`;
  for (const kind of ["styles", "numbering", "settings"]) link(kind, `${kind}.xml`);
  linked["document.xml"] = `<x><body>${body}</body></x>`;
  for (const [name, xml] of Object.entries(linked)) {
    parts[`word/${name}`] = strToU8(xml);
    parts[`word/_rels/${name}.rels`] = strToU8(`<x>${links.join("")}</x>`);
  }
  const flow = docx({ name: file.name, bytes: zipSync(parts, { level: 0 }) });
  return { ...flow, notes: [...notes, ...flow.notes] };
}
