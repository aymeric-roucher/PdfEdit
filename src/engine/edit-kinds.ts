import type { Letter } from "./edit-traces";

/** What people hide the most, found in the letters of a page by its shape: over the end of a line, in letters far apart, or in one box for each. The person looks at what is found: one too many is better than one missed. */

export type Kind = "email" | "phone" | "card" | "iban";
type Range = [start: number, end: number];

export interface KindHit {
  word: string;
  letters: Letter[];
  around: string;
}

/** Letters in an order of reading. Between them, a new line is the line below, a tab is a wide gap on the same line, and a form feed parts what does not go together. */
interface Stream {
  text: string;
  places: Letter[]; // the letter of each character
}

// Where the letters are

const ends = ({ quad }: Letter) => ({ left: [(quad[0] + quad[4]) / 2, (quad[1] + quad[5]) / 2] as const, right: [(quad[2] + quad[6]) / 2, (quad[3] + quad[7]) / 2] as const });
const towards = ({ quad }: Letter): readonly [number, number] => { const [x, y] = [quad[6] - quad[4], quad[7] - quad[5]], length = Math.hypot(x, y) || 1; return [x / length, y / length]; };

const WIDE = "  "; // more than a space, as between two cells of a table
/** How far a letter is after another on their line, in sizes of the letters. Nothing when it is on another line. */
const gapAfter = (before: Letter, after: Letter): number => { const [ux, uy] = towards(before), [ax, ay] = ends(before).right, [bx, by] = ends(after).left; return Math.abs((by - ay) * ux - (bx - ax) * uy) > 0.5 * before.size ? 0 : ((bx - ax) * ux + (by - ay) * uy) / before.size; };

/** What parts two letters that follow each other. */
function between(before: Letter, after: Letter): string {
  const [ux, uy] = towards(before), [ax, ay] = ends(before).right, [bx, by] = ends(after).left, along = (bx - ax) * ux + (by - ay) * uy, down = (by - ay) * ux - (bx - ax) * uy;
  if (Math.abs(down) <= 0.5 * before.size) return along < -before.size ? "\f" : along > 2 * before.size ? "\t" : along > 0.9 * before.size ? WIDE : " ";
  return down > 0 && down < 2.6 * before.size ? "\n" : "\f";
}

function streamOf(letters: Letter[], read: (text: string) => string, gap = between): Stream {
  const places: Letter[] = [];
  let text = "", last: Letter | null = null, isApart = false;
  const add = (words: string, letter: Letter) => { text += words; for (let at = 0; at < words.length; at++) places.push(letter); };
  for (const letter of letters) {
    if (letter.isAdded) { isApart = true; continue; }
    if (last && isApart) add(gap(last, letter), last);
    add(letter.text.normalize("NFKC").replace(/\s/g, " ").replace(/[\p{Cf}\p{M}]/gu, ""), (last = letter));
    isApart = false;
  }
  return { text: read(text), places };
}

/** The lines of each column, one under the other, even when the file draws its columns side by side. */
function columnsOf(ordered: Letter[]): Letter[][][] {
  const pieces: Letter[][] = [[]];
  for (const letter of ordered) if (letter.isAdded && letter.text === "\n") pieces.push([]); else pieces.at(-1)!.push(letter);
  const all = pieces.filter((piece) => piece.length).map((piece) => {
    const [first] = piece as [Letter], [ux, uy] = towards(first), real = piece.filter(({ isAdded }) => !isAdded), across = ([x, y]: readonly [number, number]) => x * ux + y * uy;
    return { piece, size: first.size, angle: Math.round((Math.atan2(uy, ux) * 180) / Math.PI), left: Math.min(...real.map((letter) => across(ends(letter).left))), right: Math.max(...real.map((letter) => across(ends(letter).right))), down: first.origin[1] * ux - first.origin[0] * uy, isTaken: false, below: null as number | null };
  }).sort((a, b) => a.angle - b.angle || a.down - b.down);
  all.forEach((one, index) => {
    let best = Infinity;
    for (let at = index + 1; at < all.length && all[at]!.angle === one.angle && all[at]!.down < one.down + 2.6 * one.size; at++) {
      const other = all[at]!, distance = 10 * (other.down - one.down) + Math.abs(other.left - one.left);
      if (other.isTaken || other.down < one.down + 0.5 * one.size || other.left >= one.right || one.left >= other.right || Math.abs(other.size - one.size) > 0.3 * one.size || distance >= best) continue;
      best = distance;
      one.below = at;
    }
    if (one.below !== null) all[one.below]!.isTaken = true;
  });
  return all.filter(({ isTaken }) => !isTaken).map((top) => { const column = [top.piece]; for (let at = top.below; at !== null; at = all[at]!.below) column.push(all[at]!.piece); return column; });
}

