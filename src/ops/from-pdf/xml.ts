import type { Block, Box } from "../../engine/layout";
import { documentOp, encode, escapeXml } from "./shared";
import { xml as element } from "./opendocument";

const round = (value: number): number => Math.round(value * 100) / 100;
const place = ([left, top, right, bottom]: Box) => ({ x: round(left), y: round(top), width: round(right - left), height: round(bottom - top) });
const yes = (value: boolean): string | undefined => (value ? "true" : undefined);

function write(block: Block): string {
  if (block.kind === "paragraph") {
    const { level, list, align, angle } = block;
    const lines = block.lines.map((line) => element("line", { ...place(line.box), baseline: round(line.baseline) }, line.runs.map(({ text, style }) => element("text", {
      font: style.font, size: round(style.size), color: style.color, bold: yes(style.bold), italic: yes(style.italic), underline: yes(Boolean(style.underline)), strike: yes(style.strike), position: { "-1": "below", 0: undefined, 1: "above" }[style.rise], link: style.link || undefined,
    }, escapeXml(text))).join("")));
    return element(level ? "heading" : list ? "item" : "paragraph", { level: level || (list ? list.level + 1 : undefined), marker: list?.marker, align, angle: angle ? round(angle) : undefined, ...place(block.box) }, lines.join("\n"));
  }
  if (block.kind === "table") {
    const cells = block.cells.map((cell) => element("cell", { row: cell.row + 1, column: cell.column + 1, rows: cell.rowSpan > 1 ? cell.rowSpan : undefined, columns: cell.columnSpan > 1 ? cell.columnSpan : undefined, fill: cell.fill, ...place(cell.box) }, all(cell.blocks)));
    return element(block.frame ? "box" : "table", place(block.box), cells.join("\n"));
  }
  if (block.kind === "columns") return element("columns", place(block.box), block.columns.map((column) => element("column", place(column.box), all(column.blocks))).join("\n"));
  return element(block.kind === "picture" ? "picture" : "separator", place(block.box));
}
const all = (blocks: Block[]): string => blocks.map(write).join("\n");

/** Places are in points, from the top left of the page. */
export const xml = documentOp({ extension: "xml", type: "application/xml" }, (layout) => {
  const pages = layout.pages.map((page) => {
    const part = (name: string, blocks: Block[]): string => (blocks.length ? element(name, {}, all(blocks)) : "");
    return element("page", { number: page.number, width: round(page.width), height: round(page.height) }, [part("header", page.header), all([...page.backdrop, ...page.blocks, ...page.turned.map(({ paragraph }) => paragraph)]), part("footer", page.footer)].filter(Boolean).join("\n"));
  });
  return encode(`<?xml version="1.0" encoding="UTF-8"?>\n${element("document", { title: layout.title || undefined, author: layout.author || undefined, language: layout.language || undefined, unit: "point" }, pages.join("\n"))}\n`);
});
