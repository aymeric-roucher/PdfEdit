import { height, inOrderOf, paragraphsOf, union, width, type Block, type Border, type Box, type DocumentLayout, type PageLayout, type Paragraph, type Picture, type Table } from "../../engine/layout";
import { isRoman, isUsual, linesIn, picturesOf, romanValue } from "./shared";

/** Something at its place on a slide, in points, from back to front. */
export type Item =
  | { kind: "text"; box: Box; paragraphs: Paragraph[]; angle: number; order?: undefined }
  | { kind: "shape"; box: Box; fill?: string; border?: Border; radius: number; order?: number }
  | { kind: "picture"; box: Box; picture: Picture; order?: number }
  | { kind: "table"; box: Box; table: Table; order?: undefined };

export interface Slide {
  page: PageLayout;
  scale: number; // from the page to the slide, when the pages do not all have the size of the first one
  left: number;
  top: number;
  items: Item[];
}

export function slidesOf(layout: DocumentLayout): { width: number; height: number; slides: Slide[] } {
  const [{ width: wide, height: tall }] = layout.pages as [PageLayout];
  return {
    width: wide, height: tall,
    slides: layout.pages.map((page) => {
      /** The watermarks are behind the other texts. */
      const turned = (behind: boolean): Item[] => page.turned.filter(({ paragraph }) => (paragraph.angle === 0) === behind).map(({ paragraph }) => ({ kind: "text", box: paragraph.box, paragraphs: [behind ? asWide(paragraph) : paragraph], angle: paragraph.angle }));
      const scale = Math.min(wide / page.width, tall / page.height);
      return {
        page, scale, left: (wide - page.width * scale) / 2, top: (tall - page.height * scale) / 2,
        items: inOrderOf(fitted([
          ...page.backdrop.flatMap(drawingOf),
          ...turned(true),
          ...itemsOf([...page.header, ...page.blocks, ...page.footer]),
          ...turned(false),
        ], page.width, page.height)),
      };
    }),
  };
}

/** A large word goes from side to side of its box: letters of another font may be wider. */
function asWide(paragraph: Paragraph): Paragraph {
  const { box, runs } = paragraph, sized = (scale: number): Paragraph["runs"] => runs.map((run) => ({ ...run, style: { ...run.style, size: Math.round(scale * run.style.size) } }));
  let scale = 1;
  while (scale > 0.5 && linesIn(sized(scale).map(({ text, style }) => ({ text, size: style.size, bold: style.bold })), 1.02 * width(box)) > 1) scale -= 0.02;
  return { ...paragraph, runs: sized(scale) };
}

/** How much smaller the letters of a text must be when its font can be replaced by a wider one: it would take more lines than on the page, and go over the next text. `spare` is the number of lines that have room under it. */
function scaleOf(paragraph: Paragraph, room: number, spare: number): number {
  if (isUsual(paragraph) || paragraph.angle || paragraph.tabs.length) return 1;
  const wider = 1.16; // than the usual font that is measured
  const takes = (scale: number): number => linesIn(paragraph.runs.map(({ text, style }) => ({ text, size: wider * scale * style.size, bold: style.bold })), room);
  let scale = 1;
  while (scale > 0.86 && takes(scale) > paragraph.lines.length + spare) scale -= 0.02; // smaller ones are hard to read
  return scale;
}

