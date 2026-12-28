import { CellError, EmptyValue, ErrorType, FunctionArgumentType, FunctionPlugin, HyperFormula, type SimpleRangeValue } from "hyperformula";

/** What the engine does otherwise than Excel, from the list in its documentation and from trials: these formulas are left empty. */
export const OTHER = /^(HF\..*|SPLIT|INTERVAL|TBILLEQ|(CEILING|FLOOR)\.(MATH|PRECISE)|ISO\.CEILING|BINOM\.INV|CRITBINOM|WEIBULL.*|NEGBINOM.*|BETA\.?INV|DB|DATEVALUE|TIMEVALUE|DAYS360|UNIQUE|SORT|FILTER|SEQUENCE|RAND|RANDBETWEEN)$/;

/** Results of other functions that Excel gives otherwise. */
export function isOdd(name: string, value: unknown, args: () => unknown[]): boolean {
  switch (name) {
    case "RATE": return numberOf(value) <= -0.99;
    case "CODE": return numberOf(value) > 127;
    case "CHAR": return String(value).charCodeAt(0) > 127;
    case "POWER": case "POWER_OP": return args().every((one) => numberOf(one) === 0);
    case "MATCH": return /[*?~]/.test(String(args()[0]));
    // The letters of dates in other languages, such as jj/mm/aaaa.
    case "TEXT": return /[^dmyhse]/i.test(String(args()[1]).replace(/"[^"]*"|\\.|\[[^\]]*\]|general|am\/pm|a\/p|\P{L}/giu, ""));
    default: return typeof value === "string" && (value.match(/\d+\.\d+/g) ?? []).some((number) => number.replace(".", "").replace(/^0+/, "").length > 15);
  }
}

/** Excel counts with 15 digits: 1.005 is a whole number of cents and a half there, and not a little less. */
export const clean = (value: number): number => Number(value.toPrecision(15));
const shift = (value: number, by: number): number => { const [digits, power = "0"] = String(value).split("e"); return Number(`${digits}e${Number(power) + by}`); };
const round = (way: (value: number) => number, value: number, places: number): number => Math.sign(value) * shift(way(clean(shift(clean(Math.abs(value)), Math.trunc(places)))), -Math.trunc(places));
/** The multiple of `step` near a value: 0.3 is three times 0.1. */
const multiple = (way: (value: number) => number, value: number, step: number): number | CellError =>
  value === 0 ? 0 : step === 0 ? new CellError(ErrorType.DIV_BY_ZERO) : value > 0 && step < 0 ? new CellError(ErrorType.NUM) : way(clean(value / step)) * step;

/** The functions that are written anew. */
const NUMBERS: Record<string, { count: number; work: (...values: number[]) => number | boolean | CellError }> = {
  INT: { count: 1, work: Math.floor },
  ROUND: { count: 2, work: (value, places = 0) => round(Math.round, value, places) },
  ROUNDUP: { count: 2, work: (value, places = 0) => round(Math.ceil, value, places) },
  ROUNDDOWN: { count: 2, work: (value, places = 0) => round(Math.floor, value, places) },
  TRUNC: { count: 2, work: (value, places = 0) => round(Math.floor, value, places) },
  CEILING: { count: 2, work: (value, step = 1) => multiple(Math.ceil, value, step) },
  FLOOR: { count: 2, work: (value, step = 1) => multiple(Math.floor, value, step) },
  ISEVEN: { count: 1, work: (value) => Math.trunc(value) % 2 === 0 },
  ISODD: { count: 1, work: (value) => Math.trunc(value) % 2 !== 0 },
  // Excel takes one side or the other for the half of a decimal step, without a rule.
  MROUND: { count: 2, work: (value, step = 1) => (step === 0 ? 0 : value * step < 0 ? new CellError(ErrorType.NUM) : Math.abs(clean(value / step) % 1) === 0.5 && !Number.isInteger(step) ? new CellError(ErrorType.VALUE) : Math.round(clean(value / step)) * step) },
};

type Evaluator = HyperFormula["evaluator"]["interpreter"];
export type Formula = Parameters<Evaluator["evaluateAst"]>[0];
type State = Parameters<Evaluator["evaluateAst"]>[1];

/** A number of the engine can carry its kind, such as a date. */
export const numberOf = (value: unknown): number => (typeof value === "object" && value !== null && "val" in value ? Number(value.val) : Number(value));

export class AsExcel extends FunctionPlugin {
  static override implementedFunctions = {
    ...Object.fromEntries(Object.entries(NUMBERS).map(([name, { count }]) => [name, { method: "number", parameters: Array.from({ length: count }, (_, at) => ({ argumentType: FunctionArgumentType.NUMBER, ...(at > 0 && !/CEIL|FLOOR$|MROUND/.test(name) && { defaultValue: 0 }) })) }])),
    COUNTBLANK: { method: "blanks", parameters: [{ argumentType: FunctionArgumentType.RANGE }] },
    SUMPRODUCT: { method: "sumOfProducts", enableArrayArithmeticForArguments: true, parameters: [{ argumentType: FunctionArgumentType.RANGE }], repeatLastArgs: 1 },
  };
  number(call: Extract<Formula, { procedureName: string }>, state: State) {
    return this.runFunction(call.args, state, this.metadata(call.procedureName), NUMBERS[call.procedureName]!.work);
  }
  /** Cells with an empty text are blank too. */
  blanks(call: Extract<Formula, { procedureName: string }>, state: State) {
    return this.runFunction(call.args, state, this.metadata("COUNTBLANK"), (area: SimpleRangeValue) => area.valuesFromTopLeftCorner().filter((value) => value === "" || value === EmptyValue).length);
  }
  /** What is not a number counts as zero, even a number written as text. */
  sumOfProducts(call: Extract<Formula, { procedureName: string }>, state: State) {
    return this.runFunction(call.args, state, this.metadata("SUMPRODUCT"), (...areas: SimpleRangeValue[]) => {
      if (areas.some((area) => area.width() !== areas[0]!.width() || area.height() !== areas[0]!.height())) return new CellError(ErrorType.VALUE);
      const values = areas.map((area) => area.valuesFromTopLeftCorner());
      const failed = values.flat().find((value) => value instanceof CellError);
      if (failed) return failed;
      const numbers = values.map((area) => area.map((value) => (typeof value === "string" || typeof value === "boolean" ? 0 : numberOf(this.coerceScalarToNumberOrError(value)))));
      return numbers[0]!.reduce((sum, _, at) => sum + numbers.reduce((product, area) => product * area[at]!, 1), 0);
    });
  }
}
