import ExcelJS from "exceljs";
import { strFromU8, unzipSync } from "fflate";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { paragraphsOf, plain, readDocument, tablesOf, type DocumentLayout } from "../src/engine/layout";
import { mupdf, openPdf } from "../src/engine/pdf";
import { convertOps } from "../src/ops/convert";
import { cadToSvg } from "../src/ops/to-pdf/cad";
import { conventionsOf, readNumber } from "../src/ops/from-pdf/values";
import type { Options, Result } from "../src/types";

const read = (name: string): DocumentLayout => readDocument(openPdf(readFileSync(`tests/fixtures/${name}.pdf`)));
const texts = (layout: DocumentLayout): string[] => layout.pages.flatMap((page) => paragraphsOf(page.blocks).map(plain));
const grid = (layout: DocumentLayout): string[][] => tablesOf(layout.pages.flatMap((page) => page.blocks)).flatMap((table) =>
  table.rows.slice(1).map((_, row) => table.cells.filter((cell) => cell.row === row).map((cell) => paragraphsOf(cell.blocks).map(plain).join(" / "))));

test.each([
  ["chrome", ["Conseil stratégique", "3", "1 500,00 €"]],
  ["libreoffice", ["Conseil stratégique", "3", "1 500,00 €"]],
  ["invoice", ["Website design / Six page templates", "2026-10-12", "38", "$85.00", "$3,230.00"]],
  ["report", ["Total", "65 016,74 €"]],
  ["slides", ["Americas", "410,000", "+12%"]],
])("finds the table of %s", (name, row) => {
  expect(grid(read(name)).map((cells) => cells.map((cell) => cell.replace(/\s/g, " ")))).toContainEqual(row);
});

test("reads columns one after the other, with whole words", () => {
  const found = texts(read("latex"));
  expect(found.findIndex((text) => text.startsWith("Recent advances"))).toBeLessThan(found.findIndex((text) => text.startsWith("Psychometrics")));
  expect(found.join(" ")).toContain("We adapted the most studied test in psychological literature");
  expect(found.join(" ")).toContain("Large language models (LLMs) hold the potential");
  expect(found.join(" ")).toMatch(/personality-oriented prompts.*significant differences.*surface-level traits/);
});

test("finds headings, lists, headers and page numbers", () => {
  const { pages } = read("report");
  const blocks = paragraphsOf(pages[0]!.blocks);
  expect(blocks.filter((block) => block.level).map((block) => [block.level, plain(block)])).toEqual([[1, "Rapport annuel 2026"], [2, "1. Résultats"], [3, "1.1 Faits marquants"], [2, "2. Méthode"]]);
  expect(blocks.flatMap((block) => (block.list ? [`${block.list.level} ${block.list.marker}`] : []))).toEqual(["0 1.", "0 2.", "1 ◦", "1 ◦", "0 3."]);
  expect(pages.map((page) => paragraphsOf([...page.header, ...page.footer]).map(plain))).toEqual([1, 2, 3].map((number) => ["Rapport annuel 2026", String(number)]));
});

const convert = async (tool: string, name: string, bytes: Uint8Array, options: Options = {}): Promise<Result> => (await convertOps[tool]!())([{ name: `${name}.pdf`, bytes }], options, { progress: () => {} });
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(`tests/fixtures/${name}.pdf`));
/** The parts of a zip file, or the file itself, as text. */
const inside = ({ bytes }: { bytes: Uint8Array }): string => (bytes[0] === 0x50 && bytes[1] === 0x4b ? Object.entries(unzipSync(bytes)).filter(([name]) => /\.(xml|rels|xhtml|opf|ncx)$/.test(name)).map(([, part]) => strFromU8(part)) : [strFromU8(bytes)]).join("\n").replace(/[\u00a0\u202f]/g, " ");

