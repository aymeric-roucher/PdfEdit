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
  language: string; // like "fr", or ""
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
    const number = NUMBER.exec(text.trim())?.[5]?.trim();
    if (!number) continue;
    if (/,\d{1,2}$|,\d{4,}$|\.\d{3},|\s\d{3},/.test(number)) comma++;
    if (/\.\d{1,2}$|\.\d{4,}$|,\d{3}\.|,\d{3},/.test(number)) point++;
  }
  const decimal = comma === point ? (["fr", "es", "de", "it", "pt", "nl"].includes(language) ? "," : ".") : comma > point ? "," : ".";
  return { decimal, dayFirst: day || month ? day >= month : decimal === "," || !["en", ""].includes(language) ? true : undefined, language };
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
  language?: string; // of the name of its month
}

const LANGUAGES = ["en", "fr", "es", "de", "it", "pt", "nl"];
const bare = (text: string): string => text.normalize("NFD").replace(/[\u0300-\u036f.]/g, "").toLowerCase();
const months = new Map(LANGUAGES.map((language) => [language, Array.from({ length: 12 }, (_, month) => bare(new Intl.DateTimeFormat(language, { month: "long", timeZone: "UTC" }).format(Date.UTC(2026, month, 1))))]));

/** The month that a word names, whole or by its first letters, in the language of the document first. */
function readMonth(word: string, language: string): { month: number; whole: boolean; language: string } | undefined {
  if (bare(word).length < 3) return undefined;
  for (const code of LANGUAGES.toSorted((a, b) => Number(b === language) - Number(a === language))) {
    const found = months.get(code)!.flatMap((name, month) => (name === bare(word) || name.startsWith(bare(word)) || (code === "fr" && bare(word) === "juil" && month === 6) ? [month] : []));
    if (found.length === 1) return { month: found[0]! + 1, whole: months.get(code)![found[0]!] === bare(word), language: code };
  }
  return undefined;
}
const WRITTEN = /^(?<day>\d{1,2})(?:er|st|nd|rd|th|(?<point>\.))?(?<space>[\s-])\s*(?:de\s+)?(?<month>\p{L}+)\.?,?(?:\s+del?)?[\s-]\s*(?<year>\d{4}|\d{2})$/u;
const MONTH_FIRST = /^(?<month>\p{L}+)\.?\s+(?<day>\d{1,2})(?:st|nd|rd|th)?,?\s+(?<year>\d{4})$/u;

/** A date with the name of its month, like "1 mars 2026" or "November 3, 2026". */
function readWritten(text: string, language: string): DateValue | undefined {
  const dayFirst = WRITTEN.exec(text)?.groups, found = dayFirst ?? MONTH_FIRST.exec(text)?.groups;
  const month = found && readMonth(found.month!, language);
  if (!month) return undefined;
  const day = Number(found.day), year = Number(found.year) + (found.year!.length === 2 ? 2000 : 0);
  const date = new Date(Date.UTC(year, month.month - 1, day));
  if (date.getUTCMonth() !== month.month - 1 || !day) return undefined;
  const [days, name, years] = ["d".repeat(found.day!.length), month.whole ? "mmmm" : "mmm", "y".repeat(found.year!.length)];
  const space = found.space === "-" ? "-" : " ";
  return { date, language: month.language, format: dayFirst ? `${days}${found.point ?? ""}${space}${name}${space}${years}` : `${name} ${days}, ${years}` };
}

/** A date, or undefined when the day and the month cannot be told apart. */
export function readDate(text: string, { dayFirst, language }: Conventions): DateValue | undefined {
  const match = DATE.exec(text.trim());
  if (!match) return readWritten(text.trim(), language);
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

const CODES: Record<string, string> = { en: "409", fr: "40C", es: "C0A", de: "407", it: "410", pt: "816", nl: "413" };
/** The format of a date for Excel, with the language of its month. */
export const dateFormat = ({ format, language }: DateValue): string => (language ? `[$-${CODES[language]}]` : "") + format;

/** The format of a number for Excel. */
export function numberFormat({ kind, decimals, grouped, before, after }: Value): string {
  const digits = (grouped ? "#,##0" : "0") + (decimals ? `.${"0".repeat(decimals)}` : "");
  if (kind === "percent") return `${digits}%`;
  return (before ? `"${before}"` : "") + digits + (after ? ` "${after}"` : "");
}