// Bank accounts and cards, which carry their own proof

const COUNTRIES = new Map(("AD24 AE23 AL28 AO25 AT20 AZ28 BA20 BE16 BF28 BG22 BH22 BI27 BJ28 BR29 BY28 CF27 CG27 CH21 CI28 CM27 CR22 CV25 CY28 CZ24 DE22 DJ27 DK18 DO28 DZ26 EE20 EG29 ES24 FI18 FK18 FO18 FR27 GA27 GB22 GE22 GI23 GL18 GQ27 GR27 GT28 GW25 HN28 HR21 HU28 IE22 IL23 IQ23 IR26 IS26 IT27 "
  + "JO30 KM27 KW30 KZ20 LB28 LC32 LI21 LT20 LU20 LV21 LY25 MA28 MC27 MD24 ME22 MG27 MK19 ML28 MN20 MR27 MT31 MU30 MZ25 NE28 NI28 NL18 NO15 OM23 PK24 PL28 PS29 PT25 QA29 RO24 RS22 RU33 SA24 SC31 SD18 SE24 SI19 SK24 SM27 SN28 SO23 ST25 SV28 TD27 TG28 TL23 TN24 TR26 UA29 VA22 VG24 XK20 YE30").split(" ").map((each) => [each.slice(0, 2), Number(each.slice(2))]));

/** The last digit of a card number proves the others. */
export function luhn(digits: string): boolean {
  const sum = [...digits].reverse().reduce((total, digit, index) => { const value = Number(digit) * (index % 2 ? 2 : 1); return total + (value > 9 ? value - 9 : value); }, 0);
  return digits.length >= 13 && sum % 10 === 0;
}

/** Bank account numbers carry their own proof too. */
export function checksum(text: string): boolean {
  const digits = (text.slice(4) + text.slice(0, 4)).replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  return text.length >= 15 && text.length <= 34 && [...digits].reduce((rest, digit) => (rest * 10 + Number(digit)) % 97, 0) === 1;
}

const GAP = "[ .\\-/·\\t\\n]{0,6}";

/** A bank account has the length of its country. One whose proof is wrong, as after a misread digit, is still shown when it is written like one. */
function ibans(text: string): Range[] {
  const found: Range[] = [];
  for (const { index: start } of text.matchAll(new RegExp(`(?=[a-z]${GAP}[a-z]${GAP}\\d${GAP}\\d)`, "gi"))) {
    if (found.some(([, end]) => start < end)) continue;
    const length = COUNTRIES.get(text.slice(start, start + 14).replace(/[^a-z]/gi, "").slice(0, 2).toUpperCase());
    const written = length && new RegExp(`(?:[a-z\\d]${GAP}){${length - 1}}[a-z\\d]`, "iy");
    if (!written) continue;
    written.lastIndex = start;
    const said = written.exec(text)?.[0];
    if (!said) continue;
    const code = said.replace(/[^a-z\d]/gi, ""), end = start + said.length, before = text.slice(Math.max(0, start - 4), start), isAlone = !/[\p{L}\p{N}]$/u.test(before) && !/[\p{L}\p{N}]/u.test(text[end] ?? "");
    const isWritten = /^[A-Z\d]+$/.test(code) && isAlone && code.replace(/\D/g, "").length > 0.6 * code.length && (said === code || /^\w{4}(?:[ \n\t]{1,2}\w{4})+(?:[ \n\t]{1,2}\w{1,3})?$/.test(said));
    const isInside = /\p{Ll}$/u.test(before) && !/iban$/i.test(before); // the end of a word, whose proof is right by chance
    if ((checksum(code.toUpperCase()) && !isInside) || isWritten) found.push([start, end]);
  }
  return found;
}

interface Group { start: number; end: number; digits: string; gap: string } // `gap` is what parts it from the one before
const groupsOf = (text: string): Group[] => { let last = 0; return [...text.matchAll(/\d+/g)].map(({ 0: digits, index: start }) => { const group = { start, end: start + digits.length, digits, gap: text.slice(last, start) }; last = group.end; return group; }); };

const CARD = /^(?:4\d{12}(?:\d{3}(?:\d{3})?)?|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13}|3(?:0[0-5]|[689]\d)\d{11}|35\d{14}|(?:6\d|5[06-9])\d{14}(?:\d{1,3})?)$/, CARD_GAP = /^[ .\-\t\n]{1,4}$/;

