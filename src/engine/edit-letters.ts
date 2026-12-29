import { codesIn, compositeMetrics, contentsOf, copyDictionary, Name, numbers, parse, simpleMetrics } from "./edit-content";
import { readMeanings } from "./edit-outlines";
import { shrink } from "./edit-shrink";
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
}

/** What each font of the file writes, everywhere: pages, drawings in them, annotations, patterns, masks, and the letters that are drawings themselves. */
function readUses(document: Pdf): Map<number, Use> {
  const uses = new Map<number, Use>(), readers = new Map<number, ReturnType<typeof codesIn>>(), seen = new Set<string>(), listed = new Map<number, [string, Obj][]>();
  const useOf = (font: number): Use => { if (!uses.has(font)) uses.set(font, { codes: new Set(), holders: [], isNamed: false }); return uses.get(font)!; };

  function namesIn(resources: Obj): [string, Obj][] {
    const number = numberOf(resources), known = number ? listed.get(number) : undefined;
    if (known) return known;
    const found = fontsIn(document, resources);
    for (const [name, font] of found) if (numberOf(font)) useOf(numberOf(font)).holders.push([resources, name]);
    if (number) listed.set(number, found);
    return found;
  }

  function read(bytes: () => Uint8Array, resources: Obj, inherited: number, key: string): void {
    if (seen.has(key)) return;
    seen.add(key);
    const fonts = new Map(namesIn(resources).map(([name, font]) => [name, numberOf(font)])), objects = resources.get("XObject"), patterns = resources.get("Pattern"), saved: number[] = [];
    let font = inherited;
    const write = (text: unknown) => {
      if (!(text instanceof Uint8Array) || !font) return;
      if (!readers.has(font)) readers.set(font, codesIn(document.newIndirect(font)));
      const { codes } = useOf(font);
      for (const code of readers.get(font)?.(text) ?? []) codes.add(code);
    };
    for (const { name, args } of parse(bytes())) {
      if (name === "q") saved.push(font);
      else if (name === "Q") font = saved.pop() ?? font;
      else if (name === "Tf") { font = fonts.get((args[0] as Name).value) ?? 0; if (font) useOf(font).isNamed = true; }
      else if (name === "gs") { const own = resources.get("ExtGState", (args[0] as Name).value, "Font", 0); if (own.isIndirect()) { font = numberOf(own); useOf(font).isNamed = true; } }
      else if (name === "Tj" || name === "'" || name === '"') write(args.at(-1));
      else if (name === "TJ") (args[0] as unknown[]).forEach(write);
      else if (name === "Do") inside(objects.get((args[0] as Name).value), resources, font);
    }
    // Patterns, masks, and drawings that nothing shows but that stay in the file.
    for (const list of [objects, patterns]) list.forEach((one) => { if (!seen.has(`any ${numberOf(one)}`)) inside(one, resources, 0); });
    resources.get("ExtGState").forEach((state) => { inside(state.get("SMask", "G"), resources, 0); });
  }

  function inside(form: Obj, outer: Obj, font: number): void {
    if (!isStream(form) || form.get("Subtype").toString() === "/Image") return;
    seen.add(`any ${numberOf(form)}`);
    read(() => form.readStream().asUint8Array().slice(), form.get("Resources").isDictionary() ? form.get("Resources") : outer, font, `${numberOf(form)} ${font}`);
  }

  for (let index = 0; index < document.countPages(); index++) {
    const page = document.findPage(index), resources = page.getInheritable("Resources");
    if (resources.isDictionary()) read(() => contentsOf(page), resources, 0, `page ${index}`);
    page.get("Annots").forEach((annotation) => { for (const look of looksOf(annotation)) inside(look, resources, 0); });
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
        const name = names.get(code), key = `letter ${number} ${name}`;
        if (!name || drawn.has(key) || !isStream(font.get("CharProcs", name))) continue;
        drawn.add(key);
        isNew = true;
        read(() => font.get("CharProcs", name).readStream().asUint8Array().slice(), font.get("Resources"), 0, key);
      }
    }
  }
  return uses;
}