/** The items of a slide, with letters that fit. The texts of one size and one font keep one size, apart from those of its tables. */
function fitted(items: Item[], right: number, tall: number): Item[] {
  const placed = items.map((item) => (item.kind === "text" && !item.angle ? widened(item, right) : item));
  const rooms = new Map<Paragraph, { kind: string; scale: number }>();
  const add = (paragraph: Paragraph, room: number, kind: string, spare: number): void => { rooms.set(paragraph, { kind: `${kind} ${paragraph.runs[0]!.style.font} ${Math.round(paragraph.lines[0]!.size)}`, scale: scaleOf(paragraph, room, spare) }); };
  for (const item of placed) {
    if (item.kind === "text") {
      const { box, wraps } = textBox(item);
      const { leading } = item.paragraphs[0]!, bottom = item.box[3];
      const next = Math.min(tall, ...placed.filter((other) => other !== item && other.box[1] > bottom - 2 && other.box[0] < box[2] && other.box[2] > box[0]).map((other) => other.box[1]));
      const spare = Math.floor((next - bottom) / leading / item.paragraphs.filter((paragraph) => paragraph.wraps).length || 0);
      for (const paragraph of item.paragraphs) add(paragraph, wraps ? box[2] - paragraph.box[0] + Math.min(0, paragraph.indent) : 1.06 * width(paragraph.box) + 4, "text", wraps ? Math.max(0, spare) : 0);
    } else if (item.kind === "table") for (const cell of item.table.cells) for (const paragraph of paragraphsOf(cell.blocks)) add(paragraph, width(cell.box) - 4, "table", 0);
  }
  const least = new Map([...Map.groupBy(rooms.values(), ({ kind }) => kind)].map(([kind, own]) => [kind, Math.min(...own.map(({ scale }) => scale))]));
  const fit = (paragraph: Paragraph): Paragraph => {
    const scale = least.get(rooms.get(paragraph)!.kind)!;
    return scale === 1 ? paragraph : { ...paragraph, runs: paragraph.runs.map((run) => ({ ...run, style: { ...run.style, size: Math.round(10 * scale * run.style.size) / 10 } })) };
  };
  return placed.map((item): Item => {
    if (item.kind === "text") return { ...item, paragraphs: item.paragraphs.map(fit) };
    return item.kind === "table" ? { ...item, table: { ...item.table, cells: item.table.cells.map((cell) => ({ ...cell, blocks: paragraphsOf(cell.blocks).map(fit) })) } } : item;
  });
}

/** The items of a list that take one line each have the room after them, on their left when they are read from the right: their signs stay at the side of the box. */
function widened(drawn: Item & { kind: "text" }, right: number): Item {
  const more = drawn.paragraphs.every((paragraph) => paragraph.list && !paragraph.wraps) ? 0.15 * width(drawn.box) + 20 : 0;
  if (more && drawn.paragraphs[0]!.rtl) return { ...drawn, box: [Math.min(drawn.box[0], Math.max(4, drawn.box[0] - more)), drawn.box[1], Math.max(...drawn.paragraphs.map((paragraph) => paragraph.box[2])), drawn.box[3]] };
  return { ...drawn, box: [drawn.box[0], drawn.box[1], Math.max(...drawn.paragraphs.map((paragraph) => paragraph.box[2]), Math.min(drawn.box[2] + more, right - 4)), drawn.box[3]] };
}

/** A drawing made of rectangles is as many shapes. */
function drawingOf(picture: Picture): Item[] {
  const { box, order, shape, parts = shape && [{ box, ...shape }] } = picture;
  return parts ? parts.map((part) => ({ kind: "shape", order, ...part })) : [{ kind: "picture", box, order, picture }];
}

