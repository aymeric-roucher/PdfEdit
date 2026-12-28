import { createHunspellFromStrings, type Hunspell } from "hunspell-wasm";

export const DICTIONARIES = ["en-US", "en-GB", "fr", "es", "de", "it", "pt", "nl", "sv", "pl", "ru", "uk", "tr"];

const read = async (name: string): Promise<string> => {
  const packed = await fetch(`/engines/spelling/${name}.pack`);
  if (!packed.ok) throw new Error(`The dictionary ${name} could not be loaded (${packed.status})`);
  return new Response(packed.body!.pipeThrough(new DecompressionStream("gzip"))).text();
};

export async function loadDictionary(code: string): Promise<Hunspell> {
  const language = code === "en-US" ? "en" : code.toLowerCase();
  const [rules, words] = await Promise.all([read(`${language}.aff`), read(`${language}.dic`)]);
  return createHunspellFromStrings(rules, words);
}

const WORD = /[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu;
const NOT_WORDS = /\S*(?:@|:\/\/|www\.|[\p{L}\d]\.\p{Ll}{2,4}(?:\/|\b)|\d|_)\S*/gu; // addresses, file names, codes

export interface Mistake {
  start: number;
  end: number;
  word: string;
  name: boolean; // perhaps a name: it has a capital letter that no sentence start explains
}

/** The words that the dictionary does not know. */
export function mistakesIn(text: string, dictionary: Pick<Hunspell, "testSpelling">): Mistake[] {
  const known = (word: string): boolean => dictionary.testSpelling(word.replaceAll("’", "'"));
  const plain = text.replace(NOT_WORDS, (found) => " ".repeat(found.length));
  return [...plain.matchAll(WORD)].flatMap(({ 0: word, index }) => {
    if (word.length < 3 || word === word.toUpperCase() || known(word) || (word.includes("-") && known(word.replaceAll("-", "")))) return []; // cut at the end of a line
    // Of a compound word, only the parts that are wrong: in "l'éqipe" the article stays.
    const parts = [...word.matchAll(/[\p{L}\p{M}]+/gu)].filter(({ 0: part }) => part.length > 2 && !known(part));
    if (!parts.length && /['’-]/.test(word)) return [];
    const starts = /(?:^|[.!?:]\s+|\n)["“«(\s]*$/.test(text.slice(0, index));
    return parts.map(({ 0: part, index: at }) => ({ start: index + at, end: index + at + part.length, word: part, name: !(starts && !at) && /\p{Lu}/u.test(part) }));
  });
}

/** The words around a place, never cut. */
export function around(text: string, start: number, end: number): [before: string, after: string] {
  const before = text.slice(0, start), after = text.slice(end);
  return [before.length > 40 ? `… ${before.slice(-40).replace(/^\S*\s+/, "")}` : before, after.length > 40 ? `${after.slice(0, 40).replace(/\s+\S*$/, "")} …` : after];
}
