import { codesIn, compositeMetrics, contentsOf, copyDictionary, Name, numbers, parse, simpleMetrics, writeArg, type Arg } from "./edit-content";
import { characterOf, readFont, readMeanings, type FontFile } from "./edit-outlines";
import { isNameOfLetter, shrink } from "./edit-shrink";
import { mupdf, type Pdf } from "./pdf";

/** The fonts of a PDF list the letters that its text uses. After a redaction, they forget the ones that are no longer used anywhere: with the length of a black bar, they would tell a name. */

type Obj = mupdf.PDFObject;
const FILES = ["FontFile", "FontFile2", "FontFile3"];
const numberOf = (object: Obj): number => object.asIndirect();
const isStream = (object: Obj): boolean => object.isStream();

/** The fonts of some resources, each one with a number of its own. */
function fontsIn(document: Pdf, resources: Obj): [name: string, font: Obj][] {
  const list = resources.get("Font"), found: [string, Obj][] = [];
  if (!list.isDictionary()) return [];
  list.forEach((_, key) => { found.push([String(key), list.get(key as string)]); });
  return found.map(([name, font]) => { if (font.isIndirect() || !font.isDictionary()) return [name, font]; const own = document.addObject(font); list.put(name, own); return [name, own]; });
}

/** The looks of an annotation, in all its states. */
export function looksOf(annotation: Obj): Obj[] {
  return ["N", "R", "D"].flatMap((state) => { const look = annotation.get("AP", state), all: Obj[] = []; if (isStream(look)) return [look]; if (look.isDictionary()) look.forEach((one) => { if (isStream(one)) all.push(one); }); return all; });
}

/** The fonts that a page or a drawing can write with, also in the drawings inside it. */
export function fontsUnder(document: Pdf, holder: Obj, resources = holder.isStream() ? holder.get("Resources") : holder.getInheritable("Resources"), seen = new Set<number>()): number[] {
  const inside: Obj[] = [];
  for (const kind of ["XObject", "Pattern"]) resources.get(kind).forEach((value) => { if (isStream(value) && !seen.has(numberOf(value))) { seen.add(numberOf(value)); inside.push(value); } });
  resources.get("ExtGState").forEach((value) => { const mask = value.get("SMask", "G"); if (isStream(mask) && !seen.has(numberOf(mask))) { seen.add(numberOf(mask)); inside.push(mask); } });
  return [...fontsIn(document, resources).map(([, font]) => numberOf(font)), ...inside.flatMap((one) => fontsUnder(document, one, one.get("Resources"), seen))];
}

interface Use {
  codes: Set<number>;
  holders: [resources: Obj, name: string][];
  isNamed: boolean; // whether something still chooses it, even without writing
  isSpaced: boolean; // whether spaces are made wider: only the one byte code 32 is
  isShared: boolean; // whether a drawing writes the same codes with other fonts at other places
}

/** A stream that writes: a page, a drawing, or a letter that is a drawing itself. */
interface Written {
  object: Obj;
  isPage: boolean;
  fonts: Map<number, number>; // by operator
}

