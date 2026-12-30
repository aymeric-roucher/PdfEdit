import type { Borders } from "exceljs";
import type { Border } from "../../engine/layout";
import { documentOp } from "./shared";
import { isLong, sheetsOf } from "./sheets";
import { dateFormat, numberFormat } from "./values";

const argb = (color: string): { argb: string } => ({ argb: `FF${color.slice(1).toUpperCase()}` });
const line = (border: Border | undefined) => border && { style: border.width > 1.3 ? ("medium" as const) : ("thin" as const), color: argb(border.color) };

export const excel = documentOp({ extension: "xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pictures: false, flowing: true }, async (layout, options, file, notes) => {
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook();
  book.title = layout.title;
  for (const { name, widths, rows, rtl } of sheetsOf(layout, options, file, notes)) {
    const sheet = book.addWorksheet(name);
    if (rtl) sheet.views = [{ rightToLeft: true }];
    sheet.pageSetup = { fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
    for (const [index, width] of widths.entries()) sheet.getColumn(index + 1).width = Math.max(4, width / 5.2);
    for (const [index, { height, cells }] of rows.entries()) {
      if (cells.length) sheet.getRow(index + 1).height = Math.max(12, height);
      for (const cell of cells) {
        const target = sheet.getCell(index + 1, cell.column + 1);
        const { value, date } = cell;
        target.value = value?.number ?? date?.date ?? (cell.text || null);
        if (value) target.numFmt = numberFormat(value);
        if (date) target.numFmt = dateFormat(date);
        target.font = { name: cell.font, size: cell.size, bold: cell.bold, italic: cell.italic, color: argb(cell.color) };
        if (cell.state) target.value = { richText: [{ text: "● ", font: { ...target.font, color: argb(cell.state) } }, { text: cell.text.slice(2), font: target.font }] };
        target.alignment = { textRotation: -cell.angle, vertical: "middle", horizontal: cell.align === "justify" ? "left" : cell.align, wrapText: isLong(cell) };
        if (cell.fill) target.fill = { type: "pattern", pattern: "solid", fgColor: argb(cell.fill) };
        const { top, right, bottom, left } = cell.borders;
        const borders: Partial<Borders> = { top: line(top), right: line(right), bottom: line(bottom), left: line(left) };
        if (cell.rowSpan > 1 || cell.columnSpan > 1) sheet.mergeCells(index + 1, cell.column + 1, index + cell.rowSpan, cell.column + cell.columnSpan);
        for (let row = 0; row < cell.rowSpan; row++) for (let column = 0; column < cell.columnSpan; column++) sheet.getCell(index + 1 + row, cell.column + 1 + column).border = borders;
      }
    }
  }
  return new Uint8Array(await book.xlsx.writeBuffer());
});
