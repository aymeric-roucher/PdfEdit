import type { Passage } from "./passages";
import type { Message } from "./worker";

/** What is asked to the model, and what is kept of its answers. */

const withPages = (passages: Passage[]): string => passages.map(({ page, text }) => `[p. ${page}] ${text}`).join("\n\n");

export function askMessages(passages: Passage[], history: { question: string; answer: string }[], question: string, language: string): Message[] {
  return [
    { role: "system", content: `You answer questions about a document, in ${language}, in one to three short sentences. Use only the passages. After each fact, give its page like this: [p. 3]. If the passages do not hold the answer, say only that the document does not say it, without a page.\n\nPassages of the document:\n\n${withPages(passages)}` },
    ...history.flatMap(({ question: asked, answer }): Message[] => [{ role: "user", content: asked }, { role: "assistant", content: answer }]),
    { role: "user", content: `${question}\n\nAnswer in ${language}.` },
  ];
}

export const pointsMessages = (passages: Passage[], language: string, count: string): Message[] => [
  { role: "system", content: `You take notes in ${language}. Use only the text.` },
  { role: "user", content: `${passages.map(({ text }) => text).join("\n")}\n\nGive the ${count} most important facts of this text in ${language}, as short points of one sentence, each on its own line starting with "- ". Keep names, dates and figures exact. Write nothing before or after the points.` },
];

export const wholeMessages = (text: string, language: string): Message[] => [
  { role: "system", content: `You summarize documents in ${language}. Use only the text.` },
  { role: "user", content: `${text}\n\nSummarize this document in ${language}. First a paragraph of 2 or 3 sentences that says what it is and what it concludes. Then only the 5 main points of the whole, each in one short sentence on its own line starting with "- ". Keep names, dates and figures exact. Do not write titles.` },
];

/** Up to the last point: the model may add a paragraph after it, or have no room to finish it. */
export function finished(text: string): string {
  const lines = text.trimEnd().split("\n"), points = lines.flatMap((line, index) => (/^\s*[-*•]/.test(line) ? [index] : []));
  const whole = (index: number) => /[.!?。！？)"»”]$/.test(lines[index]!.trimEnd());
  if (points.length < 2) return text;
  const last = whole(points.at(-1)!) || !whole(points.at(-2)!) ? points.at(-1)! : points.at(-2)!;
  return lines.slice(0, last + 1).join("\n");
}

export const mapMessages = (text: string, language: string): Message[] => [
  { role: "system", content: `You draw mind maps in ${language}. Reply with only an outline: the subject on the first line, then 4 to 6 main ideas starting with "- ", and under each one 2 to 4 details starting with "  - ". At most 7 words per line. Use only the text.` },
  { role: "user", content: text },
];

export interface Idea {
  text: string;
  children: Idea[];
}

/** Reads the outline of a mind map. A model sometimes forgets the subject, or indents by another number of spaces. */
export function readMap(written: string, subject: string): Idea {
  const lines = written.split("\n").filter((line) => /[\p{L}\p{N}]/u.test(line)).map((line) => ({
    depth: /^\s*/.exec(line)![0].replace(/\t/g, "  ").length,
    item: /^\s*([-*•]|\d+[.)])\s/.test(line),
    text: line.replace(/^\s*([-*•]|\d+[.)])?\s*/, "").replace(/[*#_]+/g, "").replace(/[:.]\s*$/, "").trim(),
  }));
  const root: Idea = { text: lines[0] && !lines[0].item ? lines.shift()!.text : subject, children: [] };
  const path: { depth: number; idea: Idea }[] = [];
  for (const { depth, text } of lines) {
    const idea: Idea = { text, children: [] };
    while (path.length && path.at(-1)!.depth >= depth) path.pop();
    (path.at(-1)?.idea ?? root).children.push(idea);
    path.push({ depth, idea });
  }
  return root;
}
