import { languageOf } from "./language";
import { termsOf, type Passage } from "./passages";
import type { Message } from "./worker";

/** The answers of the quiz are figures, names and words of the document, and the false ones too, so they never depend on the model. It only words the questions. */

export interface Question {
  question: string;
  choices: string[];
  answer: number; // its place among the choices
  quote: string; // the sentence that gives the answer
  page: number;
}

// "2.87", "12 500", "130 terawatts", "17 November 1869". Not the 2 of "CO2".
const FIGURE = /(?<![\p{L}\d.,/:-])\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d+)?(?:[ \u00a0\u202f]?[%€$£])?(?:[ \u00a0](?:[nmckµ]m|k?g|[GMk]?Hz|[GM]a|\p{L}{4,}|\p{L}{3}(?=[ \u00a0]\d{4}))(?:[ \u00a0]\d{4})?)?(?![\p{L}\d]|[.,]\d)/gu;
const NAME = /(?<=[\p{Ll}\d,;:)] )(?:\p{Lu}[\p{Ll}\p{M}'’-]{2,})(?: \p{Lu}[\p{Ll}\p{M}'’-]{2,})*/gu;
const WORD = /(?<![\p{L}-])\p{Ll}{7,}(?![\p{L}-])/gu;
const FALSE = 3;
const BLANK = "_____";

interface Pools { names: string[]; words: string[] }

const unique = (all: string[]): string[] => [...new Set(all)];
const found = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].map(([one]) => one);

function poolsOf(text: string): Pools {
  const counts = new Map<string, number>();
  for (const word of found(text, WORD)) counts.set(word, (counts.get(word) ?? 0) + 1);
  return { names: unique(found(text, NAME)), words: [...counts].filter(([, count]) => count > 1).map(([word]) => word) };
}

/** The same figure with other digits, written the same way. */
function otherFigures(figure: string): string[] {
  const change = (turn: number) => figure.replace(/\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d+)?/g, (number, at: number) => {
    const separator = /[.,](?=\d+$)/.exec(number)?.[0] ?? "", decimals = separator ? number.split(separator).at(-1)!.length : 0;
    const value = Number(number.replace(/[ \u00a0\u202f]/g, "").replace(",", "."));
    const year = !decimals && value >= 1000 && value <= 2100 && !/\s/.test(number);
    if (at && !year) return number;
    const other = year ? value + [-10, 6, -4][turn]! : value > 9 || decimals ? value * (figure.includes("%") && value > 50 ? [0.25, 0.5, 0.75] : [0.5, 1.5, 2])[turn]! : value + [1, 2, 3][turn]!;
    if (!decimals && !year && value > 9 && value <= 31 && /\d{4}/.test(figure)) return String(((value + 5 * (turn + 1)) % 28) + 1); // a day
    const written = (decimals ? other.toFixed(decimals) : String(Math.round(other))).replace(".", separator);
    return /\s/.test(number) ? written.replace(/\B(?=(\d{3})+(?!\d))/g, /\s/.exec(number)![0]) : written;
  });
  return [0, 1, 2].map(change);
}

const ending = (word: string) => word.slice(-2);

/** What to ask about a sentence, and what to offer beside it. */
function targetOf(sentence: string, { names, words }: Pools): { answer: string; wrong: string[]; worth: number } | null {
  const outside = (pool: string[]) => pool.filter((one) => !sentence.includes(one));
  const [figure] = found(sentence, FIGURE).filter((one) => /\d{2}|\d.\p{L}/u.test(one)).sort((a, b) => b.length - a.length);
  const wrongFigures = figure ? unique(otherFigures(figure)).filter((one) => !sentence.includes(one)) : [];
  if (figure && wrongFigures.length === FALSE) return { answer: figure, wrong: wrongFigures, worth: 3 };
  const pick = (answer: string, pool: string[]) => pool.length >= FALSE && { answer, wrong: pool.sort((a, b) => Math.abs(a.length - answer.length) - Math.abs(b.length - answer.length)).slice(0, FALSE) };
  for (const name of found(sentence, NAME)) { const made = pick(name, outside(names)); if (made) return { ...made, worth: 2 }; }
  for (const word of found(sentence, WORD).filter((one) => words.includes(one))) { const made = pick(word, outside(words).filter((one) => ending(one) === ending(word))); if (made) return { ...made, worth: 1 }; }
  return null;
}

/** Questions ready to be used, as sentences with a blank, taken all along the document. */
export function blanksOf(passages: Passage[], language: string, wanted: number): Question[] {
  const cutter = new Intl.Segmenter(language, { granularity: "sentence" }), pools = poolsOf(passages.map(({ text }) => text).join("\n"));
  const all = passages.flatMap(({ page, text }) => [...cutter.segment(text)].flatMap(({ segment }) => {
    const sentence = segment.trim().replace(/\s+/g, " ");
    if (sentence.length < (/\p{Script=Han}|\p{Script=Hangul}/u.test(sentence) ? 15 : 45) || sentence.length > 320 || !/[.!。]["»”)]*$/.test(sentence) || /^[\p{Ll}(]|[=→]/u.test(sentence) || sentence.split("(").length !== sentence.split(")").length) return [];
    const target = targetOf(sentence, pools);
    return target ? [{ page, sentence, ...target }] : [];
  }));
  const size = Math.max(1, all.length / wanted), used = new Set<string>(), made: Question[] = [];
  for (let from = 0; from < all.length && made.length < wanted; from += size) {
    const best = all.slice(Math.floor(from), Math.max(Math.floor(from) + 1, Math.floor(from + size))).filter(({ answer }) => !used.has(answer)).sort((a, b) => b.worth - a.worth)[0];
    if (!best) continue;
    used.add(best.answer);
    const place = (made.length * 7 + best.sentence.length) % (FALSE + 1);
    made.push({ question: best.sentence.replace(best.answer, BLANK), choices: best.wrong.toSpliced(place, 0, best.answer), answer: place, quote: best.sentence, page: best.page });
  }
  return made;
}

export const wordingMessages = ({ quote, choices, answer }: Question, language: string): Message[] => [
  { role: "system", content: `You write quiz questions in ${language}. Reply with only one question, on one line.` },
  { role: "user", content: `Fact: ${quote}\n\nWrite in ${language} the question whose answer is "${choices[answer]}". Do not write the answer in the question. The person who reads the question does not see the fact, so do not mention it.` },
];

export const checkMessages = (question: string, quote: string): Message[] => [
  { role: "user", content: `${quote}\n\n${question} Answer with a few words of the text.` },
];

/** The question written by the model, unless it gives its answer or is not one. */
export function worded(written: string, { choices, answer }: Question, language: string): string | null {
  const question = written.split("\n")[0]!.replace(/^["«“*\s]+|["»”*\s]+$/g, "");
  const given = termsOf(choices[answer]!), asked = termsOf(question);
  return /[?？؟]$/.test(question) && question.length > 12 && languageOf(question, language) === language && !given.every((term) => asked.includes(term)) ? question : null;
}

/** Whether what the model answers to its own question is the right answer. */
export function agrees(reply: string, { choices, answer }: Question): boolean {
  const said = termsOf(reply), right = termsOf(choices[answer]!), figures = right.filter((term) => /\d/.test(term));
  return (figures.length ? figures : right).every((term) => said.includes(term));
}
