import { contains, countLines, redactionOver, rotate, textOf, touches, withLinks, type Box, type FieldObject, type Objects, type PageChanges, type RedactObject, type Spot, type TextBlock } from "./edit-types";

/** The black bars follow the words that they were laid on, when their text changes. */

/** One change of the letters of a text. They are counted without the spaces, the accents and the signs that are not seen, which change when a text is laid out. */
export interface Edit {
  at: number;
  removed: number;
  added: number;
  joined: number; // how many of the added letters come right after what is before, without a space
}

const SIGN = /[\s\p{M}\p{Cf}]/u, HYPHEN = /[-\u2010\u2011]/;
export const lettersIn = (text: string): string[] => [...text].filter((letter) => !SIGN.test(letter));
/** How many letters come before a place of a text. */
export const countBefore = (text: string, place: number): number => lettersIn(text.slice(0, place)).length;

/** What was typed between two states of a text. What is selected now, the cursor, is after it: “L” before “Louis” is not its second letter. */
export function editOf(before: string, after: string, selected: [number, number] | null): Edit {
  const old = lettersIn(before), now = lettersIn(after), rest = selected ? lettersIn(after.slice(selected[1])).length : now.length, least = Math.min(old.length, now.length);
  let last = 0, at = 0;
  while (last < Math.min(rest, least) && old.at(-1 - last) === now.at(-1 - last)) last++;
  while (at < least - last && old[at] === now[at]) at++;
  const added = now.length - last - at, apart = new Set<number>();
  let count = 0;
  for (const letter of after) if (!SIGN.test(letter)) count++; else if (/\s/.test(letter)) apart.add(count);
  let joined = 0;
  while (joined < added && !apart.has(at + joined)) joined++;
  return { at, removed: old.length - last - at, added, joined };
}

/** Where some letters are after a change. What is typed in them, right after them or in their exact place is covered too. They are gone when more than them was removed at once. */
function moved([start, end]: [number, number], { at, removed, added, joined }: Edit): [number, number] {
  const stop = at + removed, more = added - removed;
  if (removed && at <= start && stop >= end && (at < start || stop > end)) return [at, at];
  return [start < at ? start : start >= stop ? start + more : at, end === at ? end + joined : end < at ? end : end >= stop ? end + more : at + added];
}

function placesIn(block: TextBlock): { at: number; line: number; spot: Spot }[] {
  const letters = lettersIn(textOf(block)), places: { at: number; line: number; spot: Spot }[] = [];
  let at = 0;
  for (let line = 0; line < countLines(block); line++) for (const { text, xs, right, style: { size } } of block.fragments.filter((fragment) => fragment.line === line)) [...text].forEach((letter, index) => {
    if (SIGN.test(letter) || (letter === "-" && !HYPHEN.test(letters[at] ?? ""))) return; // a word cut in two
    places.push({ at: at++, line, spot: { from: xs[index]!, to: xs[index + 1] ?? right, baseline: block.baseline + line * block.leading, size, angle: block.angle } });
  });
  return places;
}

const isUnder = ({ from, to, baseline, size, angle }: Spot, areas: Box[]): boolean => { const [x, y] = rotate((from + to) / 2, baseline - 0.3 * size, angle); return areas.some((area) => contains(area, x, y)); };

/** The parts of a text that are under some areas. */
export function coveredIn(id: string, block: TextBlock, areas: Box[]): RedactObject["texts"] {
  const parts: RedactObject["texts"] = [];
  for (const { at, spot } of placesIn(block)) if (isUnder(spot, areas)) { const last = parts.at(-1); if (last?.end === at) last.end++; else parts.push({ id, start: at, end: at + 1 }); }
  return parts;
}

/** Some letters of a text, with its spaces. */
function wordsAt(block: TextBlock, start: number, end: number): string {
  let count = 0, words = "";
  for (const letter of textOf(block)) { if (count >= start && count < end) words += letter; if (!SIGN.test(letter)) count++; }
  return words.trim();
}

/** The zone over the words that it covers, where they are now. */
export function laidOver(zone: RedactObject, texts: RedactObject["texts"], objects: Objects): RedactObject {
  const parts = texts.flatMap((part) => { const block = objects[part.id]; return block?.kind === "text" ? [{ ...part, block }] : []; });
  const lines = parts.flatMap(({ block, start, end }) => [...Map.groupBy(placesIn(block).filter(({ at }) => at >= start && at < end), ({ line }) => line).values()]).map((line) => line.map(({ spot }) => spot));
  return { ...zone, ...redactionOver(lines), texts, under: parts.map(({ block, start, end }) => wordsAt(block, start, end)).join(" ") };
}

/** The words that a zone drawn by hand has under it. */
export function wordsUnder(areas: Box[], objects: Objects): string {
  return Object.entries(objects).flatMap(([id, object]) => (object.kind === "text" ? coveredIn(id, object, areas).map(({ start, end }) => wordsAt(object, start, end)) : [])).join(" ");
}

/** What else changes on a page with a text: the links that it carries, and the zones over its words. When nothing is left of these words, the zone covers nothing, and its words are still looked for in the rest of the file. A text that only passes over a zone while it is dragged is not laid there. */
export function withText(objects: Objects, id: string, before: TextBlock, after: TextBlock | null, edits: Edit[], isLaid: boolean): PageChanges {
  const changes = withLinks(objects, before, after), { [id]: _, ...others } = objects, now: Objects = after ? { ...others, [id]: after } : others;
  for (const [name, zone] of Object.entries(objects)) {
    if (zone.kind !== "redact") continue;
    if (zone.texts.some((part) => part.id === id)) {
      const texts = zone.texts.flatMap((part) => {
        if (part.id !== id) return [part];
        const [start, end] = after ? edits.reduce(moved, [part.start, part.end]) : [0, 0];
        return start < end ? [{ id, start, end }] : [];
      });
      changes[name] = laidOver(zone, texts, now);
    } else if (isLaid && !zone.term && !zone.under && coveredIn(id, before, zone.areas).length) changes[name] = { ...zone, under: wordsUnder(zone.areas, objects) }; // it stays where it was drawn, and what it had is checked when the file is saved
  }
  return changes;
}

/** The same with a field that has a value: the zones drawn by hand stay when it moves, and what they had is checked when the file is saved. */
export function withField(objects: Objects, { box }: FieldObject, value: string): PageChanges {
  return Object.fromEntries(Object.entries(objects).flatMap(([name, zone]) => (value && zone.kind === "redact" && !zone.term && !zone.under && zone.areas.some((area) => touches(area, box)) ? [[name, { ...zone, under: `${wordsUnder(zone.areas, objects)} ${value}`.trim() }]] : [])));
}
