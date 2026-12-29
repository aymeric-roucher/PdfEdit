import { mupdf } from "./pdf";
import { multiply, Name, type Matrix, type Picture } from "./edit-content";
import { toBox } from "./edit-draw";
import type { Box, Covered, EditorObject, Objects } from "./edit-types";

/** What a black box hides of a picture, a drawing, a stamp or a note must not show anywhere else in the saved file. Only the end counts, not how the objects came there. */

const EDGE = 1; // what may show at the edge of a zone, in points
const MOST = 40; // places looked at along each side of what is hidden

const NAMES: Partial<Record<EditorObject["kind"], string>> = { picture: "picture", ink: "drawing", shape: "drawing", symbol: "drawing", stamp: "stamp", note: "note" };
const boxAround = (points: [number, number][]): Box => { const xs = points.map(([x]) => x), ys = points.map(([, y]) => y), x = Math.min(...xs), y = Math.min(...ys); return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }; };
const placeOf = (object: EditorObject): Box | null => ("box" in object ? object.box : object.kind === "ink" ? boxAround(object.strokes.flat()) : object.kind === "shape" ? boxAround(object.points) : null);

const shared = (a: Box, b: Box): Box => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y); return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y }; };
const overlaps = (a: Box, b: Box): boolean => { const { w, h } = shared(a, b); return w >= Math.min(EDGE, a.w, b.w) && h >= Math.min(EDGE, a.h, b.h); };
const isIn = (x: number, y: number, box: Box, edge: number): boolean => x >= box.x - edge && x <= box.x + box.w + edge && y >= box.y - edge && y <= box.y + box.h + edge;

/** The pictures, drawings, stamps and notes under some areas. */
export function coveredBy(page: number, objects: Objects, areas: Box[]): Covered[] {
  return Object.entries(objects).flatMap(([id, object]) => { const place = NAMES[object.kind] && placeOf(object); return place && areas.some((area) => overlaps(area, place)) ? [{ page, id, object, areas }] : []; });
}

/** What is drawn, wherever it is: its name, or its bytes when the file has it several times. */
interface Source {
  id: string;
  length: number; // of its bytes: none when the name is enough
  bytes: () => Uint8Array;
}

/** Something on a page. */
export interface Shown {
  page: number;
  name: string;
  source: Source;
  matrix: Matrix; // from the unit square to the page
  box: Box; // the visible part
  isOwn: boolean; // as it was in the file
}

const named = (id: string): Source => ({ id, length: 0, bytes: () => new Uint8Array() });
/** A picture of the file. */
export const sourceOf = (object: mupdf.PDFObject): Source => ({ id: `file ${object.asIndirect()}`, length: object.get("Length").asNumber(), bytes: () => object.readRawStream().asUint8Array().slice() });

/** The number of the object that a picture is drawn from, or nothing when it is written in the page itself. */
export function drawnBy({ stream, op }: Picture): number[] {
  const name = stream.ops[op]!.args.at(-1), number = name instanceof Name ? stream.resources.get("XObject", name.value).asIndirect() : 0;
  return number ? [number] : [];
}

function sourceIn({ stream, op }: Picture): Source {
  const { args, start, end } = stream.ops[op]!, name = args.at(-1), bytes = stream.bytes.slice(start, end);
  return name instanceof Name ? sourceOf(stream.resources.get("XObject", name.value)) : { id: `inline ${bytes.length} ${start}`, length: bytes.length, bytes: () => bytes };
}

/** Whether two pictures are the same one. Each pair is compared once. */
export function comparing(): (a: Source, b: Source) => boolean {
  const known = new Map<string, boolean>(), equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index]);
  return (a, b) => {
    const pair = `${a.id}\n${b.id}`;
    if (!a.length || a.length !== b.length) return a.id === b.id;
    if (!known.has(pair)) known.set(pair, equal(a.bytes(), b.bytes()));
    return known.get(pair)!;
  };
}

export const shownIn = (page: number, picture: Picture): Shown => ({ page, name: "picture", source: sourceIn(picture), matrix: picture.matrix, box: toBox(picture.box), isOwn: true });

/** The page and the number of the picture of the file that an added one is a copy of: the editor names it so. */
export function originOf(image: string): { page: number; id: string } | null {
  const [, page, id] = /^(\d+) (picture:\d+)$/.exec(image) ?? [];
  return page && id ? { page: Number(page), id } : null;
}

