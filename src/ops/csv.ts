/** The rows of a CSV, cut at the sign that its first lines use: a comma, a semicolon, a tab or a bar. */
export function readCsv(text: string): string[][] {
  text = text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const named = /^sep=(.)\n/.exec(text); // written by Excel
  if (named) text = text.slice(named[0].length);
  const start = text.slice(0, 20000).replace(/"[^"]*"/g, "");
  const separator = named?.[1] ?? [",", ";", "\t", "|"].map((sign) => ({ sign, count: start.split(sign).length })).toSorted((one, other) => other.count - one.count)[0]!.sign;
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  for (let at = 0; at < text.length; at++) {
    const letter = text[at]!;
    if (quoted) {
      if (letter !== '"') cell += letter;
      else if (text[at + 1] === '"') { cell += '"'; at++; } else quoted = false;
    } else if (letter === '"' && !cell) quoted = true;
    else if (letter === separator || letter === "\n") {
      rows.at(-1)!.push(cell);
      cell = "";
      if (letter === "\n") rows.push([]);
    } else cell += letter;
  }
  if (cell || rows.at(-1)!.length) rows.at(-1)!.push(cell);
  return rows.filter((row) => row.some(Boolean));
}

export const isNumber = (cell: string): boolean => /^\s*[-+(]?[$€£]?\s?\d[\d\s.,\u00a0\u202f']*\)?\s?[%$€£]?\s*$/.test(cell);

/** A table as a CSV file. The mark at its start tells Excel how the accents are written. */
export function writeCsv(rows: string[][], separator: string): Uint8Array<ArrayBuffer> {
  const sign = separator === "semicolon" ? ";" : ",";
  // A value that starts like a formula would run when the spreadsheet opens: the quote mark keeps it a text.
  const cell = (value: string) => {
    const safe = /^[=+\-@\t\r]/.test(value) && !/^[+-]?[\d\s.,]+$/.test(value) ? `'${value}` : value;
    return /["\n\r]/.test(safe) || safe.includes(sign) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  return new TextEncoder().encode(`\ufeff${rows.map((row) => row.map(cell).join(sign)).join("\r\n")}\r\n`);
}
