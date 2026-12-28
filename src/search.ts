import { CATALOG } from "./catalog";
import { HEADINGS } from "./headings";
import { TOOLS } from "./tools";
import type { Tool } from "./types";
import { WORDS } from "./words";

/** Words that say nothing about the tool, in English and in French. */
const SMALL = new Set("a an the my your this that is are it of to into in on for from with and or how do i me can want need please make get one some file files put mettre un une des le la les l d du de au aux ce cette mon ma mes en sur pour avec dans et ou est je comment faire veux fichier fichiers s qu".split(" "));
const EVERYWHERE = "pdf"; // it only tells a direction, as in "PDF to Word"

const wordsOf = (text: string): string[] => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("œ", "oe").split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((word) => (word === "pdfs" ? EVERYWHERE : word));
/** The words that count. A phrase made only of small words keeps them. */
const telling = (text: string): string[] => {
  const all = wordsOf(text), kept = all.filter((word) => !SMALL.has(word));
  return kept.length ? kept : all;
};

interface Indexed { tool: Tool; phrases: { words: string[]; weight: number }[] }
const INDEX: Indexed[] = TOOLS.map((tool) => {
  const entry = CATALOG.find(({ tools }) => tools[0] === tool);
  const named = [tool.name, HEADINGS[tool.id], entry?.name].filter((name) => name !== undefined);
  const phrase = (weight: number) => (text: string) => ({ words: telling(text), weight });
  return { tool, phrases: [...named.map(phrase(1)), ...WORDS[tool.id]!.split(",").map(phrase(0.95)), ...tool.accept.map(phrase(tool.accept.length > 10 ? 0.5 : 1)), phrase(0.3)(tool.blurb)] };
});

/** In how many tools each word is: a rare one tells more. */
const spread = new Map<string, number>();
for (const { phrases } of INDEX) for (const word of new Set(phrases.flatMap(({ words }) => words))) spread.set(word, (spread.get(word) ?? 0) + 1);
const VOCABULARY = [...spread.keys()];

/** How many letters to change, add, remove or swap to go from what was typed to a word, or to its start. */
function mistakes(typed: string, word: string): number {
  let before: number[] = [], last = Array.from({ length: word.length + 1 }, (_, index) => index);
  for (let row = 1; row <= typed.length; row++) {
    const line = [row];
    for (let column = 1; column <= word.length; column++) {
      const swapped = row > 1 && column > 1 && typed[row - 1] === word[column - 2] && typed[row - 2] === word[column - 1] ? before[column - 2]! + 1 : Infinity;
      line.push(Math.min(last[column]! + 1, line[column - 1]! + 1, last[column - 1]! + (typed[row - 1] === word[column - 1] ? 0 : 1), swapped));
    }
    [before, last] = [last, line];
  }
  return Math.min(last.at(-1)!, ...(typed.length > 4 ? last.slice(typed.length).map((count) => count + 0.5) : []));
}

/** The known words that a typed word can stand for, and how sure that is, from 0 to 1. */
function meanings(typed: string): Map<string, number> {
  const found = new Map<string, number>();
  for (const word of VOCABULARY) {
    if (word === typed) found.set(word, 1);
    else if (word.startsWith(typed)) found.set(word, 0.6 + 0.35 * (typed.length / word.length)); // still typing, or a plural
    else {
      let same = 0;
      while (same < word.length && word[same] === typed[same]) same++;
      if (same >= 4 && same >= 0.6 * Math.max(word.length, typed.length)) found.set(word, 0.9 * (same / Math.max(word.length, typed.length))); // the same word with another ending
    }
  }
  if (found.size || typed.length < 4) return found;
  const allowed = typed.length < 8 ? 1.5 : 2.5;
  for (const word of VOCABULARY) {
    const count = word.length < 4 ? Infinity : mistakes(typed, word);
    if (count <= allowed) found.set(word, 0.7 - 0.12 * count);
  }
  return found;
}

const SHOWN = 12;

/** The tools for these words, the best first. When nothing matches, it is a guess: the tools with the nearest words, then the main ones. */
export function search(query: string, fits: (tool: Tool) => boolean = () => true): { tools: Tool[]; isGuess: boolean } {
  const typed = telling(query).map((word) => ({ word, near: meanings(word) }));
  const known = typed.filter(({ near }) => near.size);
  const rarity = (word: string) => (word === EVERYWHERE ? 0.15 : Math.log(1 + TOOLS.length / spread.get(word)!));
  const weights = typed.map(({ word, near }) => (near.size ? Math.max(...[...near.keys()].map(rarity)) : word.length < 4 ? 0.5 : 2));
  const whole = weights.reduce((sum, weight) => sum + weight, 0);
  const scored = INDEX.filter(({ tool }) => fits(tool)).map(({ tool, phrases }) => {
    const best = typed.map(() => 0);
    let together = 0;
    for (const { words, weight } of phrases) {
      let shared = 0, place = -1, inOrder = true;
      const met = new Set<number>();
      typed.forEach(({ near }, index) => {
        let sure = 0, at = -1;
        words.forEach((word, position) => { const one = near.get(word) ?? 0; if (one > sure && !met.has(position)) [sure, at] = [one, position]; });
        if (!sure) return;
        met.add(at);
        inOrder &&= at > place;
        place = at;
        best[index] = Math.max(best[index]!, sure * weight);
        shared += sure * weights[index]!;
      });
      const missing = words.reduce((sum, word, position) => sum + (met.has(position) ? 0 : rarity(word)), 0);
      together = Math.max(together, (weight * (inOrder ? 1 : 0.8) * shared) / (whole + missing));
    }
    const covered = best.reduce((sum, sure, index) => sum + sure * weights[index]!, 0) / whole;
    return { tool, score: covered ? covered + together + (tool.popular ? 0.12 : 0) : 0 };
  }).sort((one, other) => other.score - one.score);
  const top = scored[0]?.score ?? 0;
  if (known.length && top > 0.45) return { tools: scored.filter(({ score }) => score > top * 0.5).slice(0, SHOWN).map(({ tool }) => tool), isGuess: false };

  const near = INDEX.filter(({ tool }) => fits(tool)).map(({ tool, phrases }) => {
    const share = Math.min(...typed.flatMap(({ word }) => phrases.flatMap(({ words }) => words.map((other) => mistakes(word, other) / Math.max(word.length, other.length)))));
    return { tool, distance: share > 0.5 ? 1 : share }; // when less than half is right, nothing is near
  });
  return { tools: near.sort((one, other) => one.distance - other.distance || Number(other.tool.popular ?? false) - Number(one.tool.popular ?? false)).slice(0, 6).map(({ tool }) => tool), isGuess: true };
}
