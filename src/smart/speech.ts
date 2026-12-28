import type { Part } from "../engine/spoken";

export interface Sentence {
  text: string;
  paragraph: string;
  parts: Part[]; // where it is
}

const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "sentence" });
const GOES_ON = /^(?:\s*(?:\d+(?:\.\d+)*|\p{L})[.)]|(?:.*\s)?(?:\p{Lu}|Mr|Mrs|Ms|Dr|Prof|St))\.?\s*$/su; // the number of a title or of a list, an initial, a short title

/** The sentences to read aloud, with their places. */
export function sentencesToSay(paragraphs: Part[][]): Sentence[] {
  return paragraphs.flatMap((parts) => {
    const paragraph = parts.map(({ text, after }) => text + after).join(""), spans: { start: number; end: number }[] = [];
    let open = false;
    for (const { segment, index } of SEGMENTER.segment(paragraph)) {
      if (open) spans.at(-1)!.end = index + segment.length;
      else spans.push({ start: index, end: index + segment.length });
      open = GOES_ON.test(paragraph.slice(spans.at(-1)!.start, index + segment.length));
    }
    return spans.map(({ start, end }) => {
      let at = 0;
      const own = parts.flatMap((part) => {
        const from = at;
        at += part.text.length + part.after.length;
        const text = part.text.slice(Math.max(0, start - from), Math.max(0, end - from)).trim();
        return text ? [{ ...part, text }] : [];
      });
      return { text: paragraph.slice(start, end).trim(), paragraph, parts: own };
    }).filter(({ text }) => /[\p{L}\d]/u.test(text));
  });
}
