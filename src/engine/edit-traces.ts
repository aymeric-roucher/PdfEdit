import { mupdf, type Pdf } from "./pdf";
import { parse, writeArg, type Arg, type Rect } from "./edit-content";

/** The places of a PDF, on its pages and out of sight, that hold some words. */

type Obj = mupdf.PDFObject;

export interface Trace {
  id: string; // the same each time the same changes are saved
  where: string;
  text: string; // what is written there
  effect: string; // what taking it out does, when it is more than taking out the words
  usual: boolean; // whether it is a copy that nothing needs, taken out unless the person keeps it
}

export interface Words {
  sure: string[]; // the lines that were removed, the words chosen by the person, and their names and numbers
  maybe: string[]; // words that say little, that may only have a capital because they start a line, or in small letters
  hasOrdinary: boolean; // whether words in small letters were left out, since they are everywhere
}

// Words

const EDGES = /^[\s.,;:!?()[\]{}"'«»“”‘’<>*•-]+|[\s.,;:!?()[\]{}"'«»“”‘’<>*•-]+$/gu;
const clean = (text: string): string => text.normalize("NFKC").replace(/\s+/g, " ").replace(EDGES, "");

const NUMBER = /(?<![\p{L}\p{N}])(?:\p{Lu}{2}\d{2}(?:\s?[\p{Lu}\d]{4}){2,}(?:\s?(?:\d[\p{Lu}\d]{0,2}|[\p{Lu}\d]{1,2}\d))?|\+?\(?\d(?:[\s.\-/()]{0,2}\d){5,})(?![\p{L}\p{N}])/gu; // of a bank account, a card, a phone or a day
const AMOUNT = /(?<![\d.,])(?:\d{1,3}(?:[\s.,'’]\d{3})+|\d{5,})(?:[.,]\d{2})?(?!\d)|(?<![\d.,])\d+[.,]\d{2}(?!\d)/g;
const TITLE = /^(?:Mr|Mrs|Ms|Dr|Mme|Mlle)$/, MONEY = /^(?:EUR|USD|GBP|CHF|CAD|AUD|JPY|CNY|SEK|NOK|DKK|PLN)$/, SMALL = 40; // words in small letters: more than that is a text, not a secret

/** What to look for elsewhere, from the lines that were removed. `isOrdinary` tells the words that the file uses everywhere. */
export function wordsOf(lines: string[], chosen: string[], isOrdinary: (word: string) => boolean): Words {
  const sure = new Set<string>(), maybe = new Set<string>(), small = new Set<string>(), all = [...chosen, ...lines].map((line) => line.normalize("NFKC"));
  const telling = (word: string) => /^\p{Lu}|\d/u.test(word) ? sure : maybe;
  all.forEach((line, index) => { // a word cut by a hyphen at the end of a line
    const start = /[\p{L}\p{N}]+(?=[-‐\u00ad]\s*$)/u.exec(line)?.[0], end = /^\s*([\p{L}\p{N}]+)/u.exec(all[index + 1] ?? "")?.[1];
    if (start && end) telling(start).add(start + end).add(`${start}-${end}`);
  });
  for (const line of all.map(clean)) {
    const numbers = [NUMBER, AMOUNT].flatMap((pattern) => [...line.matchAll(pattern)].map(([number]) => clean(number))), pieces = new Set(numbers.flatMap((number) => number.split(" ")));
    for (const number of numbers) sure.add(number);
    if (line.length > 1) (/^\p{Ll}{1,3}$/u.test(line) && !chosen.some((word) => clean(word) === line) ? maybe : sure).add(line); // “of” alone says nothing
    for (const [, name] of line.matchAll(/([\p{L}\p{N}]+[._-][\p{L}\p{N}._-]+)@/gu)) sure.add(name!); // of an email address
    const parts = line.split(" ").map((part) => clean(part));
    if (parts.length > 1) parts.forEach((part, index) => {
      if (/\d/.test(part)) { if (part.length > 3) (pieces.has(part) && !numbers.includes(part) || /^\d{4}$/.test(part) ? maybe : sure).add(part); }
      else if (part.includes("@")) sure.add(part);
      else if (MONEY.test(part) || TITLE.test(part)) return;
      else if (part.length > 1 && /^\p{Lu}/u.test(part)) (index && !/[.!?:]$/.test(line.split(" ")[index - 1]!) ? sure : maybe).add(part);
      else if (part.length >= LONG && /^\p{L}/u.test(part)) small.add(part);
    });
  }
  const rare = small.size > SMALL ? [] : [...small].filter((word) => !isOrdinary(word));
  for (const word of rare) maybe.add(word);
  for (const word of sure) maybe.delete(word);
  return { sure: [...sure], maybe: [...maybe], hasOrdinary: rare.length < small.size };
}

/** The words that a file has on its pages more than a few times. */
export function ordinaryIn(document: Pdf): (word: string) => boolean {
  const counts = new Map<string, number>();
  for (let index = 0; index < document.countPages(); index++) {
    const page = document.loadPage(index);
    for (const word of page.toStructuredText("").asText().match(/[\p{L}\p{M}\p{N}'’-]+/gu) ?? []) counts.set(same(word), (counts.get(same(word)) ?? 0) + 1);
    page.destroy();
  }
  return (word) => (counts.get(same(word)) ?? 0) > 3;
}

/** The letters of a word, to compare it whatever its accents and separators are. */
const same = (word: string): string => word.normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

/** The words worth looking for inside longer ones. */
const LONG = 5, MOST = 12; // letters, and places before they are only counted
const digitsIn = (word: string): number => word.match(/\d/g)?.length ?? 0;
const isAmount = (word: string): boolean => /^\d+$/.test(word) ? word.length >= 4 : [...word.matchAll(AMOUNT)].some(([amount]) => amount === word);
const isNumber = (word: string): boolean => isAmount(word) || digitsIn(word) >= 6 && /^[\p{L}\p{N}\s.\-/()+]+$/u.test(word);
const inLonger = (word: string): boolean => isNumber(word) ? digitsIn(word) >= 6 : !/\s/.test(word) && same(word).length >= LONG;

const APART = "[\\s.,'’\\-‐‑‒–/()]{0,3}", OTHERS: Record<string, string> = { ł: "l", ø: "o", đ: "d", ı: "i", ß: "ss", æ: "ae", œ: "oe" }; // letters that are not a letter and an accent

/** `whole` words, or the ones that are also inside longer words. A number has any separators, a word can be cut at the end of a line, and `loose` ones can have other accents. */
function patternOf(words: string[], whole = true, loose = true): RegExp | null {
  if (!words.length) return null;
  const letter = "[\\p{L}\\p{N}\\p{M}]", isLetter = (text = "") => /^[\p{L}\p{N}]/u.test(text), escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/, "\\$&");
  const one = (word: string) => {
    if (isAmount(word)) {
      const [, main, cents = ""] = /^(.*?)([.,]\d{2})?$/.exec(word)!, digits = [...main!].filter((text) => /\d/.test(text)).join("[\\s.,'’]?");
      return `(?<!\\d|\\d[.,'’])${digits}${/[1-9]/.test(cents) ? `[.,]${cents.slice(1)}` : "(?:[.,]\\d{2})?"}(?!\\d|[.,'’]\\d{3})`;
    }
    const number = isNumber(word), isLoose = loose && same(word).length >= 4, letters = number ? [...same(word)] : word.normalize("NFKD").match(/\P{M}\p{M}*/gu) ?? [];
    const body = letters.map((text, index) => {
      if (/\s/.test(text)) return isLoose ? "[\\s+_.\\-]{0,3}" : "\\s*";
      if (text === "-") return isLoose ? `[-‐‑‒–_+\\s]${/\d/.test(word) ? "?" : ""}\\n?` : "[-‐‑‒–]\\n?";
      if (text === "." && isLoose) return "[._+\\-\\s]?";
      if (/['’‘ʼ′`]/.test(text)) return isLoose ? "['’‘ʼ′`\\-_+\\s]?" : "['’‘ʼ′`]"; // they look the same, and programs change one into another
      const base = [...text][0]!, other = OTHERS[base.toLowerCase()], plain = isLoose && other ? `(?:${base}|${other})` : escape(base);
      const accents = !isLetter(base) ? "" : isLoose ? (text.includes("\u0308") ? "(?:e|\\p{M}*)" : "\\p{M}*") : `${text.slice(base.length)}(?!\\p{M})`;
      return plain + accents + (index === letters.length - 1 ? "" : number ? APART : isLetter(text) && isLetter(letters[index + 1]) ? "(?:[-‐]\\n)?" : "");
    }).join("");
    return `${whole && isLetter(letters[0]) ? `(?<!${letter})` : ""}${body}${whole && isLetter(letters.at(-1)) ? `(?!${letter})` : ""}`;
  };
  return new RegExp(words.toSorted((a, b) => b.length - a.length).map(one).join("|"), "giu");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The letters behind the codes of an address, like %C3%A9. */
function decoded(codes: string): string {
  const bytes = Uint8Array.from(codes.match(/[0-9a-f]{2}/gi)!, (code) => parseInt(code, 16)), text = utf8.decode(bytes);
  return text.includes("\ufffd") ? latin.decode(bytes) : text;
}

/** Where words are in a text, whatever the way its letters are written: ligatures, separate accents, hidden hyphens, the codes of addresses, and the ones of XML. */
function find(raw: string, pattern: RegExp | null, xml = false): [start: number, end: number][] {
  if (!pattern) return [];
  let text = "";
  const starts: number[] = [], ends: number[] = [];
  for (const { 0: unit, 1: codes, 2: number, 3: name, index } of raw.matchAll(xml ? /((?:%[0-9a-f]{2})+)|&(?:#(x?[0-9a-f]+)|(\w+));|\P{M}\p{M}*|\p{M}/giu : /((?:%[0-9a-f]{2})+)|\P{M}\p{M}*|\p{M}/giu)) {
    const code = number ? Number(/^x/i.test(number) ? `0${number}` : number) : 0;
    const letters = codes ? decoded(codes) : number ? (code <= 0x10ffff ? String.fromCodePoint(code) : "") : name ? (ENTITIES[name] ?? unit) : unit;
    const plain = letters.normalize("NFKD").replace(/\u00ad/g, raw[index + 1] === "\n" ? "-" : "").replace(/[\u200b-\u200d\ufeff]/g, "");
    for (let part = 0; part < plain.length; part++) { text += plain[part]; starts.push(index); ends.push(index + unit.length); }
  }
  return [...text.matchAll(pattern)].filter(({ 0: hit }) => hit).map(({ 0: hit, index }) => [starts[index]!, ends[index + hit.length - 1]!]);
}

/** The words that contain one that is searched, without the ones that are in `taken`. */
function findLonger(raw: string, pattern: RegExp | null, taken: [number, number][], xml = false): [number, number][] {
  const found = new Map<number, [number, number]>();
  for (let [start, end] of find(raw, pattern, xml)) {
    if (taken.some(([from, to]) => start < to && from < end)) continue;
    for (let left = 40; left && /[\p{L}\p{N}\p{M}]/u.test(raw[start - 1] ?? ""); left--) start--;
    for (let left = 40; left && /[\p{L}\p{N}\p{M}]/u.test(raw[end] ?? ""); left--) end++;
    found.set(start, [start, Math.max(end, found.get(start)?.[1] ?? 0)]);
  }
  return [...found.values()];
}

const without = (raw: string, ranges: [number, number][], instead: string): string => ranges.reduceRight((text, [start, end]) => text.slice(0, start) + instead + text.slice(end), raw);

// Text of the pages

interface Letter { text: string; quad: mupdf.Quad; size: number; origin: mupdf.Point }

/** The letters of a page, in the order they are drawn, with a space or a new line where there is a gap, even when each one was placed alone. */
export function lettersOf(page: Pick<mupdf.PDFPage, "toStructuredText">): Letter[] {
  const drawn: Letter[] = [];
  page.toStructuredText("preserve-whitespace,ignore-actualtext").walk({ onChar(text, origin, _font, size, quad) { drawn.push({ text, quad, size, origin }); } });
  return spaced(drawn);
}

/** The same letters from left to right and from top to bottom, whatever the order they are drawn in. */
export function inOrder(letters: Letter[]): Letter[] {
  const placed = letters.filter(({ text }) => text.trim()).map((letter) => {
    const { quad, size } = letter, angle = Math.round((Math.atan2(quad[7] - quad[5], quad[6] - quad[4]) * 180) / Math.PI), cos = Math.cos((angle * Math.PI) / 180), sin = Math.sin((angle * Math.PI) / 180);
    return { letter, size, angle, along: quad[4] * cos + quad[5] * sin, down: quad[5] * cos - quad[4] * sin };
  }).sort((a, b) => a.angle - b.angle || a.down - b.down);
  const lines: (typeof placed)[] = [];
  for (const one of placed) { const last = lines.at(-1), first = last?.[0]; if (first && first.angle === one.angle && one.down - first.down < 0.3 * first.size) last!.push(one); else lines.push([one]); }
  // A letter drawn twice at the same place, to look bold or to have a shadow, is read once.
  return spaced(lines.flatMap((line) => line.sort((a, b) => a.along - b.along).filter((one, index) => !line.slice(Math.max(0, index - 3), index).some((other) => other.letter.text === one.letter.text && one.along - other.along < 0.15 * one.size))).map(({ letter }) => letter));
}

function spaced(drawn: Letter[]): Letter[] {
  const letters: Letter[] = [];
  let last: Letter | null = null;
  const gap = (text: string, letter: Letter) => letters.push({ ...letter, text });
  for (const letter of drawn) {
    const { quad, size } = letter;
    if (last) {
      const [ax, ay] = [(last.quad[2] + last.quad[6]) / 2, (last.quad[3] + last.quad[7]) / 2], [bx, by] = [(quad[0] + quad[4]) / 2, (quad[1] + quad[5]) / 2];
      const [ux, uy] = [last.quad[6] - last.quad[4], last.quad[7] - last.quad[5]], length = Math.hypot(ux, uy) || 1, along = ((bx - ax) * ux + (by - ay) * uy) / length, aside = Math.abs((bx - ax) * uy - (by - ay) * ux) / length;
      if (aside > 0.5 * size || along > 2 * size || along < -size) gap("\n", last); else if (along > 0.25 * size) gap(" ", last);
    }
    letters.push((last = letter));
  }
  return letters;
}

const boxOf = ({ quad }: Letter): Rect => { const xs = [quad[0], quad[2], quad[4], quad[6]], ys = [quad[1], quad[3], quad[5], quad[7]]; return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };

/** Some words on a page, with their zones, slightly smaller than their letters so that the ones around stay. */
function onPage(page: mupdf.PDFPage, whole: RegExp | null, longer: RegExp | null): Hit[] {
  const letters = lettersOf(page), hits = readIn(letters, whole, longer), known = new Set(hits.flatMap((hit) => hit.letters));
  return [...hits, ...readIn(inOrder(letters), whole, longer).filter((hit) => !hit.letters.some((letter) => known.has(letter)))];
}

interface Hit { word: string; isLonger: boolean; text: string; areas: Rect[]; letters: string[] }

function readIn(letters: Letter[], whole: RegExp | null, longer: RegExp | null): Hit[] {
  const places: number[] = [];
  letters.forEach(({ text }, index) => { for (let at = 0; at < text.length; at++) places.push(index); });
  const text = letters.map((letter) => letter.text).join("");
  const exact = find(text, whole), hits = [...exact.map((range) => ({ range, isLonger: false })), ...findLonger(text, longer, exact).map((range) => ({ range, isLonger: true }))];
  return hits.map(({ range: [start, end], isLonger }) => ({
    isLonger,
    word: text.slice(start, end),
    letters: [...new Set(places.slice(start, end))].filter((index) => letters[index]!.text.trim()).map((index) => letters[index]!.quad.join()),
    text: text.slice(Math.max(0, start - 30), end + 30).replace(/\s+/g, " ").trim(),
    areas: [...new Set(places.slice(start, end))].filter((index) => letters[index]!.text.trim()).map((index) => { const [x0, y0, x1, y1] = boxOf(letters[index]!), w = 0.1 * (x1 - x0), h = 0.15 * (y1 - y0); return [x0 + w, y0 + h, x1 - w, y1 - h]; }),
  }));
}

// Everything else

const INFORMATION: Record<string, string> = { Title: "The title of the document", Author: "The author of the document", Subject: "The subject of the document", Keywords: "The keywords of the document" };
const PLACES = "The name of a place in the document", FILE = "An attached file", SCRIPT = "A script", ADDRESS = "The address of a link", COPY = "Hidden information about the document", DESCRIPTION = "A description for screen readers", FIELD_NAME = "The name of a form field";
const EFFECTS: Record<string, string> = { [FILE]: "The whole file goes away.", [SCRIPT]: "The whole script goes away.", [ADDRESS]: "The link will lead nowhere.", [FIELD_NAME]: "The field gets another name.", [PLACES]: "The place gets another name." };
const CONTENT = /^(Form|PatternType)$/;

/** What a text of a PDF is for. */
function describe(holder: Obj, key: string, isInformation: boolean): string {
  const has = (name: string) => !holder.get(name).isNull();
  if (isInformation) return INFORMATION[key] ?? COPY;
  if (key === "URI" || key === "IsMap") return ADDRESS;
  if (key === "JS") return SCRIPT;
  if (has("EF") || holder.get("Type").toString() === "/Filespec" || key === "UF") return FILE;
  if (key === "Names" || key === "Dest" || key === "D" || key === "Limits") return PLACES;
  if (has("Rect") || has("FT") || has("Kids") || key === "TU") {
    if (has("FT") || has("Parent") || key === "TU" || holder.get("Subtype").toString() === "/Widget") return key === "T" || key === "TM" ? FIELD_NAME : "A form field";
    return "A comment";
  }
  if (["V", "DV", "Opt", "CA", "RC", "AC", "TM"].includes(key)) return "A form field";
  if (["ActualText", "Alt", "E"].includes(key) || holder.get("Type").toString() === "/StructElem" || (has("S") && has("P"))) return DESCRIPTION;
  if (key === "Title" && has("Parent")) return "A bookmark";
  return COPY;
}

const utf8 = new TextDecoder("utf-8", { fatal: false }), utf16 = new TextDecoder("utf-16be"), utf16le = new TextDecoder("utf-16le"), latin = new TextDecoder("latin1");

/** The ways to read some bytes: nothing says which one a hidden part uses. */
const readings = (bytes: Uint8Array): string[] => [utf8.decode(bytes), latin.decode(bytes), ...(bytes.includes(0) ? [utf16.decode(bytes), utf16.decode(bytes.subarray(1)), utf16le.decode(bytes)] : [])];
/** The ways to read a text of a PDF, the right one first. */
const readingsOf = (value: Obj): string[] => { const text = value.asString(), bytes = value.asByteString(); return [text, ...readings(bytes).filter((other) => other !== text)]; };

const nameOf = (value: Obj): string => (value.isName() ? value.asName() : "");
const isPicture = (stream: Obj): boolean => nameOf(stream.get("Subtype")) === "Image";
const isFont = (stream: Obj): boolean => /^(Type1C|CIDFontType0C|OpenType)$/.test(nameOf(stream.get("Subtype"))) || stream.get("Length1").isNumber();

/** The parts of the file that are known by who uses them. */
function roles(document: Pdf): { information: number; scripts: Set<number>; forms: Set<number>; files: Map<number, Obj>; drawn: Set<number> } {
  const trailer = document.getTrailer(), xfa = trailer.get("Root", "AcroForm", "XFA"), scripts = new Set<number>(), forms = new Set<number>(), files = new Map<number, Obj>(), drawn = new Set<number>();
  if (xfa.isArray()) xfa.forEach((part) => forms.add(part.asIndirect())); else if (xfa.isStream()) forms.add(xfa.asIndirect());
  const look = (value: Obj) => {
    if (value.get("JS").isStream()) scripts.add(value.get("JS").asIndirect());
    if (value.get("EF").isDictionary()) value.get("EF").forEach((file) => files.set(file.asIndirect(), value));
    for (const key of ["Contents", "CharProcs"]) { const inside = value.get(key); if (inside.isStream()) drawn.add(inside.asIndirect()); else if (inside.isArray() || inside.isDictionary()) inside.forEach((part) => { if (part.isStream()) drawn.add(part.asIndirect()); }); }
    value.forEach((inner) => { if (!inner.isIndirect() && inner.isDictionary()) look(inner); });
  };
  for (let number = 1; number < document.countObjects(); number++) { const object = document.newIndirect(number); if (object.isDictionary()) look(object); }
  return { information: trailer.get("Info").asIndirect(), scripts, forms, files, drawn };
}

export interface Search {
  traces: Trace[];
  crowded: Map<string, number>; // the words that are inside too many longer ones to list them, with how many
  unread: string[]; // the attached files: what is packed inside them cannot be read
  common: Map<string, number[]>; // the words that say little, and the pages where they are read: they are only told
  more: { page: number; areas: Rect[] }[]; // the zones of the chosen words on the pages
}

/** Find words everywhere in a PDF, and take out the ones that are chosen. `deep` also looks in parts that nothing can be taken out of. */
export function search(document: Pdf, { sure, maybe }: Words, chosen: (trace: Trace) => boolean, deep = false): Search {
  const all = patternOf([...sure, ...maybe]), certain = patternOf(sure, true, false), told = patternOf(sure), inner = [...sure, ...maybe].filter(inLonger), longer = patternOf(inner, false), traces = new Map<string, Trace>(), answers = new Map<string, boolean>();
  const { information, scripts, forms, files, drawn } = roles(document), changedFields = new Set<number>(), gone: Obj[] = [], unread = new Set<string>(), more: Search["more"] = [], drawnWords: [string, [number, number][]][] = [], common: Search["common"] = new Map(), read = new Map<string, number>();
  const counted = new Map<string, Set<string>>();

  /** Whether the person wants these words out of this place. */
  function wants(where: string, text: string, ranges: [number, number][], isUsual: boolean, xml = false, longer = ""): boolean {
    const [start, end] = ranges[0]!, excerpt = `${start > 40 ? "…" : ""}${text.slice(Math.max(0, start - 40), end + 40).replace(/[\s\0]+/g, " ").trim()}${text.length > end + 40 ? "…" : ""}`, id = `${where}: ${excerpt}${longer && ` (${longer})`}`;
    if (!traces.has(id)) {
      const trace = { id, where, text: excerpt, effect: EFFECTS[where] ?? "", usual: isUsual && !(where in EFFECTS) && find(text, certain, xml).length > 0 };
      traces.set(id, trace);
      answers.set(id, chosen(trace));
    }
    return answers.get(id)!;
  }

  /** The same for words that contain one of the searched ones. */
  function wantsLonger(where: string, text: string, ranges: [number, number][]): boolean {
    const found = text.slice(...ranges[0]!).replace(/-?\s+/g, ""), core = inner.find((word) => same(found).includes(same(word)))!, before = new Set(traces.keys()), isWanted = wants(where, text, ranges, false, false, found);
    for (const [id, trace] of traces) if (!before.has(id)) {
      trace.effect = [`“${found}” contains “${core}”.`, trace.effect].filter(Boolean).join(" ");
      counted.set(core, (counted.get(core) ?? new Set()).add(id));
    }
    return isWanted;
  }

  /** What to take out of a text, or null when it has none of the words. */
  function cutOf(where: string, text: string, isUsual: boolean, xml = false): [number, number][] | null {
    const exact = find(text, all, xml), inside = findLonger(text, longer, exact, xml);
    if (!exact.length && !inside.length) return null;
    return [...(exact.length && wants(where, text, exact, isUsual, xml) ? exact : []), ...(inside.length && wantsLonger(where, text, inside) ? inside : [])].sort(([a], [b]) => a - b);
  }

  function visit(value: Obj, put: (text: Obj) => void, holder: Obj, key: string, owner: number): void {
    if (value.isIndirect()) return;
    if (value.isString()) {
      if (key === "ID") return;
      for (const text of readingsOf(value)) {
        const where = describe(holder, key, owner === information), ranges = cutOf(where, text, true);
        if (!ranges) continue;
        if (ranges.length) {
          if (where === FILE) gone.push(holder);
          else put(document.newString(where === ADDRESS || where === SCRIPT ? "" : without(text, ranges, where in EFFECTS ? "hidden" : "")));
          if (where === "A form field") changedFields.add(owner);
        }
        break;
      }
    } else if (value.isArray()) value.forEach((inner, index) => visit(inner, (text) => value.put(index, text), holder, key, owner));
    else if (value.isDictionary()) inside(value, owner);
    else if (deep && value.isName()) { const text = value.asName(), ranges = find(text, all); if (ranges.length) wants("An internal label", text, ranges, false); }
  }
  function inside(dictionary: Obj, owner: number): void {
    dictionary.forEach((value, key) => {
      if (deep) { const ranges = find(String(key), all); if (ranges.length) wants("An internal label", String(key), ranges, false); }
      visit(value, (text) => dictionary.put(key, text), dictionary, String(key), owner);
    });
  }

  function stream(object: Obj, number: number): void {
    if (isPicture(object) || isFont(object)) return;
    const bytes = object.readStream().asUint8Array().slice(), type = nameOf(object.get("Type")), xml = type === "Metadata" || forms.has(number);
    if (drawn.has(number) || CONTENT.test(nameOf(object.get("Subtype"))) || object.get("PatternType").isNumber()) { content(object, bytes); return; }
    const isFile = type === "EmbeddedFile" || files.has(number), where = isFile ? FILE : scripts.has(number) ? SCRIPT : COPY;
    if (!xml && !isFile && !scripts.has(number) && !deep) return;
    for (const [index, read] of readings(bytes).entries()) {
      const text = read.includes("begincmap") ? read.replace(/<[\da-f\s]*>/gi, (codes) => " ".repeat(codes.length)) : read; // the codes of the letters of a font are not words
      const ranges = cutOf(xml || isFile || scripts.has(number) ? where : "A hidden part of the file", text, xml, xml || isFile);
      if (!ranges) continue;
      if (ranges.length) {
        if (isFile) gone.push(files.get(number) ?? object, object);
        else object.writeStream(xml && !index ? without(text, ranges, "") : ""); // what is not in the usual writing goes away whole
      }
      break;
    }
  }

  /** The words said by the marks of a content, and the ones it draws. */
  function content(object: Obj, bytes: Uint8Array): void {
    const pieces: Uint8Array[] = [];
    let at = 0, shown = "";
    const strings = (arg: Arg | undefined): string => (arg instanceof Uint8Array ? latin.decode(arg) : Array.isArray(arg) ? arg.map((part) => (typeof part === "number" && part < -180 ? " " : strings(part))).join("") : arg instanceof Map ? [...arg.values()].map(strings).join(" ") : "");
    const encoder = new TextEncoder();
    for (const { name, args, start, end } of parse(bytes)) {
      if (/^(Tj|TJ|'|")$/.test(name)) shown += strings(args.at(-1));
      else if (/^(Td|TD|Tm|T\*|ET)$/.test(name)) shown += "\n";
      if ((name !== "BDC" && name !== "DP") || !(args[1] instanceof Map)) continue;
      let changed = false;
      const kept = new Map([...args[1]].map(([key, value]): [string, Arg] => {
        if (!(value instanceof Uint8Array)) return [key, value];
        const text = document.newByteString(value), hit = readingsOf(text).map((reading) => ({ reading, ranges: cutOf(DESCRIPTION, reading, true) })).find(({ ranges }) => ranges);
        if (!hit?.ranges?.length) return [key, value];
        changed = true;
        return [key, document.newString(without(hit.reading, hit.ranges, "")).asByteString()];
      }));
      if (!changed) continue;
      pieces.push(bytes.subarray(at, start), encoder.encode(`${writeArg(args[0]!)} ${writeArg(kept)} ${name}`));
      at = end;
    }
    if (pieces.length) { const buffer = new mupdf.Buffer(); for (const piece of [...pieces, bytes.subarray(at)]) buffer.writeBuffer(piece.slice()); object.writeStream(buffer); }
    if (!deep) return;
    for (const text of readings(Uint8Array.from(shown, (letter) => letter.charCodeAt(0) & 255))) for (const reading of [text, text.replaceAll("\n", "")]) {
      const ranges = find(reading, all);
      if (ranges.length) { drawnWords.push([reading, ranges]); return; }
    }
  }

  if (all) {
    for (let number = 1; number < document.countObjects(); number++) {
      const object = document.newIndirect(number);
      if (object.isStream()) { if (!isFont(object)) stream(object, number); inside(object, number); }
      else if (object.isString()) visit(object.resolve(), (text) => document.newIndirect(number).writeObject(text), document.newDictionary(), "", number);
      else if (object.isArray()) object.forEach((value, index) => visit(value, (text) => object.put(index, text), document.newDictionary(), "", number));
      else if (object.isDictionary()) inside(object, number);
    }
    visit(document.getTrailer().resolve(), () => {}, document.newDictionary(), "", 0);
  }
  for (let index = 0; index < document.countPages(); index++) {
    const page = document.loadPage(index);
    for (const { word, isLonger, text, areas } of onPage(page, told, patternOf(sure.filter(inLonger), false))) {
      const where = `The text of page ${index + 1}`, start = Math.max(0, text.indexOf(word));
      if (isLonger ? wantsLonger(where, text, [[start, start + word.length]]) : wants(where, text, [[0, text.length]], false)) more.push({ page: index, areas });
    }
    for (const { word, isLonger } of deep ? onPage(page, all, longer) : []) {
      if (!isLonger) read.set(same(word), (read.get(same(word)) ?? 0) + 1);
      const name = isLonger ? (sure.some((other) => inLonger(other) && same(word).includes(same(other))) ? null : word) : find(word, told).length ? null : (maybe.find((other) => same(other) === same(word)) ?? word);
      if (name && common.get(name)?.at(-1) !== index + 1) common.set(name, [...(common.get(name) ?? []), index + 1]);
    }
    page.destroy();
  }
  // The words of a page are drawn once. The ones drawn more often than they are read are in a stamp, a mask or something hidden.
  const drawnTimes = Map.groupBy(drawnWords.flatMap(([text, ranges]) => ranges.map((range) => ({ text, range }))), ({ text, range }) => same(text.slice(...range)));
  for (const [word, places] of drawnTimes) if (places.length > (read.get(word) ?? 0)) for (const { text, range } of places) wants("Words drawn outside the text of the pages", text, [range], false);
  const crowded = new Map<string, number>();
  for (const [word, ids] of counted) if (ids.size > MOST) { crowded.set(word, ids.size); for (const id of ids) traces.delete(id); }
  for (const [, file] of files) unread.add([file.get("UF"), file.get("F")].find((name) => name.isString())?.asString() ?? "without a name");
  if (gone.length) removeFiles(document, gone);
  if (changedFields.size) redraw(document, changedFields);
  return { traces: [...traces.values()], crowded, unread: [...unread], common, more };
}

/** Empty some objects, so that nothing that still leads to them shows what they were. */
export function gut(objects: Obj[]): void {
  for (const object of objects) {
    if (object.isStream()) object.writeStream("");
    if (object.isStream() || object.isDictionary()) { const keys: string[] = []; object.forEach((_, key) => { if (key !== "Length") keys.push(String(key)); }); for (const key of keys) object.delete(key); }
  }
}

/** Take files out of the list of attached files, and empty them. */
export function removeFiles(document: Pdf, files: Obj[]): void {
  const numbers = new Set(files.map((file) => file.asIndirect()).filter(Boolean)), seen = new Set<number>();
  const isGone = (value: Obj): boolean => { let found = numbers.has(value.asIndirect()); if (!found && value.get("EF").isDictionary()) value.get("EF").forEach((stream) => { found ||= numbers.has(stream.asIndirect()); }); return found; };
  const tree = (node: Obj): void => {
    if (!node.isDictionary() || seen.has(node.asIndirect())) return;
    if (node.isIndirect()) seen.add(node.asIndirect());
    const names = node.get("Names"), kids = node.get("Kids");
    if (names.isArray()) for (let at = names.length - 2; at >= 0; at -= 2) if (isGone(names.get(at + 1))) { names.delete(at + 1); names.delete(at); }
    if (kids.isArray()) kids.forEach(tree);
  };
  const root = document.getTrailer().get("Root");
  tree(root.get("Names", "EmbeddedFiles"));
  for (const holder of [root, ...Array.from({ length: document.countPages() }, (_, index) => document.findPage(index))]) {
    const list = holder.get("AF");
    if (list.isArray()) for (let at = list.length - 1; at >= 0; at--) if (isGone(list.get(at))) list.delete(at);
    const annotations = holder.get("Annots");
    if (annotations.isArray()) for (let at = annotations.length - 1; at >= 0; at--) if (isGone(annotations.get(at).get("FS"))) annotations.delete(at);
  }
  const streams: Obj[] = [];
  for (const file of files) if (file.get("EF").isDictionary()) file.get("EF").forEach((stream) => streams.push(stream));
  gut([...streams, ...files]);
}

/** Draw again the fields whose value changed. */
export function redraw(document: Pdf, fields: Set<number>): void {
  for (let index = 0; index < document.countPages(); index++) {
    const page = document.loadPage(index);
    for (const widget of page.getWidgets()) {
      const object = widget.getObject();
      let isChanged = false;
      for (let above = object; above.isDictionary(); above = above.get("Parent")) isChanged ||= fields.has(above.asIndirect());
      if (!isChanged || widget.isButton()) continue;
      object.delete("AP");
      widget.update();
    }
    page.destroy();
  }
}

