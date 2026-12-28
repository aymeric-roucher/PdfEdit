import { mupdf, type Pdf } from "../engine/pdf";
import { entries, everyDictionary, items, type Obj } from "./objects";

/** What the codes of a font stand for, as the file writes it: the code and its letters, both in base 16. */
type Letters = Map<number, string>;

const hex = (value: number, digits: number): string => value.toString(16).padStart(digits, "0");
/** The letters that come `step` places after others: only the last sign changes. */
const after = (letters: string, step: number): string => letters.slice(0, -4) + hex(parseInt(letters.slice(-4), 16) + step, 4);

/** Reads the table that says which letters the codes of a font stand for. */
function readLetters(font: Obj): Letters {
  const found: Letters = new Map();
  if (!font.get("ToUnicode").isStream()) return found;
  const text = font.get("ToUnicode").readStream().asString();
  for (const [, kind, body] of text.matchAll(/beginbf(char|range)([^]*?)endbf/g)) {
    const values = [...body!.matchAll(/<([^>]*)>|\[([^\]]*)\]/g)].map(([, one, list]) => (list === undefined ? one!.replace(/\s/g, "") : [...list.matchAll(/<([^>]*)>/g)].map(([, each]) => each!.replace(/\s/g, ""))));
    const code = (value: string | string[] | undefined): number => parseInt(String(value), 16);
    if (kind === "char") for (let at = 0; at + 1 < values.length; at += 2) found.set(code(values[at]), String(values[at + 1]));
    else for (let at = 0; at + 2 < values.length; at += 3) {
      const [first, last, letters] = [code(values[at]), code(values[at + 1]), values[at + 2]!];
      for (let step = 0; step <= Math.min(last - first, 0xffff); step++) found.set(first + step, typeof letters === "string" ? after(letters, step) : letters[step]!);
    }
  }
  return found;
}

function writeLetters(letters: Letters, digits: number): string {
  const lines = [...letters].sort(([a], [b]) => a - b).map(([code, text]) => `<${hex(code, digits)}> <${text}>`);
  const parts = Array.from({ length: Math.ceil(lines.length / 100) }, (_, index) => lines.slice(100 * index, 100 * (index + 1)));
  return ["/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapType 2 def /CMapName /Letters def",
    `1 begincodespacerange <${"0".repeat(digits)}> <${"f".repeat(digits)}> endcodespacerange`, ...parts.map((part) => `${part.length} beginbfchar\n${part.join("\n")}\nendbfchar`), "endcmap end end"].join("\n");
}

/** What MuPDF reads for each code of a font that has no such table, only the names of its letters. */
function guessLetters(font: Obj): Letters {
  const found: Letters = new Map();
  const bench = new mupdf.PDFDocument();
  const lines = Array.from({ length: 256 }, (_, code) => `BT /F 1 Tf 10 ${10 + 10 * code} Td <${hex(code, 2)}> Tj ET`);
  bench.insertPage(-1, bench.addPage([0, 0, 100, 2600], 0, { Font: { F: bench.graftObject(font) } }, lines.join("\n")));
  bench.loadPage(0).toStructuredText("preserve-whitespace").walk({
    onChar(letter, [, y]) {
      const code = Math.round((2600 - y - 10) / 10);
      if (letter !== "\ufffd") found.set(code, (found.get(code) ?? "") + [...Array(letter.length).keys()].map((at) => hex(letter.charCodeAt(at), 4)).join(""));
    },
  });
  bench.destroy();
  return found;
}

/** The name of the drawing of each code, for a font drawn in the PDF. */
function drawings(font: Obj): Map<number, string> {
  const found = new Map<number, string>();
  let code = 0;
  for (const item of items(font.get("Encoding", "Differences"))) {
    if (item.isNumber()) code = item.asNumber();
    else found.set(code++, item.asName());
  }
  return found;
}

interface Font { object: Obj; kind: string; name: string; digits: number }
function fontsIn(pdf: Pdf): Font[] {
  const found: Font[] = [];
  everyDictionary(pdf, (object) => {
    if (!object.get("Type").isName() || object.get("Type").asName() !== "Font" || !object.get("Subtype").isName() || object.get("Subtype").asName().startsWith("CIDFont")) return;
    const kind = object.get("Subtype").asName();
    // Ghostscript writes some fonts with one byte for each letter as fonts with many letters, and keeps the byte.
    const digits = kind === "Type0" && object.get("Encoding", "CMapName").toString() !== "/OneByteIdentityH" ? 4 : 2;
    found.push({ object, kind, digits, name: object.get("BaseFont").isName() ? object.get("BaseFont").asName().replace(/^[A-Z]{6}\+/, "").replaceAll(" ", "") : "" });
  });
  return found;
}

/** Ghostscript keeps the codes of the letters, but writes wrongly what many of them stand for: signs for several letters like "ffi", emoji, and some Chinese, Japanese and Arabic. This writes again what the source says. */
export function keepLetters(source: Pdf, result: Pdf): void {
  const given = fontsIn(source).map((font) => {
    const letters = readLetters(font.object);
    return { ...font, letters: letters.size || font.digits === 4 || font.kind === "Type3" ? letters : guessLetters(font.object), drawings: drawings(font.object) };
  }).filter(({ letters }) => letters.size);
  for (const { object, kind, name, digits } of fontsIn(result)) {
    const own = readLetters(object), drawn = kind === "Type3" ? drawings(object) : new Map<number, string>();
    const chars = entries(object.get("CharProcs")).map(([key]) => key);
    const codes = kind === "Type3" ? [...drawn].filter(([, drawing]) => chars.includes(drawing)).map(([code]) => code) : own.size ? [...own.keys()] : [];
    // The same font may be there several times, with other letters each time.
    const covered = (letters: Letters): number => codes.filter((code) => letters.has(code)).length;
    const fits = given.filter((font) => (kind === "Type3" ? font.kind === kind && codes.every((code) => font.drawings.get(code) === drawn.get(code)) : font.name === name && font.digits === digits));
    const best = fits.toSorted((a, b) => covered(b.letters) - covered(a.letters))[0];
    if (!best) continue;
    const letters: Letters = new Map(codes.length ? codes.flatMap((code) => { const text = best.letters.get(code) ?? own.get(code); return text ? [[code, text] as const] : []; }) : best.letters);
    if (letters.size) object.put("ToUnicode", result.addStream(writeLetters(letters, digits), {}));
  }
}

/** The pages, from 1, whose letters are not the same in two files that look the same. */
export function changedPages(source: Pdf, result: Pdf): number[] {
  const lettersOf = (pdf: Pdf, page: number): string => [...pdf.loadPage(page).toStructuredText("preserve-whitespace").asText().normalize("NFKC").replace(/[\s\ufffd]/g, "").replace(/[\u00ad\u2010]/g, "-")].sort().join("");
  return Array.from({ length: result.countPages() }, (_, page) => page).filter((page) => lettersOf(source, page) !== lettersOf(result, page)).map((page) => page + 1);
}
