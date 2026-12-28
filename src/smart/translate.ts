import { SOFT_HYPHEN, type Span, type Style } from "../engine/edit-types";

/** What is translated at once: a sentence, or a label like "Date:". */
export interface Piece {
  before: string; // spaces, and the mark of a list
  text: string;
  after: string;
  style: Style; // of most of its letters
  others: { text: string; style: Style }[]; // like a name in bold, found again when the translation keeps it as it is
}

const LONGEST = 450; // letters: the models forget the end of longer ones
const MARK = /^(?:\s|[•▪◦‣·*–-](?=\s)|\(?(?:\d{1,3}|[a-z])[.)](?=\s))*/iu;
// "FAC-2026-0917", "A4", "contact@example.org", "09/12/2026": what no translation changes.
const CODE = /(?=[^\s]*\d)(?=[^\s]*[\p{L}/_-])[\p{L}\d][\p{L}\d./_-]*[\p{L}\d]|\S+(?:@|:\/\/)\S*[\p{L}\d/]/gu;

export const hasWords = (text: string): boolean => /\p{L}{2}|\p{Script=Han}/u.test(text.replace(CODE, ""));

/** Cuts the text of a paragraph in sentences. A code that ends one is apart, because models misspell it. A label in another style than what follows is apart, so that it keeps its style. */
export function piecesOf(spans: Span[], language: string): Piece[] {
  const styles = spans.flatMap(({ text, style }) => Array.from({ length: text.replaceAll(SOFT_HYPHEN, "").length }, () => style));
  const text = spans.map((span) => span.text).join("").replaceAll(SOFT_HYPHEN, "");
  const cuts = new Set([0, text.length]);
  for (const { index } of new Intl.Segmenter(language, { granularity: "sentence" }).segment(text)) cuts.add(index);
  for (let at = 1; at < text.length; at++) {
    if (text[at - 1] === "\n") cuts.add(at);
    if (styles[at] !== styles[at - 1] && /[:.]\s*$/.test(text.slice(0, at))) cuts.add(at);
  }
  for (const { 0: code, index } of text.matchAll(CODE)) if (/^[.;,]?(?:\s*$|\s*\n)/.test(text.slice(index + code.length))) cuts.add(index);
  const edges = [...cuts].sort((a, b) => a - b).flatMap((from, index, all) => {
    const to = all[index + 1], starts = [from];
    if (to === undefined) return [];
    while (to - starts.at(-1)! > LONGEST) {
      const last = starts.at(-1)!, space = text.lastIndexOf(" ", last + LONGEST);
      starts.push(space > last ? space + 1 : last + LONGEST);
    }
    return starts;
  });
  return edges.map((from, index) => {
    const to = edges[index + 1] ?? text.length, all = text.slice(from, to), before = MARK.exec(all)![0], after = /\s*$/.exec(all.slice(before.length))![0];
    const runs: { text: string; style: Style }[] = [];
    for (let at = from + before.length; at < to - after.length; at++) {
      if (runs.at(-1)?.style === styles[at]) runs.at(-1)!.text += text[at]!;
      else runs.push({ text: text[at]!, style: styles[at]! });
    }
    const lengths = new Map<Style, number>();
    for (const run of runs) lengths.set(run.style, (lengths.get(run.style) ?? 0) + run.text.length * (run.style.link ? 0.01 : 1)); // a link stays on its own words
    const style = [...lengths].reduce((best, one) => (one[1] > best[1] ? one : best), [styles[from]!, 0] as [Style, number])[0];
    const others = runs.filter((run) => run.style !== style).map((run) => ({ text: run.text.trim(), style: run.style })).filter((run) => /[\p{L}\d]{2}/u.test(run.text));
    return { before, text: all.slice(before.length, all.length - after.length), after, style, others };
  });
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (const [index, letter] of [...a].entries()) {
    const next = [index + 1];
    for (let at = 1; at <= b.length; at++) next.push(Math.min(next[at - 1]! + 1, row[at]! + 1, row[at - 1]! + Number(letter !== b[at - 1])));
    row = next;
  }
  return row[b.length]!;
}

/** The models misspell codes and addresses, so the closest word of the translation is replaced by the original. */
export function keepCodes(source: string, translated: string): string {
  const codes: string[] = source.match(CODE) ?? [];
  return codes.reduce((text, code) => {
    if (text.includes(code)) return text;
    const near = (text.match(CODE) ?? []).filter((one) => !codes.includes(one)).map((one) => ({ one, far: distance(code, one) })).sort((a, b) => a.far - b.far)[0];
    return near && near.far <= code.length / 2 ? text.replace(near.one, () => code) : text;
  }, translated);
}

/** Puts the words cut at the end of a line together again. */
export function uncut(spans: Span[], lines: string[]): Span[] {
  const cuts = lines.slice(0, -1).flatMap((line, index) => {
    const start = line.match(/(\p{Ll}+)-\s*$/u)?.[1], end = lines[index + 1]!.match(/^\s*(\p{Ll}+)/u)?.[1];
    return start && end ? [[start, end] as const] : [];
  });
  return cuts.reduce((all, [start, end]) => all.map((span) => ({ ...span, text: span.text.replace(`${start}-${end}`, start + end) })), spans);
}

/** The words of the translation that stand for some words of the original: the same, or for a link, the ones at the same place. */
function placeOf(other: Piece["others"][number], said: string, text: string, rest: string): [number, number] | null {
  for (const words of [other.text, said]) {
    const at = rest.toLowerCase().indexOf(words.toLowerCase());
    if (words && at >= 0) return [at, at + words.length];
  }
  if (!other.style.link) return null;
  const words = [...rest.matchAll(/\S+/g)], count = Math.min(words.length, other.text.split(/\s+/).length);
  const first = words[Math.min(words.length - count, Math.round((text.indexOf(other.text) / text.length) * words.length))], last = first && words[words.indexOf(first) + count - 1];
  return first && last ? [first.index, last.index + last[0].replace(/[.,;:]$/, "").length] : null;
}

/** The paragraph with its translated sentences, in the styles of the original. */
export function spansFrom(pieces: Piece[], translate: (text: string) => string): Span[] {
  return pieces.flatMap(({ before, text, after, style, others }) => {
    let rest = translate(text);
    const spans: Span[] = [{ text: before, style, stretch: 0 }];
    for (const other of others) {
      const place = placeOf(other, translate(other.text), text, rest);
      if (!place) continue;
      spans.push({ text: rest.slice(0, place[0]), style, stretch: 0 }, { text: rest.slice(...place), style: other.style, stretch: 0 });
      rest = rest.slice(place[1]);
    }
    return [...spans, { text: rest + after, style, stretch: 0 }].filter((span) => span.text);
  });
}
