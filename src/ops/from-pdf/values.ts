/** A cell that a spreadsheet can count with. */
export interface Value {
  number: number;
  kind: "number" | "percent" | "currency";
  decimals: number;
  grouped: boolean;
  before: string; // the sign of the money, before or after the number
  after: string;
}

export interface Conventions {
  decimal: "." | ",";
  dayFirst: boolean | undefined; // undefined when nothing in the document tells
}

const MONEY = "€|\\$|£|¥|₹|CHF|EUR|USD|GBP|CAD|kr|zł|R\\$|US\\$";
const NUMBER = new RegExp(`^(\\()?([-+\u2212])?\\s*(${MONEY})?\\s*([-+\u2212])?(\\d[\\d.,'\u2019\\s]*)\\s*(%|${MONEY})?\\)?$`);
const DATE = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})$/;

/** How a document writes its numbers and dates, from the ones that can only be read in one way. */
export function conventionsOf(texts: string[], language: string): Conventions {
  let comma = 0, point = 0, day = 0, month = 0;
  for (const text of texts) {
    const date = DATE.exec(text.trim());
    if (date && date[1]!.length < 3) {
      if (Number(date[1]) > 12) day++;
      if (Number(date[2]) > 12) month++;
      continue;
    }
    const number = NUMBER.exec(text.trim())?.[5];
    if (!number) continue;
    if (/,\d{1,2}$|,\d{4,}$|\.\d{3},|\s\d{3},/.test(number)) comma++;
    if (/\.\d{1,2}$|\.\d{4,}$|,\d{3}\.|,\d{3},/.test(number)) point++;
  }
  const decimal = comma === point ? (["fr", "es", "de", "it", "pt", "nl"].includes(language) ? "," : ".") : comma > point ? "," : ".";
  return { decimal, dayFirst: day || month ? day >= month : decimal === "," || !["en", ""].includes(language) ? true : undefined };
}

/** A number, or undefined when it could be a code, a phone number or anything else. */
export function readNumber(text: string, { decimal }: Conventions): Value | undefined {
  const match = NUMBER.exec(text.trim());
  if (!match) return undefined;
  const [, bracket, sign, before = "", inner, digits, after = ""] = match;
  const written = digits!.trim();
  const group = decimal === "," ? "[.\\s'\u2019]" : "[,\\s'\u2019]";
  const [whole, fraction = ""] = written.split(decimal) as [string, string?];
  const grouped = new RegExp(`^\\d{1,3}(${group}\\d{3})+$`).test(whole);
  if (written.split(decimal).length > 2 || !/^\d*$/.test(fraction) || !(grouped || /^\d+$/.test(whole))) return undefined;
  const clean = whole.replace(/\D/g, "");
  if (clean.length > 15 || (clean.length > 1 && clean.startsWith("0"))) return undefined;
  if (Boolean(bracket) !== text.trim().endsWith(")")) return undefined;
  const negative = Boolean(bracket) || [sign, inner].some((one) => one === "-" || one === "\u2212");
  const number = Number(`${clean}.${fraction || 0}`) * (negative ? -1 : 1);
  return after === "%"
    ? { number: Number((number / 100).toPrecision(15)), kind: "percent", decimals: fraction.length, grouped, before: "", after: "" }
    : { number, kind: before || after ? "currency" : "number", decimals: fraction.length, grouped, before, after };
}

export interface DateValue {
  date: Date; // at midnight, universal time
  format: string; // like "dd/mm/yyyy"
}

/** A date, or undefined when the day and the month cannot be told apart. */
export function readDate(text: string, { dayFirst }: Conventions): DateValue | undefined {
  const match = DATE.exec(text.trim());
  if (!match) return undefined;
  const [first, second, third] = [match[1]!, match[2]!, match[3]!];
  const separator = /[/.-]/.exec(text)![0];
  const make = (year: number, month: number, day: number, format: string): DateValue | undefined => {
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? { date, format: format.replaceAll("/", separator) } : undefined;
  };
  if (first.length === 4) return third.length <= 2 ? make(Number(first), Number(second), Number(third), "yyyy/mm/dd") : undefined;
  if (third.length !== 4 && third.length !== 2) return undefined;
  const year = third.length === 4 ? Number(third) : 2000 + Number(third), years = "y".repeat(third.length);
  const isDayFirst = dayFirst ?? (Number(first) > 12 ? true : Number(second) > 12 ? false : undefined);
  if (isDayFirst === undefined) return undefined;
  return isDayFirst ? make(year, Number(second), Number(first), `dd/mm/${years}`) : make(year, Number(first), Number(second), `mm/dd/${years}`);
}

/** The format of a number for Excel. */
export function numberFormat({ kind, decimals, grouped, before, after }: Value): string {
  const digits = (grouped || kind === "currency" ? "#,##0" : "0") + (decimals ? `.${"0".repeat(decimals)}` : "");
  if (kind === "percent") return `${digits}%`;
  return (before ? `"${before}"` : "") + digits + (after ? ` "${after}"` : "");
}