/** What each font of the file writes, everywhere: pages, drawings in them, annotations, patterns, masks, and the letters that are drawings themselves. */
function readUses(document: Pdf, isFollowed: (font: number) => boolean): { uses: Map<number, Use>; streams: Map<string, Written> } {
  const uses = new Map<number, Use>(), readers = new Map<number, ReturnType<typeof codesIn>>(), seen = new Set<string>(), listed = new Map<number, [string, Obj][]>(), streams = new Map<string, Written>();
  const useOf = (font: number): Use => { if (!uses.has(font)) uses.set(font, { codes: new Set(), holders: [], isNamed: false, isSpaced: false, isShared: false }); return uses.get(font)!; };

  function namesIn(resources: Obj): [string, Obj][] {
    const number = numberOf(resources), known = number ? listed.get(number) : undefined;
    if (known) return known;
    const found = fontsIn(document, resources);
    for (const [name, font] of found) if (numberOf(font)) useOf(numberOf(font)).holders.push([resources, name]);
    if (number) listed.set(number, found);
    return found;
  }

  function read(stream: string, object: Obj, resources: Obj, place: string, inherited: number, isWide: boolean): void {
    const key = `${stream} ${place} ${inherited} ${isWide}`;
    if (seen.has(key)) return;
    seen.add(key);
    const isPage = stream.startsWith("page"), written = streams.get(stream) ?? { object, isPage, fonts: new Map<number, number>() }, isAgain = streams.has(stream);
    streams.set(stream, written);
    const fonts = new Map(namesIn(resources).map(([name, font]) => [name, numberOf(font)])), objects = resources.get("XObject"), patterns = resources.get("Pattern"), saved: [number, boolean][] = [];
    let font = inherited, isSpaced = isWide;
    const ops = parse(isPage ? contentsOf(object) : object.readStream().asUint8Array().slice());
    for (const [index, { name, args }] of ops.entries()) {
      const texts = name === "TJ" ? (args[0] as unknown[]) : name === "Tj" || name === "'" || name === '"' ? [args.at(-1)] : [];
      if (name === "q") saved.push([font, isSpaced]);
      else if (name === "Q") [font, isSpaced] = saved.pop() ?? [font, isSpaced];
      else if (name === "Tf") { font = fonts.get((args[0] as Name).value) ?? 0; if (font) useOf(font).isNamed = true; }
      else if (name === "gs") { const own = resources.get("ExtGState", (args[0] as Name).value, "Font", 0); if (own.isIndirect()) { font = numberOf(own); useOf(font).isNamed = true; } }
      else if (name === "Tw" || name === '"') isSpaced = args[0] !== 0;
      else if (name === "Do") inside(objects.get((args[0] as Name).value), resources, place, font, isSpaced);
      if (!font || !texts.length) continue;
      const before = written.fonts.get(index), use = useOf(font);
      if (isAgain && before !== undefined && before !== font) use.isShared = useOf(before).isShared = true;
      if (!isPage || isFollowed(font)) written.fonts.set(index, font);
      if (!readers.has(font)) readers.set(font, codesIn(document.newIndirect(font)));
      const codes = readers.get(font);
      for (const text of texts) if (text instanceof Uint8Array && codes) for (const [start, end, code] of codes(text)) { use.codes.add(code); if (isSpaced && code === 32 && end - start === 1) use.isSpaced = true; }
    }
    // Patterns, masks, and drawings that nothing shows but that stay in the file.
    for (const list of [objects, patterns]) list.forEach((one) => { if (!streams.has(`form ${numberOf(one)}`)) inside(one, resources, place, 0, false); });
    resources.get("ExtGState").forEach((state) => { inside(state.get("SMask", "G"), resources, place, 0, false); });
  }

  function inside(form: Obj, outer: Obj, place: string, font: number, isSpaced: boolean): void {
    if (!isStream(form) || form.get("Subtype").toString() === "/Image") return;
    const own = form.get("Resources"), key = `form ${numberOf(form)}`;
    read(key, form, own.isDictionary() ? own : outer, own.isDictionary() ? key : place, font, isSpaced);
  }

  for (let index = 0; index < document.countPages(); index++) {
    const page = document.findPage(index), resources = page.getInheritable("Resources"), key = `page ${index}`;
    if (resources.isDictionary()) read(key, page, resources, key, 0, false);
    page.get("Annots").forEach((annotation) => { for (const look of looksOf(annotation)) inside(look, resources, key, 0, false); });
  }
  const form = document.getTrailer().get("Root", "AcroForm", "DR");
  if (form.isDictionary()) namesIn(form);

  // The letters of a Type 3 font are drawings, that can write with other fonts.
  const drawn = new Set<string>();
  for (let isNew = true; isNew; ) {
    isNew = false;
    for (const [number, { codes }] of [...uses]) {
      const font = document.newIndirect(number);
      if (font.get("Subtype").toString() !== "/Type3") continue;
      const names = differencesOf(font);
      for (const code of [...codes]) {
        const name = names.get(code), letter = name ? font.get("CharProcs", name) : null, key = `letter ${number} ${name}`;
        if (!letter || drawn.has(key) || !isStream(letter)) continue;
        drawn.add(key);
        isNew = true;
        read(`form ${numberOf(letter)}`, letter, font.get("Resources"), `letters ${number}`, 0, false);
      }
    }
  }
  return { uses, streams };
}

/** The names that a font gives to its codes. */
function differencesOf(font: Obj): Map<number, string> {
  const names = new Map<number, string>(), list = font.get("Encoding", "Differences");
  let code = 0;
  if (list.isArray()) list.forEach((item) => { if (item.isNumber()) code = item.asNumber(); else names.set(code++, item.asName()); });
  return names;
}

// What the usual encodings have for each code. The last one is the one of the forms of PDF.
const CODES = Uint8Array.from({ length: 256 }, (_, code) => code), FORMS = "ŁŒŠŸŽıłœšž", isLetter = (text: string): boolean => /^[\p{L}0-9]$/u.test(text) && !/[ﬁﬂ]/.test(text);
const USUAL = [...["0", "1", "2", "3", "4", "5", "6", "7", "8"].map((last) => `windows-125${last}`), "macintosh", "x-mac-cyrillic", "koi8-r", "koi8-u", "iso-8859-2", "iso-8859-5", "iso-8859-7", "iso-8859-15"].map((label) => [...new TextDecoder(label).decode(CODES)]);
USUAL.push([...String.fromCharCode(...CODES)].map((text, code) => (code === 134 ? "ƒ" : FORMS[code - 149] ?? text)));
const SIGNS = /^(\.notdef|fi|fl|acute|grave|circumflex|tilde|dieresis|ring|cedilla|caron|macron|breve|ogonek|hungarumlaut|dotaccent|nbspace|sfthyphen|middot|overscore)$/;

