import type { Passage } from "./passages";
import type { Message } from "./worker";

/** What is asked to the model that writes. Every figure it gives is then compared with the document. */

export const askMessages = (passages: Passage[], history: { question: string; answer: string }[], question: string, language: string): Message[] => [
  { role: "system", content: `You answer in ${language} with one or two short sentences, directly, without comments, only from the document below. Copy names, dates and figures exactly. When the document does not say it, reply only that the document does not say it. The document:\n\n${passages.map(({ text }) => text).join("\n\n")}` },
  ...history.flatMap(({ question: asked, answer }): Message[] => [{ role: "user", content: asked }, { role: "assistant", content: answer }]),
  { role: "user", content: question },
];

export const summaryMessages = (text: string, language: string): Message[] => [
  { role: "system", content: `You summarize documents in ${language}. Use only the text.` },
  { role: "user", content: `${text}\n\nSummarize this document in ${language}. First 2 sentences that say what it is about. Then the 5 main points, each in one short sentence with one fact, on its own line starting with "- ". Copy names, dates and figures exactly. Do not write titles.` },
];
