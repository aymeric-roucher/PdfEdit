import type { Op } from "../types";
import { rename } from "../engine/pdf";

/** Old Excel files in the new format, with their values, formulas, number formats, widths and merged cells. */
export const xlsToXlsx: Op = async (files, _options, { progress }) => {
  const { read, set_cptable, write } = await import("xlsx");
  set_cptable(await import("xlsx/dist/cpexcel.full.mjs")); // the letters of old files
  const made = files.map((file, index) => {
    const book = read(file.bytes, { cellFormula: true, cellNF: true, cellStyles: true });
    progress((index + 1) / files.length);
    return { name: rename(file.name, "", "xlsx"), bytes: new Uint8Array(write(book, { type: "array", bookType: "xlsx", compression: true }) as ArrayBuffer), type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
  });
  return { files: made, notes: ["The values, formulas, number formats, widths and merged cells are kept. Fonts, borders, pictures, charts and macros are not."] };
};