function cards(text: string): Range[] {
  const groups = groupsOf(text), found: Range[] = [];
  groups.forEach((first, from) => {
    if (found.some(([, end]) => first.start < end)) return;
    let digits = "", best: Range | null = null;
    for (let to = from; to < groups.length && digits.length < 19; to++) {
      const group = groups[to]!;
      if (to > from && !CARD_GAP.test(group.gap)) break;
      digits += group.digits;
      if (!CARD.test(digits) || !luhn(digits)) continue;
      const all = groups.slice(from, to + 1), isRun = !CARD_GAP.test(first.gap) && !CARD_GAP.test(groups[to + 1]?.gap ?? ""), written = all.map(({ digits: own, gap }, index) => (index ? (gap.includes("\n") ? "\n" : " ") : "") + own).join("");
      // The end of a line can be inside a group of four.
      const isWritten = /^\d( \d)+$/.test(written) || new RegExp(`^(?:${[[4, 4, 4, 4], [4, 6, 5], [4, 6, 4]].map((sizes) => sizes.map((size) => Array(size).fill("\\d").join("\\n?")).join("[ \\n]")).join("|")})$`).test(written);
      if (isRun || isWritten) best = [first.start, group.end];
    }
    if (best) found.push(best);
  });
  return found;
}

// Phone numbers

const FIXED: [string, number][] = [["1", 11], ["31", 11], ["33", 11], ["34", 11], ["351", 12], ["41", 11], ["45", 10], ["47", 10], ["48", 11]]; // the countries where all the numbers are as long, with their code
const PHONE_GAP = /^[ .()\-/\t\n]{1,6}$/, DATE = /^\d{1,2}([./-])\d{1,2}\1(?:19|20)\d\d(?![./-]?\d)/, SHORT = /^(\d\d)([./-])(\d\d)(?:\2\d\d)?[ \t\n-]{1,3}(\d\d)[./-](\d\d)(?!\d)/, AFTER_DATE = /(?<!\d)\d\d[./-]\d\d(?:[./-]\d\d)?[ \t\n-]{1,3}$/;
const isDay = (one: string, other: string): boolean => Math.min(Number(one), Number(other)) <= 12 && Math.max(Number(one), Number(other)) <= 31;
/** Whether some digits start with a date, or two when they are short, or are a code filled up with zeros: this is not a phone number. */
export function isOther(text: string): boolean {
  const short = SHORT.exec(text);
  return DATE.test(text) || text.startsWith("000") || (short !== null && isDay(short[1]!, short[3]!) && isDay(short[4]!, short[5]!));
}
const EXTENSION = /^[ ,;]{0,3}(?:ext|extension|poste|x|dw|durchwahl)\.? ?\d{1,5}(?!\d)/i;
const AMERICAN = /(?<![\p{L}\p{N}_.,-])(?<!\d[ ])(?:1[ .\-\n])?\(?[2-9]\d{2}\)?[ .\-\n]{1,3}\d{3}[ .\-\n]{1,3}\d{4}(?![\p{L}\p{N}_-])/gu;
// As in Spain, Portugal or Poland, without a 0 at the start.
const NINE = /(?<![\p{L}\p{N}_,-])(?<!\d[ .])[5-9]\d{2}(?:([ -])\d{3}\1\d{3}|([ -])\d{2}\2\d{2}\2\d{2})(?: \d{1,2}(?![\d.,]))?(?![ -]\d{3,}(?!\d|[.,]\d))(?!\d)(?![.,]\d)(?! ?[€$£%])/gu;

