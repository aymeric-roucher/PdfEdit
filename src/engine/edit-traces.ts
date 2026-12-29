import { mupdf, type Pdf } from "./pdf";
import { barOver, rotate, type Corners, type Spot } from "./edit-types";
import { bandsOf, boxOf, EVEN, inkOn, wholeWords } from "./edit-ink";
import { kindsIn, type Kind } from "./edit-kinds";
import { parse, readContent, spokenIn, writeArg, type Arg, type Rect } from "./edit-content";
import { asDrawn, FORMS, inOrder as readFromRight, isRtl, RTL } from "./right-to-left";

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

/** Letters of other alphabets, and small capitals, that look like the ones of a word in Latin letters. */
const pairs = (from: string, to: string): [string, string][] => [...from].map((letter, index) => [letter, to[index]!]);
const LOOK = new Map([
  ...pairs("\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0423\u0425\u0406\u0405\u0408", "ABEKMHOPCTYXISJ"), ...pairs("\u0430\u0435\u043e\u0440\u0441\u0443\u0445\u0456\u0455\u0458", "aeopcyxisj"), // Cyrillic
  ...pairs("\u0391\u0392\u0395\u0396\u0397\u0399\u039a\u039c\u039d\u039f\u03a1\u03a4\u03a5\u03a7", "ABEZHIKMNOPTYX"), ...pairs("\u03b1\u03b9\u03ba\u03bd\u03bf\u03c1\u03c5", "aikvopu"), // Greek
  ...pairs("ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢ", "abcdefghijklmnoprstuvwyz"),
]);
/** The same text with one sign for all the dashes, one for all the apostrophes, and the usual digits. Each letter keeps its place. */
const plain = (text: string): string => text
  .replace(/[\p{L}\p{M}]*[^\p{ASCII}\p{M}][\p{L}\p{M}]*/gu, (word) => (/\p{Script=Latin}/u.test(word) ? word.replace(/\P{ASCII}/gu, (letter) => LOOK.get(letter) ?? letter) : word))
  .replace(/[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g, "-").replace(/[’‘´`′ʹʻʼʽˈ]/g, "'").replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) & 15));
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u0640]/g;

const SPECIAL: Record<string, string> = { ł: "l", ø: "o", đ: "d", ð: "d", þ: "th", ı: "i", ß: "ss", æ: "ae", œ: "oe", "\u06cc": "\u064a", "\u0649": "\u064a", "\u06a9": "\u0643", "\u06be": "\u0647", "\u06c1": "\u0647" }; // letters that are not a letter and an accent, and the ones of Persian and Urdu that Arabic writes otherwise
/** The letters without what changes from one writing to another. A second form has the letters that stand for an accent: Müller is also written Mueller. */
function fold(text: string, isSecond = false): string {
  const letters = text.normalize("NFKD").toLowerCase();
  return (isSecond ? letters.replace(/([aou])\u0308/g, "$1e").replace(/a\u030a/g, "aa").replace(/ø/g, "oe") : letters).replace(/[\u0300-\u036f\u0591-\u05c7\u064b-\u065f]/g, "").replace(/[łøđðþıßæœ\u06cc\u0649\u06a9\u06be\u06c1]/g, (letter) => SPECIAL[letter]!);
}
const formsOf = (text: string): string[] => [...new Set([fold(plain(text)), fold(plain(text), true)])];

const EDGES = /^[\s.,;:!?()[\]{}"'«»“”‘’<>*•-]+|[\s.,;:!?()[\]{}"'«»“”‘’<>*•-]+$/gu;
const clean = (text: string): string => plain(text).normalize("NFKC").replace(INVISIBLE, "").replace(/\s+/g, " ").replace(EDGES, "");

/** Words of English and French that say nothing alone. */
export const COMMON = new Set(("the an and or of to in on at by for from with without as is are was were be been it its this that these those he she we you they his her our your their my me him us them not no yes if so but all any each some such than then there here when where which who what how why has have had do does did can could would should shall must into over under about after before between more most other only also up out off " +
  "le la les un une des du de et ou où en au aux ce cet cette ces il elle on nous vous ils elles je tu sa ses ma mes ta tes notre nos votre vos leur leurs ne pas non oui si que qui quoi dont dans par pour sur sous avec sans chez vers entre est sont été être avait avoir ont mais donc car comme plus moins très tout tous toute toutes même aussi puis ainsi se lui").split(" "));
const isCommon = (word: string): boolean => /^\p{Lu}?\p{Ll}+$/u.test(word) && COMMON.has(word.toLowerCase());

const NUMBER = /(?<![\p{L}\p{N}])(?:\p{Lu}{2}\d{2}(?:\s?[\p{Lu}\d]{4}){2,}(?:\s?(?:\d[\p{Lu}\d]{0,2}|[\p{Lu}\d]{1,2}\d))?|\+?\(?\d(?:[\s.\-/()·]{0,2}\d){5,})(?![\p{L}\p{N}])/gu; // of a bank account, a card, a phone or a day
const AMOUNT = /(?<![\d.,])(?:\d{1,3}(?:[\s.,'’]\d{3})+|\d{5,})(?:[.,]\d{2})?(?!\d)|(?<![\d.,])\d+[.,]\d{2}(?!\d)/g;
const TITLE = /^(?:Mr|Mrs|Ms|Dr|Mme|Mlle)$/, MONEY = /^(?:EUR|USD|GBP|CHF|CAD|AUD|JPY|CNY|SEK|NOK|DKK|PLN)$/, SMALL = 40; // words in small letters: more than that is a text, not a secret

/** What to look for elsewhere, from the lines that were removed. `isOrdinary` tells the words that the file uses everywhere. */
export function wordsOf(lines: string[], chosen: string[], isOrdinary: (word: string) => boolean): Words {
  const sure = new Set<string>(), maybe = new Set<string>(), small = new Set<string>(), all = [...chosen, ...lines].map((line) => plain(line).normalize("NFKC")), asked = new Set(chosen.map(clean));
  let hasCommon = false;
  const telling = (word: string) => /^\p{Lu}|\d/u.test(word) ? sure : maybe;
  all.forEach((line, index) => { // a word cut by a hyphen at the end of a line
    const start = /[\p{L}\p{N}]+(?=[-‐\u00ad]\s*$)/u.exec(line)?.[0], end = /^\s*([\p{L}\p{N}]+)/u.exec(all[index + 1] ?? "")?.[1];
    if (start && end) telling(start).add(start + end).add(`${start}-${end}`);
  });
  for (const line of all.map(clean)) {
    if (line && !asked.has(line) && line.split(" ").every(isCommon)) { hasCommon = true; continue; }
    const numbers = [NUMBER, AMOUNT].flatMap((pattern) => [...line.matchAll(pattern)].map(([number]) => clean(number))), pieces = new Set(numbers.flatMap((number) => number.split(" ")));
    for (const number of numbers) sure.add(number);
    if (line.length > 1) (/^\p{Ll}{1,3}$/u.test(line) && !asked.has(line) ? maybe : sure).add(line); // “of” alone says nothing
    for (const [, name] of line.matchAll(/([\p{L}\p{N}]+[._-][\p{L}\p{N}._-]+)@/gu)) sure.add(name!); // of an email address
    const parts = line.split(" ").map((part) => clean(part));
    if (parts.length > 1) parts.forEach((part, index) => {
      if (isCommon(part)) { hasCommon = true; return; }
      if (/\d/.test(part)) { if (part.length > 3) (pieces.has(part) && !numbers.includes(part) || /^\d{4}$/.test(part) ? maybe : sure).add(part); }
      else if (part.includes("@")) sure.add(part);
      else if (MONEY.test(part) || TITLE.test(part)) return;
      else if (part.length > 1 && /^\p{Lu}/u.test(part)) (index && !/[.!?:]$/.test(line.split(" ")[index - 1]!) ? sure : maybe).add(part);
      else if (/^\p{L}/u.test(part) && (part.length >= LONG || /^\p{Lo}[\p{Lo}\p{M}]+$/u.test(part))) small.add(part); // no script but a few has capitals to tell a name
    });
  }
  const rare = small.size > SMALL ? [] : [...small].filter((word) => !isOrdinary(word));
  for (const word of rare) maybe.add(word);
  for (const word of sure) maybe.delete(word);
  return { sure: [...sure], maybe: [...maybe], hasOrdinary: hasCommon || rare.length < small.size };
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
const same = (word: string): string => fold(plain(word)).replace(/[^\p{L}\p{N}]/gu, "");
/** Whether a word contains another one, in any of their forms. */
const holds = (word: string, inner: string): boolean => formsOf(word).some((text) => formsOf(inner).some((part) => letters(text).includes(letters(part))));
const letters = (text: string): string => text.replace(/[^\p{L}\p{N}]/gu, "");

/** Whether a text has each of some words, once for each time. What is left when the whole words are taken out has to be the same letters: a raised number can be read before or after its word. */
export function hasWords(text: string, words: string): boolean {
  const [found, left] = [text, words].map((all) => all.split(/\s+/).map(same).filter(Boolean)) as [string[], string[]];
  const missing = left.filter((word) => { const at = found.indexOf(word); if (at >= 0) found.splice(at, 1); return at < 0; }), sorted = (all: string[]) => [...all.join("")].sort().join("");
  return !missing.length || sorted(missing) === sorted(found);
}

/** The words worth looking for inside longer ones. */
const LONG = 5, MOST = 12; // letters, and places before they are only counted
const digitsIn = (word: string): number => word.match(/\d/g)?.length ?? 0;
const isAmount = (word: string): boolean => /^\d+$/.test(word) ? word.length >= 4 : [...word.matchAll(AMOUNT)].some(([amount]) => amount === word);
const isNumber = (word: string): boolean => isAmount(word) || digitsIn(word) >= 6 && /^[\p{L}\p{N}\s.\-/()+·]+$/u.test(word);
const inLonger = (word: string): boolean => isNumber(word) ? digitsIn(word) >= 6 : !/\s/.test(word) && same(word).length >= LONG;

const APART = "[\\s.,'\\-/()·]{0,3}", BETWEEN = "[\\s,\\-'._+·]", LETTER = "[\\p{L}\\p{N}\\p{M}]";

/** `whole` words, or the ones that are also inside longer words, to find in a text that is folded. A number has any separators, and a word can be parted by one, or cut at the end of a line. */
function patternOf(words: string[], whole = true): RegExp | null {
  const patterns = words.toSorted((a, b) => b.length - a.length).flatMap((word) => {
    if (isAmount(word)) {
      const [, main, cents = ""] = /^(.*?)([.,]\d{2})?$/.exec(word)!, digits = main!.replace(/\D/g, "").split("").join("[\\s.,']?");
      return [`(?<!\\d|\\d[.,'])${digits}${/[1-9]/.test(cents) ? `[.,]${cents.slice(1)}` : "(?:[.,]\\d{2})?"}(?!\\d|[.,']\\d{3})`];
    }
    const size = same(word).length, isLetter = (text: string) => /[\p{L}\p{N}\p{M}]/u.test(text);
    return formsOf(word).filter(Boolean).map((form) => {
      const parts = isNumber(word) ? [letters(form)] : form.split(/[\s,\-'._+·]+/).filter(Boolean), inside = isNumber(word) ? APART : `(?:-\\n${whole && size >= LONG ? `|${BETWEEN}` : ""})?`;
      const body = parts.map((part) => [...part].map((text) => text.replace(/[.*+?^${}()|[\]\\/]/, "\\$&")).join(inside)).join(`${BETWEEN}{${size >= 4 ? 0 : 1},3}`);
      return `${whole && isLetter([...form][0]!) ? `(?<!${LETTER})` : ""}${body}${whole && isLetter([...form].at(-1)!) ? `(?!${LETTER})` : ""}`;
    });
  });
  return patterns.length ? new RegExp([...new Set(patterns)].join("|"), "gu") : null;
}

/** The same words written the same way, but for their capitals and signs: such a copy is surely one. */
function exactly(words: string[]): (said: string) => boolean {
  const light = (text: string) => clean(text).toLowerCase(), known = new Map(words.toSorted((a, b) => Number(/\p{Lu}/u.test(b)) - Number(/\p{Lu}/u.test(a))).flatMap((word) => [light(word), light(word).replaceAll(" ", "")].map((text): [string, boolean] => [text, /\p{Lu}/u.test(word)]))), numbers = patternOf(words.filter(isNumber));
  const isKnown = (said: string) => known.has(light(said)) && (!known.get(light(said)) || /\p{Lu}/u.test(said)); // “rose” may not be the name “Rose”
  return (said) => isKnown(said.replace(/-\n/g, "-")) || isKnown(said.replace(/-\n/g, "")) || (numbers !== null && find(said, numbers).length > 0);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The letters behind the codes of an address, like %C3%A9. */
function decoded(codes: string): string {
  const bytes = Uint8Array.from(codes.match(/[0-9a-f]{2}/gi)!, (code) => parseInt(code, 16)), text = utf8.decode(bytes);
  return text.includes("\ufffd") ? latin.decode(bytes) : text;
}

type Range = [start: number, end: number, said: string]; // `said` without the codes

/** Where words are in a text, whatever the way its letters are written: ligatures, separate accents, hidden hyphens, the codes of addresses, and the ones of XML. */
function find(raw: string, pattern: RegExp | null, xml = false): Range[] {
  if (!pattern) return [];
  if (!xml && /^(?!.*%[0-9a-f]{2})[\x00-\x7f]*$/is.test(raw)) { // nothing to decode, nor to fold but the capitals
    const said = plain(raw);
    return [...said.toLowerCase().matchAll(pattern)].map(({ 0: hit, index }) => [index, index + hit.length, said.slice(index, index + hit.length)]);
  }
  const units: { index: number; end: number; said: string }[] = [], found: Range[] = [];
  for (const { 0: unit, 1: codes, 2: number, 3: name, index } of plain(raw).matchAll(xml ? /((?:%[0-9a-f]{2})+)|&(?:#(x?[0-9a-f]+)|(\w+));|\P{M}\p{M}*|\p{M}/giu : /((?:%[0-9a-f]{2})+)|\P{M}\p{M}*|\p{M}/giu)) {
    const code = number ? Number(/^x/i.test(number) ? `0${number}` : number) : 0;
    const said = codes ? plain(decoded(codes)) : number ? (code <= 0x10ffff ? plain(String.fromCodePoint(code)) : "") : name ? (ENTITIES[name] ?? unit) : unit;
    units.push({ index, end: index + unit.length, said: said.replace(/\u00ad/g, raw[index + 1] === "\n" ? "-" : "").replace(INVISIBLE, "") });
  }
  const read = (isSecond: boolean): string => {
    let text = "";
    const places: number[] = [], folded = new Map([...new Set(units.map(({ said }) => said))].map((said) => [said, fold(said, isSecond)]));
    units.forEach(({ said }, place) => { const letters = folded.get(said)!; text += letters; for (let at = 0; at < letters.length; at++) places.push(place); });
    for (const { 0: hit, index } of text.matchAll(pattern)) {
      const from = places[index]!, to = places[index + hit.length - 1]!, start = units[from]!.index, end = units[to]!.end;
      if (!found.some((other) => start < other[1] && other[0] < end)) found.push([start, end, units.slice(from, to + 1).map(({ said }) => said).join("")]);
    }
    return text;
  };
  read(false);
  if (/[äöüåø\u0308\u030a%&]/i.test(raw)) read(true);
  return found.sort(([a], [b]) => a - b);
}

/** The words that contain one that is searched, without the ones that are in `taken`. */
function findLonger(raw: string, pattern: RegExp | null, taken: Range[], xml = false): Range[] {
  const found = new Map<number, Range>();
  for (let [start, end, said] of find(raw, pattern, xml)) {
    if (taken.some(([from, to]) => start < to && from < end)) continue;
    for (let left = 40; left && /[\p{L}\p{N}\p{M}]/u.test(raw[start - 1] ?? ""); left--) start--;
    for (let left = 40; left && /[\p{L}\p{N}\p{M}]/u.test(raw[end] ?? ""); left--) end++;
    found.set(start, [start, Math.max(end, found.get(start)?.[1] ?? 0), said]);
  }
  return [...found.values()];
}

const without = (raw: string, ranges: Range[], instead: string): string => ranges.reduceRight((text, [start, end]) => text.slice(0, start) + instead + text.slice(end), raw);

// Text of the pages

export interface Letter {
  text: string;
  quad: mupdf.Quad;
  size: number;
  origin: mupdf.Point;
  parts?: Letter[]; // what is drawn, for a group that the file says in words
  isAdded?: boolean; // a space or a new line that only shows as a gap
}

/** Letters without a known code, and the ones that change with their neighbors. */
export const UNKNOWN = /[\p{Co}\p{Cc}\ufffd]/u, JOINED = /[\u0900-\u0dff\u0f00-\u109f\u1780-\u18af]/;
const wordsIn = (text: string): string[] => text.split(/\s+/).map(same).filter(Boolean);
const sorted = (text: string): string => [...text.normalize("NFKC").replace(/[^\p{L}\p{M}\p{N}]/gu, "")].sort().join("");

/** The letters of a page as they are drawn, one by one. */
export function drawnOn(page: Pick<mupdf.PDFPage, "toStructuredText">): Letter[] {
  const drawn: Letter[] = [];
  page.toStructuredText("preserve-whitespace,ignore-actualtext").walk({ beginLine() { if (drawn.length) drawn.push({ ...drawn.at(-1)!, text: "\n", isAdded: true }); }, onChar(text, origin, _font, size, quad) { drawn.push({ text, quad, size, origin }); } });
  return drawn;
}

/** The same letters, with the words that the file gives for the ones that join or have no code. */
function said(page: Pick<mupdf.PDFPage, "toStructuredText">): Letter[] {
  const drawn = drawnOn(page), text = drawn.map((letter) => letter.text).join("");
  if (!(page instanceof mupdf.PDFPage) || !(RTL.test(text) || FORMS.test(text) || JOINED.test(text) || UNKNOWN.test(text.replaceAll("\n", ""))) || sorted(page.toStructuredText("preserve-whitespace").asText()) === sorted(text)) return drawn;
  const places = Map.groupBy(drawn.filter(({ isAdded }) => !isAdded), ({ origin }) => `${Math.round(origin[0])} ${Math.round(origin[1])}`), instead = new Map<Letter, Letter | null>();
  for (const { text: words, glyphs } of spokenIn(page._doc, readContent(page._doc, page))) {
    const own = new Set(glyphs.flatMap(({ x, y, size }) => [-1, 0, 1].flatMap((right) => [-1, 0, 1].flatMap((down) => places.get(`${Math.round(x) + right} ${Math.round(y) + down}`) ?? [])).filter(({ origin }) => Math.hypot(origin[0] - x, origin[1] - y) < 0.02 * size + 0.02)));
    const parts = [...own].filter((letter) => letter.text.trim() && !instead.has(letter)); // a space can start where a sign without width is
    if (!parts.length || parts.length > 12 || !/\p{L}|\p{N}/u.test(words) || !parts.some((letter) => UNKNOWN.test(letter.text) || RTL.test(letter.text) || FORMS.test(letter.text) || JOINED.test(letter.text))) continue;
    const widest = parts.reduce((a, b) => (b.quad[2] - b.quad[0] > a.quad[2] - a.quad[0] ? b : a)); // not a dot above the others
    for (const part of parts) instead.set(part, null);
    const { quad } = widest, length = Math.hypot(quad[6] - quad[4], quad[7] - quad[5]) || 1, [ux, uy] = [(quad[6] - quad[4]) / length, (quad[7] - quad[5]) / length], along = (x: number, y: number) => (x - quad[4]) * ux + (y - quad[5]) * uy;
    const from = Math.min(...parts.map((part) => along(part.quad[4], part.quad[5]))), to = Math.max(...parts.map((part) => along(part.quad[6], part.quad[7]))) - length;
    instead.set(parts[0]!, { ...widest, text: words, quad: quad.map((value, index) => value + (index % 4 < 2 ? from : to) * (index % 2 ? uy : ux)) as mupdf.Quad, parts });
  }
  return drawn.flatMap((letter) => { const other = instead.get(letter); return other === null ? [] : [other ?? letter]; });
}

/** Which of some letters may be read wrongly: they have no code, or the order of the words is not the one that MuPDF finds. */
export function doubtsOn(page: mupdf.PDFPage): (letter: Letter) => boolean {
  const letters = said(page), text = letters.map((letter) => letter.text).join(""), hasJoined = JOINED.test(text);
  const isSaid = !hasJoined || (letters.some(({ parts }) => parts) && sorted(page.toStructuredText("preserve-whitespace").asText()) === sorted(text));
  const known = RTL.test(text) || FORMS.test(text) ? new Set(wordsIn(inOrder(letters).map((letter) => letter.text).join(""))) : null, wrong = new Set<string>();
  let word: Letter[] = [];
  const end = () => { const read = word.map((letter) => letter.text).join(""); if (known && (RTL.test(read) || FORMS.test(read)) && wordsIn(read).some((part) => !known.has(part))) for (const { quad } of word) wrong.add(quad.join()); word = []; };
  for (const letter of letters) if (letter.text.trim()) word.push(letter); else end();
  end();
  return ({ text: own, quad }) => UNKNOWN.test(own) || (JOINED.test(own) && !isSaid) || wrong.has(quad.join());
}

/** The letters of a page, in the order they are drawn, with a space or a new line where there is a gap, even when each one was placed alone. */
export const lettersOf = (page: Pick<mupdf.PDFPage, "toStructuredText">): Letter[] => spaced(said(page).filter(({ isAdded }) => !isAdded));

/** The same letters in the order of reading, from top to bottom, whatever the order they are drawn in. */
export function inOrder(letters: Letter[]): Letter[] {
  const placed = letters.filter(({ isAdded }) => !isAdded).map((letter) => {
    const { quad, size, text, origin } = letter, angle = Math.round((Math.atan2(quad[7] - quad[5], quad[6] - quad[4]) * 180) / Math.PI), cos = Math.cos((angle * Math.PI) / 180), sin = Math.sin((angle * Math.PI) / 180);
    return { letter, text, size, angle, left: quad[4] * cos + quad[5] * sin, right: quad[6] * cos + quad[7] * sin, down: origin[1] * cos - origin[0] * sin };
  });
  const isRight = ({ text }: { text: string }) => text >= "\u0590" && (RTL.test(text) || FORMS.test(text)), lines: (typeof placed)[] = [], order = new Map(placed.map((one, index) => [one, index]));
  for (const one of placed.toSorted((a, b) => a.angle - b.angle || a.down - b.down)) { const last = lines.at(-1), first = last?.[0]; if (first && first.angle === one.angle && one.down - first.down < (last!.some(isRight) ? 0.7 : 0.3) * first.size) last!.push(one); else lines.push([one]); }
  return lines.flatMap((line) => { // the letters of Urdu go down along each word
    const isMixed = line.some(isRight), signs = (isMixed ? asDrawn(line.toSorted((a, b) => order.get(a)! - order.get(b)!)) : line).toSorted((a, b) => a.left - b.left);
    // A letter drawn twice at the same place, to look bold or to have a shadow, is read once.
    const seen = signs.filter(({ text }) => text.trim()).filter((one, index, all) => !all.slice(Math.max(0, index - 3), index).some((other) => other.text === one.text && one.left - other.left < 0.15 * one.size)), spaces = signs.filter(({ text }) => !text.trim());
    // The space of the file counts where there is room for it. Letters that are all placed far apart are still one word.
    const gaps = seen.map((one, index) => (index ? (one.left - seen[index - 1]!.right) / one.size : 0)), usual = gaps.length < 5 ? 0 : Math.max(0, gaps.slice(1).toSorted((a, b) => a - b)[(gaps.length - 1) >> 1]!);
    const parts: (typeof placed)[] = [[]];
    seen.forEach((one, index) => {
      const before = seen[index - 1], hasSpace = before && spaces.some(({ left }) => left > before.left && left < one.left);
      if (before && gaps[index]! > 2) parts.push([]);
      else if (before && gaps[index]! > usual + (hasSpace ? 0.08 : isMixed ? 0.15 : 0.2)) parts.at(-1)!.push({ ...before, text: " ", letter: { ...before.letter, isAdded: true } });
      parts.at(-1)!.push(one);
    });
    return parts.flatMap((part) => part.length ? [...(isMixed ? readFromRight(part, isRtl(part) === true) : part).map(({ letter, text }) => ({ ...letter, text })), { ...part.at(-1)!.letter, text: "\n", isAdded: true }] : []);
  });
}

/** Letters with the spaces and the ends of lines that their places show. */
function spaced(drawn: Letter[]): Letter[] {
  const letters: Letter[] = [];
  let last: Letter | null = null;
  const gap = (text: string, letter: Letter) => letters.push({ ...letter, text, isAdded: true });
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

/** The zone of a letter, slightly smaller than it is, so that the ones around stay. */
const inside = (letter: Letter): Rect => {
  const { quad, size } = letter, slant = [quad[6] - quad[4], quad[7] - quad[5]].map(Math.abs);
  if (Math.min(...slant) > 0.2 * Math.max(...slant)) { const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4; return [x - 0.1 * size, y - 0.1 * size, x + 0.1 * size, y + 0.1 * size]; } // a box around it would hold the middle of the next ones
  const [x0, y0, x1, y1] = boxOf(letter), w = 0.1 * (x1 - x0), h = 0.15 * (y1 - y0); return [x0 + w, y0 + h, x1 - w, y1 - h];
};

/** The zones of some letters: one for each letter of the text, or for each line where they are seen in a picture. */
export function zonesOn(page: mupdf.PDFPage, ordered: Letter[]): (letters: Letter[]) => Rect[] {
  const ink = inkOn(page);
  return (letters) => {
    const seen = letters.filter(ink.has);
    return [...(seen.length ? bandsOf(ordered, wholeWords(ordered, seen, ink), inside) : []), ...letters.filter((letter) => !ink.has(letter)).map(inside)];
  };
}

/** Where a letter is along its line. */
function spotOf({ quad }: Letter, angle = (Math.atan2(quad[7] - quad[5], quad[6] - quad[4]) * 180) / Math.PI): Spot {
  const turned = Math.abs(angle - 90 * Math.round(angle / 90)) < 0.05 ? 90 * Math.round(angle / 90) : angle, corners = [0, 2, 4, 6].map((at) => rotate(quad[at]!, quad[at + 1]!, -turned)), xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y), bottom = Math.max(...ys), size = (bottom - Math.min(...ys)) / 1.2;
  return { from: Math.min(...xs), to: Math.max(...xs), baseline: bottom - 0.31 * size, size, angle: turned };
}

/** A solid bar over the letters of each line. They follow each other as they are read. */
export function barsOver(letters: Letter[]): Corners[] {
  const lines: Spot[][] = [];
  for (const letter of letters) {
    if (!letter.text.trim() || Math.hypot(letter.quad[6] - letter.quad[4], letter.quad[7] - letter.quad[5]) < 0.01) continue;
    const line = lines.at(-1), own = spotOf(letter), spot = line && Math.cos(((own.angle - line[0]!.angle) * Math.PI) / 180) > 0.98 ? spotOf(letter, line[0]!.angle) : own, last = line?.at(-1);
    const isNext = last && last.angle === spot.angle && Math.abs(spot.baseline - last.baseline) < 0.5 * last.size && Math.max(spot.from, last.from) - Math.min(spot.to, last.to) < 3 * last.size;
    if (isNext) line!.push(spot); else lines.push([spot]);
  }
  return lines.map(barOver);
}

/** The letters of a page that are not shown, line by line, with the number of their line. */
export function hiddenOn(page: mupdf.PDFPage): ({ text: string; box: Rect; line: number; word: number } & Spot)[] {
  const { hidesText, isHidden } = inkOn(page);
  if (!hidesText) return [];
  let line = 0, word = 0;
  return inOrder(lettersOf(page)).flatMap((letter) => { if (letter.isAdded && letter.text === "\n") line++; if (!letter.text.trim() || EVEN.test(letter.text)) word++; return isHidden(letter) && letter.text !== "\n" ? [{ text: letter.text, box: boxOf(letter), line, word, ...spotOf(letter) }] : []; });
}

/** Some words on a page, with their letters. */
function onPage(letters: Letter[], ordered: Letter[], whole: RegExp | null, longer: RegExp | null): Hit[] {
  const hits = readIn(letters, whole, longer), known = new Set(hits.flatMap((hit) => hit.letters));
  return [...hits, ...readIn(ordered, whole, longer).filter((hit) => !hit.letters.some((letter) => known.has(letter)))];
}

/** The letters of a page, line by line, to know quickly that its paragraphs cannot have some words. Nothing for a page with invisible text, which they leave out. */
export function plainOf(page: mupdf.PDFPage): string | null {
  let hasInvisible = false;
  const see = (): void => { hasInvisible = true; }, device = new mupdf.Device({ ignoreText: see, clipText: see, clipStrokeText: see });
  page.runPageContents(device, mupdf.Matrix.identity);
  device.close();
  return hasInvisible ? null : page.toStructuredText("preserve-whitespace,ignore-actualtext").asText();
}

/** Whether a page shows large pictures with few letters over them, like a scan, or only drawings: their words are not text. And whether text recognition put its words over them. */
function pictured(page: mupdf.PDFPage, letters: Letter[]): { isPicture: boolean; isRecognized: boolean } {
  const [left, top, right, bottom] = page.getBounds(), pictures: Rect[] = [];
  let isDrawn = false, hasInvisible = false;
  const draw = (): void => { isDrawn = true; };
  const place = (_image: mupdf.Image, [a, b, c, d, e, f]: mupdf.Matrix): void => { pictures.push([Math.max(left, e + Math.min(0, a, c, a + c)), Math.max(top, f + Math.min(0, b, d, b + d)), Math.min(right, e + Math.max(0, a, c, a + c)), Math.min(bottom, f + Math.max(0, b, d, b + d))]); };
  const device = new mupdf.Device({ fillImage: place, fillImageMask: place, fillPath: draw, strokePath: draw, ignoreText: (text) => text.walk({ showGlyph: (_font, _matrix, _glyph, code) => { hasInvisible ||= code > 32; } }) });
  page.run(device, mupdf.Matrix.identity);
  device.close();
  const shown = letters.filter(({ text }) => text.trim());
  if (!shown.length && isDrawn) return { isPicture: true, isRecognized: false };
  const share = pictures.reduce((sum, [x0, y0, x1, y1]) => sum + Math.max(0, x1 - x0) * Math.max(0, y1 - y0), 0) / ((right - left) * (bottom - top));
  const over = shown.filter((letter) => { const [x0, y0, x1, y1] = boxOf(letter), x = (x0 + x1) / 2, y = (y0 + y1) / 2; return pictures.some((box) => x > box[0] && x < box[2] && y > box[1] && y < box[3]); });
  return { isPicture: share > 0.2 && over.length < 300 * Math.min(1, share) && !(hasInvisible && over.length), isRecognized: share > 0.2 && hasInvisible };
}

/** Where a page has some words, read as they are for a redaction, whether other words of the page may be read wrongly, and whether pictures may show some. One Latin letter is everywhere: the paragraphs are enough for it. */
export function findOnPage(document: Pdf, index: number, words: string, kinds: Kind[] = []): { found: { word: string; text: string; areas: Rect[]; bars: Corners[]; isKind: boolean }[]; isUnsure: boolean; isPicture: boolean; isRecognized: boolean } {
  const page = document.loadPage(index), wanted = [clean(words)].filter((word) => word && !/^[a-z]$/i.test(word)), letters = lettersOf(page), text = letters.map((letter) => letter.text).join("");
  const ordered = inOrder(letters), hits = onPage(letters, ordered, patternOf(wanted), null), known = new Set(hits.flatMap((hit) => hit.letters));
  if (same(words).length > 1) hits.push(...onPage(letters, ordered, patternOf(wanted, false), null).filter((hit) => !hit.letters.some((letter) => known.has(letter)))); // the start of a word is enough
  const own = new Set(hits.flatMap((hit) => hit.letters)), values = kindsIn(letters, ordered, kinds, plain).filter((hit) => !hit.letters.every(({ quad }) => own.has(quad.join())));
  let isUnsure = false;
  if (RTL.test(text) || FORMS.test(text) || JOINED.test(text) || UNKNOWN.test(text.replaceAll("\n", ""))) {
    const isDoubtful = doubtsOn(page), doubts = letters.map((letter) => letter.text.trim() !== "" && isDoubtful(letter));
    isUnsure = doubts.some((doubt, at) => doubt && (!UNKNOWN.test(letters[at]!.text) || doubts[at + 1])); // one sign alone is a bullet or an icon
  }
  const picture = pictured(page, letters), zones = zonesOn(page, ordered);
  page.destroy();
  return { found: [...hits.map(({ word, text: around, signs }) => ({ word, text: around, areas: zones(signs), bars: barsOver(signs), isKind: false })), ...values.map(({ word, around, letters }) => ({ word, text: around, areas: zones(letters), bars: barsOver(letters), isKind: true }))], isUnsure, ...picture };
}

interface Hit { word: string; isLonger: boolean; text: string; signs: Letter[]; letters: string[] }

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
    signs: [...new Set(places.slice(start, end))].filter((index) => letters[index]!.text.trim()).map((index) => letters[index]!),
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
  blind: number[]; // the pages with words whose letters have no known code
  unread: string[]; // the attached files: what is packed inside them cannot be read
  common: Map<string, number[]>; // the words that say little, and the pages where they are read: they are only told
  more: Pick<Match, "page" | "areas" | "bars">[]; // the zones of the chosen words on the pages
  matches: Match[]; // all the words on the pages
}

/** Removed words that are also elsewhere on a page. */
interface Match {
  page: number;
  word: string;
  isLonger: boolean;
  text: string;
  areas: Rect[];
  bars: Corners[];
}

/** Find words everywhere in a PDF, and take out the ones that are chosen. `deep` also looks in parts that nothing can be taken out of. `known` are the words on the pages when they were already looked for. */
export function search(document: Pdf, { sure, maybe }: Words, chosen: (trace: Trace) => boolean, deep = false, known?: Match[]): Search {
  const all = patternOf([...sure, ...maybe]), isCertain = exactly(sure), told = patternOf(sure), inner = [...sure, ...maybe].filter(inLonger), longer = patternOf(inner, false), traces = new Map<string, Trace>(), answers = new Map<string, boolean>();
  const { information, scripts, forms, files, drawn } = roles(document), changedFields = new Set<number>(), gone: Obj[] = [], unread = new Set<string>(), more: Search["more"] = [], matches: Match[] = [], blind: number[] = [], drawnWords: [string, Range[]][] = [], common: Search["common"] = new Map(), read = new Map<string, number>();
  const counted = new Map<string, Set<string>>();

  /** Tell the person about removed words that a page still has. */
  function tell(match: Match): void {
    const { page, word, isLonger, text, areas, bars } = match, where = `The text of page ${page + 1}`, start = Math.max(0, text.indexOf(word));
    matches.push(match);
    if (isLonger ? wantsLonger(where, text, [[start, start + word.length, word]]) : wants(where, text, [[0, text.length, text]], false)) more.push({ page, areas, bars });
  }

  /** Whether the person wants these words out of this place. */
  function wants(where: string, text: string, ranges: Range[], isUsual: boolean, longer = ""): boolean {
    const [start, end] = ranges[0]!, excerpt = `${start > 40 ? "…" : ""}${text.slice(Math.max(0, start - 40), end + 40).replace(/[\s\0]+/g, " ").trim()}${text.length > end + 40 ? "…" : ""}`, id = `${where}: ${excerpt}${longer && ` (${longer})`}`;
    if (!traces.has(id)) {
      const trace = { id, where, text: excerpt, effect: EFFECTS[where] ?? (longer && `“${longer}” is written in another way.`), usual: isUsual };
      traces.set(id, trace);
      answers.set(id, chosen(trace));
    }
    return answers.get(id)!;
  }

  /** The same for words that contain one of the searched ones. */
  function wantsLonger(where: string, text: string, ranges: Range[]): boolean {
    const found = text.slice(ranges[0]![0], ranges[0]![1]).replace(/-?\s+/g, ""), core = inner.find((word) => holds(found, word))!, before = new Set(traces.keys()), isWanted = wants(where, text, ranges, false, found);
    for (const [id, trace] of traces) if (!before.has(id)) {
      trace.effect = [`“${found}” contains “${core}”.`, EFFECTS[where]].filter(Boolean).join(" ");
      counted.set(core, (counted.get(core) ?? new Set()).add(id));
    }
    return isWanted;
  }

  /** What to take out of a text, or null when it has none of the words. */
  function cutOf(where: string, text: string, isUsual: boolean, xml = false): Range[] | null {
    const exact = find(text, all, xml), inside = findLonger(text, longer, exact, xml);
    if (!exact.length && !inside.length) return null;
    // Only the copies written the same way go without a question. The others in the same text are another choice.
    const sames = isUsual && !(where in EFFECTS) ? exact.filter(([, , said]) => isCertain(said)) : [], others = exact.filter((range) => !sames.includes(range));
    return [...(sames.length && wants(where, text, sames, true) ? sames : []), ...(others.length && wants(where, text, others, false, sames.length ? others[0]![2] : "") ? others : []), ...(inside.length && wantsLonger(where, text, inside) ? inside : [])].sort(([a], [b]) => a - b);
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
    const isTable = !xml && !isFile && !scripts.has(number) && latin.decode(bytes).includes("begincmap"); // what the codes of a font stand for
    for (const [index, text] of isTable ? [] : readings(bytes).entries()) {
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
  known?.forEach(tell);
  for (let index = 0; !known && index < document.countPages(); index++) {
    const page = document.loadPage(index), letters = lettersOf(page), ordered = inOrder(letters), hits = onPage(letters, ordered, told, patternOf(sure.filter(inLonger), false)), zones = hits.length && !deep ? zonesOn(page, ordered) : () => [];
    for (const { word, isLonger, text, signs } of hits) tell({ page: index, word, isLonger, text, areas: zones(signs), bars: barsOver(signs) });
    if (deep && /\ufffd{2}/.test(letters.map(({ text }) => text).join(""))) blind.push(index + 1);
    for (const { word, isLonger } of deep ? onPage(letters, ordered, all, longer) : []) {
      if (!isLonger) read.set(same(word), (read.get(same(word)) ?? 0) + 1);
      const name = isLonger ? (sure.some((other) => inLonger(other) && holds(word, other)) ? null : word) : find(word, told).length ? null : (maybe.find((other) => same(other) === same(word)) ?? word);
      if (name && common.get(name)?.at(-1) !== index + 1) common.set(name, [...(common.get(name) ?? []), index + 1]);
    }
    page.destroy();
  }
  // The words of a page are drawn once. The ones drawn more often than they are read are in a stamp, a mask or something hidden.
  const drawnTimes = Map.groupBy(drawnWords.flatMap(([text, ranges]) => ranges.map((range) => ({ text, range }))), ({ text, range }) => same(text.slice(range[0], range[1])));
  for (const [word, places] of drawnTimes) if (places.length > (read.get(word) ?? 0)) for (const { text, range } of places) wants("Words drawn outside the text of the pages", text, [range], false);
  const crowded = new Map<string, number>();
  for (const [word, ids] of counted) if (ids.size > MOST) { crowded.set(word, ids.size); for (const id of ids) traces.delete(id); }
  for (const [, file] of files) unread.add([file.get("UF"), file.get("F")].find((name) => name.isString())?.asString() ?? "without a name");
  if (gone.length) removeFiles(document, gone);
  if (changedFields.size) redraw(document, changedFields);
  return { traces: [...traces.values()], crowded, unread: [...unread], common, more, blind, matches };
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