function itemsOf(blocks: Block[]): Item[] {
  const items: Item[] = [];
  let open: Paragraph[] = [];
  const close = () => {
    if (open.length) items.push({ kind: "text", box: union(open.map((paragraph): Box => [paragraph.box[0], paragraph.box[1], paragraph.right, paragraph.box[3]])), paragraphs: open, angle: 0 });
    open = [];
  };
  for (const block of blocks) {
    if (block.kind === "paragraph") {
      const parts = formOf(block);
      if (parts.length || (open.length && !together(open.at(-1)!, block))) close();
      if (parts.length) items.push(...parts);
      else open.push(block);
      continue;
    }
    close();
    if (block.kind === "picture") items.push(...drawingOf(block));
    else if (block.kind === "separator") items.push(lineOf(block.box, block.border));
    else if (block.kind === "columns") items.push(...block.lines.map(({ box, border }) => lineOf(box, border)), ...block.columns.flatMap((column) => itemsOf(column.blocks)));
    else if (block.frame) {
      const [cell] = block.cells as [Table["cells"][number]];
      items.push({ kind: "shape", box: block.box, fill: cell.fill, border: cell.borders.top, radius: block.radius, order: block.order });
      const { top, left } = cell.borders;
      if (left && !top) items.push({ kind: "shape", box: [block.box[0], block.box[1], block.box[0] + left.width, block.box[3]], fill: left.color, radius: 0, order: block.order });
      items.push(...itemsOf(cell.blocks));
    } else {
      // Boxes in its cells are drawn under the table, so the cells around them have no color of their own.
      const drawn = block.cells.filter((cell) => cell.blocks.some((own) => own.kind === "table" && own.frame));
      for (const cell of drawn) {
        if (cell.fill) items.push({ kind: "shape", box: cell.box, fill: cell.fill, radius: 0 });
        items.push(...itemsOf(cell.blocks).filter((item) => item.kind === "shape").map((item) => ({ ...item, order: undefined })));
      }
      const table = { ...block, columns: withRoom(block), cells: block.cells.map((cell) => ({ ...cell, fill: drawn.includes(cell) ? undefined : cell.fill, blocks: cell.blocks.map((own) => (own.kind === "paragraph" ? withoutLines(own) : own)) })) };
      // The pictures of its cells and the lines to write on go over the table: its cells hold only texts.
      items.push({ kind: "table", box: [block.box[0], block.box[1], table.columns.at(-1)!, block.box[3]], table }, ...picturesOf([block]).flatMap(drawingOf).map((item) => ({ ...item, order: undefined })), ...paragraphsOf([block]).flatMap((paragraph) => linesOf(paragraph).flat()));
    }
  }
  close();
  return items;
}

/** The last column of a table without lines ends with its longest text: letters a little wider have room after it. */
function withRoom({ columns, cells }: Table): number[] {
  const last = cells.filter((cell) => cell.column + cell.columnSpan === columns.length - 1), texts = last.flatMap((cell) => paragraphsOf(cell.blocks));
  const isOpen = texts.length > 0 && last.every(({ fill, borders }) => !fill && !borders.top && !borders.right && !borders.bottom) && texts.every((text) => text.align === "left" && !text.rtl);
  return isOpen ? [...columns.slice(0, -1), Math.max(columns.at(-1)!, ...texts.map(({ box }) => box[0] + 1.08 * width(box) + 4))] : columns;
}

const lineOf = (box: Box, border: Border): Item => (border.dotted ? { kind: "shape", box: [box[0], box[1], box[2], box[1]], border, radius: 0 } : { kind: "shape", box, fill: border.color, radius: 0 });

/** The lines to write on of a text, that are tabs with a line under them, after each of its tabs. */
function linesOf({ tabs, lines: [first], runs }: Paragraph): Item[][] {
  const at = first!.baseline + 0.2 * first!.size, signs = runs.flatMap(({ text, style }) => Array.from(text.matchAll(/\t/g), () => style));
  return tabs.map((tab, index) => {
    const { underline, color } = signs[index]!;
    return underline ? [lineOf([Math.min(tab.from, tab.at), at, Math.max(tab.from, tab.at), at + 0.6], { color, width: 0.6, dotted: underline === "dotted" })] : [];
  });
}

const withoutLines = (paragraph: Paragraph): Paragraph => ({ ...paragraph, runs: paragraph.runs.flatMap(({ text, style }) => text.split(/(\t+)/).filter(Boolean).map((part) => ({ text: part, style: part.startsWith("\t") ? { ...style, underline: false } : style }))) });

/** The lines to write on are drawn at their place, and so are the texts between them. */
function formOf(paragraph: Paragraph): Item[] {
  const { tabs, box: [left, top, right, bottom], runs } = paragraph;
  if (!runs.some(({ text, style }) => style.underline && text.includes("\t"))) return [];
  const edges = [left, ...tabs.map((tab) => tab.at), right], lines = linesOf(paragraph);
  const parts = edges.slice(1).map((edge, index) => ({ from: edges[index]!, to: tabs[index]?.from ?? edge, runs: [] as Paragraph["runs"] }));
  let count = 0;
  for (const { text, style } of runs) for (const piece of text.split(/(\t)/).filter(Boolean)) {
    if (piece !== "\t") parts[count]!.runs.push({ text: piece, style: { ...style, underline: false } });
    else count++;
  }
  return parts.flatMap(({ from, to, runs: own }, index): Item[] => [
    ...(lines[index] ?? []),
    ...(own.length ? [{ kind: "text" as const, box: [from, top, to, bottom] as Box, angle: 0, paragraphs: [{ ...paragraph, box: [from, top, to, bottom] as Box, right: to, indent: index ? 0 : paragraph.indent, list: index ? undefined : paragraph.list, tabs: [], runs: own }] }] : []),
  ]);
}

