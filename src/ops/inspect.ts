import { openPdf, type Pdf } from "../engine/pdf";
import { UserError, type Op, type Result } from "../types";
import { claimedLevel, fontsOf } from "./archive";
import { entries, formFields, items, outlineItems, PAPERS, plural, rootOf, sizeOf, type Size } from "./objects";

const marks = /\p{M}/gu;
/** For searching: without accents or capitals, and as long as before. */
const fold = (text: string): string => Array.from({ length: text.length }, (_, index) => text[index]!.normalize("NFD").replace(marks, "").toLowerCase()[0] ?? text[index]!).join("");

const SHOWN = 200;

export const search: Op = async (files, options, { progress }) => {
  const wanted = fold((options.text as string).normalize("NFC").replace(/\s+/g, " ").trim());
  if (!wanted) throw new UserError("Write the text to find.");
  const report: Result["report"] = [];
  const notes: string[] = [];
  let total = 0;
  for (const [index, file] of files.entries()) {
    const pdf = openPdf(file.bytes);
    const rows: [string, string][] = [];
    const count = pdf.countPages();
    let found = 0;
    let written = false;
    for (let page = 0; page < count; page++) {
      const text = pdf.loadPage(page).toStructuredText("preserve-whitespace,dehyphenate").asText().normalize("NFC").replace(/\s+/g, " ");
      written ||= text.trim() !== "";
      const folded = fold(text);
      for (let at = folded.indexOf(wanted); at >= 0; at = folded.indexOf(wanted, at + wanted.length)) {
        found++;
        const [from, to] = [Math.max(0, at - 50), at + wanted.length + 50];
        if (rows.length < SHOWN) rows.push([`Page ${page + 1}`, `${from ? "…" : ""}${text.slice(from, to).trim()}${to < text.length ? "…" : ""}`]);
      }
      progress((index + (page + 1) / count) / files.length);
    }
    if (found > SHOWN) rows.push(["And", plural(found - SHOWN, "more time", "more times")]);
    if (!written) notes.push(`${file.name} has no text to search, so it is probably a scan. Recognize its text first with OCR PDF.`);
    if (found) report.push({ title: `${file.name}: ${plural(found, "time")}`, rows });
    total += found;
    pdf.destroy();
  }
  if (!total) notes.unshift(`"${options.text}" was not found.`);
  return { files: [], notes, report };
};

function paperName([width, height]: Size): string {
  const [short, long] = [Math.min(width, height), Math.max(width, height)];
  const known = Object.entries(PAPERS).find(([, [w, h]]) => Math.abs(w - short) < 3 && Math.abs(h - long) < 3)?.[0];
  const label = known && ({ letter: "US Letter", legal: "US Legal" }[known] ?? known.toUpperCase());
  const millimeters = (points: number) => Math.round((points * 25.4) / 72);
  return `${millimeters(width)} × ${millimeters(height)} mm${label ? ` (${label}${width > height ? ", landscape" : ""})` : ""}`;
}

/** "D:20240131120000+01'00'" as a date to read. */
const dateOf = (text: string): string => text.replace(/^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?.*$/, (_, year: string, month = "01", day = "01", hour = "", minute = "00") => `${year}-${month}-${day}${hour && ` ${hour}:${minute}`}`);

