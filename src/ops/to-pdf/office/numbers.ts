import { SSF } from "xlsx";

/** A format with quotes around the signs and words that Excel takes as they are, such as £ or zł, and that the library refuses. */
export function quoted(format: string): string {
  return format.replace(/"[^"]*"|\\[^]|[_*][^]|\[[^\]]*\]|上午\/下午|[a-z\u00c0-\u024f²³]+|[^\x00-\x7f]/giu, (part) => (/^(["\\_*[]|上午\/)/.test(part) || /^(general|[ap]m?|e|g+|b+|[dmyhs]+)$/i.test(part) ? part : `"${part}"`));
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
