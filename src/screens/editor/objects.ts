import { boundsOf, boxOf, extentOf, redactionOver, rotate, textOf, touches, type Box, type EditorObject, type HiddenLetter, type RedactObject, type Style, type TextBlock } from "../../engine/edit-types";

/** Where objects are, and how they move. */

export function around(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((box) => box.x)), y = Math.min(...boxes.map((box) => box.y));
  return { x, y, w: Math.max(...boxes.map((box) => box.x + box.w)) - x, h: Math.max(...boxes.map((box) => box.y + box.h)) - y };
}

export function frameOf(object: EditorObject): Box {
  switch (object.kind) {
    case "text": {
      const { x, y, w, h } = extentOf(object), corners = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([across, down]) => rotate(across!, down!, object.angle));
      return around(corners.map(([cx, cy]) => ({ x: cx, y: cy, w: 0, h: 0 })));
    }
    case "shape": return boxOf(object.points as [[number, number], [number, number]]);
    case "ink": return around(object.strokes.flat().map(([x, y]) => ({ x, y, w: 0, h: 0 })));
    case "mark": case "redact": case "link": return around(object.areas);
    default: return object.box;
  }
}

const fit = ([x, y]: [number, number], from: Box, to: Box): [number, number] => [to.x + (from.w ? ((x - from.x) * to.w) / from.w : 0), to.y + (from.h ? ((y - from.y) * to.h) / from.h : 0)];

/** The object in another frame. */
export function reframe<T extends EditorObject>(object: T, to: Box): T {
  const from = frameOf(object), point = (place: [number, number]) => fit(place, from, to);
  const area = (box: Box): Box => { const [x, y] = point([box.x, box.y]); return { x, y, w: from.w ? (box.w * to.w) / from.w : box.w, h: from.h ? (box.h * to.h) / from.h : box.h }; };
  switch (object.kind) {
    case "text": return moveText(from.w && !object.angle ? scaleText(object, to.w / from.w, from) : object, to.x - from.x, to.y - from.y) as T;
    case "shape": return { ...object, points: object.points.map(point) };
    case "ink": return { ...object, strokes: object.strokes.map((stroke) => stroke.map(point)), width: object.content && from.w ? (object.width * to.w) / from.w : object.width };
    case "mark": case "link": return { ...object, areas: object.areas.map(area) };
    case "redact": { const zone: RedactObject = { kind: "redact", areas: (object.bars?.map(boundsOf) ?? object.areas).map(area), term: "", texts: [], under: "", pictures: object.pictures }; return zone as T; } // it left its words: now all that it touches goes away
    default: return { ...object, box: to };
  }
}

export const move = <T extends EditorObject>(object: T, dx: number, dy: number): T => { const { x, y, w, h } = frameOf(object); return reframe(object, { x: x + dx, y: y + dy, w, h }); };

function moveText(block: TextBlock, dx: number, dy: number): TextBlock {
  const [across, down] = rotate(dx, dy, -block.angle);
  return { ...block, left: block.left + across, right: block.right + across, baseline: block.baseline + down, fragments: block.fragments.map((fragment) => ({ ...fragment, xs: fragment.xs.map((x) => x + across), right: fragment.right + across })) };
}

/** The same text with larger or smaller letters. */
function scaleText(block: TextBlock, ratio: number, { x, y }: Box): TextBlock {
  if (Math.abs(ratio - 1) < 1e-6) return block;
  const styles = new Map<Style, Style>(), across = (value: number) => x + (value - x) * ratio;
  const scaled = (style: Style): Style => {
    const { size, rise, spacing, stroke, underline } = style;
    if (!styles.has(style)) styles.set(style, { ...style, size: size * ratio, rise: rise * ratio, spacing: spacing * ratio, stroke: stroke * ratio, underline: underline && { ...underline, place: underline.place * ratio, width: underline.width * ratio } });
    return styles.get(style)!;
  };
  return {
    ...block, left: across(block.left), right: across(block.right), baseline: y + (block.baseline - y) * ratio, leading: block.leading * ratio, indent: block.indent * ratio,
    fragments: block.fragments.map((fragment) => ({ ...fragment, xs: fragment.xs.map(across), right: across(fragment.right), style: scaled(fragment.style) })),
    spans: block.spans?.map((span) => ({ ...span, style: scaled(span.style), stretch: span.stretch * ratio })) ?? null,
  };
}

/** The part of a line of text that is between two places, in reading order. */
export function lettersOf(texts: [string, TextBlock][]): HiddenLetter[] {
  return texts.flatMap(([id, block]) => block.fragments.flatMap(({ text, xs, right, line, style }) => [...text].map((letter, index) => {
    const from = xs[index]!, to = xs[index + 1] ?? right, baseline = block.baseline + line * block.leading;
    const corners = [rotate(from, baseline - 0.8 * style.size, block.angle), rotate(to, baseline + 0.22 * style.size, block.angle)];
    return { box: boxOf(corners as [[number, number], [number, number]]), text: letter, line: `${id} ${line}`, from, to, baseline, size: style.size, angle: block.angle };
  })));
}

