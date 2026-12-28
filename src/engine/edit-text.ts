import { mupdf } from "./pdf";
import { nearby, placeOf, transformRect, type Content, type Glyph, type Rect, type Stroke } from "./edit-content";
import { SOFT_HYPHEN, sameStyle, type Align, type Fragment, type Style, type TextBlock, type Underline } from "./edit-types";

/** The text of a page as paragraphs. A PDF only knows letters at given places: lines and paragraphs are deduced. */

interface Line {
  spans: Fragment[];
  text: string;
  left: number;
  right: number;
  center: number;
  angle: number;
  baseline: number;
  size: number;
  firstWord: number; // the width of its first word
  inRow: boolean; // beside other texts at the same height, like a table cell or the text of a bullet
  ending: string;
  glyphs: Set<Glyph>;
  strokes: Set<Stroke>; // that underline it
  locked: boolean;
}

export interface Paragraph {
  block: TextBlock;
  lines: { glyphs: Set<Glyph>; strokes: Set<Stroke> }[];
}

export interface FontNames {
  id: (font: number) => string;
  name: (font: number) => string;
}

interface RawChar {
  text: string;
  x: number;
  y: number;
  width: number;
  size: number;
  color: string;
}

const spread = (values: number[]): number => Math.max(...values) - Math.min(...values);
const pairs = <T>(list: T[]): [T, T][] => list.slice(1).map((item, index) => [list[index]!, item]);
const median = (values: number[]): number => {
  const sorted = values.toSorted((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
const round = (value: number, digits: number): number => Math.round(value * 10 ** digits) / 10 ** digits + 0;
const blank = (text: string): boolean => !text.trim();

export function colorCode(color: number[]): string {
  const rgb = color.length === 1 ? [color[0]!, color[0]!, color[0]!] : color;
  return `#${rgb.map((share) => Math.round(255 * share).toString(16).padStart(2, "0")).join("")}`;
}

interface PageLink {
  id: string;
  areas: Rect[];
}

function readLines(page: mupdf.PDFPage, content: Content, fonts: FontNames, links: PageLink[]): Line[] {
  const places = new Map<number, Glyph[]>();
  for (const glyph of content.glyphs) {
    const key = placeOf(Math.round(glyph.x), Math.round(glyph.y)), here = places.get(key);
    if (here) here.push(glyph); else places.set(key, [glyph]);
  }
  const lines: Line[] = [];
  let block: Line[] = [], chars: RawChar[] = [], direction: [number, number] = [1, 0];

  function finishLine(): void {
    const [dx, dy] = direction;
    const along = ({ x, y }: { x: number; y: number }) => x * dx + y * dy, height = ({ x, y }: { x: number; y: number }) => y * dx - x * dy;
    const angle = round((Math.atan2(dy, dx) * 180) / Math.PI, 1);
    const placed = chars.map((char) => {
      const near = nearby(places, char.x, char.y, 0.1 * char.size).sort((a, b) => Math.hypot(a.x - char.x, a.y - char.y) - Math.hypot(b.x - char.x, b.y - char.y));
      const glyph = near.find(({ text }) => text === char.text || text.normalize("NFKC").startsWith(char.text)) ?? near[0];
      return { ...char, glyph, start: along(char), rise: 0 };
    }).filter(({ glyph }) => !glyph?.hidden);
    const visible = placed.filter(({ text }) => !blank(text));
    if (!visible.length) return;
    const main = visible.reduce((best, char) => (char.size > best.size + 0.001 ? char : best));
    const baseline = height(main), left = Math.min(...visible.map(({ start }) => start)), right = Math.max(...visible.map(({ start, width }) => start + width));
    const strokes = Math.abs(dx * dy) > 0.001 ? [] : content.strokes.flatMap((stroke) => {
      const [x0, y0, x1, y1] = transformRect([dx, -dy, dy, dx, 0, 0], stroke.box), place = (y0 + y1) / 2 - baseline;
      const under = left - 2 < x0 && x1 < right + 2 && y1 - y0 < x1 - x0 && place > 0 && place < 0.35 * main.size;
      return under ? [{ stroke, from: x0, to: x1, underline: { place: round(place, 1), width: round(y1 - y0, 1), color: stroke.color } satisfies Underline }] : [];
    });
    // MuPDF makes up some of the spaces, so they take the height and the font of a letter beside them.
    for (let index = placed.length - 1, rise = 0; index >= 0; index--) placed[index]!.rise = rise = blank(placed[index]!.text) ? rise : round(baseline - height(placed[index]!), 1);
    let last = visible[0]!.glyph;
    for (const char of placed) { char.glyph ??= last; last = char.glyph; }
    const locked = visible.some(({ glyph }, index) => !glyph && index === 0) || visible.some(({ glyph, x, y, size }) => !glyph || Math.hypot(glyph.x - x, glyph.y - y) > 2 * size);

    const spans: Fragment[] = [];
    for (let first = 0, end = 0; first < placed.length; first = end) { // letters of the same size and font have a spacing
      const kind = (char: (typeof placed)[number]) => `${round(char.size, 2)} ${char.glyph?.font} ${char.color}`;
      for (end = first + 1; end < placed.length && kind(placed[end]!) === kind(placed[first]!); end++);
      const run = placed.slice(first, end);
      const gaps = pairs(run).filter(([a, b]) => a.text !== " " && b.text !== " ").map(([a, b]) => b.start - a.start - a.width);
      const spacing = gaps.length ? median(gaps) : 0;
      for (const char of run) {
        const [x, y] = [char.x + (char.width * dx) / 2 + 0.3 * char.size * dy, char.y + (char.width * dy) / 2 - 0.3 * char.size * dx];
        const middle = char.start + char.width / 2;
        const style: Style = {
          font: char.glyph ? fonts.id(char.glyph.font) : "Helvetica", name: char.glyph ? fonts.name(char.glyph.font) : "Helvetica",
          size: round(char.size, 2), color: char.color, opacity: round(char.glyph?.opacity ?? 1, 2),
          rise: Math.abs(char.rise) > 0.05 * char.size ? char.rise : 0,
          spacing: Math.abs(spacing) > 0.02 * char.size ? round(spacing, 2) : 0,
          stroke: round(char.glyph?.stroke ?? 0, 2),
          underline: strokes.find(({ from, to }) => from < middle && middle < to)?.underline ?? null,
          link: links.find(({ areas }) => areas.some(([x0, y0, x1, y1]) => x0 < x && x < x1 && y0 < y && y < y1))?.id ?? "",
        };
        const span = spans.at(-1);
        if (span && sameStyle(span.style, style)) { span.text += char.text; span.xs.push(char.start); span.right = char.start + char.width; }
        else spans.push({ text: char.text, xs: [char.start], right: char.start + char.width, line: 0, style });
      }
    }
    trim(spans);
    const text = spans.map((span) => span.text).join(""), starts = spans.flatMap(({ xs }) => xs), word = text.split(/\s/)[0]!.length;
    const glyphs = new Set<Glyph>();
    for (const { glyph } of placed) if (glyph) for (const same of nearby(places, glyph.x, glyph.y, 0.1 * glyph.size)) if (same === glyph || (same.gid === glyph.gid && same.text === glyph.text)) glyphs.add(same);
    const wordEnd = placed.find(({ start }) => start === starts[word - 1]);
    block.push({
      spans, text, left: starts[0]!, right: spans.at(-1)!.right, center: (starts[0]! + spans.at(-1)!.right) / 2, angle, baseline, size: main.size,
      firstWord: starts[word - 1]! + wordEnd!.width - starts[0]!, inRow: false, ending: "", glyphs, strokes: new Set(strokes.map(({ stroke }) => stroke)), locked,
    });
  }

  page.toStructuredText("preserve-whitespace,ignore-actualtext").walk({
    beginTextBlock() { block = []; },
    beginLine(_box, _mode, towards) { chars = []; direction = towards as [number, number]; },
    onChar(text, [x, y], _font, size, quad, color) {
      chars.push({ text, x, y, size, width: Math.hypot(quad[2] - quad[0], quad[3] - quad[1]), color: colorCode(color) });
    },
    endLine: finishLine,
    endTextBlock() {
      for (const line of block) line.inRow = block.some((other) => other !== line && Math.abs(other.baseline - line.baseline) < 0.3 * line.size);
      lines.push(...block);
    },
  });
  return lines;
}

/** Without the spaces around a line. */
function trim(spans: Fragment[]): void {
  while (blank(spans[0]!.text[0]!)) {
    const first = spans[0]!;
    first.text = first.text.slice(1);
    first.xs.shift();
    if (!first.text) spans.shift();
  }
  while (blank(spans.at(-1)!.text.at(-1)!)) {
    const last = spans.at(-1)!;
    last.text = last.text.slice(0, -1);
    last.right = last.xs.pop()!;
    if (!last.text) spans.pop();
  }
}

const overlaps = (a: Line, b: Line): boolean => a.angle === b.angle && a.left < b.right && b.left < a.right;
const lowercase = (text: string): boolean => /^\p{Ll}/u.test(text);

/** Whether a line goes on with the lines above it. */
function continues(group: Line[], line: Line, below: Line | undefined): boolean {
  const last = group.at(-1)!, slack = 0.2 * line.size, gap = line.baseline - last.baseline;
  const widest = group.length > 1 || lowercase(line.text) ? 2.5 : 1.9; // two lines of a double-spaced text, or two table rows?
  if (line.inRow || gap <= 0.5 * line.size || gap >= widest * line.size || Math.abs(line.size - last.size) > 0.1 * line.size) return false;
  const beside = Math.abs(line.right - last.right) < slack || Math.abs(line.center - last.center) < slack;
  if (group.length === 1) { // a title has more space under it, and the first line of a paragraph may have an indent
    const closerBelow = below && Math.abs(below.size - line.size) < 0.1 * line.size && 1.15 * (below.baseline - line.baseline) < gap;
    const indent = last.inRow ? slack : 3 * line.size; // a bullet does not go on with the text under it
    return !closerBelow && (beside || Math.abs(line.left - last.left) < indent);
  }
  if (Math.abs(gap - (last.baseline - group.at(-2)!.baseline)) > 0.15 * gap) return false;
  return Math.abs(line.left - group[1]!.left) < slack || (beside && !flushLeft(group));
}

/** The lines of each paragraph, or of each block of short lines. */
function gather(found: Line[]): Line[][] {
  const lines = found.toSorted((a, b) => a.baseline - b.baseline);
  const groups: Line[][] = [];
  for (const [index, line] of lines.entries()) {
    const below = lines.slice(index + 1).find((other) => overlaps(line, other));
    let above: Line[] | undefined;
    for (const group of groups) if (overlaps(group.at(-1)!, line) && (!above || group.at(-1)!.baseline > above.at(-1)!.baseline)) above = group;
    if (above && continues(above, line, below)) above.push(line);
    else groups.push([line]);
  }
  return groups;
}

/** Whether the lines start together, except perhaps the first one. */
function flushLeft(group: Line[]): boolean {
  const lefts = group.map(({ left }) => left);
  return spread(lefts.length > 2 ? lefts.slice(1) : lefts) < 0.2 * group[0]!.size;
}

const start = (group: Line[]): number => Math.min(...(group.length > 1 ? group.slice(1) : group).map(({ left }) => left));
const lengths = (group: Line[]): number[] => group.map((line) => line.right - (flushLeft(group) ? start(group) : line.left));

/** The length that each line would have needed to also hold the first word of the next one. */
function needed(group: Line[]): number[] {
  const all = lengths(group);
  return pairs(group).map(([line, following], index) => all[index]! + 0.25 * line.size + following.firstWord);
}

/** The paragraphs of a group and whether they wrap. A line that starts in lowercase, and had no room above, proves that
the text wraps: then a paragraph ends wherever there was room. Without this proof, as in an address or a list, the author
chose every line break. */
function split(group: Line[]): [Line[], boolean][] {
  const longest = Math.max(...lengths(group)), full = needed(group).map((length) => length > longest);
  if (!full.some((soft, index) => soft && lowercase(group[index + 1]!.text))) return [[group, false]];
  const pieces = [[group[0]!]];
  full.forEach((soft, index) => { if (soft) pieces.at(-1)!.push(group[index + 1]!); else pieces.push([group[index + 1]!]); });
  return pieces.map((piece) => [piece, piece.length > 1]);
}

function alignment(group: Line[], wraps: boolean, others: Line[], middle: number): Align {
  const line = group[0]!, slack = 0.2 * line.size;
  if (group.length > 1) {
    if (flushLeft(group)) { // two lines often end close to each other by chance, more lines do not
      const even = group.length > 2 && spread(group.slice(0, -1).map(({ right }) => right)) < (group.length > 3 ? slack : 0.3);
      return wraps && even ? "justify" : "left";
    }
    if (spread(group.map(({ right }) => right)) < slack) return "right";
    return spread(group.map(({ center }) => center)) < slack ? "center" : "left";
  }
  const votes: [Align, number][] = [ // a single line is aligned like the other lines that share one of its edges
    ["left", others.filter((other) => Math.abs(other.left - line.left) < 0.5).length],
    ["right", others.filter((other) => Math.abs(other.right - line.right) < 0.5).length],
    ["center", others.filter((other) => Math.abs(other.center - line.center) < 0.5).length + Number(Math.abs(line.center - middle) < 2)],
  ];
  return votes.reduce((best, vote) => (vote[1] > best[1] ? vote : best))[0];
}

/** What separates two lines in the text of their paragraph. */
function ending(line: Line, following: Line, wraps: boolean, hyphenated: boolean): string {
  if (!wraps) return "\n";
  if (!line.text.endsWith("-")) return " ";
  return hyphenated && lowercase(following.text) ? SOFT_HYPHEN : "";
}

function build(group: Line[], wraps: boolean, lines: Line[], width: number, height: number, hyphenated: boolean): Paragraph {
  const first = group[0]!, last = group.at(-1)!, { size, angle } = first;
  for (const [line, following] of pairs(group)) line.ending = ending(line, following, wraps, hyphenated);
  const others = lines.filter((line) => line.angle === angle && !group.includes(line));
  const turn = (-angle * Math.PI) / 180;
  const edges = [0, width].flatMap((x) => [0, height].map((y) => x * Math.cos(turn) - y * Math.sin(turn)));
  const near = Math.min(...edges), far = Math.max(...edges);
  const align = alignment(group, wraps, others, (near + far) / 2);
  const left = start(group), right = Math.max(...group.map((line) => line.right));
  let low: number, high: number;
  if (wraps) { // these line breaks come from any width between the longest line and the first that could hold a word more
    const longest = Math.max(...lengths(group)), slack = align === "justify" ? 0 : (Math.min(...needed(group)) - longest) / 3;
    [low, high] = [right - longest - slack, left + longest + slack];
  } else { // up to the margins, or to the texts beside it
    const margin = Math.min(...[...others, first].map((line) => line.left)) - near;
    const beside = others.filter(({ baseline }) => first.baseline - 0.7 * size < baseline && baseline < last.baseline + 0.7 * size);
    low = Math.max(near + margin, ...beside.filter(({ center }) => center < first.center).map((line) => line.right + size / 2));
    high = Math.min(Math.max(far - margin, right), ...beside.filter(({ center }) => center > first.center).map((line) => line.left - size / 2));
    [low, high] = [Math.min(low, left - size / 2), Math.max(high, right + size / 2)];
  }
  const half = Math.min(first.center - low, high - first.center);
  const [from, to] = align === "right" ? [low, right] : align === "center" ? [first.center - half, first.center + half] : [left, high];
  return {
    lines: group,
    block: {
      kind: "text", left: from, right: to, baseline: first.baseline, leading: group.length > 1 ? (last.baseline - first.baseline) / (group.length - 1) : 1.2 * size,
      indent: align === "left" || align === "justify" ? first.left - left : 0, angle, align, wraps,
      fragments: group.flatMap((line, number) => line.spans.map((span) => ({ ...span, line: number }))),
      endings: group.map((line) => line.ending), spans: null, background: "", locked: group.some((line) => line.locked),
    },
  };
}

export function readParagraphs(page: mupdf.PDFPage, content: Content, fonts: FontNames, links: PageLink[]): Paragraph[] {
  const [x0, y0, x1, y1] = page.getBounds();
  const lines = readLines(page, content, fonts, links);
  const groups = gather(lines).flatMap(split);
  const wrapped = groups.flatMap(([group, wraps]) => (wraps ? pairs(group) : []));
  const hyphenated = wrapped.filter(([line, following]) => line.text.endsWith("-") && lowercase(following.text)).length > 2;
  return groups.map(([group, wraps]) => build(group, wraps, lines, x1 - x0, y1 - y0, hyphenated));
}
