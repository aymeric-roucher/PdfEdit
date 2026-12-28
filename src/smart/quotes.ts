import type { Bookmark } from "../engine/views";
import { namesIn, searcher, subjectOf, termsOf, type Sentence } from "./passages";

/** What can be said of a document with its own words, without any model. */

/** A sentence that can be read alone: not a title, a line of a table or a formula. */
export const isWhole = (text: string): boolean =>
  text.length >= (/\p{Script=Han}|\p{Script=Hangul}/u.test(text) ? 15 : 45) && text.length <= 320 && /[.!。]["»”)]*$/.test(text) && !/^[\p{Ll}(]|[=→]/u.test(text) && text.split("(").length === text.split(")").length;

export interface Quote extends Sentence { before: string; after: string }

/** A sentence with the ones around it. */
export function quoteOf(sentences: Sentence[], sentence: Sentence): Quote {
  const at = sentences.indexOf(sentence), beside = (place: number) => (sentences[place]?.paragraph === sentence.paragraph ? sentences[place].text : "");
  return { ...sentence, before: beside(at - 1), after: beside(at + 1) };
}

// What a question expects: a date, a figure or a name.
const EXPECTED: [asked: RegExp, answer: (text: string) => boolean][] = [
  [/^(?:when|what year|quand|en quelle année|cuándo|wann|quando|wanneer|när|kdy|когда|коли)(?!\p{L})/iu, (text) => /(?<!\d)\d{4}(?!\d)|\d{1,2}[./ -]\p{L}{3}/u.test(text)],
  [/^(?:how (?:many|much|long|far|old)|combien|cuánt|wie ?viel|quant|hoeveel|hur många|kolik|сколько|скільки)/iu, (text) => /\d/.test(text)],
  [/^(?:who|qui|quién|wer|chi|quem|wie|vem|kdo|кто|хто)(?!\p{L})/iu, (text) => namesIn(text).length > 0],
];

const isTitle = (text: string): boolean => !/[.!?:;。！？]["»”)]*$|\d/.test(text);

/** The sentences closest to a question, best first. */
export function quotesFor(sentences: Sentence[], question: string, count = 3): Quote[] {
  const alone = searcher(sentences.map(({ text }) => text))(question), around = searcher(sentences.map((one) => { const { before, text, after } = quoteOf(sentences, one); return [before, text, after].join(" "); }))(question);
  const answers = EXPECTED.find(([asked]) => asked.test(question.trim()))?.[1];
  const scores = sentences.map(({ text }, index) => (alone[index]! + around[index]! / 2) * (answers?.(text) ? 1.6 : 1) * (isWhole(text) ? 1 : 0.6));
  const all = [...sentences.keys()].filter((one) => alone[one]).sort((a, b) => scores[b]! - scores[a]!), full = all.filter((one) => !isTitle(sentences[one]!.text)), found = full.length ? full : all;
  const quotes: Quote[] = [];
  for (const index of found) {
    if (quotes.length === count || scores[index]! < scores[found[0]!]! / 3) break;
    // A document can have the same passage twice.
    if (!quotes.some(({ before, text, after }) => [before, text, after].includes(sentences[index]!.text))) quotes.push(quoteOf(sentences, sentences[index]!));
  }
  return quotes;
}

/** The sentences of each part of the document that hold most of its frequent words. */
export function keySentences(sentences: Sentence[], parts: number, each: number): Sentence[][] {
  const counts = new Map<string, number>();
  for (const { text } of sentences) for (const term of subjectOf(text)) counts.set(term, (counts.get(term) ?? 0) + 1);
  const worth = ({ text }: Sentence): number => { const terms = subjectOf(text).filter((term) => term.length > 3); return terms.reduce((sum, term) => sum + Math.log(counts.get(term)!), 0) / (terms.length + 6); };
  const whole = [...new Map(sentences.filter(({ text }) => isWhole(text)).map((one) => [one.text, one])).values()], size = whole.length / Math.min(parts, Math.ceil(whole.length / each));
  return Array.from({ length: Math.round(whole.length / size) || 0 }, (_, part) => {
    const own = whole.slice(Math.round(part * size), Math.round((part + 1) * size));
    const best = new Set(own.toSorted((a, b) => worth(b) - worth(a)).slice(0, each));
    return own.filter((one) => best.has(one));
  });
}

/** The names and words that a text repeats more than the rest of the document. */
export function keyTerms(sentences: Sentence[], count: number, all = sentences): string[] {
  const tally = (list: Sentence[]) => { const found = new Map<string, number>(); for (const { text } of list) for (const one of [...namesIn(text).map((name) => name.replace(/(?:['’]s|['’-])$/, "")), ...(text.match(/(?<![\p{L}-])\p{Ll}{7,}(?![\p{L}-])/gu) ?? [])]) found.set(one, (found.get(one) ?? 0) + (/^\p{Lu}/u.test(one) ? 3 : 1)); return found; };
  const everywhere = tally(all), chosen: string[] = [];
  for (const [term, times] of [...tally(sentences)].sort(([a, m], [b, n]) => (n * n) / everywhere.get(b)! - (m * m) / everywhere.get(a)!)) {
    if (chosen.length === count) break;
    const words = termsOf(term);
    if (times > 2 && !chosen.some((one) => termsOf(one).some((word) => words.includes(word)))) chosen.push(term);
  }
  return chosen;
}

export interface Idea { text: string; page: number; children: Idea[] }

/** The titles of the document with the key terms of each part or, without titles, its key terms with the ones beside them. */
export function mapOf(headings: Bookmark[], sentences: Sentence[], name: string): Idea {
  const pageOf = (term: string, from: Sentence[]) => from.find(({ text }) => text.includes(term))!.page;
  const ideas = (terms: string[], from: Sentence[]): Idea[] => terms.map((text) => ({ text, page: pageOf(text, from), children: [] }));
  const top = headings.length === 1 && headings[0]!.children.length ? headings[0]! : { title: name, page: 0, children: headings };
  if (top.children.length < 2) {
    return { text: top.title, page: 1, children: keyTerms(sentences, 7).map((term) => { const near = sentences.filter(({ text }) => text.includes(term)); return { text: term, page: near[0]!.page, children: ideas(keyTerms(near, 4, sentences).filter((one) => !one.includes(term) && !term.includes(one)).slice(0, 3), near) }; }) };
  }
  // Each part goes from its title to the next one.
  let from = 0;
  const starts = top.children.map(({ title, page }) => { const at = sentences.findIndex((one, index) => index >= from && one.page === page + 1 && title.startsWith(one.text)); return (from = at < 0 ? Math.max(from, sentences.findIndex((one) => one.page > page)) : at); });
  return { text: top.title, page: top.page + 1, children: top.children.map(({ title, page, children }, index) => {
    const own = sentences.slice(starts[index]! + 1, starts[index + 1]);
    return { text: title, page: page + 1, children: children.length ? children.map((one) => ({ text: one.title, page: one.page + 1, children: [] })) : ideas(keyTerms(own, 3, sentences), own) };
  }) };
}