function facts(pdf: Pdf, bytes: Uint8Array): [string, string][] {
  const root = rootOf(pdf);
  const count = pdf.countPages();
  const sizes = new Map<string, number>();
  const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
  let [words, letters, comments, links] = [0, 0, 0, 0];
  for (let index = 0; index < count; index++) {
    const page = pdf.loadPage(index);
    const size = paperName(sizeOf(page));
    sizes.set(size, (sizes.get(size) ?? 0) + 1);
    const text = page.toStructuredText("preserve-whitespace").asText();
    for (const { isWordLike } of segmenter.segment(text)) if (isWordLike) words++;
    letters += text.replace(/\s/g, "").length;
    for (const annotation of items(page.getObject().get("Annots"))) {
      const kind = annotation.get("Subtype").toString();
      if (kind === "/Link") links++;
      else if (kind !== "/Widget" && kind !== "/Popup") comments++;
    }
  }
  let pictures = 0;
  for (let number = 1; number < pdf.countObjects(); number++) {
    const object = pdf.newIndirect(number);
    if (object.isStream() && object.get("Subtype").toString() === "/Image") pictures++;
  }
  const fields = formFields(pdf);
  const signed = fields.filter(({ field }) => field.getInheritable("FT").toString() === "/Sig" && field.get("V").isDictionary()).length;
  const encrypted = !pdf.getTrailer().get("Encrypt").isNull();
  const forbidden = (["print", "copy", "edit", "annotate"] as const).filter((what) => !pdf.hasPermission(what)).map((what) => ({ print: "printing", copy: "copying", edit: "changes", annotate: "comments" })[what]);
  const level = claimedLevel(pdf);
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  const version = pdf.getVersion();
  const rows: [string, string][] = [
    ["File size", bytes.length < 1e6 ? `${(bytes.length / 1000).toFixed(1)} kB` : `${(bytes.length / 1e6).toFixed(2)} MB`],
    ["PDF version", `${Math.floor(version / 10)}.${version % 10}`],
    ["Pages", String(count)],
    ["Page size", [...sizes].map(([size, pages]) => (sizes.size > 1 ? `${size}: ${plural(pages, "page")}` : size)).join("; ")],
    ["Words", words.toLocaleString("en")],
    ["Letters without spaces", letters.toLocaleString("en")],
  ];
  if (!words) rows.push(["Text", "None. It is probably a scan: OCR PDF makes its text searchable."]);
  for (const [key, label] of [["Title", "Title"], ["Author", "Author"], ["Subject", "Subject"], ["Keywords", "Keywords"], ["Creator", "Made with"], ["Producer", "PDF written by"]]) {
    const value = pdf.getMetaData(`info:${key}`);
    if (value) rows.push([label!, value]);
  }
  for (const [key, label] of [["CreationDate", "Created"], ["ModDate", "Changed"]]) {
    const value = pdf.getTrailer().get("Info", key!);
    if (value.isString()) rows.push([label!, dateOf(value.asString())]);
  }
  rows.push(
    ["Pictures", String(pictures)],
    ["Bookmarks", String(outlineItems(pdf).length)],
    ["Links", String(links)],
    ["Comments and drawings", String(comments)],
    ["Form fields", String(fields.length)],
    ["Attached files", String(Object.keys(pdf.getEmbeddedFiles()).length)],
    ["Digital signatures", String(signed)],
    ["Layers", String(items(root.get("OCProperties", "OCGs")).length)],
    ["Security", encrypted ? `Encrypted${forbidden.length ? `. Not allowed: ${forbidden.join(", ")}` : ""}` : "None. Anyone can open, print and change it"],
    ["Tagged for screen readers", root.get("MarkInfo", "Marked").toString() === "true" ? "Yes" : "No"],
    ["Archive (PDF/A)", level ? `Says it is PDF/A-${level}` : "No"],
    ["Optimized for web", /\/Linearized/.test(head) ? "Yes" : "No"],
  );
  if (entries(root.get("Names", "JavaScript")).length) rows.push(["Scripts", "Yes"]);
  if (pdf.wasRepaired()) rows.push(["Damage", "The file is damaged, but can be read. Repair PDF writes it again cleanly."]);
  return rows;
}

export const info: Op = async (files, _options, { progress }) => {
  const report: Result["report"] = [];
  for (const [index, file] of files.entries()) {
    const pdf = openPdf(file.bytes);
    report.push({ title: file.name, rows: facts(pdf, file.bytes) });
    const fonts = fontsOf(pdf);
    if (fonts.length) report.push({ title: files.length > 1 ? `Fonts of ${file.name}` : "Fonts", rows: fonts.map(({ name, kind, embedded }) => [name, `${kind}, ${embedded ? "inside the file" : "not in the file, so it can look different elsewhere"}`]) });
    pdf.destroy();
    progress((index + 1) / files.length);
  }
  return { files: [], report };
};