/** Whether the codes of a font can tell what was removed: letters that are not at their usual place may follow the order of a text, and a list with only some letters is the one of a text, also of the ones that nothing writes any more. */
function isTelling(font: Obj, written: Set<number>): boolean {
  const listed = [...differencesOf(font)].flatMap(([code, name]) => { const text = characterOf(name) ?? (SIGNS.test(name) ? "" : name); return isLetter(text) || text.length > 1 ? [{ code, text }] : []; });
  const usual = USUAL.filter((texts) => listed.every(({ code, text }) => texts[code] === text)), codes = new Set(listed.map(({ code }) => code));
  const isWhole = (from: number): boolean => usual.some((texts) => texts.slice(from, from + 128).every((text, at) => !isLetter(text) || codes.has(from + at)));
  return !usual.length || listed.some(({ code }) => !written.has(code) && !isWhole(code < 128 ? 0 : 128));
}

/** What MuPDF writes for some codes of a font, on a page of its own: which letter of the file, with which meaning. And what it looks like. */
function tryFont(font: Obj, codes: number[], size: number): { glyphs: { glyph: number; text: string }[]; pixels: Uint8ClampedArray } {
  const other = new mupdf.PDFDocument(), side = 60, across = 40, down = Math.ceil(codes.length / across), glyphs = codes.map(() => ({ glyph: -1, text: "" }));
  const text = codes.map((code, index) => `1 0 0 1 ${side * (index % across) + 25} ${side * Math.floor(index / across) + 25} Tm <${hexOf(code, size)}> Tj`).join(" ");
  other.insertPage(0, other.addPage([0, 0, side * across, side * down], 0, { Font: { F: other.graftObject(font) } }, `BT /F 24 Tf ${text} ET`));
  const page = other.loadPage(0);
  let last = glyphs[0];
  const see = (written: mupdf.Text, matrix: mupdf.Matrix) => written.walk({ showGlyph: (_font, own, glyph, letter) => {
    const at = mupdf.Matrix.concat(own, matrix);
    if (glyph >= 0) { last = glyphs[Math.floor(at[4] / side) + across * Math.floor(down - at[5] / side)]; if (last) last.glyph = glyph; }
    if (last && letter > 0 && letter !== 0xfffd) last.text += String.fromCodePoint(letter);
  } });
  const device = new mupdf.Device({ fillText: (one, matrix) => see(one, matrix), ignoreText: (one, matrix) => see(one, matrix) });
  page.run(device, mupdf.Matrix.identity);
  device.close();
  const sheet = page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false), pixels = sheet.getPixels().slice();
  sheet.destroy();
  page.destroy();
  other.destroy();
  return { glyphs, pixels };
}

const hexOf = (value: number, bytes: number): string => value.toString(16).padStart(2 * bytes, "0").toUpperCase();

/** The meaning of the codes of a font, as readers want it. */
function meaningsOf(meanings: Map<number, string>, size: number): string {
  const lines = [...meanings].sort(([a], [b]) => a - b).map(([code, text]) => `<${hexOf(code, size)}> <${text.split("").map((unit) => hexOf(unit.charCodeAt(0), 2)).join("")}>`);
  const blocks = Array.from({ length: Math.ceil(lines.length / 100) }, (_, index) => lines.slice(100 * index, 100 * index + 100)).map((block) => `${block.length} beginbfchar\n${block.join("\n")}\nendbfchar\n`).join("");
  return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo <</Registry (Adobe) /Ordering (UCS) /Supplement 0>> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<${"00".repeat(size)}> <${"FF".repeat(size)}>\nendcodespacerange\n${blocks}endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
}

const TAG = /^[A-Z]{6}\+/;
const innerOf = (font: Obj): Obj => { const inner = font.get("DescendantFonts", 0); return inner.isDictionary() ? inner : font; };
const isComposite = (font: Obj): boolean => font.get("Subtype").toString() === "/Type0";
const fileOf = (font: Obj): [key: string, file: Obj] | null => { const descriptor = innerOf(font).get("FontDescriptor"); for (const key of FILES) if (isStream(descriptor.get(key))) return [key, descriptor.get(key)]; return null; };
const nameOf = (font: Obj): string => { const name = font.get("BaseFont"); return name.isName() ? name.asName().replace(TAG, "") : "without a name"; };
/** Six letters that only depend on what stays. From E to Z: MuPDF draws the fonts that have "DF" or "DY" in their name in another way. */
const tagOf = (text: string): string => { return Array.from({ length: 6 }, (_, place) => { let sum = place; for (let at = 0; at < text.length; at++) sum = Math.imul(sum ^ text.charCodeAt(at), 16777619); return String.fromCharCode(69 + ((sum >>> 8) % 22)); }).join(""); };

