import { paragraphsOf, tablesOf, type Align, type Block, type Cell, type DocumentLayout, type PageLayout, type Table } from "../../engine/layout";
import type { InputFile, Options } from "../../types";
import { cellText, flowOf, fromRight, isRtl, linesIn, readable, sameTable, withoutLines } from "./shared";
import { conventionsOf, readDate, readNumber, type DateValue, type Value } from "./values";

export interface SheetCell {
  text: string;
  value?: Value;
  date?: DateValue;
  column: number; // from 0
  rowSpan: number;
  columnSpan: number;
  bold: boolean;
  italic: boolean;
  size: number;
  color: string;
  state?: string; // the color of the dot that it starts with
  font: string;
  align: Align;
  angle: number; // of its writing direction, 0 for usual text
  fill?: string;
  borders: Cell["borders"];
}

export interface Sheet {
  name: string;
  widths: number[]; // in points
  rows: { height: number; cells: SheetCell[] }[];
  rtl: boolean; // whether its first column is on the right
}

/** Whether a text may take several lines in its cell. */
export const isLong = ({ text, value, date }: SheetCell): boolean => text.includes("\n") || (!value && !date && text.length > 30);

/** The pages, together when the last table of one has the same columns as the first table of the next, as in a bank statement. */
function goingOn(pages: PageLayout[]): PageLayout[][] {
  const groups: PageLayout[][] = [];
  for (const page of pages) {
    const before = groups.at(-1);
    if (before && sameTable(tablesOf(before.at(-1)!.blocks).at(-1), tablesOf(page.blocks)[0])) before.push(page);
    else groups.push([page]);
  }
  return groups;
}

/** What a spreadsheet shows of a PDF: its tables, and each other text on a row of its own. */
export function sheetsOf(layout: DocumentLayout, options: Options, file: InputFile, notes: string[]): Sheet[] {
  if (!layout.pages.some((page) => tablesOf(page.blocks).length)) notes.push("No table was found, so each text is on a row of its own.");
  const every = layout.pages.flatMap((page) => tablesOf(page.blocks).flatMap((table) => table.cells.map(cellText)));
  const conventions = conventionsOf(every, layout.language);

  const sheet = (name: string, pages: PageLayout[]): Sheet => {
    const blocks = flowOf(pages, file, notes), tables = tablesOf(blocks);
    const rtl = tables.length ? tables.filter((table) => table.rtl).length > tables.length / 2 : isRtl(blocks);
    const widths: number[] = [];
    const rows: Sheet["rows"] = [];
    const text = (block: Block, more: Partial<SheetCell>, content: string): SheetCell => {
      const paragraph = paragraphsOf([block])[0];
      const hasState = content.startsWith("● ") && paragraph!.runs.length > 1;
      const style = paragraph?.runs[hasState ? 1 : 0]!.style;
      return { state: hasState ? paragraph!.runs[0]!.style.color : undefined, text: content, column: 0, rowSpan: 1, columnSpan: 1, bold: paragraph?.runs.every((run) => run.style.bold || !run.text.trim()) ?? false, italic: style?.italic ?? false, size: style?.size ?? layout.bodySize, color: style?.color ?? "#000000", font: style?.font ?? layout.bodyFont, align: "left", angle: 0, borders: {}, ...more };
    };
    let last: Table | undefined;
    const add = (all: Block[], fill?: string): void => {
      for (const block of all) {
        if (block.kind === "paragraph") {
          const marker = block.list ? `${block.list.marker} ` : "";
          for (const line of (marker + withoutLines(block)).split("\n")) rows.push({ height: block.lines[0]!.size * 1.35, cells: line.split("\t").map((part, column) => ({ ...text(block, { column, fill }, part.trim()), value: column ? readNumber(part.trim(), conventions) : undefined })) });
        } else if (block.kind === "columns") {
          for (const column of block.columns) add(column.blocks, fill);
        } else if (block.kind === "table" && block.frame) {
          add(block.cells[0]!.blocks, block.cells[0]!.fill);
        } else if (block.kind === "table") {
          // All the columns of a sheet go in one direction: a table in the other one stands as on its page.
          const table = block.rtl === rtl ? block : fromRight(block);
          // The totals right under a table are in its last columns.
          const isTotal = last && table.box[1] - last.box[3] < 20 && Math.abs(table.box[2] - last.box[2]) < 8 && table.columns.length < last.columns.length && table.box[0] > last.columns[1]!;
          const shift = isTotal ? last!.columns.length - table.columns.length : 0;
          if (isTotal) rows.pop();
          else last = table;
          if (rows.length && !isTotal) rows.push({ height: 12, cells: [] });
          for (const [index, edge] of table.columns.slice(1).entries()) widths[index + shift] = Math.max(widths[index + shift] ?? 0, edge - table.columns[index]!);
          for (const [row, bottom] of table.rows.slice(1).entries()) {
            rows.push({
              height: bottom - table.rows[row]!,
              cells: table.cells.filter((cell) => cell.row === row).map((cell) => {
                const content = cellText(cell);
                const [first] = paragraphsOf(cell.blocks);
                const shape = { column: cell.column + shift, rowSpan: cell.rowSpan, columnSpan: cell.columnSpan, fill: cell.fill, borders: cell.borders };
                return first ? { ...text(first, shape, content), align: first.align, angle: first.angle, value: readNumber(content, conventions), date: readDate(content, conventions) } : text(table.cells[0]!.blocks[0] ?? table, { ...shape, bold: false }, "");
              }),
            });
          }
          rows.push({ height: 12, cells: [] });
        }
      }
    };
    add(blocks);
    // A spreadsheet has no colors behind its cells but their own.
    for (const cell of rows.flatMap((row) => row.cells)) cell.color = readable(cell.color, cell.fill ?? "#ffffff");
    // Long texts take the width of the tables, and as many lines as they need.
    if (!widths.length) widths.push(480);
    for (const cell of rows.flatMap((row) => row.cells)) if (widths[cell.column] === undefined) widths[cell.column] = Math.min(240, 0.6 * cell.size * cell.text.length);
    for (const row of rows) {
      const [first] = row.cells;
      const isAlone = row.cells.length === 1 && first!.columnSpan === 1 && first!.text.length * first!.size * 0.5 >= widths[0]!;
      if (isAlone) [first!.columnSpan, row.height] = [widths.length, 1.3 * first!.size];
      for (const cell of row.cells) {
        if (!isLong(cell) || cell.rowSpan > 1 || cell.angle) continue;
        const room = widths.slice(cell.column, cell.column + cell.columnSpan).reduce((sum, width) => sum + width, 0), lines = linesIn([cell], 0.94 * room);
        // The rows of the PDF hold their texts, as long as these are not cut in more lines.
        if (isAlone || lines > cell.text.split("\n").length) row.height = Math.max(row.height, lines * 1.3 * cell.size);
      }
    }
    while (rows.length && !rows.at(-1)!.cells.length) rows.pop();
    return { name, widths, rows, rtl };
  };

  if (options.sheets === "one") return [sheet("PDF", layout.pages)];
  if (options.sheets === "page") return layout.pages.map((page) => sheet(`Page ${page.number}`, [page]));
  return goingOn(layout.pages).map((pages) => sheet(pages.length > 1 ? `Pages ${pages[0]!.number} to ${pages.at(-1)!.number}` : `Page ${pages[0]!.number}`, pages));
}