interface Line { letters: number[]; from: number; to: number; middle: number; size: number } // along the text, and across it

/** The letters under the start and the end of a gesture. Each point keeps to a line, even past its end or in the gap beside it, and does not go to a longer line above nor to another column. */
function ends(letters: HiddenLetter[], angle: number, from: [number, number], to: [number, number]): [number, number] {
  const lines = [...Map.groupBy([...letters.keys()].filter((index) => letters[index]!.angle === angle), (index) => letters[index]!.line).values()].map((indexes): Line => {
    const all = indexes.map((index) => letters[index]!), size = Math.max(...all.map((letter) => letter.size));
    return { letters: indexes, from: Math.min(...all.map((letter) => letter.from)), to: Math.max(...all.map((letter) => letter.to)), middle: all[0]!.baseline - 0.3 * size, size };
  });
  const [start, end] = [from, to].map(([x, y]) => rotate(x, y, -angle)) as [[number, number], [number, number]];
  const along = (line: { from: number; to: number }, [u]: [number, number]) => Math.max(line.from - u, 0, u - line.to), across = ({ middle, size }: Line, [, v]: [number, number]) => Math.abs(v - middle) - size / 2; // below 0 on the line
  const isShared = (a: Line, b: Line) => a.from < b.to && b.from < a.to;
  /** Another column is at this point, or on the way to it. */
  const isBeyond = (line: Line, at: [number, number]) => lines.some((other) => !isShared(line, other) && across(other, at) < other.size && along(other, at) < along(line, at) && (along(other, at) < other.size || line.to < at[0] === other.to < at[0]));
  const nearest = (at: [number, number], all = lines) => all.filter((line) => !isBeyond(line, at)).toSorted((a, b) => across(a, at) - across(b, at) || along(a, at) - along(b, at))[0];
  /** Between two lines, the one of the other end of the gesture. A gesture that starts under a heading is for what comes next. */
  const settle = (at: [number, number], line: Line, other: Line, reach = 0.5) => (across(line, at) > 0 && across(other, at) < reach * other.size && isShared(line, other) && !isBeyond(other, at) ? other : line);
  const first = settle(start, nearest(start)!, nearest(end)!, 1.5), beside = nearest(end, lines.filter((line) => isShared(line, first)));
  const last = settle(end, beside && across(beside, end) < beside.size ? beside : nearest(end)!, first);
  const letterAt = (line: Line, at: [number, number]) => line.letters.reduce((best, index) => (along(letters[index]!, at) < along(letters[best]!, at) ? index : best));
  return [letterAt(first, start), letterAt(last, end)];
}

/** The text from one place to another, as the lines that a marker would cover. `isWide` also takes the letters that are the closest to both places: what is redacted is rather too much than too little, and whole words where text recognition read them. */
export function selectText(letters: HiddenLetter[], from: [number, number], to: [number, number], isWide = false): { areas: Box[]; text: string; zones: ReturnType<typeof redactionOver> } {
  const nearest = ([x, y]: [number, number]) => letters.reduce((best, { box }, index) => {
    const dx = Math.max(box.x - x, 0, x - box.x - box.w), dy = Math.max(box.y - y, 0, y - box.y - box.h), distance = dx + 4 * dy;
    return distance < best.distance ? { distance, index } : best;
  }, { distance: Infinity, index: -1 });
  const first = nearest(from);
  if (first.index < 0 || first.distance > 60) return { areas: [], text: "", zones: { areas: [], bars: [] } };
  const taken = ends(letters, letters[first.index]!.angle, from, to);
  if (isWide) taken.push(first.index, nearest(to).index);
  let start = Math.min(...taken), stop = Math.max(...taken);
  const isSame = (index: number, other: number) => isWide && letters[index]?.word !== undefined && letters[index]!.word === letters[other]?.word;
  while (isSame(start - 1, start)) start--;
  while (isSame(stop + 1, stop)) stop++;
  const chosen = letters.slice(start, stop + 1), lines = [...Map.groupBy(chosen, ({ line }) => line).values()];
  return { areas: lines.map((line) => around(line.map(({ box }) => box))), text: lines.map((line) => line.map(({ text }) => text).join("")).join(" "), zones: redactionOver(lines) };
}

export const under = (letters: HiddenLetter[], box: Box): HiddenLetter[] => letters.filter((letter) => touches(letter.box, box));

const SHAPES = { rectangle: "Rectangle", ellipse: "Ellipse", line: "Line", arrow: "Arrow" }, SYMBOLS = { check: "Check mark", cross: "Cross", dot: "Dot" }, MARKS = { highlight: "Highlight", underline: "Underline", strike: "Strike out" };
const ANNOTATIONS: Record<string, string> = { StrikeOut: "Strike out", Text: "Note", FreeText: "Text", Square: "Rectangle", Circle: "Ellipse", Ink: "Drawing", FileAttachment: "Attached file" };