/** A letter that a font writes. */
interface Letter {
  font: number;
  code: number;
  glyph: number; // in the file, or -1 when it draws nothing
  meaning: string | undefined;
  key: string; // its place among the others: by meaning, then by shape
}

/** A font as it will be, and the new codes of its letters. */
interface Made {
  font: number;
  codes: Map<number, number>;
  copy: Obj;
}

/**
 * Take the letters that nothing writes any more out of some fonts, and out of the ones that share their files. Many programs number the letters in the
 * order of the text, so the ones that stay would still spell what was removed: they get other numbers, in the order of the alphabet, everywhere.
 * No text moves. Gives the names of the fonts that can still tell something.
 */
export function forgetLetters(document: Pdf, touched: Set<number>): string[] {
  const files = new Set([...touched].flatMap((font) => { const file = fileOf(document.newIndirect(font)); return file ? [numberOf(file[1])] : []; }));
  const followed = new Map<number, boolean>(), isFollowed = (font: number): boolean => { if (!followed.has(font)) followed.set(font, touched.has(font) || files.has(numberOf(fileOf(document.newIndirect(font))?.[1] ?? document.newNull()))); return followed.get(font)!; };
  const { uses, streams } = readUses(document, isFollowed), typed = typedFonts(document), unknown = new Set<string>(), made = new Map<number, Made>(), copies = new Map<number, Obj[]>();
  const groups = Map.groupBy([...uses.keys()].filter(isFollowed), (font) => numberOf(fileOf(document.newIndirect(font))?.[1] ?? document.newIndirect(font)));

  for (const fonts of groups.values()) {
    const written = fonts.filter((font) => uses.get(font)!.codes.size), all = fonts.map((font) => document.newIndirect(font));
    if (fonts.some((font) => typed.has(font)) || all.some((font) => !codesIn(font))) { // people type with it, or its codes cannot be read
      for (const font of all) if (fileOf(font) || isStream(font.get("ToUnicode")) || isTelling(font, uses.get(numberOf(font))!.codes)) unknown.add(nameOf(font));
      continue;
    }
    for (const font of fonts) if (!written.includes(font)) {
      const { holders, isNamed } = uses.get(font)!, plain = isNamed ? document.addObject({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }) : null;
      for (const [resources, name] of holders) if (plain) resources.get("Font").put(name, plain); else resources.get("Font").delete(name);
    }
    if (!written.length) continue;
    const done = attempt(() => renew(document, written, uses, copies));
    for (const one of done?.made ?? []) made.set(one.font, one);
    if (!done?.isCertain) for (const font of written) unknown.add(nameOf(document.newIndirect(font)));
  }

  rewrite(document, streams, new Map([...made].filter(([font, { codes }]) => document.newIndirect(font).get("Encoding").isStream() || [...codes].some(([from, to]) => from !== to))), copies);
  for (const { font, copy } of made.values()) {
    const old = document.newIndirect(font), keys: string[] = [];
    old.forEach((_, key) => { keys.push(String(key)); });
    for (const key of keys) old.delete(key);
    copy.forEach((value, key) => { old.put(key, value); });
  }
  return [...unknown];
}

const hasOrder = (font: Obj): boolean => /^(Japan1|GB1|CNS1|Korea1|KR)$/.test(innerOf(font).get("CIDSystemInfo", "Ordering").isString() ? innerOf(font).get("CIDSystemInfo", "Ordering").asString() : "");

/** The letters that a font writes, with what they mean when it is known for certain. */
function lettersIn(number: number, font: Obj, codes: number[], file: FontFile | null): Omit<Letter, "key">[] {
  const listed = font.get("ToUnicode"), composite = isComposite(font);
  const meanings = isStream(listed) ? readMeanings(listed.readStream().asUint8Array().slice()) : null;
  if (composite) {
    const { cid } = compositeMetrics(font), map = innerOf(font).get("CIDToGIDMap"), places = isStream(map) ? map.readStream().asUint8Array().slice() : null;
    const said = !meanings && (hasOrder(font) || listed.isName()) && !font.get("Encoding").isStream() ? tryFont(font, codes, 2).glyphs : null;
    return codes.map((code, index) => ({ font: number, code, glyph: places ? (places[2 * cid(code)] ?? 0) * 256 + (places[2 * cid(code) + 1] ?? 0) : file ? file.cid(cid(code)) : cid(code), meaning: meanings ? meanings.get(code) : said?.[index]!.text || undefined }));
  }
  const names = differencesOf(font), said = tryFont(font, codes, 1).glyphs, base = font.get("Encoding").isName() || font.get("Encoding", "BaseEncoding").isName(), own = new Map([...(file?.names ?? [])].map(([letter, glyph]) => [glyph, letter]));
  return codes.map((code, index) => {
    const { glyph, text } = said[index]!, name = names.get(code), isSaid = name === undefined ? base : /^([A-Za-z]+|uni[0-9A-F]{4})$/.test(name);
    return { font: number, code, glyph, meaning: meanings ? meanings.get(code) : (isSaid && text) || own.get(glyph) || undefined };
  });
}

