import { namesIn, type Sentence } from "./passages";
import { isWhole } from "./quotes";

/** Sentences of the document with a missing figure, name or word. The false choices are other names and words of the document, or other figures. */

export interface Question {
  question: string;
  choices: string[];
  answer: number; // its place among the choices
  quote: string; // the sentence that gives the answer
  page: number;
}

// "2.87", "12 500", "130 terawatts", "17 November 1869". Not the 2 of "CO2".
const FIGURE = /(?<![\p{L}\d.,/:-])\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d+)?(?:[ \u00a0\u202f]?[%€$£])?(?:[ \u00a0](?:[nmckµ]m|k?g|[GMk]?Hz|[GM]a|\p{L}{4,}|\p{L}{3}(?=[ \u00a0]\d{4}))(?:[ \u00a0]\d{4})?)?(?![\p{L}\d]|[.,]\d)/gu;
const WORD = /(?<![\p{L}-])\p{Ll}{7,}(?![\p{L}-])/gu;
const FALSE = 3;
const BLANK = "_____";

interface Pools { text: string; names: string[]; words: string[] }

const unique = (all: string[]): string[] => [...new Set(all)];
const found = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].map(([one]) => one);

function poolsOf(text: string): Pools {
  const counts = new Map<string, number>();
  for (const word of found(text, WORD)) counts.set(word, (counts.get(word) ?? 0) + 1);
  return { text, names: unique(namesIn(text)), words: [...counts].filter(([, count]) => count > 1).map(([word]) => word) };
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

/** "The Suez Canal is a waterway": what is defined. */
const DEFINED = /^((?:(?:The|An?|Le|La|Les|Une?|El|Los|Las|Der|Die|Das|Il|Lo|O|Os|As) )?\p{Lu}?[\p{L}'’-]+(?: \p{Lu}[\p{L}'’-]+){0,3}) (?:is|are|was|est|sont|était|es|son|ist|sind|war|è|sono|é|são) (?:an?|the|une?|le|la|les|una?|el|los|eine?|der|die|das|il|lo|uma?|os?) /u;

const ending = (word: string) => word.slice(-2);

/** What to ask about a sentence, and what to offer beside it. */
function targetOf(sentence: string, { text, names, words }: Pools): { answer: string; wrong: string[]; worth: number } | null {
  const outside = (pool: string[]) => pool.filter((one) => !sentence.includes(one));
  const defined = DEFINED.exec(sentence)?.[1];
  if (defined) {
    const article = /^\p{Lu}\p{Ll}{0,2} /u.exec(defined)?.[0] ?? "", name = defined.slice(article.length);
    // "This" or "The company" are no names: the text has them in small letters too.
    const others = outside(names).filter((one) => text.toLowerCase().includes(` ${article.toLowerCase()}${one.toLowerCase()}`));
    if (/^\p{Lu}/u.test(name) && !text.includes(` ${name.toLowerCase()}`) && others.length >= FALSE) return { answer: defined, wrong: others.slice(0, FALSE).map((one) => article + one), worth: 4 };
  }
  const [figure] = found(sentence, FIGURE).map((one) => one.replace(/^((?:1\d|20)\d\d) \p{L}+$/u, "$1")).filter((one) => /\d{2}|\d.\p{L}/u.test(one)).sort((a, b) => b.length - a.length);
  const wrongFigures = figure ? unique(otherFigures(figure)).filter((one) => !sentence.includes(one)) : [];
  if (figure && wrongFigures.length === FALSE) return { answer: figure, wrong: wrongFigures, worth: 3 };
  const pick = (answer: string, pool: string[]) => pool.length >= FALSE && { answer, wrong: pool.sort((a, b) => Math.abs(a.length - answer.length) - Math.abs(b.length - answer.length)).slice(0, FALSE) };
  for (const name of namesIn(sentence)) { const made = pick(name, outside(names)); if (made) return { ...made, worth: 2 }; }
  for (const word of found(sentence, WORD).filter((one) => words.includes(one))) { const made = pick(word, outside(words).filter((one) => ending(one) === ending(word))); if (made) return { ...made, worth: 1 }; }
  return null;
}

/** Questions taken all along the document. */
export function blanksOf(sentences: Sentence[], wanted: number): Question[] {
  const pools = poolsOf(sentences.map(({ text }) => text).join("\n"));
  // The year of a work that is cited is nothing to learn.
  const all = sentences.filter(({ text }) => isWhole(text) && !/\(\p{Lu}[^)]*\d{4}/u.test(text)).flatMap(({ page, text: sentence }) => {
    const target = targetOf(sentence, pools);
    return target ? [{ page, sentence, ...target }] : [];
  });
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