/** An object of the editor as it is on its page. `pictureOf` finds a picture of the file. */
export function shownAs(page: number, id: string, object: EditorObject, pictureOf: (page: number, id: string) => Picture, images: Record<string, Uint8Array>, isOwn: boolean): Shown[] {
  const name = NAMES[object.kind], place = placeOf(object);
  if (!name || !place) return [];
  if (object.kind === "picture") {
    const origin = object.image ? originOf(object.image) : { page, id };
    if (!origin) { const bytes = images[object.image]!, { x, y, w, h } = place; return [{ page, name, source: { id: `added ${object.image}`, length: bytes.length, bytes: () => bytes }, matrix: [w, 0, 0, -h, x, y + h], box: place, isOwn }]; }
    const picture = pictureOf(origin.page, origin.id), was = toBox(picture.box), sx = place.w / was.w, sy = place.h / was.h;
    return [{ page, name, source: sourceIn(picture), matrix: multiply(picture.matrix, [sx, 0, 0, sy, place.x - sx * was.x, place.y - sy * was.y]), box: place, isOwn }];
  }
  const text = object.kind === "ink" ? object.strokes.map((stroke) => stroke.length).join() : object.kind === "shape" ? `${object.shape} ${object.color} ${object.fill}` : object.kind === "symbol" ? "" : "text" in object ? object.text : "";
  return [{ page, name, source: named(`${object.kind} ${text || id}`), matrix: [Math.max(place.w, 0.01), 0, 0, Math.max(place.h, 0.01), place.x, place.y], box: place, isOwn }]; // a check mark tells nothing by itself: only that one counts
}

/** The hidden places, in the unit square. */
function placesUnder(areas: Box[], { matrix, box }: Shown): [number, number][] {
  const back = mupdf.Matrix.invert(matrix), steps = (size: number) => { const count = Math.min(MOST, Math.max(1, Math.ceil(size / 2))); return Array.from({ length: count + 1 }, (_, index) => (index * size) / count); };
  return areas.filter((area) => overlaps(area, box)).flatMap((area) => {
    const { x, y, w, h } = shared(area, box);
    return steps(w).flatMap((across) => steps(h).map((down) => at(back, x + across, y + down)));
  }).filter(([x, y]) => isIn(x, y, { x: 0, y: 0, w: 1, h: 1 }, 0.001)); // a turned picture does not fill its box
}
const at = ([a, b, c, d, e, f]: Matrix, x: number, y: number): [number, number] => [a * x + c * y + e, b * x + d * y + f];

const isSamePlace = (one: Shown, other: Shown): boolean => one.page === other.page && one.matrix.every((value, index) => Math.abs(value - other.matrix[index]!) < 0.05);

const inOrder = (pages: number[]): number[] => [...new Set(pages)].sort((a, b) => a - b);

/** A picture that has somewhere else what a zone hides of it. */
export interface Uncovered {
  name: string;
  pages: number[]; // where one sees it
  cropped: number[]; // where it is out of its frame, but still in the file
  isCopy: boolean; // the one under the black is still as it was
  isGround: boolean; // only what the covered words are written on
}

/** Where what a zone hid, or hides now, still is. What only the person's own move of the box uncovered is not told. */
export function uncovered(hidden: { shown: Shown; areas: Box[] }[], isGround: (shown: Shown) => boolean, all: Shown[], black: Map<number, Box[]>, isSame: (a: Source, b: Source) => boolean): Uncovered[] {
  const found: (Uncovered & { source: Source })[] = [];
  for (const { shown, areas } of hidden) {
    const places = placesUnder(areas, shown), same = all.filter(({ source }) => isSame(source, shown.source));
    const seen = same.filter((other) => !isSamePlace(other, shown) && places.some(([across, down]) => { const [x, y] = at(other.matrix, across, down); return !(black.get(other.page) ?? []).some((area) => isIn(x, y, area, EDGE)); }));
    if (!seen.length) continue;
    const isSeen = (other: Shown) => places.some(([across, down]) => { const [x, y] = at(other.matrix, across, down); return isIn(x, y, other.box, 0.01 - Math.min(EDGE, other.box.w / 4, other.box.h / 4)) && !(black.get(other.page) ?? []).some((area) => isIn(x, y, area, EDGE)); });
    const [pages, cropped] = [seen.filter(isSeen), seen.filter((other) => !isSeen(other))].map((all) => all.map(({ page }) => page)) as [number[], number[]], isCopy = same.some((other) => isSamePlace(other, shown)), isUnder = isGround(shown) && seen.every(({ isOwn }) => isOwn), known = found.find((one) => isSame(one.source, shown.source));
    if (known) { known.pages.push(...pages); known.cropped.push(...cropped); known.isCopy ||= isCopy; known.isGround &&= isUnder; } else found.push({ name: shown.name, pages, cropped, isCopy, isGround: isUnder, source: shown.source });
  }
  return found.map(({ source: _, pages, cropped, ...rest }) => ({ ...rest, pages: inOrder(pages), cropped: inOrder(cropped) }));
}