/** The same fonts with the letters that are written and no other, in an order that says nothing. */
function renew(document: Pdf, fonts: number[], uses: Map<number, Use>, copies: Map<number, Obj[]>): { made: Made[]; isCertain: boolean } {
  const objects = new Map(fonts.map((font) => [font, document.newIndirect(font)])), first = objects.get(fonts[0]!)!, found = fileOf(first), isDrawn = first.get("Subtype").toString() === "/Type3";
  const bytes = found?.[1].readStream().asUint8Array().slice(), file = bytes ? readFont(bytes) : null;
  const shapeOf = (letter: Omit<Letter, "key">): string => { if (file) return letter.glyph < 0 ? "" : JSON.stringify([file.outline(letter.glyph), file.width(letter.glyph)]); const drawing = isDrawn ? drawingOf(objects.get(letter.font)!, letter.code) : null; return drawing ? drawing.readStream().asString() : ""; };
  const letters = fonts.flatMap((font) => lettersIn(font, objects.get(font)!, [...uses.get(font)!.codes].sort((a, b) => a - b), file)).map((letter): Letter => ({ ...letter, key: `${letter.meaning ?? "\uffff"}\0${shapeOf(letter)}` }));
  const isByName = !!found && !isComposite(first) && found[0] !== "FontFile2";
  const keyOf = (letter: Letter): string => (isByName ? String(letter.glyph) : `${letter.glyph} ${letter.meaning ?? ""}`), simple = letters.filter(({ font }) => !isComposite(objects.get(font)!));
  letters.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  // Codes that are the ones of the alphabet itself say nothing.
  const decoders = ["windows-1252", "macintosh"].map((name) => new TextDecoder(name)), isAlphabet = decoders.some((decoder) => simple.every(({ code, meaning }) => code > 31 && meaning === decoder.decode(Uint8Array.of(code))));
  const isPlain = !isDrawn && isAlphabet && fonts.every((font) => (isByName || !found ? [] : [...differencesOf(objects.get(font)!)]).every(([code, name]) => !uses.get(font)!.codes.has(code) || isNameOfLetter(name)));
  const isListed = fonts.every((font) => isStream(objects.get(font)!.get("ToUnicode")));
  const isOutside = !found && !isDrawn, spaced = simple.filter(({ font, code }) => code === 32 && uses.get(font)!.isSpaced);
  const ranks = new Map<string, number>();
  for (const letter of letters) { const key = `${letter.glyph} ${letter.meaning ?? ""}`; if (!isComposite(objects.get(letter.font)!) && !ranks.has(key)) ranks.set(key, ranks.size + 1); }
  const isStuck = fonts.some((font) => uses.get(font)!.isShared) || letters.some(({ font }) => isComposite(objects.get(font)!) && uses.get(font)!.isSpaced);
  const isKept = isPlain || isStuck || ranks.size > 254 || (!isListed && simple.some(({ meaning }) => !meaning)) || spaced.some(({ meaning }) => meaning !== " " && meaning !== "\u00a0") || (isOutside && fonts.every((font) => objects.get(font)!.get("Encoding", "Differences").isNull()));
  if (isStuck && fonts.some((font) => isComposite(objects.get(font)!))) return { made: [], isCertain: false };
  const isStandard = isOutside && !isListed; // a font of the reader, called by its own codes

  const order = [0], places = new Map<string, number>();
  for (const letter of letters) { const key = keyOf(letter); if (!places.has(key)) places.set(key, order.push(letter.glyph) - 1); }
  const isBlank = order.length === 2 || (!!file && letters.every(({ glyph }) => !file.outline(glyph).length)); // one letter alone has no order, and spaces are no letters
  const spaces = new Set(spaced.map((letter) => `${letter.glyph} ${letter.meaning ?? ""}`));
  const codeOf = (letter: Letter): number => {
    if (isComposite(objects.get(letter.font)!)) return found ? places.get(keyOf(letter))! : letter.code;
    const key = `${letter.glyph} ${letter.meaning ?? ""}`, rank = ranks.get(key)!;
    return isKept ? letter.code : spaces.has(key) ? 32 : rank < 32 ? rank : rank + 1;
  };
  if (!isKept && spaces.size > 1) return { made: [], isCertain: false };

  const tag = tagOf(letters.map(({ key }) => key).join("\0")), rename = (name: string): string => name.replace(TAG, `${tag}+`);
  const isCoded = !!found && !isComposite(first) && !isByName && !isKept, codes = isCoded ? new Map(simple.map((letter) => [codeOf(letter), places.get(keyOf(letter))!])) : null;
  const small = bytes ? shrink(bytes, { glyphs: order, codes, rename }) : null, key = found?.[0];
  const stream = small ? document.addStream(small.bytes, { ...(key === "FontFile" ? { Length1: small.lengths[0], Length2: small.lengths[1], Length3: 0 } : key === "FontFile2" ? { Length1: small.bytes.length } : { Subtype: found![1].get("Subtype") }) } as never) : null;

  const made = fonts.map((font): Made => {
    const old = objects.get(font)!, mine = letters.filter((letter) => letter.font === font).map((letter) => ({ ...letter, to: codeOf(letter), name: isByName ? small!.names[places.get(keyOf(letter))!] : undefined })).sort((a, b) => a.to - b.to);
    const copy = document.addObject(copyDictionary(document, old)), composite = isComposite(old), inner = composite ? document.addObject(copyDictionary(document, innerOf(old))) : copy, isMoved = mine.some(({ code, to }) => code !== to) || isByName;
    if (composite) { const list = document.newArray(); list.push(inner); copy.put("DescendantFonts", list); copy.delete("FontDescriptor"); }
    for (const holder of new Set([copy, inner])) if (holder.get("BaseFont").isName()) holder.put("BaseFont", document.newName(rename(holder.get("BaseFont").asName())));
    if (inner.get("FontDescriptor").isDictionary()) {
      const descriptor = document.addObject(copyDictionary(document, inner.get("FontDescriptor")));
      for (const one of ["CharSet", "CIDSet"]) descriptor.delete(one);
      if (descriptor.get("FontName").isName()) descriptor.put("FontName", document.newName(rename(descriptor.get("FontName").asName())));
      if (stream) descriptor.put(key!, stream);
      if (isCoded) descriptor.put("Flags", document.newInteger((descriptor.get("Flags").isNumber() ? descriptor.get("Flags").asNumber() : 0) & ~32 | 4)); // its codes are its own
      inner.put("FontDescriptor", descriptor);
    }
    const meanings = new Map(mine.flatMap(({ to, meaning }) => (meaning === undefined ? [] : [[to, meaning] as const])));
    if (isStream(old.get("ToUnicode")) || (isMoved && meanings.size)) copy.put("ToUnicode", document.addStream(meaningsOf(meanings, composite ? 2 : 1), {}));
    if (composite) writeComposite(document, old, copy, inner, mine, !!found);
    else {
      if (isCoded) copy.delete("Encoding");
      if (isDrawn) redrawLetters(document, old, copy, mine, isKept, copies);
      writeSimple(document, old, copy, mine);
    }
    return { font, codes: new Map(mine.map(({ code, to }) => [code, to])), copy };
  });

  // Written side by side, the letters have to look as they did. A damaged file can be read in two ways.
  for (const { font, codes: moved, copy } of made) {
    if (isOutside) continue;
    const old = document.addObject(copyDictionary(document, objects.get(font)!)), composite = isComposite(old), before = [...moved.keys()], size = composite ? 2 : 1, cids = composite ? before.map(compositeMetrics(old).cid) : before;
    if (composite) old.put("Encoding", copy.get("Encoding"));
    const [one, other] = [tryFont(renamed(document, old, copy), cids, size).pixels, tryFont(copy, [...moved.values()], size).pixels];
    if (one.some((value, index) => value !== other[index])) throw new RangeError("A letter would look otherwise.");
  }
  return { made, isCertain: isStandard || isBlank || !isKept || isPlain };
}

