import { SSF } from "xlsx";

/** A format with quotes around the signs and words that Excel takes as they are, such as £ or zł, and that the library refuses. */
export function quoted(format: string): string {
  return format.replace(/"[^"]*"|\\[^]|[_*][^]|\[[^\]]*\]|上午\/下午|[a-z\u00c0-\u024f²³]+|[^\x00-\x7f]/giu, (part) => (/^(["\\_*[]|上午\/)/.test(part) || /^(general|[ap]m?|e|g+|b+|[dmyhs]+)$/i.test(part) ? part : `"${part}"`));
}
/** The languages of the codes that Windows gives them, from 1. */
const LANGUAGES = " ar bg ca zh cs da de el en es fi fr he hu is it ja ko nl nb pl pt rm ro ru hr sk sq sv th tr ur id uk be sl et lv lt tg fa vi hy az eu hsb mk st ts tn ve xh zu af ka fo hi mt se ga".split(" ");
/** The letters of the days and years in the formats of other languages, that some programs leave in the file. */
const LETTERS: [RegExp, Record<string, string>][] = [
  [/t+[^a-z]*m+[^a-z]*j/i, { t: "d", j: "y" }], // German
  [/j+[^a-z]*m+[^a-z]*a/i, { j: "d", a: "y" }], // French
  [/g+[^a-z]*m+[^a-z]*a/i, { g: "d", a: "y" }], // Italian
  [/d+[^a-z]*m+[^a-z]*[ja]{2}/i, { j: "y", a: "y" }], // Dutch, Spanish and Portuguese
];
/** The part of a format, and what it says: words in quotes, an escaped sign, a space, a language or a color, half days, or a row of one letter. */
const PART = /"([^"]*)"|\\([^])|_[^]|\*[^]|\[([^\]]*)\]|(am\/pm|a\/p|上午\/下午)|([dmyhse])\5*|(\.0+)|[^]/gi;

/** A date or a time in its format, with the names of the language that the format asks for, or else of the reader. Nothing when the format is of another kind. */
export function dateIn(format: string, value: number, date1904: boolean): string | undefined {
  const day = (Math.floor(value) - (date1904 ? 24107 : value < 60 ? 25568 : 25569)) * 86400000;
  const shown = (locale: string, options: Intl.DateTimeFormatOptions, at = day): string => new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...options }).format(at);
  if (format === "m/d/yy") return shown(navigator.language, { dateStyle: "short" }); // the computer chooses how it is written
  let [first = ""] = /^("[^"]*"|\\[^]|[^;])*/.exec(format)!;
  const bare = (text: string): string => text.replace(/"[^"]*"|\\[^]|[_*][^]|\[(?!(h+|m+|s+)\])[^\]]*\]|am\/pm|a\/p/gi, " ");
  const letters = LETTERS.find(([found]) => found.test(bare(first)))?.[1];
  if (letters) first = first.replace(/"[^"]*"|\\[^]|\[[^\]]*\]|[a-z]/gi, (part) => letters[part.toLowerCase()] ?? part);
  const signs = bare(first).replace(/(?<=s\]?)\.0+/gi, "");
  if (value < 0 || value >= 2958466 || /\[[<>=]/.test(first) || /[#?0]|(?![dmyhse])[a-z]/i.test(signs) || !/[dmyhse]/i.test(signs)) return undefined;

  const parts = [...first.matchAll(PART)];
  const code = parts.map(([, , , inside]) => /^\$[^-]*-(.+)$/.exec(inside ?? "")?.[1]).find(Boolean) ?? "";
  if (/^F[84]00$/i.test(code)) return shown(navigator.language, /^F8/i.test(code) ? { dateStyle: "full" } : { timeStyle: "medium" }, day + Math.round((value % 1) * 86400) * 1000);
  const language = /^[a-z]{2,3}(-|$)/i.test(code) && !/^[\da-f]+$/i.test(code) ? code : LANGUAGES[Number.parseInt(code, 16) & 0x3ff];
  const locale = `${language || navigator.language}-u-ca-gregory-nu-latn`;
  const digits = Math.max(0, ...parts.map(([, , , , , , part]) => (part ? part.length - 1 : 0)));
  const seconds = Math.round(value * 86400 * 10 ** digits) / 10 ** digits;
  const [hour, minute, second] = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60];
  const date = new Date(day + (Math.floor(seconds / 86400) - Math.floor(value)) * 86400000); // a time rounded up to midnight is on the next day
  const half = parts.some(([, , , , part]) => part);
  const withDay = parts.some(([, , , , , letter], at) => /d/i.test(letter ?? "") && parts[at]![0].length < 3);
  const name = (options: Intl.DateTimeFormatOptions): string => {
    const all = new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...options }).formatToParts(date);
    return all.find(({ type }) => type === (options.month ? "month" : "weekday"))!.value.replace(/\.$/, "");
  };
  const padded = (number: number, length: number): string => String(number).padStart(Math.min(2, length), "0");
  const units = parts.map(([, , , inside, , letter]) => (letter ?? (/^(h+|m+|s+)$/i.test(inside ?? "") ? inside![0]! : "")).toLowerCase());
  return parts.map(([part, words, sign, inside, halves, , fraction], at) => {
    if (words !== undefined) return words;
    if (sign !== undefined) return sign;
    if (/^_/.test(part)) return " ";
    if (/^\*/.test(part)) return "";
    if (inside !== undefined) {
      if (units[at]) return String(Math.floor(seconds / { h: 3600, m: 60, s: 1 }[units[at]]!)).padStart(inside.length, "0");
      return /^\$([^-]*)/.exec(inside)?.[1] ?? "";
    }
    if (halves) { const [morning, evening] = halves.split("/") as [string, string]; return hour < 12 ? morning : evening; }
    if (fraction) return (second % 1).toFixed(fraction.length - 1).slice(1);
    const size = part.length;
    switch (units[at]) {
      case "y": return size < 3 ? padded(date.getUTCFullYear() % 100, 2) : String(date.getUTCFullYear());
      case "e": return String(date.getUTCFullYear());
      case "d": return size < 3 ? padded(date.getUTCDate(), size) : name({ weekday: size === 3 ? "short" : "long" });
      case "h": return padded(half ? hour % 12 || 12 : hour, size);
      case "s": return padded(Math.floor(second), size);
      case "m": {
        const [before, after] = [units.slice(0, at).filter(Boolean).at(-1), units.slice(at + 1).find(Boolean)];
        if (size < 3 && (before === "h" || after === "s")) return padded(minute, size);
        if (size < 3) return padded(date.getUTCMonth() + 1, size);
        const month = name({ month: size === 3 ? "short" : "long", ...(withDay && { day: "numeric" }) }); // some languages change the name after a day
        return size === 5 ? month[0]!.toUpperCase() : month;
      }
      default: return part;
    }
  }).join("");
}
/** A number in its format, or nothing when the library does not know this format. */
export function numberIn(format: string, value: number, date1904 = false): string | undefined {
  const [first = ""] = format.replace(/"[^"]*"|\\[^]|[_*][^]/g, "").split(";");
  const apart = /(?<![0#?.])%/.test(first); // "0 %": the library only multiplies when the sign touches the figures
  try {
    return SSF.format(apart ? quoted(format).replace(/"[^"]*"|%/g, (part) => (part === "%" ? '"%"' : part)) : quoted(format), apart ? value * 100 : value, { date1904 }) as string;
  } catch (error) {
    if (/^(unrecognized character|unsupported format|cannot find right format|Format \|.*unterminated|bad \w+ format)/i.test(error instanceof Error ? error.message : String(error))) return undefined;
    throw error;
  }
}