function phones({ text, places }: Stream): Range[] {
  const groups = groupsOf(text), found: Range[] = [];
  groups.forEach((first, from) => {
    if (found.some(([, end]) => first.start < end)) return;
    const [sign] = /(?:\+ ?)?\(?$/.exec(text.slice(Math.max(0, first.start - 3), first.start))!, isAbroad = sign.startsWith("+"), start = first.start - sign.length;
    if (isOther(text.slice(first.start)) || (!isAbroad && (first.digits[0] !== "0" || /^0[.,]\d/.test(text.slice(first.start))))) return;
    const [, day, month] = /^(\d\d)[./-](\d\d)(?!\d)/.exec(text.slice(first.start)) ?? [];
    if (day && isDay(day, month!) && AFTER_DATE.test(text.slice(Math.max(0, start - 14), start))) return; // the next date of a row
    if (/[\p{L}\p{N}]-$|\d[.,]?$/u.test(text.slice(0, start)) || (!isAbroad && /^(?! {2})[ .()/-]+$/.test(first.gap) && !found.some(([, end]) => end === groups[from - 1]?.end))) return; // it goes on with a number
    const taken = [first], gaps: string[] = [], widths: number[] = [];
    let digits = first.digits;
    /** Whether the number is whole before the next digits. A number never ends right before digits that may be its own. */
    const isOver = (next: Group) => {
      if (digits.length < 9) return false;
      const code = isAbroad ? digits : digits.startsWith("00") ? digits.slice(2) : null, length = code === null ? undefined : FIXED.find(([own]) => code.startsWith(own))?.[1], arePairs = taken.length > 4 && taken.every((group) => group.digits.length === 2);
      if (length !== undefined ? code!.length >= length : arePairs && (next.gap.includes("\n") || next.digits.length !== 2)) return true;
      if (length !== undefined) return false;
      return (!next.gap.includes("\n") && next.digits.length > Math.max(4, ...taken.map((group) => group.digits.length))) || /^[.,]\d|^ ?[€$£%]|^[.)] /.test(text.slice(next.end, next.end + 2));
    };
    for (let to = from + 1; to < groups.length && !isOver(groups[to]!); to++) {
      const next = groups[to]!, isShort = [...taken, next].every((group) => group.digits.length < 3);
      if (!PHONE_GAP.test(next.gap) || digits.length + next.digits.length > 15) break;
      const width = gapAfter(places[taken.at(-1)!.end - 1]!, places[next.start]!);
      if (digits.length === 10 && first.digits[0] === "0" && taken.length === 5 && isShort && width > 0.45 && width > 1.7 * Math.max(...widths)) break; // five pairs, then more than their spaces: another cell
      if (digits.length > 9 && /\t| {2}/.test(next.gap) && !(isShort && next.digits.length === 1 && gaps.every((gap) => /\t| {2}/.test(gap)))) break; // another cell, when the number is whole
      if (next.gap.includes("\t") && !isAbroad && !(isShort && gaps.every((gap) => gap.includes("\t")) && taken.every((group) => group.digits.length === next.digits.length))) break; // but for a box for each digit or each pair
      if (isOther(text.slice(next.start))) break;
      if (/\t| {2}/.test(next.gap) && /^\d{3,}[.,]\d\d(?![ .,]?\d)/.test(text.slice(next.start))) break; // the cell of an amount
      let line = next.digits.length;
      for (let at = to + 1; at < groups.length && /^[ .()/-]+$/.test(groups[at]!.gap); at++) line += groups[at]!.digits.length;
      if (next.gap.includes("\n") && !isAbroad && taken.length < 2 && digits.length < 4 && line < 6) break; // a column of small numbers
      if (line >= 9 && (next.digits[0] === "0" ? digits.length >= 9 || (next.gap.includes("\n") && digits.length > 4) : next.gap.includes("\n") && digits.length >= 9)) break; // a number of its own
      taken.push(next);
      gaps.push(next.gap);
      widths.push(width);
      digits += next.digits;
    }
    const end = taken.at(-1)!.end;
    if (digits.length >= 9 && digits.length <= 15) found.push([start, end + (EXTENSION.exec(text.slice(end, end + 24))?.[0].length ?? 0)]);
  });
  for (const shape of [AMERICAN, NINE]) for (const { 0: said, index } of text.matchAll(shape)) if (said.split("\n").length < 3 && !found.some(([start, end]) => index < end && start < index + said.length)) found.push([index, index + said.length]);
  return found;
}

// Email addresses

