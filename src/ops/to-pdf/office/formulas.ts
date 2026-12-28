import { CellError, DetailedCellError, ErrorType, HyperFormula, SimpleRangeValue, type RawCellContent, type SimpleCellAddress, type SimpleCellRange } from "hyperformula";
import { SSF, utils, type CellObject, type WorkBook } from "xlsx";
import { AsExcel, clean, isOdd, numberOf, OTHER, type Formula } from "./as-excel";
import { isWaiting } from "../../xls-to-xlsx";

HyperFormula.registerFunctionPlugin(AsExcel);

const SUBTOTAL = /\bSUBTOTAL\s*\(/i;
/** Whether a formula is one call to a function that gives a date, and no more: between two dates there is a number of days. */
const isDate = (formula: string): boolean => /^\s*(TODAY|NOW|DATE|EDATE|EOMONTH)\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)\s*$/i.test(formula.replace(/"[^"]*"/g, ""));
const AREA = String.raw`(?:\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+|\$?[A-Z]+:\$?[A-Z]+|\$?\d+:\$?\d+)`;
const SIGN = String.raw`[\-+*\/^&=<>%]`;
/** Areas counted one cell at a time: Excel does it only in some formulas, and counts empty cells to the end of the sheet. */
const BY_CELL = new RegExp(`${SIGN}\\s*(?:'[^']*'!|[\\p{L}\\w.]+!)?${AREA}|${AREA}\\s*${SIGN}`, "u");
const WHOLE = /(?<![\w$:])\$?[A-Z]+:\$?[A-Z]+(?![\w:(])|(?<![\w$:.])\$?\d+:\$?\d+(?![\w:])/;

const cellsOf = (book: WorkBook): [sheet: string, key: string, cell: CellObject][] => Object.entries(book.Sheets).flatMap(([name, sheet]) => Object.entries(sheet).filter(([key]) => !key.startsWith("!")).map(([key, cell]): [string, string, CellObject] => [name, key, cell as CellObject]));

const MOST_LETTERS = 32767; // in a cell of Excel, where a longer text is an error
const MOST_CELLS = 2_000_000; // in an area of a formula: the engine makes a list of them all
/** The cells whose formula has a result now, and the places of those that could not be computed. */
export interface Computed { found: [sheet: string, key: string, cell: CellObject][]; left: string[] }

/** Make the engine count as Excel does, and tell the cells whose result may differ from the one of Excel. */
function watch(engine: HyperFormula): Set<SimpleCellAddress> {
  const doubts = new Set<SimpleCellAddress>();
  const { interpreter } = engine.evaluator;
  const compute = interpreter.evaluateAst.bind(interpreter);
  type State = Parameters<typeof compute>[1];
  /** A text that is too long, or that the browser cannot even make, is an error of its own cell instead of the end of all the others. */
  const evaluate: typeof compute = (...asked) => {
    try {
      const value = compute(...asked);
      return typeof value === "string" && value.length > MOST_LETTERS ? new CellError(ErrorType.VALUE) : value;
    } catch (error) {
      if (error instanceof RangeError) return new CellError(ErrorType.VALUE);
      throw error;
    }
  };
  const seen = new WeakSet<CellError>();
  const partsOf = (formula: Formula): Formula[] => ("args" in formula ? formula.args.flat() : "left" in formula ? [formula.left, formula.right] : "value" in formula && typeof formula.value === "object" ? [formula.value] : []);
  /** Whether Excel fails here too: a word that is not found or is no number, and a division by zero. */
  const isSame = (formula: Formula, { type, message }: CellError, state: State): boolean =>
    type === ErrorType.DIV_BY_ZERO || message === "Value not found." || message === "Pattern not found." || ("reference" in formula) || ("procedureName" in formula && formula.procedureName === "NA") ||
    // Text such as 1,5 or 3/4/2026 is a number or not, after the country.
    (message === "Value cannot be coerced to number." && partsOf(formula).every((part) => { const value = evaluate(part, state); return !(value instanceof SimpleRangeValue) && !(typeof value === "string" && /\d/.test(value)); }));
  /** Numbers are written with 15 digits in a text. */
  const written = (formula: Formula, state: State): Formula => {
    const value = interpreter.evaluateAst(formula, state);
    if (typeof value === "string") return { type: "STRING", value } as Formula;
    return typeof value === "number" || (typeof value === "object" && "val" in value) ? ({ type: "NUMBER", value: clean(numberOf(value)) } as Formula) : formula;
  };
  interpreter.evaluateAst = (asked, state) => {
    let formula = asked;
    if (formula.type === "CONCATENATE_OP") formula = { ...formula, left: written(formula.left, state), right: written(formula.right, state) };
    else if ("procedureName" in formula && /^(CONCATENATE|TEXTJOIN|LEN|LEFT|RIGHT|MID|FIND|SEARCH|SUBSTITUTE|REPLACE|EXACT)$/.test(formula.procedureName)) formula = { ...formula, args: formula.args.map((one) => ("start" in one ? one : written(one, state))) };
    else if ("procedureName" in formula && formula.procedureName === "DATEDIF" && formula.args[2]) formula = { ...formula, args: [...formula.args.slice(0, 2), { type: "STRING", value: String(evaluate(formula.args[2], state)).toUpperCase() } as Formula] };
    const value = evaluate(formula, state);
    const name = "procedureName" in formula ? formula.procedureName : formula.type;
    const isNew = value instanceof CellError && !seen.has(value);
    if (isNew) seen.add(value);
    if ((isNew && !isSame(formula, value, state)) || isOdd(name, value, () => partsOf(formula).map((part) => evaluate(part, state)))) doubts.add(state.formulaAddress);
    return value;
  };
  // A condition on empty cells follows rules of its own in Excel.
  const builder = interpreter.criterionBuilder;
  const build = builder.fromCellValue.bind(builder);
  builder.fromCellValue = (value, helper) => (value === "" || value === "=" || value === "<>" ? undefined : build(value, helper));
  return doubts;
}

/** Compute the formulas that wait for their result. */
export function compute(book: WorkBook): Computed {
  const known = new Set(HyperFormula.getRegisteredFunctionNames("enGB"));
  const sheets: Record<string, RawCellContent[][]> = Object.fromEntries(book.SheetNames.map((name) => [name, []]));
  const asked: [string, string, CellObject][] = [];
  const left: string[] = [];
  const found: Computed["found"] = [];
  const unknown: [string, string][] = [];
  const subtotals = cellsOf(book).filter(([, , { f }]) => SUBTOTAL.test(f ?? ""));
  /** A subtotal does not count the ones inside its range, nor sometimes the hidden rows: the engine does not know it. */
  const isPlain = (sheet: string, formula: string): boolean => !SUBTOTAL.test(formula) || (!book.Sheets[sheet]!["!rows"]?.some((row) => row?.hidden) && [...formula.matchAll(/\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+/g)].every(([area]) => {
    const { s, e } = utils.decode_range(area.replaceAll("$", ""));
    return !subtotals.some(([name, key]) => { const { r, c } = utils.decode_cell(key); return name === sheet && r >= s.r && r <= e.r && c >= s.c && c <= e.c; });
  }));
  const isSmall = (formula: string): boolean => [...formula.matchAll(/\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+/g)].every(([area]) => { const { s, e } = utils.decode_range(area.replaceAll("$", "")); return (e.r - s.r + 1) * (e.c - s.c + 1) <= MOST_CELLS; });
  /** The engine takes été for ete when it looks for a word: it is not asked where both are in the workbook. */
  const words = new Set(cellsOf(book).flatMap(([, , { v, f }]) => [...(typeof v === "string" ? [v] : []), ...[...(f ?? "").matchAll(/"([^"]*)"/g)].map(([, word]) => word!)]).map((word) => word.toLowerCase()));
  const isClear = new Set([...words].map((word) => word.normalize("NFD").replace(/[\u0300-\u036f]/g, ""))).size === words.size;
  /** The engine wants TRUE() for TRUE, and refuses names that look like cells: they give way to what they stand for. */
  const written = (formula: string, sheet: string): string => formula.replace(/_xl(fn|ws)\./g, "").split(/("[^"]*"|'[^']*'!)/).map((part, index) => (index % 2 ? part : part.replace(/(?<![\w.$!\p{L}])[\p{L}_][\p{L}\p{N}_.]*(?![\w.(!\p{L}])/gu, (word) => {
    if (/^(true|false)$/i.test(word)) return `${word}()`;
    const named = (book.Workbook?.Names ?? []).filter(({ Name, Sheet }) => Name.toLowerCase() === word.toLowerCase() && (Sheet === undefined || book.SheetNames[Sheet] === sheet));
    const stands = (named.find(({ Sheet }) => Sheet !== undefined) ?? named[0])?.Ref;
    if (stands === undefined) return word;
    const bare = stands.replace(/'[^']*'/g, "").replace(/"[^"]*"/g, '""');
    // A name without $ means another place in each cell.
    return /(?<![\w$!.])[A-Z]{1,3}\$?\d|(?<=[!:])[A-Z]{1,3}\$?\d|\$[A-Z]+\d/.test(bare) ? "UNKNOWN()" : /[-+*/^&=<>%]/.test(bare) ? `(${stands})` : stands;
  }))).join("");
  for (const [name, key, cell] of cellsOf(book)) {
    const { r, c } = utils.decode_cell(key);
    const row = (sheets[name]![r] ??= []);
    if (!isWaiting(cell)) { row[c] = cell.t === "e" ? cell.w : typeof cell.v === "string" ? `'${cell.v}` : (cell.v as number | boolean | undefined); continue; }
    const formula = written(cell.f!, name);
    const bare = formula.replace(/"[^"]*"/g, '""');
    const byCell = BY_CELL.test(bare);
    // An array of results over several cells, and areas counted by cell with a list or to the end of the sheet, are not told well enough.
    const isPlace = !cell.F?.includes(":") && !(byCell && ((!cell.F && !/^[-+\s(]*SUMPRODUCT\(/i.test(bare)) || bare.includes("{") || WHOLE.test(bare))) && !(/\b(COUNTBLANK|ROWS|COLUMNS)\s*\(/i.test(bare) && WHOLE.test(bare));
    const isKnown = isPlace && (isClear || !/\b([VHX]LOOKUP|MATCH)\s*\(/i.test(bare)) && [...formula.replace(/"[^"]*"|'[^']*'/g, "").matchAll(/([A-Z][\w.]*)\s*\(/gi)].every(([, called]) => known.has(called!.toUpperCase()) && !OTHER.test(called!.toUpperCase())) && isSmall(formula) && isPlain(name, formula);
    if (!isKnown) { left.push(`${name}!${key}`); unknown.push([name, key]); } else asked.push([name, key, cell]);
    row[c] = !isKnown ? "=UNKNOWN()" : cell.F || bare.includes("{") ? `=ARRAYFORMULA(${formula})` : `=${formula}`;
  }
  for (const rows of Object.values(sheets)) for (let row = 0; row < rows.length; row++) rows[row] = Array.from(rows[row] ?? [], (value) => value ?? null);
  // Days are counted from 1904 in the workbooks of old Macs. Excel has a 29 February 1900, that never was.
  const calendar = book.Workbook?.WBProps?.date1904 ? { nullDate: { year: 1904, month: 1, day: 1 } } : { nullDate: { year: 1899, month: 12, day: 31 }, leapYear1900: true };
  const engine = HyperFormula.buildEmpty({ licenseKey: "gpl-v3", evaluateNullToZero: true, accentSensitive: true, precisionEpsilon: 1e-15, dateFormats: ["YYYY-MM-DD"], ...calendar, maxRows: 1048576, maxColumns: 16384, stringifyCurrency: (value, format) => SSF.format(format, value) });
  const doubts = watch(engine);
  engine.batch(() => {
    for (const name of book.SheetNames) engine.addSheet(name);
    for (const [name, rows] of Object.entries(sheets)) engine.setSheetContent(engine.getSheetId(name)!, rows);
  });
  // What depends on an uncertain result is uncertain too, even when it catches errors.
  const placeOf = ([name, key]: [string, string, ...unknown[]]): SimpleCellAddress => { const { r, c } = utils.decode_cell(key); return { sheet: engine.getSheetId(name)!, row: r, col: c }; };
  const uncertain = new Set<string>();
  const nameOf = (place: SimpleCellAddress | SimpleCellRange): string => ("start" in place ? `${nameOf(place.start)}:${nameOf(place.end)}` : `${place.sheet} ${place.row} ${place.col}`);
  const next: (SimpleCellAddress | SimpleCellRange)[] = [...doubts, ...unknown.map(placeOf), ...asked.map(placeOf).filter((place) => { const value = engine.getCellValue(place); return value instanceof DetailedCellError && !/^#(DIV\/0!|N\/A|VALUE!)$/.test(value.value); })];
  for (let place = next.pop(); place; place = next.pop()) {
    if (uncertain.has(nameOf(place))) continue;
    uncertain.add(nameOf(place));
    next.push(...engine.getCellDependents(place));
  }
  for (const [name, key, cell] of asked) {
    const value = engine.getCellValue(placeOf([name, key]));
    if (uncertain.has(nameOf(placeOf([name, key])))) { left.push(`${name}!${key}`); continue; }
    if (value instanceof DetailedCellError) {
      if (value.value === "#DIV/0!" || value.value === "#N/A") found.push([name, key, Object.assign(cell, { t: "e" as const, v: value.value === "#N/A" ? 42 : 7, w: value.value })]); else left.push(`${name}!${key}`);
      continue;
    }
    if (isDate(cell.f!) && (!cell.z || cell.z === "General")) cell.z = "m/d/yy";
    Object.assign(cell, { t: typeof value === "string" ? "s" : typeof value === "boolean" ? "b" : "n", v: value ?? 0, w: undefined });
    cell.w = utils.format_cell(cell);
    found.push([name, key, cell]);
  }
  engine.destroy();
  return { found, left };
}
