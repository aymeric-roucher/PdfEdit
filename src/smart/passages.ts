export interface Passage {
  page: number; // from 1
  text: string;
}

const LONGEST = 700;

/** The text of a page without the line breaks of its layout. A sentence that goes on after an empty line is put together again. */
export function flowing(text: string): string {
  const blocks = text.replace(/\u00ad/g, "").split(/\n[ \t]*\n/).map((block) => block.trim().replace(/(\p{Ll})[-\u2010]\n[ \t]*(\p{Ll})/gu, "$1$2").replace(/\s*\n\s*/g, " ")).filter(Boolean);
  return blocks.reduce((all, block) => {
    const line = all.slice(all.lastIndexOf("\n") + 1), goesOn = line.length > 40 && !/[.!?:;。！？]["»”)]*$/.test(line) && (line.length > 120 || !/^\p{Lu}/u.test(block)); // a title is not glued to its text
    return !all ? block : all + (goesOn ? " " : "\n") + block;
  }, "");
}

const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "sentence" });
export const segmentsOf = (text: string): string[] => [...SEGMENTER.segment(text)].map(({ segment }) => segment.trim()).filter(Boolean);

/** Sentences together, up to a few lines, so that a question can be compared with each piece of the document. */
export function passagesOf(pages: string[], longest = LONGEST): Passage[] {
  return pages.flatMap((raw, index) => {
    const made: Passage[] = [];
    for (const { segment } of SEGMENTER.segment(flowing(raw))) {
      for (let start = 0; start < segment.length; start += longest) {
        const piece = segment.slice(start, start + longest), last = made.at(-1);
        if (last && last.text.length + piece.length <= longest) last.text += piece;
        else made.push({ page: index + 1, text: piece });
      }
    }
    return made.map(({ page, text }) => ({ page, text: text.trim() })).filter(({ text }) => /\p{L}/u.test(text));
  });
}

export interface Sentence extends Passage {
  paragraph: number;
}

export function sentencesOf(passages: Passage[]): Sentence[] {
  let paragraph = 0;
  return passages.flatMap(({ page, text }) => text.split("\n").flatMap((block) => { paragraph++; return segmentsOf(block).filter((one) => /[\p{L}\p{N}]/u.test(one)).map((one) => ({ page, text: one.replace(/^[^\p{L}\p{N}\p{P}\p{Sc}]+/u, ""), paragraph })); }));
}

/** Words with a capital letter that no sentence start explains. */
export const namesIn = (text: string): string[] => text.match(/(?<=[\p{Ll}\d,;:)] )(?:\p{Lu}[\p{Ll}\p{M}'’-]{2,})(?: \p{Lu}[\p{Ll}\p{M}'’-]{2,})*(?!\p{L})/gu) ?? [];

const ASIAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

const ENDING = /(?<=^.{4,})(?:ings?|ed|ent|ers?|es|e|s)$/;

/** What words have in common: no accents, no usual endings, so that "opened" is found by "open". Chinese, Japanese and Korean are compared two letters at a time. */
export function termsOf(text: string): string[] {
  const plain = text.normalize("NFKD").replace(/\p{M}/gu, "").normalize("NFC").toLowerCase();
  const words = plain.replace(ASIAN, " ").match(/[\p{L}\p{N}]+/gu) ?? [];
  const pairs = (plain.match(ASIAN) ?? []).flatMap((run) => Array.from({ length: Math.max(1, run.length - 1) }, (_, index) => run.slice(index, index + 2)));
  return [...words.filter((word) => word.length > 1 || /\d/.test(word)).map((word) => (/\d/.test(word) ? word : word.replace(ENDING, "").slice(0, 6))), ...pairs];
}

/** Tells how close each text is to a question, by the words they share, rare words first (the BM25 formula). */
export function searcher(texts: string[]): (question: string) => number[] {
  const counts = texts.map((text) => {
    const count = new Map<string, number>();
    for (const term of termsOf(text)) count.set(term, (count.get(term) ?? 0) + 1);
    return count;
  });
  const lengths = counts.map((count) => [...count.values()].reduce((sum, value) => sum + value, 0));
  const average = lengths.reduce((sum, length) => sum + length, 0) / (lengths.length || 1);
  const holders = new Map<string, number>();
  for (const count of counts) for (const term of count.keys()) holders.set(term, (holders.get(term) ?? 0) + 1);
  return (question) => {
    const terms = subjectOf(question).filter((term) => holders.has(term));
    return counts.map((count, index) => terms.reduce((sum, term) => {
      const held = holders.get(term)!, times = count.get(term) ?? 0;
      return sum + (Math.log(1 + (texts.length - held + 0.5) / (held + 0.5)) * times * 2.2) / (times + 1.2 * (0.25 + (0.75 * lengths[index]!) / average));
    }, 0));
  };
}

// The words of any question say nothing of what it is about.
const ASKING = new Set(termsOf(`the of and to in is that for it with as was on are be this by from which have not when where who whom whose what why how did does do were there many much long can could would about tell me document text page
  le la les des et est une dans pour que qui sur par avec du ne pas ce cette sont quand quoi quel quelle quels quelles comment pourquoi combien ont dit
  el los las de en un una por con para es se del cuando donde quien cual cuanto cuantos como porque fue
  der die das und ist von den mit dem zu ein eine wann wo wer was wie warum viel viele hat war
  il di che per sono non quando dove chi quale quanto quanti come perche os da em uma nao com quem qual onde quantos het een van op wanneer waar wie wat hoe`));
export const subjectOf = (text: string): string[] => [...new Set(termsOf(text))].filter((term) => !ASKING.has(term));
const START = 1500; // letters: most documents say there what they are about

/** What the model reads to answer: the passages closest to the question with what follows them, or the whole text when it is short, in the order of the document. */
export function relevant(passages: Passage[], question: string, room: number): Passage[] {
  const total = passages.reduce((sum, { text }) => sum + text.length, 0);
  if (total <= room) return passages;
  const scores = searcher(passages.map(({ text }) => text))(question), ranked = [...passages.keys()].filter((index) => scores[index]).sort((a, b) => scores[b]! - scores[a]!);
  // A general question, like "what is this about?", is answered from the beginning and from a sample of the rest.
  const sample = Array.from({ length: 12 }, (_, index) => Math.floor((index * passages.length) / 12));
  const kept = new Set<number>();
  let left = room, begun = 0;
  const start = passages.flatMap(({ text }, index) => ((begun += text.length) <= START ? [index] : []));
  for (const index of [...start, ...ranked.flatMap((place) => [place, place + 1]), ...sample]) {
    const passage = passages[index];
    if (!passage || kept.has(index) || passage.text.length > left) continue;
    kept.add(index);
    left -= passage.text.length;
    if (left < 200) break;
  }
  return [...kept].toSorted((a, b) => a - b).map((index) => passages[index]!);
}