/** What an object is, in words. `under` reads the page. */
export function nameOf(object: EditorObject, under: (box: Box) => string): string {
  const middle = ({ x, y, w, h }: Box): Box => ({ x: x + 1, y: y + 0.4 * h, w: Math.max(1, w - 2), h: 0.2 * h }), named = (kind: string, words: string) => (words.trim() ? `${kind}: ${words.trim().slice(0, 80)}` : kind);
  switch (object.kind) {
    case "text": return textOf(object).trim().slice(0, 80) || "New text";
    case "field": return object.name;
    case "shape": return SHAPES[object.shape];
    case "ink": return object.content ? "Signature" : "Drawing";
    case "symbol": return SYMBOLS[object.symbol];
    case "picture": return "Picture";
    case "cover": return "Whiteout";
    case "note": return named("Note", object.text);
    case "stamp": return named("Stamp", object.text);
    case "mark": return named(MARKS[object.mark], object.areas.map((area) => under(middle(area))).join(" "));
    case "redact": return named("Black box", object.term || object.areas.map(under).join(" "));
    case "link": return named("Link", object.url || `page ${object.page + 1}`);
    case "annotation": return named(ANNOTATIONS[object.type] ?? object.type, object.text || (/^(Highlight|Underline|StrikeOut)$/.test(object.type) ? under(middle(object.box)) : ""));
  }
}

/** Objects that have a size to change, and the ones that keep their proportions. */
export const canResize = ({ kind }: EditorObject): boolean => !["text", "mark", "note", "annotation"].includes(kind);
export const keepsShape = (object: EditorObject): boolean => object.kind === "text" || object.kind === "picture" || object.kind === "stamp" || object.kind === "symbol" || (object.kind === "ink" && object.content);
export const canMove = ({ kind }: EditorObject): boolean => !["mark", "annotation"].includes(kind);

export const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a paragraph of a page may have some words, from its letters line by line. A word is whole in a line, or its start is before the hyphen that ends one. */
export function mayHold(plain: string, words: string): boolean {
  return words.trim().split(/\s+/).every((word) => {
    const starts = [...word].map((_, index, letters) => letters.slice(0, index + 1).join("")).slice(0, -1);
    const cut = starts.map((start) => `${escape(start)}${start.endsWith("-") ? "-?" : "-"}[^\\S\\n]*$`);
    return new RegExp([escape(word), ...cut].join("|"), "imu").test(plain);
  });
}

export const GRIP = 28; // the side of the handle that moves a text, in pixels

/** Where the handle that moves a text goes, in pixels from its corner: the first place in view where it hides nothing, or the one where it hides the least. `view` is what one sees of the page, in pixels. A finger needs room around the handles of the sides. */
export function gripPlace(own: Box, others: EditorObject[], view: Box, zoom: number, isFinger: boolean): { left: number; top: number } {
  const w = own.w * zoom, h = own.h * zoom, side = !isFinger ? 16 : h > 120 ? 10 : 38, over = !isFinger ? 7 : h > 120 ? 10 : 28;
  const along = [-4, w - GRIP + 4].map((left) => Math.max(view.x, Math.min(view.x + view.w - GRIP, own.x * zoom + left)) - own.x * zoom); // over a line that is longer than the screen
  const places = [{ left: -side - GRIP, top: -4 }, { left: along[0]!, top: -over - GRIP }, { left: w + side, top: -4 }, { left: along[1]!, top: -over - GRIP }, ...along.map((left) => ({ left, top: h + over }))];
  const seen = others.flatMap((object) => (object.kind === "text" && !object.angle ? object.fragments.map(({ xs, right, line, style: { size } }) => ({ x: xs[0]!, y: object.baseline + line * object.leading - 0.8 * size, w: right - xs[0]!, h: size })) : object.kind === "link" ? [] : [frameOf(object)]))
    .filter(({ x, y, w, h }) => !(x <= own.x && y <= own.y && x + w >= own.x + own.w && y + h >= own.y + own.h)); // not what is behind the whole text
  const hidden = ({ left, top }: { left: number; top: number }): number => {
    const x = own.x * zoom + left, y = own.y * zoom + top;
    if (x < view.x || y < view.y || x + GRIP > view.x + view.w || y + GRIP > view.y + view.h) return Infinity;
    return seen.reduce((sum, box) => sum + Math.max(0, Math.min(x + GRIP, (box.x + box.w) * zoom) - Math.max(x, box.x * zoom)) * Math.max(0, Math.min(y + GRIP, (box.y + box.h) * zoom) - Math.max(y, box.y * zoom)), 0);
  };
  return places.reduce((best, place) => (hidden(place) < hidden(best) ? place : best));
}
