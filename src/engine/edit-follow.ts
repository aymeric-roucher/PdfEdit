import { contains, countLines, redactionOver, rotate, textOf, touches, withLinks, type Box, type EditorObject, type FieldObject, type Objects, type PageChanges, type RedactObject, type Spot, type TextBlock } from "./edit-types";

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
function wordsUnder(areas: Box[], objects: Objects): string {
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

const shared = (a: Box, b: Box): Box => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y); return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y }; };
const EDGE = 1; // what may show at the edge of a zone, in points
const overlaps = (a: Box, b: Box): boolean => { const { w, h } = shared(a, b); return w >= Math.min(EDGE, a.w, b.w) && h >= Math.min(EDGE, a.h, b.h); };

const NAMES: Partial<Record<EditorObject["kind"], string>> = { picture: "picture", ink: "drawing", shape: "drawing", symbol: "drawing", stamp: "stamp", note: "note" };
const boxAround = (points: [number, number][]): Box => { const xs = points.map(([x]) => x), ys = points.map(([, y]) => y), x = Math.min(...xs), y = Math.min(...ys); return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }; };
const placeOf = (object: EditorObject): Box | null => ("box" in object ? object.box : object.kind === "ink" ? boxAround(object.strokes.flat()) : object.kind === "shape" ? boxAround(object.points) : null);

/** The same with a picture, a drawing or a note that changes, or that is copied as `to`. A bar that follows its words is not there for the picture behind them. */
export function withPicture(objects: Objects, id: string, object: EditorObject, to: string, isLaid: boolean): PageChanges {
  const name = NAMES[object.kind], place = placeOf(object);
  if (!name || !place) return {};
  return Object.fromEntries(Object.entries(objects).flatMap(([key, zone]) => {
    if (zone.kind !== "redact" || zone.texts.length || zone.pictures.some((picture) => picture.id === to)) return [];
    const box = zone.pictures.find((picture) => picture.id === id)?.box ?? (isLaid ? place : null);
    return box && zone.areas.some((area) => overlaps(area, box)) ? [[key, { ...zone, pictures: [...zone.pictures, { id: to, box, name }] }]] : [];
  }));
}

/** The pictures that show a part of what a zone covered, and their pages. */
export function shownOf({ areas, pictures }: RedactObject, page: number, pages: Record<number, PageChanges>): { name: string; page: number }[] {
  return pictures.flatMap(({ id, box, name }) => Object.entries(pages).flatMap(([other, objects]) => {
    const object = objects[id], now = object && placeOf(object);
    const isShown = now && areas.filter((area) => overlaps(area, box)).some((area) => {
      const { x, y, w, h } = shared(area, box), wide = box.w && now.w / box.w, high = box.h && now.h / box.h, part = { x: now.x + (x - box.x) * wide, y: now.y + (y - box.y) * high, w: w * wide, h: h * high };
      return Number(other) !== page || !areas.some((area) => { const both = shared(area, part); return both.w > part.w - EDGE && both.h > part.h - EDGE; });
    });
    return isShown ? [{ name, page: Number(other) }] : [];
  }));
}
