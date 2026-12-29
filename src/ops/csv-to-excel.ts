import type { Op } from "../types";
import { rename } from "../engine/pdf";
import { readText } from "../engine/decode";
import { isNumber, readCsv } from "./csv";

/** One workbook for each CSV, where numbers are numbers. */
export const csvToExcel: Op = async (files, options, { progress }) => {
  const { default: Excel } = await import("exceljs");
  const made = [];
  const notes: string[] = [];
  for (const [index, file] of files.entries()) {
    const book = new Excel.Workbook();
    const sheet = book.addWorksheet(file.name.replace(/\.[^.]+$/, "").replace(/[[\]*?:\\/]/g, " ").slice(0, 31) || "Sheet");
    const { text, notes: own } = readText(file.bytes, options.encoding);
    notes.push(...own.map((note) => (files.length > 1 ? `${file.name}: ${note}` : note)));
    const rows = readCsv(text);
    // In a column with 1.234,56 the comma marks the decimals.
    const comma = rows.flat().some((cell) => isNumber(cell) && /,\d{1,2}\D*$/.test(cell)) && !rows.flat().some((cell) => isNumber(cell) && /\.\d{1,2}\D*$/.test(cell));
    for (const row of rows) sheet.addRow(row.map((cell) => valueOf(cell, comma)));
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.columns.forEach((column, at) => { column.width = Math.min(60, Math.max(8, ...rows.slice(0, 500).map((row) => (row[at] ?? "").length + 2))); });
    made.push({ name: rename(file.name, "", "xlsx"), bytes: new Uint8Array(await book.xlsx.writeBuffer() as ArrayBuffer), type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    progress((index + 1) / files.length);
  }
  return { files: made, notes };
};

/** Phone numbers and codes that start with a zero, or are too long to be exact, stay as text. */
function valueOf(cell: string, comma: boolean): string | number {
  const text = cell.trim();
  if (!/^-?\d[\d., ]*$/.test(text) || /^-?0\d/.test(text)) return cell;
  const [decimal, group] = comma ? [",", "[. ]"] : ["\\.", "[, ]"];
  const plain = new RegExp(`^-?(\\d+|\\d{1,3}(${group}\\d{3})+)(${decimal}\\d+)?$`);
  if (!plain.test(text) || text.replace(/\D/g, "").length > 15) return cell;
  return Number(text.replace(new RegExp(group, "g"), "").replace(",", "."));
}