const LOCAL = /[\p{L}\p{N}_.+'-]*$/u, DOMAIN = /^[\p{L}\p{N}_.-]*/u;
const ENDINGS = new Set("com org net info biz edu gov mil int name pro mobi asia coop aero museum app dev shop store online site tech cloud blog agency studio design email example paris london berlin".split(" "));

function emails({ text, places }: Stream): Range[] {
  const found: Range[] = [], across = (at: number) => { const [ux, uy] = towards(places[at]!), [x, y] = ends(places[at]!).right; return x * ux + y * uy; };
  for (const { index: at } of text.matchAll(/@/g)) {
    let start = at - LOCAL.exec(text.slice(Math.max(0, at - 80), at))![0].length, end = at + 1 + DOMAIN.exec(text.slice(at + 1, at + 120))![0].length;
    for (let turns = 0; turns < 3 && text[start - 1] === "\n"; turns++) { // a word cut at the end of a line fills it, or it ends with a hyphen
      const [piece] = LOCAL.exec(text.slice(Math.max(0, start - 81), start - 1))!, before = start - 1 - piece.length, stop = text.indexOf("\n", at), last = (stop < 0 ? text.length : stop) - 1;
      const isWhole = before === 0 || /[\n\f\t]/.test(text[before - 1]!), isFull = across(start - 2) >= across(Math.min(last, end - 1)) - 0.6 * places[at]!.size;
      if (!piece || text[before - 1] === "@" || !(start === at || /[_+-]$/.test(piece) || (isWhole && piece.endsWith(".")) || (isFull && (isWhole || /[\p{L}\p{N}][._][\p{L}\p{N}]/u.test(piece))))) break;
      start = before;
    }
    for (let turns = 0; turns < 3 && text[end] === "\n"; turns++) {
      const [piece] = DOMAIN.exec(text.slice(end + 1, end + 120))!, domain = text.slice(at + 1, end).replace(/\n/g, ""), ending = /\.([^.]*)$/.exec(domain)?.[1], isEnded = ending !== undefined && (/^\p{L}{2}$/u.test(ending) || ENDINGS.has(ending.toLowerCase()));
      const next = /^\p{L}*/u.exec(piece)![0].toLowerCase(), isMore = isEnded ? next !== "" && ENDINGS.has(ending.toLowerCase() + next) : ending === undefined || ending === "" || /^[\p{Ll}-]/u.test(piece);
      if (!piece || !(isMore || piece.startsWith("."))) break;
      end += 1 + piece.length;
    }
    while (/[.'\n-]/.test(text[end - 1]!)) end--;
    while (/[.'\n-]/.test(text[start]!)) start++;
    if (start < at && /[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(text.slice(at + 1, end).replace(/\n/g, ""))) found.push([start, end]);
  }
  return found;
}

// All of them

const isIn = (some: Set<string>, others: Set<string>): boolean => [...some].every((one) => others.has(one));

/** Whether most letters are alone, as when they are far apart or have a box each. */
const isSpread = (said: string): boolean => { const groups = said.split(/\s+/); return groups.length > 4 && groups.filter((group) => group.length === 1).length > groups.length / 2; };

/** The values of some kinds on a page. `drawn` has its letters as the file draws them, `ordered` line by line. `read` gives the usual signs for the ones that look like them. */
export function kindsIn(drawn: Letter[], ordered: Letter[], kinds: Kind[], read: (text: string) => string): KindHit[] {
  if (!kinds.length) return [];
  const columns = columnsOf(ordered).map((column) => column.map((piece) => streamOf(piece, read)));
  const under = columns.map((column): Stream => ({ text: column.map(({ text }) => text).join("\n"), places: column.flatMap(({ places }, index) => (index < column.length - 1 ? [...places, places.at(-1)!] : places)) }));
  const streams = [streamOf(drawn, read), streamOf(ordered, read, (before, after) => between(before, after).replace("\n", "\f")), ...under];
  const hits: { kind: Kind; hit: KindHit; own: Set<string> }[] = [];
  for (const kind of ["iban", "card", "phone", "email"] as const) for (const stream of streams) {
    const { text, places } = stream;
    if (kind === "email" ? !text.includes("@") : !/(?:\d\D*){4}/.test(text)) continue;
    for (const [start, end] of kind === "iban" ? ibans(text) : kind === "card" ? cards(text) : kind === "phone" ? phones(stream) : emails(stream)) {
      const letters = [...new Set(places.slice(start, end))].filter((letter) => letter.text.trim()), own = new Set(letters.map(({ quad }) => quad.join()));
      if (hits.some((other) => isIn(own, other.own))) continue; // read already, or a part of a longer number
      for (let at = hits.length - 1; at >= 0; at--) if (hits[at]!.kind === kind && isIn(hits[at]!.own, own)) hits.splice(at, 1);
      const said = text.slice(start, end), word = kind === "email" ? said.replace(/\s/g, "") : isSpread(said) ? said.replace(/\s/g, "") : said.replace(/\s+/g, " ");
      hits.push({ kind, own, hit: { word, letters, around: `${text.slice(Math.max(0, start - 24), start)}${word}${text.slice(end, end + 24)}`.replace(/\s+/g, " ").trim() } });
    }
  }
  return hits.filter(({ kind }) => kinds.includes(kind)).map(({ hit }) => hit);
}