/** A font under the name of another: MuPDF looks at the names. */
function renamed(document: Pdf, font: Obj, other: Obj): Obj {
  if (!isComposite(font)) { if (other.get("BaseFont").isName()) font.put("BaseFont", other.get("BaseFont")); return font; }
  const own = document.addObject(copyDictionary(document, innerOf(font))), list = document.newArray();
  own.put("BaseFont", innerOf(other).get("BaseFont"));
  list.push(own);
  font.put("DescendantFonts", list);
  return font;
}

/** Write the texts with the new codes. */
function rewrite(document: Pdf, streams: Map<string, Written>, made: Map<number, Made>, copies: Map<number, Obj[]>): void {
  const pages = new Map<string, Obj>(), readers = new Map([...made.keys()].map((font) => [font, codesIn(document.newIndirect(font))!]));
  for (const { object, isPage, fonts } of streams.values()) {
    if (![...fonts.values()].some((font) => made.has(font))) continue;
    // Pages can share what they write.
    const shared = isPage ? `${object.get("Contents").toString()} ${[...fonts].join(" ")}` : "", known = object.get("Contents").isIndirect() || object.get("Contents").isArray() ? pages.get(shared) : undefined;
    if (isPage && known) { object.put("Contents", known); continue; }
    const bytes = isPage ? contentsOf(object) : object.readStream().asUint8Array().slice(), buffer = new mupdf.Buffer();
    let at = 0;
    for (const [index, { name, args, start, end }] of parse(bytes).entries()) {
      const font = fonts.get(index), codes = font === undefined ? undefined : made.get(font)?.codes;
      if (!codes) continue;
      const size = isComposite(document.newIndirect(font!)) ? 2 : 1;
      const change = (text: Arg): Arg => (text instanceof Uint8Array ? Uint8Array.from(readers.get(font!)!(text).flatMap(([, , code]) => { const to = codes.get(code)!; return size === 2 ? [to >> 8, to & 255] : [to]; })) : text);
      buffer.writeBuffer(bytes.slice(at, start));
      buffer.write(`${args.map((arg) => writeArg(Array.isArray(arg) ? arg.map(change) : change(arg))).join(" ")} ${name}`);
      at = end;
    }
    buffer.writeBuffer(bytes.slice(at));
    if (isPage) { const stream = document.addStream(buffer, {}); object.put("Contents", stream); pages.set(shared, stream); }
    else for (const one of [object, ...(copies.get(numberOf(object)) ?? [])]) one.writeStream(buffer);
  }
}