test.each<[tool: string, options: Options, extension: string, content: (string | RegExp)[]]>([
  ["pdf-to-word", {}, "docx", [/<w:pStyle w:val="Heading2"\/>.*?Résultats/s, /<w:gridSpan w:val="2"\/>.*?Ventes/s, "13 750,50 €", "<w:numPr>", "https://example.org/objectifs", /<w:instrText[^>]*>PAGE/]],
  ["pdf-to-rtf", {}, "rtf", [/\\s2\\outlinelevel1.*?R\\'e9sultats/, "\\clvmgf", "HYPERLINK \"https://example.org/objectifs\"", "\\listtext", "{\\*\\fldinst PAGE}", /}$/]],
  ["pdf-to-odt", {}, "odt", [/<text:h [^>]*outline-level="2">.*?Résultats/, 'number-columns-spanned="2"', "13 750,50 €", /<text:list-item>.*?<text:list>.*?nouvelle recherche/, "<text:page-number/>", 'xlink:href="https://example.org/objectifs"']],
  ["pdf-to-excel", { sheets: "one" }, "xlsx", ["<v>13750.5</v>", "<mergeCell ", "Prestation numéro 34", "<v>0.4</v>"]],
  ["pdf-to-ods", { sheets: "one" }, "ods", ['office:value="13750.5"', 'number-columns-spanned="2"', "Prestation numéro 34", 'office:date-value="2026-09-01"']],
  ["pdf-to-powerpoint", {}, "pptx", ["Rapport annuel 2026", 'gridSpan="2"', "13 750,50 €", "https://example.org/objectifs"]],
  ["pdf-to-odp", {}, "odp", ["Rapport annuel 2026", 'number-columns-spanned="2"', "13 750,50 €", /(<draw:page .*){3}/s]],
  ["pdf-to-text", {}, "txt", ["\n\n1. Résultats\n\n", "Nord\t12 500,00 €\t13 750,50 €\t10 %", "  ◦ nouvelle recherche"]],
  ["pdf-to-markdown", {}, "md", [/^# Rapport annuel 2026\n/, "## 1. Résultats", "| Nord | 12 500,00 € | 13 750,50 € | 10 % |", "**hausse marquée**", "[objectifs de la suivante](https://example.org/objectifs)", "   - nouvelle recherche"]],
  ["pdf-to-html", { style: "flow" }, "html", ["<h2>1. Résultats</h2>", '<th colspan="2"', /<ol><li>Ouverture.*<ul><li>nouvelle recherche/, 'href="https://example.org/objectifs"', 'lang="en"']],
  ["pdf-to-html", { style: "exact" }, "html", ['id="page3"', "data:image/svg+xml;base64,", /<text [^>]*textLength="[^>]*>Rapport annuel 2026</, 'href="https://example.org/objectifs"']],
  ["pdf-to-epub", {}, "epub", ["<h2>1. Résultats</h2>", '<a href="chapter-3.xhtml">2. Méthode</a>', "<dc:language>en</dc:language>", 'properties="cover-image"']],
  ["pdf-to-mobi", {}, "mobi", [/^Report|^report/, "BOOKMOBI", "EXTH", "R&#233;sultats</h2>", /<a filepos=0{4}\d+>/]],
  ["pdf-to-xml", {}, "xml", [/<heading level="1"[^>]*>.*?Rapport annuel 2026/, /<cell row="1" column="2" columns="2"[^>]*>.*?Ventes/, 'bold="true">hausse marquée', "<header>"]],
])("%s keeps the titles, tables, lists and links %o", async (tool, options, extension, content) => {
  const { files } = await convert(tool, "report", fixture("report"), options);
  expect(files.map((file) => file.name)).toEqual([`report.${extension}`]);
  const text = inside(files[0]!);
  for (const part of content) typeof part === "string" ? expect(text).toContain(part) : expect(text).toMatch(part);
});

test.each([
  ["comma", '06/09/2026,FA-1033,Prestation numéro 34,"4 245,75 €"'],
  ["semicolon", "06/09/2026;FA-1033;Prestation numéro 34;4 245,75 €"],
])("writes a table cut by a page as one CSV file, with a %s between the cells", async (separator, last) => {
  const { files } = await convert("pdf-to-csv", "report", fixture("report"), { separator });
  expect(files.map((file) => file.name)).toEqual(["report-table-1.csv", "report-table-2.csv"]);
  const rows = inside(files[1]!).trim().split("\r\n");
  expect(rows).toHaveLength(35);
  expect(rows[34]).toBe(last);
});

test("books start their chapters at the bookmarks", async () => {
  const document = openPdf(fixture("report"));
  const outline = document.outlineIterator();
  for (const [title, page] of [["Méthode", 0], ["Annexes", 1]] as const) outline.insert({ title, uri: document.formatLinkURI({ type: "Fit", page } as never), open: true });
  const { files } = await convert("pdf-to-epub", "report", document.saveToBuffer("").asUint8Array().slice());
  const parts = unzipSync(files[0]!.bytes);
  expect(Object.keys(parts).filter((name) => name.includes("chapter"))).toHaveLength(3);
  expect(strFromU8(parts["book/chapter-2.xhtml"]!)).toContain("<body><h2>2. Méthode</h2>");
  expect(strFromU8(parts["book/chapter-3.xhtml"]!)).toContain("<body><h2>3. Annexes</h2>");
});

test.each<[text: string, language: string, number: number | undefined]>([
  ["1 234,50 €", "fr", 1234.5], ["$1,234.50", "en", 1234.5], ["1.234,50", "de", 1234.5], ["-8 %", "fr", -0.08], ["(120.00)", "en", -120], ["1,234", "en", 1234], ["FA-1033", "fr", undefined], ["01 42 68 53 00", "fr", undefined],
])("reads the number %s in %s", (text, language, number) => {
  const value = readNumber(text, conventionsOf([text], language));
  number === undefined ? expect(value).toBeUndefined() : expect(value!.number).toBeCloseTo(number);
});

test("pictures: every format, and a tall one in several parts", async () => {
  const start = async (tool: string): Promise<string> => Buffer.from((await convert(tool, "slides", fixture("slides"), { dpi: "72", quality: 80, pages: "2" })).files[0]!.bytes.slice(0, 4)).toString("latin1");
  expect(await Promise.all(["jpg", "png", "tiff", "bmp", "gif", "long-image"].map((format) => start(`pdf-to-${format}`)))).toEqual([expect.stringMatching(/^\u00ff\u00d8\u00ff/), "\u0089PNG", "II*\0", expect.stringMatching(/^BM/), "GIF8", "\u0089PNG"]);
  const long = new mupdf.PDFDocument();
  for (let page = 0; page < 40; page++) long.insertPage(-1, long.addPage([0, 0, 200, 1000], 0, {}, ""));
  const { files, notes } = await convert("pdf-to-long-image", "long", long.saveToBuffer("").asUint8Array().slice(), { dpi: "72" });
  const heights = files.map(({ bytes }) => new DataView(bytes.buffer, bytes.byteOffset).getUint32(20));
  expect([heights.length, heights.reduce((sum, height) => sum + height, 0), notes!.length]).toEqual([2, 40000, 1]);
});

test.each(["a picture", "words drawn as shapes"])("says that a scan needs OCR first: %s", async (kind) => {
  const [image] = (await convert("pdf-to-png", "chrome", fixture("chrome"), { dpi: "72" })).files;
  const document = new mupdf.PDFDocument();
  const picture = document.addImage(new mupdf.Image(image!.bytes));
  const shapes = Array.from({ length: 200 }, (_, index) => [40 + 50 * (index % 10), 60 + 30 * Math.floor(index / 10)] as const).map(([x, y]) => `${x} ${y} m ${x + 30} ${y + 6} l ${x + 10} ${y + 10} l h f`).join("\n");
  document.insertPage(-1, document.addPage([0, 0, 595, 842], 0, { XObject: { I: picture } }, kind === "a picture" ? "q 595 0 0 842 0 0 cm /I Do Q" : shapes));
  const bytes = document.saveToBuffer("").asUint8Array().slice();
  for (const tool of ["pdf-to-word", "pdf-to-text", "pdf-to-csv", "pdf-to-epub"]) await expect(convert(tool, "scan", bytes)).rejects.toThrow("scan.pdf is a scan");
});

test.each(["pdf-to-html", "pdf-to-epub", "pdf-to-markdown", "pdf-to-word", "pdf-to-xml", "pdf-to-odt", "pdf-to-rtf", "pdf-to-powerpoint"])("%s keeps only the links that are safe to open", async (tool) => {
  const pdf = new mupdf.PDFDocument();
  const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const addresses = ["https://good.example/a", "mailto:good@example.com", "tel:+33123456789", "javascript:alert(1)", " JavaScript:alert(1)", "java\nscript:alert(1)", "data:text/html,<b>evil</b>", "vbscript:evil", "file:///etc/evil", "\\\\evil\\share"];
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: font } }, addresses.map((_, index) => `BT /F 12 Tf 60 ${760 - index * 40} Td (This is the link number ${index} of the page) Tj ET`).join("\n")));
  pdf.findPage(0).put("Annots", addresses.map((address, index) => pdf.addObject({ Type: pdf.newName("Annot"), Subtype: pdf.newName("Link"), Rect: [55, 752 - index * 40, 300, 776 - index * 40], A: { S: pdf.newName("URI"), URI: pdf.newString(address) } })));
  const { files } = await convert(tool, "links", pdf.saveToBuffer("").asUint8Array().slice());
  const text = files.map(inside).join("\n");
  expect(text).toMatch(/link number 3/);
  expect(text).toContain("https://good.example/a");
  expect(text).not.toMatch(/script:|evil|data:text/i);
});

test("old Excel files keep their values, formulas, formats and merged cells", async () => {
  const { files } = await (await convertOps["xls-to-xlsx"]!())([{ name: "old.xls", bytes: new Uint8Array(readFileSync("tests/fixtures/chart.xls")) }], {}, { progress: () => {} });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(files[0]!.bytes as unknown as ArrayBuffer);
  const sheet = book.getWorksheet("auto_1")!;
  expect(["A3", "D3", "I3"].map((name) => sheet.getCell(name).value)).toEqual(["FSH-PWS1.72", 46.4, { formula: 'IF(E3="*","",IF(E3="","",1))', result: 1 }]);
  expect(["C1", "J2"].map((name) => sheet.getCell(name).numFmt)).toEqual(["0", "@"]);
  expect(sheet.getCell("A2").master.address).toBe("A1");
});

test("drawings keep their old lines and turned texts, and say what is missing", async () => {
  const pairs = [0, "SECTION", 2, "ENTITIES", 0, "POLYLINE", 8, "0", 66, 1, 70, 1, 0, "VERTEX", 8, "0", 10, 0, 20, 0, 0, "VERTEX", 8, "0", 10, 90, 20, 0, 0, "VERTEX", 8, "0", 10, 90, 20, 40, 0, "SEQEND", 8, "0", 0, "TEXT", 8, "0", 10, 20, 20, 10, 40, 5, 1, "45%%d", 50, 90, 0, "MTEXT", 8, "0", 10, 0, 20, 60, 40, 4, 41, 20, 71, 1, 1, "First words here\\PEnd", 0, "SHAPE", 8, "0", 10, 0, 20, 0, 40, 1, 2, "X", 0, "ENDSEC", 0, "EOF"];
  const { svg, notes } = await cadToSvg({ name: "plan.dxf", bytes: new TextEncoder().encode(`${pairs.join("\n")}\n`) });
  const drawn = strFromU8(svg);
  expect(drawn).toContain('<path d="M0,0L90,0L90,40L0,0Z"');
  expect(drawn).toMatch(/rotate\(90 20 10\)[^]*>45°<\/text>/);
  for (const line of ["First", "words here", "End"]) expect(drawn).toMatch(new RegExp(`>${line}<`));
  expect(notes).toEqual(["Some parts of plan.dxf are not drawn: shape."]);
});