/** Whether two paragraphs belong in one text box: a list, or a text of one kind. */
function together(above: Paragraph, below: Paragraph): boolean {
  const size = below.lines[0]!.size;
  if (below.box[1] - above.box[3] > 2.2 * size || above.level !== below.level || above.angle !== below.angle || above.align !== below.align) return false;
  if (above.list || below.list) return Boolean(above.list && below.list);
  return Math.abs(above.box[0] - below.box[0]) < size && Math.abs(above.lines[0]!.size - size) < 0.6 && !above.tabs.length && !below.tabs.length;
}

/** Room for letters that are a little wider on another computer. The text stays on its side of the box. */
export function textBox({ box, paragraphs }: { box: Box; paragraphs: Paragraph[] }): { box: Box; wraps: boolean } {
  const wraps = paragraphs.some((paragraph) => paragraph.wraps || paragraph.list);
  const { align } = paragraphs[0]!;
  const extra = wraps ? 3 : 0.06 * width(box) + 4;
  const [before, after] = align === "right" ? [extra, 0] : align === "center" ? [extra / 2, extra / 2] : [0, extra];
  // Programs put the first letters lower than the top of the box, by their height or by the space between the lines.
  const { size } = paragraphs[0]!.lines[0]!;
  const up = paragraphs[0]!.lines.length > 1 ? 0.8 * paragraphs[0]!.leading - 0.78 * size : 0.14 * size;
  return { box: [box[0] - before, box[1] - up, box[2] + after, box[1] - up + height(box)], wraps };
}

/** The number of an item that a program can count: its kind, what is around it, and the first number of its list, when the items above in the same text go before it. */
export interface Numbered { kind: "1" | "a" | "A" | "i"; before: string; after: string; value: number; start: number }
export function numbersOf(paragraphs: Paragraph[]): (Numbered | undefined)[] {
  const open = new Map<number, Numbered>();
  return paragraphs.map(({ list }, index) => {
    const [, before, sign, after] = (list?.ordered && /^(\(?)(\d+|[a-zA-Z]|[ivx]+)([.)]*)$/.exec(list.marker)) || [];
    if (!list || !sign) { if (!list) open.clear(); return undefined; }
    const known = open.get(list.level), next = paragraphs[index + 1]?.list;
    const isLetter = next?.level === list.level && next.marker === `${before}${String.fromCharCode(sign.charCodeAt(0) + 1)}${after}`; // i before j
    const kind = /\d/.test(sign) ? "1" : /[A-Z]/.test(sign) ? "A" : isRoman(sign, known?.kind === "a" ? String.fromCharCode(96 + known.value) : undefined) && !isLetter ? "i" : "a";
    const value = kind === "1" ? Number(sign) : kind === "i" ? romanValue(sign) : sign.toLowerCase().charCodeAt(0) - 96;
    const goesOn = known && known.kind === kind && known.after === after && known.value + 1 === value;
    const own: Numbered = { kind, before: before!, after: after!, value, start: goesOn ? known.start : value };
    for (const deeper of open.keys()) if (deeper > list.level) open.delete(deeper);
    open.set(list.level, own);
    return own;
  });
}

/** The space above each paragraph of a text box after the first. */
export const spaceAbove = (above: Paragraph, below: Paragraph): number => {
  const size = below.lines[0]!.size;
  return Math.max(0, below.box[1] - above.box[3] - (below.lines.length > 1 ? below.leading - size : 0.2 * size));
};
