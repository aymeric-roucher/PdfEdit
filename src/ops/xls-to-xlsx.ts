import type { ParsingOptions, WorkBook } from "xlsx";
import { UserError, type InputFile, type Op } from "../types";

/** Read a workbook of any format. */
export async function readBook(file: InputFile, options: ParsingOptions): Promise<WorkBook> {
  const { read, set_cptable } = await import("xlsx");
  set_cptable(await import("xlsx/dist/cpexcel.full.mjs")); // the letters of old files
  try {
    return read(file.bytes, options);
  } catch (error) {
    if (error instanceof Error && /password|encrypt/i.test(error.message)) throw new UserError(`${file.name} is protected with a password. Open it, take the password off, then save it again.`);
    if (error instanceof Error && /Unsupported NUMBERS/.test(error.message)) throw new UserError(`${file.name} comes from a version of Numbers that is too old. Export it as .xlsx first.`);
    // The library takes only the bytes of the file: whatever stops it comes from them.
    throw new UserError(`${file.name} is damaged, or is not a workbook: it could not be read.`, { cause: error });
  }
}

/** Old Excel files in the new format, with their values, formulas, number formats, widths and merged cells. */
export const xlsToXlsx: Op = async (files, _options, { progress }) => {
  const { write } = await import("xlsx");
  const made = [];
  for (const [index, file] of files.entries()) {
    const book = await readBook(file, { cellFormula: true, cellNF: true, cellStyles: true });
    made.push({ name: file.name.replace(/(\.[^.]*)?$/, ".xlsx"), bytes: new Uint8Array(write(book, { type: "array", bookType: "xlsx", compression: true }) as ArrayBuffer), type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    progress((index + 1) / files.length);
  }
  return { files: made, notes: ["The values, formulas, number formats, widths and merged cells are kept. Fonts, borders, pictures, charts and macros are not."] };
};