/** A damaged font file ends too early, or has no part where another says that it is. There is no other way to know it. */
function attempt<T>(make: () => T): T | null {
  try { return make(); } catch (error) { if (error instanceof RangeError || error instanceof TypeError) return null; throw error; }
}

/** The fonts that the fields of a form are written with: any letter can come. */
function typedFonts(document: Pdf): Set<number> {
  const form = document.getTrailer().get("Root", "AcroForm"), fonts = form.get("DR", "Font"), found = new Set<number>(), seen = new Set<number>();
  const visit = (field: Obj): void => {
    if (seen.has(numberOf(field))) return;
    seen.add(numberOf(field));
    const look = field.getInheritable("DA"), name = /\/(\S+)\s+[\d.]+\s+Tf/.exec((look.isString() ? look : form.get("DA")).isString() ? (look.isString() ? look : form.get("DA")).asString() : "")?.[1];
    if (name && fonts.get(name).isIndirect()) found.add(numberOf(fonts.get(name)));
    field.get("Kids").forEach(visit);
  };
  form.get("Fields").forEach(visit);
  return found;
}

interface Placed extends Letter {
  to: number; // its new code
  name: string | undefined; // in the file
}

/** The drawing of a letter in a Type 3 font. */
function drawingOf(font: Obj, code: number): Obj | null {
  const name = differencesOf(font).get(code), drawing = name === undefined ? null : font.get("CharProcs", name);
  return drawing && isStream(drawing) ? drawing : null;
}

function writeSimple(document: Pdf, old: Obj, font: Obj, letters: Placed[]): void {
  const byCode = new Map(letters.map((letter) => [letter.to, letter]));
  if (old.get("Widths").isArray()) {
    const { width } = simpleMetrics(old), unit = old.get("Subtype").toString() === "/Type3" ? 1000 * old.get("FontMatrix", 0).asNumber() : 1, [first, last] = [letters[0]!.to, letters.at(-1)!.to], widths = document.newArray();
    for (let code = first; code <= last; code++) widths.push(document.newReal(byCode.has(code) ? +(width(byCode.get(code)!.code) / unit).toFixed(5) : 0));
    font.put("Widths", widths);
    font.put("FirstChar", document.newInteger(first));
    font.put("LastChar", document.newInteger(last));
  }
  const names = differencesOf(old), encoding = font.get("Encoding"), named = letters.flatMap(({ code, to, name }) => { const own = name ?? names.get(code); return own === undefined ? [] : [[to, own] as const]; });
  if (old.get("Subtype").toString() === "/Type3" || encoding.isNull() && !letters.some(({ name }) => name) || !letters.some(({ name }) => name) && !names.size) return;
  const list = document.newArray(), own = document.newDictionary();
  own.put("Type", document.newName("Encoding"));
  if (encoding.isName() || encoding.get("BaseEncoding").isName()) own.put("BaseEncoding", encoding.isName() ? encoding : encoding.get("BaseEncoding"));
  for (const [code, name] of named) { list.push(document.newInteger(code)); list.push(document.newName(name)); }
  own.put("Differences", list);
  font.put("Encoding", own);
}

