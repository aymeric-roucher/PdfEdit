import { DetailedCellError, HyperFormula, type RawCellContent } from "hyperformula";
import { SSF, utils, type CellObject, type WorkBook } from "xlsx";
import { isWaiting } from "./sheets";

const SUBTOTAL = /\bSUBTOTAL\s*\(/i;
const DATES = /^\s*(TODAY|NOW|DATE|EDATE|EOMONTH)\s*\(/i;

const cellsOf = (book: WorkBook): [sheet: string, key: string, cell: CellObject][] => Object.entries(book.Sheets).flatMap(([name, sheet]) => Object.entries(sheet).filter(([key]) => !key.startsWith("!")).map(([key, cell]): [string, string, CellObject] => [name, key, cell as CellObject]));

/** Compute the formulas that wait for their result, and give the places of those that could not be. */
export function compute(book: WorkBook): string[] {
  const known = new Set(HyperFormula.getRegisteredFunctionNames("enGB"));
  const sheets: Record<string, RawCellContent[][]> = Object.fromEntries(book.SheetNames.map((name) => [name, []]));
  const asked: [string, string, CellObject][] = [];
  const left: string[] = [];
  const subtotals = cellsOf(book).filter(([, , { f }]) => SUBTOTAL.test(f ?? ""));
  /** A subtotal does not count the ones inside its range, nor sometimes the hidden rows: the engine does not know it. */
  const isPlain = (sheet: string, formula: string): boolean => !SUBTOTAL.test(formula) || (!book.Sheets[sheet]!["!rows"]?.some((row) => row?.hidden) && [...formula.matchAll(/\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+/g)].every(([area]) => {
    const { s, e } = utils.decode_range(area.replaceAll("$", ""));
    return !subtotals.some(([name, key]) => { const { r, c } = utils.decode_cell(key); return name === sheet && r >= s.r && r <= e.r && c >= s.c && c <= e.c; });
  }));
  /** The engine wants TRUE() for TRUE, and refuses names that look like cells: they give way to what they stand for. */
  const written = (formula: string, sheet: string): string => formula.replace(/_xl(fn|ws)\./g, "").split(/("[^"]*"|'[^']*'!)/).map((part, index) => (index % 2 ? part : part.replace(/(?<![\w.$!\p{L}])[\p{L}_][\p{L}\p{N}_.]*(?![\w.(!\p{L}])/gu, (word) => {
    if (/^(true|false)$/i.test(word)) return `${word}()`;
    const named = (book.Workbook?.Names ?? []).filter(({ Name, Sheet }) => Name.toLowerCase() === word.toLowerCase() && (Sheet === undefined || book.SheetNames[Sheet] === sheet));
    return (named.find(({ Sheet }) => Sheet !== undefined) ?? named[0])?.Ref ?? word;
  }))).join("");
  for (const [name, key, cell] of cellsOf(book)) {
    const { r, c } = utils.decode_cell(key);
    const row = (sheets[name]![r] ??= []);
    if (!isWaiting(cell)) { row[c] = cell.t === "e" ? cell.w : typeof cell.v === "string" ? `'${cell.v}` : (cell.v as number | boolean | undefined); continue; }
    const formula = written(cell.f!, name);
    const isKnown = [...formula.replace(/"[^"]*"|'[^']*'/g, "").matchAll(/([A-Z][\w.]*)\s*\(/gi)].every(([, called]) => known.has(called!.toUpperCase())) && isPlain(name, formula);
    if (!isKnown) left.push(`${name}!${key}`); else asked.push([name, key, cell]);
    row[c] = !isKnown ? "=UNKNOWN()" : cell.F ? `=ARRAYFORMULA(${formula})` : `=${formula}`;
  }
  for (const rows of Object.values(sheets)) for (let row = 0; row < rows.length; row++) rows[row] = Array.from(rows[row] ?? [], (value) => value ?? null);
  const engine = HyperFormula.buildFromSheets(sheets, { licenseKey: "gpl-v3", evaluateNullToZero: true, maxRows: 1048576, maxColumns: 16384, stringifyCurrency: (value, format) => SSF.format(format, value) });
  for (const [name, key, cell] of asked) {
    const { r, c } = utils.decode_cell(key);
    const value = engine.getCellValue({ sheet: engine.getSheetId(name)!, row: r, col: c });
    if (value instanceof DetailedCellError) {
      // Dividing by zero fails everywhere. The other errors can come from what the engine does otherwise than Excel, so they are not shown as results.
      if (value.value === "#DIV/0!") Object.assign(cell, { t: "e", v: 7, w: value.value }); else left.push(`${name}!${key}`);
      continue;
    }
    if (DATES.test(cell.f!) && (!cell.z || cell.z === "General")) cell.z = "m/d/yy";
    Object.assign(cell, { t: typeof value === "string" ? "s" : typeof value === "boolean" ? "b" : "n", v: value ?? 0, w: undefined });
    cell.w = utils.format_cell(cell);
  }
  engine.destroy();
  return left;
}