/** The names that a font gives to its codes. */
function differencesOf(font: Obj): Map<number, string> {
  const names = new Map<number, string>(), list = font.get("Encoding", "Differences");
  let code = 0;
  if (list.isArray()) list.forEach((item) => { if (item.isNumber()) code = item.asNumber(); else names.set(code++, item.asName()); });
  return names;
}

/** The letters of a font file that MuPDF draws for some codes. */
function glyphsOf(font: Obj, codes: number[]): Set<number> {
  const other = new mupdf.PDFDocument(), hex = (code: number) => code.toString(16).padStart(2, "0"), glyphs = new Set<number>();
  other.insertPage(0, other.addPage([0, 0, 1000, 1000], 0, { Font: { F: other.graftObject(font) } }, `BT /F 1 Tf ${codes.map((code) => `<${hex(code)}> Tj`).join(" ")} ET`));
  const see = (text: mupdf.Text) => text.walk({ showGlyph: (_font, _matrix, glyph) => { if (glyph >= 0) glyphs.add(glyph); } }), device = new mupdf.Device({ fillText: see, ignoreText: see }), page = other.loadPage(0);
  page.run(device, mupdf.Matrix.identity);
  device.close();
  page.destroy();
  other.destroy();
  return glyphs;
}

const hexOf = (value: number, bytes: number): string => value.toString(16).padStart(2 * bytes, "0").toUpperCase();

/** The meaning of some codes, one by one: the ranges of before could go over the ones that are gone. */
function meaningsFor(data: Uint8Array, codes: Set<number>): string {
  const space = parse(data).find(({ name }) => name === "endcodespacerange"), size = space?.args[0] instanceof Uint8Array ? space.args[0].length : 1;
  const all = [...readMeanings(data)].filter(([code]) => codes.has(code)).sort(([a], [b]) => a - b), lines = all.map(([code, text]) => `<${hexOf(code, size)}> <${text.split("").map((unit) => hexOf(unit.charCodeAt(0), 2)).join("")}>`);
  const blocks = Array.from({ length: Math.ceil(lines.length / 100) }, (_, index) => lines.slice(100 * index, 100 * index + 100)).map((block) => `${block.length} beginbfchar\n${block.join("\n")}\nendbfchar\n`).join("");
  return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo <</Registry (Adobe) /Ordering (UCS) /Supplement 0>> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<${"00".repeat(size)}> <${"FF".repeat(size)}>\nendcodespacerange\n${blocks}endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
}

const TAG = /^[A-Z]{6}\+/;

/**
 * Take the letters that nothing writes any more out of some fonts, and out of the ones that share their files. The others keep their codes and
 * their widths, so no text moves. Gives the names of the fonts that still list them.
 */