/** The drawings of the letters of a Type 3 font, in their new order, with only the pictures that they show. */
function redrawLetters(document: Pdf, old: Obj, font: Obj, letters: Placed[], isKept: boolean, copies: Map<number, Obj[]>): void {
  const drawings = document.newDictionary(), list = document.newArray(), encoding = document.newDictionary(), names = differencesOf(old), called = new Set<string>(), resources = old.get("Resources"), done = new Set<string>();
  for (const { code, to } of letters) {
    const drawing = drawingOf(old, code), name = isKept ? names.get(code) : `g${to}`;
    if (!drawing || name === undefined) continue;
    list.push(document.newInteger(to));
    list.push(document.newName(name));
    if (done.has(name)) continue;
    done.add(name);
    const bytes = drawing.readStream().asUint8Array().slice(), dictionary = copyDictionary(document, drawing);
    for (const { args } of parse(bytes)) for (const arg of args) if (arg instanceof Name) called.add(arg.value);
    for (const key of ["Length", "Filter", "DecodeParms"]) dictionary.delete(key);
    const own = document.addStream(bytes, dictionary);
    copies.set(numberOf(drawing), [...(copies.get(numberOf(drawing)) ?? []), own]);
    drawings.put(name, own);
  }
  encoding.put("Type", document.newName("Encoding"));
  encoding.put("Differences", list);
  font.put("Encoding", encoding);
  font.put("CharProcs", drawings);
  const box = document.newArray();
  for (let side = 0; side < 4; side++) box.push(document.newInteger(0));
  font.put("FontBBox", box); // it was the one of all the letters
  if (!resources.isDictionary()) return;
  const own = copyDictionary(document, resources);
  resources.forEach((all, kind) => {
    if (!all.isDictionary()) return;
    const less = document.newDictionary();
    for (const name of called) if (!all.get(name).isNull()) less.put(name, all.get(name));
    own.put(kind as string, less);
  });
  font.put("Resources", own);
}

function writeComposite(document: Pdf, old: Obj, font: Obj, inner: Obj, letters: Placed[], isNew: boolean): void {
  const { cid, width } = compositeMetrics(old), before = innerOf(old), usual = before.get("DW").isNumber() ? before.get("DW").asNumber() : 1000, vertical = before.get("W2"), encoding = old.get("Encoding");
  const all = new Map(letters.map((letter) => [isNew ? letter.to : cid(letter.code), letter])), numbered = [...all].sort(([a], [b]) => a - b), one = (number: number): Obj => document.newInteger(number);
  if (before.get("W").isArray()) {
    const list = document.newArray();
    let run: Obj | null = null, last = -2;
    for (const [number, { code }] of numbered) {
      if (width(code) === usual) continue;
      if (!run || number !== last + 1) { run = document.newArray(); list.push(one(number)); list.push(run); }
      run.push(document.newReal(width(code)));
      last = number;
    }
    inner.put("W", list);
  }
  if (vertical.isArray()) {
    const known = new Map<number, number[]>(), list = document.newArray();
    for (let at = 0; at < vertical.length; ) {
      const first = vertical.get(at).asNumber(), second = vertical.get(at + 1);
      if (second.isArray()) { const values = numbers(second); for (let index = 0; 3 * index < values.length; index++) known.set(first + index, values.slice(3 * index, 3 * index + 3)); at += 2; }
      else { for (let place = first; place <= second.asNumber(); place++) known.set(place, [2, 3, 4].map((next) => vertical.get(at + next).asNumber())); at += 5; }
    }
    for (const [number, { code }] of numbered) { const values = known.get(cid(code)); if (!values) continue; const own = document.newArray(); for (const value of values) own.push(document.newReal(value)); list.push(one(number)); list.push(own); }
    inner.put("W2", list);
  }
  if (!isNew) return; // the letters are the ones of a font of the reader
  const isVertical = encoding.isName() ? encoding.asName().endsWith("V") : encoding.get("WMode").toString() === "1" || /\/WMode\s+1\b/.test(encoding.readStream().asString());
  font.put("Encoding", document.newName(isVertical ? "Identity-V" : "Identity-H"));
  const system = document.newDictionary();
  system.put("Registry", document.newString("Adobe"));
  system.put("Ordering", document.newString("Identity"));
  system.put("Supplement", one(0));
  inner.put("CIDSystemInfo", system);
  if (inner.get("Subtype").toString() === "/CIDFontType2") inner.put("CIDToGIDMap", document.newName("Identity")); else inner.delete("CIDToGIDMap");
}
