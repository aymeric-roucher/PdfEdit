import { languageOf } from "./language";
import { namesIn, segmentsOf, searcher, subjectOf, termsOf, type Sentence } from "./passages";
import { isWhole } from "./quotes";

/** The figures, dates and amounts of a text, written the same way in every language, to compare what a model writes with the document. */

const UNITS = ["minute", "hour", "day", "week", "month", "year"];
const COUNTED: Record<string, string> = { // from 2 to 12
  en: "two three four five six seven eight nine ten eleven twelve", fr: "deux trois quatre cinq six sept huit neuf dix onze douze", es: "dos tres cuatro cinco seis siete ocho nueve diez once doce",
  de: "zwei drei vier fünf sechs sieben acht neun zehn elf zwölf", it: "due tre quattro cinque sei sette otto nove dieci undici dodici", pt: "dois três quatro cinco seis sete oito nove dez onze doze",
};

interface Words { facts: Map<string, string>; single: Map<string, string>; large: Map<string, number> }
const known = new Map<string, Words>();

function wordsOf(language: string): Words {
  if (known.has(language)) return known.get(language)!;
  const facts = new Map<string, string>(), single = new Map<string, string>(), large = new Map<string, number>();
  for (const unit of UNITS) {
    const name = (count: number) => new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay: "long" }).formatToParts(count).find(({ type }) => type === "unit")!.value;
    for (const count of [2, 5]) facts.set(name(count), unit);
    single.set(name(1), unit);
  }
  for (let month = 0; month < 12; month++) facts.set(new Intl.DateTimeFormat(language, { month: "long", day: "numeric" }).formatToParts(new Date(2024, month, 1)).find(({ type }) => type === "month")!.value, `month ${month + 1}`);
  (COUNTED[language] ?? "").split(" ").forEach((word, index) => { if (word) facts.set(word, String(index + 2)); });
  for (const size of [1e3, 1e6, 1e9, 1e12]) for (const count of [1, 2, 5]) {
    const name = new Intl.NumberFormat(language, { notation: "compact", compactDisplay: "long" }).formatToParts(count * size).find(({ type }) => type === "compact");
    if (name) large.set(name.value, size);
  }
  known.set(language, { facts, single, large });
  return known.get(language)!;
}

const PIECE = /(?<![\p{L}\d])(\d{1,3}(?:[ \u00a0\u202f.,]\d{3})+(?!\d)|\d+)([.,]\d+)?(?:[ \u00a0]?(\p{L}+))?|[€$£¥]|\p{L}+/gu;

/** With `strict`, "one day" is not a figure: only what counts is. */
export function factsOf(text: string, language: string, strict = false): Set<string> {
  const { facts, single, large } = wordsOf(language), found = new Set<string>();
  const word = (one: string) => { const fact = facts.get(one) ?? (strict ? undefined : single.get(one)); if (fact) found.add(fact); };
  for (const [piece, whole, decimals = "", after = ""] of text.matchAll(PIECE)) {
    if (!whole) { if (/\p{L}/u.test(piece)) word(piece); else found.add(piece); continue; }
    found.add(String(Number((Number(whole.replace(/\D/g, "") + decimals.replace(",", ".")) * (large.get(after) ?? 1)).toPrecision(12))));
    word(after);
  }
  return found;
}

export interface Said { text: string; source?: Sentence }
export interface Checked { lines: { point: boolean; sentences: Said[] }[]; dropped: number }

/** A text without its last sentence when that one was cut: "20" can be the start of "20.6 million". */
export const finished = (text: string): string => (/[.!?。]["”»)*]*$/.test(text) ? text : /^[\s\S]*(?:[.!?。]["”»)*]*\s|\n)/.exec(text)?.[0] ?? text);

/**
 * What a model wrote, up to a number of sentences, without the ones whose figures are not all in one sentence of the document that speaks of the same thing.
 * A duration must be there with its subject: next to it, that of another event would pass.
 */
export function checked(written: string, sentences: Sentence[], language: string, most = Infinity): Checked {
  const search = searcher(sentences.map(({ text }) => text)), held = sentences.map(({ text }) => factsOf(text, language)), terms = sentences.map(({ text }) => new Set(termsOf(text)));
  const subject = (name: string): boolean => terms.filter((one) => one.has(name)).length > sentences.length / 5; // of the whole document, so not repeated each time
  let dropped = 0, kept = 0;
  const lines: Checked["lines"] = [];
  for (const line of written.split("\n").filter((one) => /[\p{L}\p{N}]/u.test(one))) {
    const said: Said[] = [];
    for (const text of segmentsOf(line.replace(/^\s*([-*•]|\d+[.)]|#+)\s+/, "").replaceAll("**", ""))) {
      if (kept === most) break;
      const spoken = languageOf(text, language), facts = [...factsOf(text, spoken, true)], scores = search(text), lasts = facts.some((fact) => UNITS.includes(fact));
      const words = spoken === language ? subjectOf(text) : [], names = spoken !== language || language === "de" ? [] : namesIn(text).map(termsOf).filter((name) => !name.some(subject)); // German gives every noun a capital
      const fits = (index: number): boolean => {
        if (!facts.every((fact) => held[index]!.has(fact))) return false;
        const near = lasts ? [index] : [index, index - 1, index - 2].filter((one) => sentences[one]?.paragraph === sentences[index]!.paragraph), has = (word: string) => near.some((one) => terms[one]!.has(word));
        return (facts.length > 0 || scores[index]! > 0) && names.every((name) => name.some(has)) && words.filter(has).length >= words.length / 2;
      };
      const worth = (index: number) => scores[index]! * (isWhole(sentences[index]!.text) ? 2 : 1);
      const best = [...sentences.keys()].filter(fits).sort((a, b) => worth(b) - worth(a))[0];
      if (facts.length && best === undefined) { dropped++; continue; }
      kept++;
      said.push({ text, source: best === undefined ? undefined : sentences[best] });
    }
    if (said.length) lines.push({ point: /^\s*([-*•]|\d+[.)])\s/.test(line), sentences: said });
  }
  return { lines, dropped };
}