export function forgetLetters(document: Pdf, touched: Set<number>): string[] {
  const uses = readUses(document), unknown = new Set<string>(), byFile = new Map<number, number[]>();
  const innerOf = (font: Obj): Obj => { const inner = font.get("DescendantFonts", 0); return inner.isDictionary() ? inner : font; };
  const fileOf = (font: Obj): [key: string, file: Obj] | null => { const descriptor = innerOf(font).get("FontDescriptor"); for (const key of FILES) if (isStream(descriptor.get(key))) return [key, descriptor.get(key)]; return null; };
  for (const number of uses.keys()) { const file = fileOf(document.newIndirect(number)); if (file) byFile.set(numberOf(file[1]), [...(byFile.get(numberOf(file[1])) ?? []), number]); }
  const chosen = new Set([...touched].filter((number) => uses.has(number)));
  for (const fonts of byFile.values()) if (fonts.some((font) => chosen.has(font))) for (const font of fonts) chosen.add(font);

  const typed = typedFonts(document), tags = new Map<number, string>();
  // From E to Z: MuPDF draws the fonts that have "DF" or "DY" in their name in another way.
  const random = () => String.fromCharCode(...crypto.getRandomValues(new Uint8Array(6)).map((byte) => 69 + (byte % 22)));
  const nameOf = (font: Obj): string => { const name = font.get("BaseFont"); return name.isName() ? name.asName().replace(TAG, "") : "without a name"; };
  const wanted = new Map<number, Set<number>>(), isNumbered = new Map<number, boolean>(), readable = new Set<number>();

  for (const number of chosen) {
    const font = document.newIndirect(number), { codes, holders, isNamed } = uses.get(number)!, file = fileOf(font);
    if (typed.has(number) || !codesIn(font)) { // people type with it, or its codes cannot be read
      if (file || isStream(font.get("ToUnicode"))) unknown.add(nameOf(font));
      continue;
    }
    if (!codes.size) {
      const plain = isNamed ? document.addObject({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }) : null;
      for (const [resources, name] of holders) if (plain) resources.get("Font").put(name, plain); else resources.get("Font").delete(name);
      readable.add(number);
      continue;
    }
    readable.add(number);
    const isComposite = font.get("Subtype").toString() === "/Type0", inner = isComposite ? document.addObject(copyDictionary(document, innerOf(font))) : font, sorted = [...codes].sort((a, b) => a - b);
    if (isComposite) { const list = document.newArray(); list.push(inner); font.put("DescendantFonts", list); } // others can share it
    if (file) {
      const key = numberOf(file[1]), glyphs = wanted.get(key) ?? new Set<number>();
      wanted.set(key, glyphs);
      isNumbered.set(key, (isNumbered.get(key) ?? false) || isComposite);
      if (isComposite) {
        const { cid } = compositeMetrics(font), map = inner.get("CIDToGIDMap"), places = isStream(map) ? map.readStream().asUint8Array().slice() : null;
        for (const code of sorted) glyphs.add(places ? (places[2 * cid(code)] ?? 0) * 256 + (places[2 * cid(code) + 1] ?? 0) : cid(code));
      } else for (const glyph of glyphsOf(font, sorted)) glyphs.add(glyph);
    }
    const meanings = font.get("ToUnicode");
    if (isStream(meanings)) font.put("ToUnicode", document.addStream(meaningsFor(meanings.readStream().asUint8Array().slice(), codes), {}));
    if (isComposite) forgetComposite(document, font, inner, sorted); else forgetSimple(document, font, sorted);
    if (!tags.has(file ? numberOf(file[1]) : number)) tags.set(file ? numberOf(file[1]) : number, random());
    const tag = tags.get(file ? numberOf(file[1]) : number)!;
    for (const holder of new Set([font, inner])) { const own = holder.get("BaseFont"); if (own.isName() && TAG.test(own.asName())) holder.put("BaseFont", document.newName(own.asName().replace(TAG, `${tag}+`))); }
    const descriptor = inner.get("FontDescriptor");
    if (descriptor.isDictionary()) {
      for (const key of ["CharSet", "CIDSet"]) descriptor.delete(key);
      const own = descriptor.get("FontName");
      if (own.isName() && TAG.test(own.asName())) descriptor.put("FontName", document.newName(own.asName().replace(TAG, `${tag}+`)));
    }
  }

  for (const [number, glyphs] of wanted) {
    const all = byFile.get(number)!, fonts = all.filter((font) => uses.get(font)!.codes.size);
    if (all.some((font) => !readable.has(font))) { for (const font of fonts) unknown.add(nameOf(document.newIndirect(font))); continue; }
    const [key, file] = fileOf(document.newIndirect(fonts[0]!))!, bytes = file.readStream().asUint8Array().slice(), small = attempt(() => shrink(bytes, { glyphs, isNumbered: isNumbered.get(number)!, rename: (name) => name.replace(TAG, `${tags.get(number)}+`) }));
    if (!small) { for (const font of fonts) unknown.add(nameOf(document.newIndirect(font))); continue; }
    const entries: Record<string, unknown> = { ...(key === "FontFile" ? { Length1: small.lengths[0], Length2: small.lengths[1], Length3: small.lengths[2] } : key === "FontFile2" ? { Length1: small.bytes.length } : {}) };
    if (key === "FontFile3") entries.Subtype = file.get("Subtype");
    const stream = document.addStream(small.bytes, entries);
    for (const font of byFile.get(number)!) innerOf(document.newIndirect(font)).get("FontDescriptor").put(key, stream);
  }
  return [...unknown];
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

function forgetSimple(document: Pdf, font: Obj, codes: number[]): void {
  const used = new Set(codes), encoding = font.get("Encoding"), names = differencesOf(font);
  if (font.get("Widths").isArray()) {
    const { width } = simpleMetrics(font), unit = font.get("Subtype").toString() === "/Type3" ? 1000 * font.get("FontMatrix", 0).asNumber() : 1, [first, last] = [codes[0]!, codes.at(-1)!];
    const widths = document.newArray();
    for (let code = first; code <= last; code++) widths.push(document.newReal(used.has(code) ? +(width(code) / unit).toFixed(5) : 0));
    font.put("Widths", widths);
    font.put("FirstChar", document.newInteger(first));
    font.put("LastChar", document.newInteger(last));
  }
  if (encoding.get("Differences").isArray()) {
    const list = document.newArray(), own = copyDictionary(document, encoding);
    for (const [code, name] of names) if (used.has(code)) { list.push(document.newInteger(code)); list.push(document.newName(name)); }
    own.put("Differences", list);
    font.put("Encoding", own);
  }
  if (font.get("Subtype").toString() !== "/Type3") return;
  const kept = document.newDictionary(), mine = new Set(codes.map((code) => names.get(code))), called = new Set<string>(), resources = font.get("Resources");
  font.get("CharProcs").forEach((letter, name) => {
    if (!mine.has(String(name))) return;
    kept.put(name as string, letter);
    if (isStream(letter)) for (const { args } of parse(letter.readStream().asUint8Array().slice())) for (const arg of args) if (arg instanceof Name) called.add(arg.value);
  });
  font.put("CharProcs", kept);
  if (!resources.isDictionary()) return;
  const own = copyDictionary(document, resources);
  resources.forEach((list, kind) => {
    if (!list.isDictionary()) return;
    const less = document.newDictionary();
    list.forEach((value, name) => { if (called.has(String(name))) less.put(name as string, value); });
    own.put(kind as string, less);
  });
  font.put("Resources", own);
}

function forgetComposite(document: Pdf, font: Obj, inner: Obj, codes: number[]): void {
  const { cid, width } = compositeMetrics(font), byCid = new Map(codes.map((code) => [cid(code), code])), cids = [...byCid.keys()].sort((a, b) => a - b), map = inner.get("CIDToGIDMap"), usual = inner.get("DW").isNumber() ? inner.get("DW").asNumber() : 1000;
  if (inner.get("W").isArray()) {
    const list = document.newArray();
    for (const one of cids) if (width(byCid.get(one)!) !== usual) { const own = document.newArray(); own.push(document.newReal(width(byCid.get(one)!))); list.push(document.newInteger(one)); list.push(own); }
    inner.put("W", list);
  }
  if (inner.get("W2").isArray()) {
    const list = document.newArray(), old = inner.get("W2"), used = new Set(cids);
    const keep = (one: number, values: number[]) => { if (!used.has(one)) return; const own = document.newArray(); for (const value of values) own.push(document.newReal(value)); list.push(document.newInteger(one)); list.push(own); };
    for (let at = 0; at < old.length; ) {
      const first = old.get(at).asNumber(), second = old.get(at + 1);
      if (second.isArray()) { const all = numbers(second); for (let index = 0; 3 * index < all.length; index++) keep(first + index, all.slice(3 * index, 3 * index + 3)); at += 2; }
      else { for (let one = first; one <= second.asNumber(); one++) keep(one, [2, 3, 4].map((place) => old.get(at + place).asNumber())); at += 5; }
    }
    inner.put("W2", list);
  }
  if (!isStream(map)) return;
  const old = map.readStream().asUint8Array().slice(), places = new Uint8Array(2 * (cids.at(-1)! + 1));
  for (const one of cids) places.set(old.subarray(2 * one, 2 * one + 2), 2 * one);
  inner.put("CIDToGIDMap", document.addStream(places, {}));
}
