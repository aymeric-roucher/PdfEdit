import { PDFDocument } from "@cantoo/pdf-lib";
import ExcelJS from "exceljs";
import { strFromU8, strToU8, unzipSync } from "fflate";
import { readFileSync } from "node:fs";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";
import * as XLSX from "xlsx";
import { type Block, type Columns, paragraphsOf, plain, readDocument, tablesOf, type DocumentLayout, type Paragraph, type Table } from "../src/engine/layout";
import { decodeText, readText } from "../src/engine/decode";
import { readDrawings } from "../src/engine/drawings";
import { mupdf, openPdf } from "../src/engine/pdf";
import { convertOps } from "../src/ops/convert";
import { readCsv, writeCsv } from "../src/ops/csv";
import { pdfOps } from "../src/ops/pdf";
import { numberOf, placeOf } from "../src/ops/draw";
import { cadToSvg } from "../src/ops/to-pdf/cad";
import { emfToSvg } from "../src/ops/to-pdf/office/emf";
import { compute } from "../src/ops/to-pdf/office/formulas";
import { numbered } from "../src/ops/to-pdf/office/flow";
import { numberIn } from "../src/ops/to-pdf/office/numbers";
import { edgesOf, partsOf } from "../src/ops/from-pdf/document";
import { slidesOf } from "../src/ops/from-pdf/slides";
import { linesIn, picturesOf } from "../src/ops/from-pdf/shared";
import { conventionsOf, readDate, readNumber } from "../src/ops/from-pdf/values";
import type { Options, Result } from "../src/types";
import { writePdf } from "./make-pdf";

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
  ["pdf-to-powerpoint", {}, "pptx", [/type="title"[^]*?Rapport annuel 2026/, "Rapport annuel 2026", 'gridSpan="2"', "13 750,50 €", "https://example.org/objectifs"]],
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
  ["1 234,50 €", "fr", 1234.5], ["15,90 €", "", 15.9], ["$1,234.50", "en", 1234.5], ["1.234,50", "de", 1234.5], ["-8 %", "fr", -0.08], ["(120.00)", "en", -120], ["1,234", "en", 1234], ["FA-1033", "fr", undefined], ["01 42 68 53 00", "fr", undefined],
])("reads the number %s in %s", (text, language, number) => {
  const value = readNumber(text, conventionsOf([text], language));
  number === undefined ? expect(value).toBeUndefined() : expect(value!.number).toBeCloseTo(number);
});

test.each<[text: string, language: string, day: string | undefined, format?: string]>([
  ["1 mars 2026", "fr", "2026-03-01", "d mmmm yyyy"], ["1er août 2026", "fr", "2026-08-01", "d mmmm yyyy"], ["01 Nov 2026", "en", "2026-11-01", "dd mmm yyyy"], ["12 janv. 2026", "fr", "2026-01-12", "dd mmm yyyy"], ["November 3, 2026", "en", "2026-11-03", "mmmm d, yyyy"],
  ["3. März 2026", "de", "2026-03-03", "d. mmmm yyyy"], ["5 de mayo de 2026", "es", "2026-05-05", "d mmmm yyyy"], ["31/03/2026", "fr", "2026-03-31", "dd/mm/yyyy"], ["31 février 2026", "fr", undefined], ["5 Marseille 2026", "fr", undefined], ["mars 2026", "fr", undefined],
])("reads the date %s in %s", (text, language, day, format) => {
  const date = readDate(text, conventionsOf([text], language));
  expect(date?.date.toISOString().slice(0, 10)).toBe(day);
  if (format) expect(date!.format.replace(/^\[.*?\]/, "").replaceAll('"', "")).toBe(format);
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
  const drawn = vi.spyOn(mupdf.DrawDevice.prototype, "fillImage"); // the pictures of a long scan take minutes
  for (const tool of ["pdf-to-word", "pdf-to-text", "pdf-to-csv", "pdf-to-epub"]) await expect(convert(tool, "scan", bytes)).rejects.toThrow("scan.pdf is a scan");
  expect(drawn).not.toHaveBeenCalled();
  drawn.mockRestore();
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

test("the formulas of a workbook without results are computed as Excel does, or left empty and named", () => {
  const sheet = XLSX.utils.aoa_to_sheet([[1, "Été", "1000", 46023], [2, "", "1,5", 46054], [3, "alpha", "x"]]);
  const expected: [formula: string, shown: string | undefined][] = [
    ["INT(-3.7)", "-4"], ["INT(-0.5)", "-1"], ["ROUND(1.005,2)", "1.01"], ["ROUND(9.995,2)", "10"], ["ROUND(-17.025,2)", "-17.03"], ["ROUND(1250,-2)", "1300"], ["ROUNDUP(2.2*100,0)", "220"], ["ROUNDDOWN(4.35*100,0)", "435"], ["FLOOR(0.3,0.1)", "0.3"], ["ISEVEN(2.5)", "TRUE"],
    ["SUMPRODUCT(A1:A3,C1:C3)", "0"], ["SUMPRODUCT((A1:A3>1)*A1:A3)", "5"], ["SUM({1,2,3}*2)", "12"], ["MAX({1,2,3}+1)", "4"], ["SUM(COUNTIF(A1:A3,{1,2}))", "2"], ["SUM(A1:A3*2)", undefined],
    ['COUNTIF(B1:B3,"")', undefined], ["COUNTBLANK(B1:B4)", "2"], ['COUNTIF(B1:B3,"ete")', "0"], ['VLOOKUP("ete",B1:D3,3,FALSE)', undefined], ['MATCH("al*",B1:B3,0)', undefined],
    ["DATE(2026,3,1)-DATE(2026,2,1)", "28"], ["D2-D1", "31"], ["DATE(2026,3,1)", "3/1/26"], ['TEXT(D1,"jj/mm/aaaa")', undefined], ['TEXT(0.256,"0.0%")', "25.6%"], ['1/3&""', "0.333333333333333"], ["RATE*2", "0.4"], ["1/0", "#DIV/0!"],
    // What catches errors does not hide what could not be computed.
    ['WEBSERVICE("x")', undefined], ["IFERROR(F30,0)", undefined], ["IFERROR(C2+1,0)", undefined], ["IFERROR(C3+1,0)", "0"],
  ];
  for (const [at, [formula]] of expected.entries()) sheet[`F${at + 1}`] = { t: "n", f: formula };
  sheet["!ref"] = `A1:F${expected.length}`;
  const { left } = compute({ SheetNames: ["S"], Sheets: { S: sheet }, Workbook: { Names: [{ Name: "RATE", Ref: "0.1+0.1" }] } });
  expect(expected.map(([formula], at) => [formula, left.includes(`S!F${at + 1}`) ? undefined : (sheet[`F${at + 1}`] as XLSX.CellObject).w])).toEqual(expected);
});

/** A text in an old encoding, from the letters that each byte or pair of bytes gives. */
function encoded(text: string, charset: string): Uint8Array {
  const codes = new Map<string, number[]>();
  for (let one = 255; one >= 0; one--) {
    for (let two = 255; one > 127 && two > 31; two--) codes.set(decodeText(Uint8Array.of(one, two), charset), [one, two]);
    codes.set(decodeText(Uint8Array.of(one), charset), [one]);
  }
  return Uint8Array.from([...text].flatMap((letter) => codes.get(letter)!));
}

test.each<[charset: string, guessed: string | undefined, ...texts: string[]]>([
  ["utf-8", undefined, "Plain", "\ufeffété"],
  ["windows-1252", undefined, "Nom,Prénom\nLefèvre,Élodie", "é", "À 5 €", "GARÇON ÉLÈVE", "Ärger", "ÄÖÜäöüß", "año", "ações não", "Smørrebrød på Ærø", "Íþróttir í Þórshöfn", "It’s “here” – 25 °C, 3 m³", "L’été à Köln, el niño, coração, Ålesund", "The word—often used—isn’t “bad”: x—y, A–Z", "Coûte 5 €", "Più", "Œuvre", "3 m³"],
  ["ibm850", "Western", "Déclaration de créance\nA régler avant l'été", "Hôtel de Ville", "Größe und Prüfung", "El niño llegó mañana"], ["macintosh", "Western", "Déclaration de créance\nÀ régler avant l’été", "La clé est à côté, déjà reçue"],
  ["windows-1250", "Central European", "Zażółć gęślą jaźń", "Příliš žluťoučký kůň", "Árvíztűrő tükörfúrógép", "Święto"],
  ["windows-1254", "Turkish", "Adı,Yaş\nAyşe,25"], ["windows-1251", "Cyrillic", "Имя,Возраст\nИван,25", "ДОГОВОР АРЕНДЫ"], ["koi8-u", "Cyrillic", "Привет, мир"], ["windows-1253", "Greek", "Όνομα,Ηλικία\nΓιώργος,25"],
  ["windows-1255", "Hebrew", "חוזה שכירות בלתי מוגנת"], ["windows-1256", "Arabic", "الاسم,العمر\nمحمد,25"], ["windows-874", "Thai", "ชื่อ,อายุ\nสมชาย,25"],
  ["gb18030", "Simplified Chinese", "姓名,年龄\n王小明,25", "价格", "日期\n2027年1月5日"], ["big5", "Traditional Chinese", "產品,數量\n茶葉,20", "臺北市信義區", "發票"],
  ["shift_jis", "Japanese", "りんご,120\nバナナ,80", "2027年度 予算案"], ["euc-jp", "Japanese", "お支払条件：月末締め翌月末払い"], ["euc-kr", "Korean", "이름,나이\n김민수,25", "주식회사 한빛"],
])("a text in %s is read as it was written, and one is told when it is a guess", (charset, guessed, ...texts) => {
  for (const text of texts) {
    const bytes = charset === "utf-8" ? new TextEncoder().encode(text) : encoded(text, charset);
    const said = guessed ? [expect.stringContaining(`read as ${guessed} (${charset})`)] : [];
    expect(readText(bytes)).toEqual({ text: text.replace("\ufeff", ""), notes: said });
    expect(readText(bytes, charset).notes).toEqual([]);
  }
});

test.each([["windows-1250", "Győr"], ["windows-1250", "są"], ["gb18030", "是"], ["windows-1254", "şehir"]])("one word in %s cannot decide, and one is told: %s", (charset, text) => {
  expect(readText(encoded(text, charset)).notes).toEqual([expect.stringContaining("too few letters to tell for sure")]);
});

test("the letters of DOS are those of its table", () => expect(decodeText(Uint8Array.of(0x82, 0x85, 0x87, 0xe1, 0xa4, 0x9b), "ibm850")).toBe("éàçßñø"));

test.each<[format: string, value: number, shown: string | undefined]>([
  ["£#,##0.00", 1234.5, "£1,234.50"], ["¥#,##0", 1234, "¥1,234"], ["#,##0.00 zł", -1234.5, "-1,234.50 zł"], ["CHF #,##0.00", 1234.5, "CHF 1,234.50"], ["£#,##0;[Red]-£#,##0", -5, "-£5"], ['_-₹* #,##0.00_-;_-₹* "-"??_-', 2, " ₹2.00 "],
  ["0 m²", 12, "12 m²"], ["0.0 %", 0.125, "12.5 %"], ['0.0%" of 5%"', 0.125, "12.5% of 5%"], ["yyyy年m月d日", 46023, "2026年1月1日"], ["d mmm yyyy", 46023, "1 Jan 2026"], ["# ##0,00", 1234.5, undefined],
])("the format %s is written as Excel does, or said to be unknown", (format, value, shown) => expect(numberIn(format, value)).toBe(shown));

test.each<[format: string, ...numbers: [number: number, written: string][]]>([
  ["chineseCounting", [1, "一"], [10, "十"], [24, "二十四"], [105, "一百零五"], [110, "一百一十"]], ["ideographDigital", [10, "一〇"]], ["japaneseCounting", [11, "十一"], [100, "百"], [121, "百二十一"]],
  ["chineseLegalSimplified", [3, "叁"], [12, "壹拾贰"]], ["koreanDigital", [2, "이"]], ["koreanCounting", [12, "십이"]], ["koreanLegal", [21, "스물하나"]], ["ganada", [1, "가"], [15, "가가"]],
  ["aiueo", [2, "イ"]], ["iroha", [2, "ロ"]], ["ideographTraditional", [2, "乙"]], ["ideographZodiacTraditional", [13, "丙子"]], ["decimalEnclosedCircle", [20, "⑳"], [21, "21"]], ["decimalFullWidth", [12, "１２"]],
  ["russianLower", [2, "б"]], ["thaiNumbers", [12, "๑๒"]], ["lowerRoman", [4, "iv"]], ["cardinalText", [4, "4"]],
])("Word numbers in %s", (format, ...numbers) => expect(numbers.map(([number]) => [number, numbered(number, format)])).toEqual(numbers));

test("drawings keep their old lines and turned texts, and say what is missing", async () => {
  const pairs = [0, "SECTION", 2, "ENTITIES", 0, "POLYLINE", 8, "0", 66, 1, 70, 1, 0, "VERTEX", 8, "0", 10, 0, 20, 0, 0, "VERTEX", 8, "0", 10, 90, 20, 0, 0, "VERTEX", 8, "0", 10, 90, 20, 40, 0, "SEQEND", 8, "0", 0, "TEXT", 8, "0", 10, 20, 20, 10, 40, 5, 1, "é 45%%d%%178", 50, 90, 0, "MTEXT", 8, "0", 10, 0, 20, 60, 40, 4, 41, 20, 71, 1, 1, "First words here\\PEnd", 0, "SHAPE", 8, "0", 10, 0, 20, 0, 40, 1, 2, "X", 0, "ENDSEC", 0, "EOF"];
  const { svg, notes } = await cadToSvg({ name: "plan.dxf", bytes: new TextEncoder().encode(`${pairs.join("\n")}\n`) });
  const drawn = strFromU8(svg);
  expect(drawn).toContain('<path d="M0,0L90,0L90,40L0,0Z"');
  const [left, , width] = /viewBox="([^"]*)"/.exec(drawn)![1]!.split(" ").map(Number);
  expect([left! < 0, left! + width! > 90]).toEqual([true, true]); // lines on the edge are not cut
  expect(drawn).toMatch(/rotate\(90 20 10\)[^]*>é 45°²<\/text>/);
  for (const line of ["First", "words here", "End"]) expect(drawn).toMatch(new RegExp(`>${line}<`));
  expect(notes).toEqual(["Some parts of plan.dxf are not drawn: shape."]);
});

type Placed = [x: number, y: number, text: string, align?: "right"];
type Grid = [from: [x: number, y: number], widths: number[], heights: number[]]; // the lines of a table
/** Pages of texts at given places, from the top left. */
function place(pages: Placed[][], [from, widths, heights]: Grid = [[0, 0], [], []]): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  const face = new mupdf.Font("Helvetica");
  const font = pdf.addSimpleFont(face, "Latin");
  const long = (text: string): number => [...text].reduce((sum, letter) => sum + 10 * face.advanceGlyph(face.encodeCharacter(letter.codePointAt(0)!)), 0);
  const sum = (sizes: number[], count: number): number => sizes.slice(0, count).reduce((total, size) => total + size, 0);
  const [right, bottom] = [from[0] + sum(widths, widths.length), 842 - from[1] - sum(heights, heights.length)];
  const edges = heights.length ? [
    ...[0, ...heights].map((_, row) => 842 - from[1] - sum(heights, row)).map((y) => `${from[0]} ${y} m ${right} ${y} l S`),
    ...[0, ...widths].map((_, column) => from[0] + sum(widths, column)).map((x) => `${x} ${842 - from[1]} m ${x} ${bottom} l S`),
  ] : [];
  for (const texts of pages) pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: font } }, texts.map(([x, y, text, align]) => `BT /F 10 Tf ${align ? x - long(text) : x} ${842 - y} Td (${text.replace(/[()]/g, "\\$&")}) Tj ET`).concat(edges).join("\n")));
  return pdf.saveToBuffer("").asUint8Array().slice();
}

const KINDS = [["Card payment SHOP 0042", 0], ["Direct debit ENERGY CO", 0], ["Salary ACME LTD", 1], ["Transfer to J. Smith", 0]] as const;
/** The movements of an account over three pages, with the titles of the columns on the first one only or on each. */
function statement(isTitled = false): Uint8Array {
  let count = 0;
  return place([36, 41, 2].map((rows, page) => [
    ...(page ? [] : [[47, 50, "BANK STATEMENT"]] as Placed[]),
    ...(page && !isTitled ? [] : [[47, "Date"], [133, "Description"], [418, "Paid out", "right"], [480, "Paid in", "right"], [549, "Balance", "right"]] as const).map(([x, title, align]): Placed => [x, page ? 48 : 105, title, align]),
    ...Array.from({ length: rows }, (_, row): Placed[] => {
      const y = (page ? 48 : 123) + (page && isTitled ? 18 : 0) + 18 * row, [kind, income] = KINDS[count % 4]!;
      const day = String(1 + (count++ % 28)).padStart(2, "0");
      return [[47, y, `${day} Nov 2026`], [133, y, kind], income ? [480, y, "2,450.00", "right"] : [418, y, `${count * 7}.${10 + count % 80}`, "right"], [549, y, `${1 + (count % 9)},${100 + count}.11`, "right"]];
    }).flat(),
  ]));
}

/** Letters that a font draws from left to right, though they are read from right to left: "رقم العقد (نسخة) 2026.", with a sign for two letters, and each word on its own as programs write them. */
function arabic(): Uint8Array {
  const letters = ["", ".", "2", "0", "6", " ", ")", "ة", "خ", "س", "ن", "(", "د", "ق", "ع", "لا", "م", "ر", "-"];
  const hex = (text: string): string => Array.from({ length: text.length }, (_, at) => text.charCodeAt(at).toString(16).padStart(4, "0")).join("");
  const map = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /A def /CMapType 2 def 1 begincodespacerange <00> <ff> endcodespacerange ${letters.length - 1} beginbfchar ${letters.slice(1).map((letter, at) => `<${(at + 1).toString(16).padStart(2, "0")}> <${hex(letter)}>`).join(" ")} endbfchar endcmap end end`;
  const line = (words: string[], y: number): string => { let x = 300; return words.map((word) => { const codes = word.split(" ").map(Number); x += 6 * codes.length; return `BT /F 12 Tf ${x - 6 * codes.length} ${y} Td <${codes.map((code) => code.toString(16).padStart(2, "0")).join("")}> Tj ET`; }).join("\n"); };
  return writePdf({
    1: "<</Type/Catalog/Pages 2 0 R>>", 2: "<</Type/Pages/Count 1/Kids[3 0 R]>>",
    3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F 5 0 R>>>>/Contents 4 0 R>>",
    4: ["", line(["1", "2 3 2 4", "5", "11 7 8 9 10 6", "5", "12 13 14 15", "5", "16 13 17"], 700) + "\n" + line(["3 4", "18", "2 3 2 4", "5", "16 13 17"], 660)],
    5: `<</Type/Font/Subtype/TrueType/BaseFont/Arial/FirstChar 0/LastChar 18/Widths[${letters.map(() => 500).join(" ")}]/ToUnicode 6 0 R/FontDescriptor 7 0 R>>`,
    6: ["", map],
    7: "<</Type/FontDescriptor/FontName/Arial/Flags 4/FontBBox[0 -200 1000 900]/ItalicAngle 0/Ascent 900/Descent -200/CapHeight 700/StemV 80>>",
  });
}

/** Any letters at their places, with the font of each text. F800 is a sign that the font does not identify, and control characters are said of a letter as InDesign does. */
function anyLetters(texts: [x: number, y: number, size: number, text: string, font?: string][], title = "Title", drawn = ""): Uint8Array {
  const code = (text: string): string => Array.from({ length: text.length }, (_, at) => text.charCodeAt(at).toString(16).padStart(4, "0")).join("");
  const fonts = [...new Set(texts.map(([, , , , font = "Plain"]) => font))];
  return writePdf({
    1: "<</Type/Catalog/Pages 2 0 R>>", 2: "<</Type/Pages/Count 1/Kids[3 0 R]>>",
    3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<<${fonts.map((_, index) => `/F${index} ${10 + 3 * index} 0 R`).join("")}>>>>/Contents 4 0 R>>`,
    4: ["", texts.map(([x, y, size, text, font = "Plain"]) => `BT /F${fonts.indexOf(font)} ${size} Tf ${x} ${842 - y} Td ${text.split(/([\u0000-\u0008])/).map((part) => (/^[\u0000-\u0008]$/.test(part) ? `/Span<</ActualText<feff${code(part)}>>>BDC <0041> Tj EMC` : `<${code(part)}> Tj`)).join(" ")} ET`).join("\n") + drawn],
    5: ["", "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /A def /CMapType 2 def 1 begincodespacerange <0000> <ffff> endcodespacerange 3 beginbfrange <0000> <f7ff> <0000> <f900> <ffff> <f900> <f800> <f800> <fffd> endbfrange endcmap end end"],
    6: `<</Title<feff${code(title)}>>>`,
    ...Object.fromEntries(fonts.flatMap((font, index) => [
      [10 + 3 * index, `<</Type/Font/Subtype/Type0/BaseFont/${font}/Encoding/Identity-H/DescendantFonts[${11 + 3 * index} 0 R]/ToUnicode 5 0 R>>`],
      [11 + 3 * index, `<</Type/Font/Subtype/CIDFontType2/BaseFont/${font}/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/DW 1000/W[0 [${"500 ".repeat(255)}]]/FontDescriptor ${12 + 3 * index} 0 R>>`],
      [12 + 3 * index, `<</Type/FontDescriptor/FontName/${font}/Flags 4/FontBBox[0 -200 1000 900]/ItalicAngle 0/Ascent 900/Descent -200/CapHeight 700/StemV 80>>`],
    ])),
  }, "/Info 6 0 R");
}

test.each<[what: string, texts: Parameters<typeof anyLetters>[0], paragraphs: string[], note?: string]>([
  ["control characters", [[60, 100, 10, "Speed\u0008 and\u0007 size"]], ["Speed and size"]],
  ["Chinese with larger Latin letters", [
    [60, 100, 9, "设置好分辨率后，点击"], [150, 100, 10, "Start"], [175, 100, 9, "（开始）按钮即可开始测速。软件开始运行"],
    [60, 113, 9, "时，您会看到测速盘上的指针开始移动，衡量出每秒解码的视频帧数顺序"], [60, 126, 9, "是处理器，然后是显卡。"], [60, 148, 9, "完成后，软件会以所有其他分辨率和压缩比率执行进一步的测试，并将结果"], [60, 161, 9, "显示在表格中。"],
  ], ["设置好分辨率后，点击Start（开始）按钮即可开始测速。软件开始运行时，您会看到测速盘上的指针开始移动，衡量出每秒解码的视频帧数顺序是处理器，然后是显卡。", "完成后，软件会以所有其他分辨率和压缩比率执行进一步的测试，并将结果显示在表格中。"]],
  ["marks of a list in a font of signs", [
    [60, 100, 9, "\uf800", "Wingdings2"], [69, 100, 9, "2160p25"], [101, 100, 9, "两个同时运行的视频流"], [60, 113, 9, "\uf800", "Wingdings2"], [69, 113, 9, "2160p60"], [101, 113, 9, "一个视频流"],
  ], ["• 2160p25两个同时运行的视频流", "• 2160p60一个视频流"]],
  ["two letters that the font keeps for itself", [[60, 100, 10, "The speci\uf0deed \uf0dfag"]], ["The specified flag"]],
  ["letters that are not identified", [[60, 100, 10, "earn \uf800\uf800\uf800 obtain money"]], ["earn \ufffd\ufffd\ufffd obtain money"], "letters.pdf: 3 letters on page 1 are not identified by the PDF, and show as “\ufffd”. Compare with the PDF."],
  ["a long text drawn twice whose letters the PDF gives wrong, once", ["", "*"].map((end) => [60, 100, 10, `$%&'()*%&+*,-%.(%/0*12*.3(*4&+()*)(,%5${end}`]), ["$%&'()*%&+*,-%.(%/0*12*.3(*4&+()*)(,%5*"], "letters.pdf: the PDF gives wrong letters for a text of page 1, like “$%&'()*%&+*,-%.(%/0*…”, although it draws the right ones. Compare with the PDF."],
  ["the hollow bullets of Word", [[60, 100, 10, "To ride, you need one of these:"], [80, 114, 10, "o ", "CourierNewPSMT"], [92, 114, 10, "a passport"], [80, 128, 10, "o ", "CourierNewPSMT"], [92, 128, 10, "a license"]], ["To ride, you need one of these:", "◦ a passport", "◦ a license"]],
])("reads %s", async (_, texts, paragraphs, note) => {
  const bytes = anyLetters(texts, "A\u0008 title");
  const { files, notes } = await convert("pdf-to-text", "letters", bytes);
  expect(strFromU8(files[0]!.bytes).trim().split(/\n+/)).toEqual(paragraphs);
  expect(notes).toEqual(note ? [note] : []);
  for (const tool of ["pdf-to-powerpoint", "pdf-to-word", "pdf-to-odp", "pdf-to-rtf"]) expect(inside((await convert(tool, "letters", bytes)).files[0]!)).not.toMatch(/[\u0000-\u0008]/);
});

const wordsIn = (text: string): string[] => text.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean).map((word) => (/[\u0590-\u08ff]/.test(word) ? [...word].sort().join("") : word));
/** What a result shows, as its reader sees it. */
function shown(tool: string, { bytes }: { bytes: Uint8Array }): string {
  if (tool === "pdf-to-powerpoint") return Object.entries(unzipSync(bytes)).filter(([name]) => /slides\/slide\d+\.xml$/.test(name)).map(([, part]) => strFromU8(part).replace(/<\/a:p>|<a:br\/>/g, " ").replace(/<[^>]*>/g, "").replaceAll("&apos;", "'")).join("\n");
  if (tool !== "pdf-to-excel") return inside({ bytes }).replace(/<\/w:p>|<w:tab\/>|<w:br\/>/g, " ").replace(/<[^>]*>/g, "").replaceAll("&apos;", "'");
  const { Sheets } = XLSX.read(bytes);
  return Object.values(Sheets).flatMap((sheet) => Object.values(sheet).map((cell: XLSX.CellObject) => cell.w ?? "")).join("\n");
}

test("the fonts have their whole names, and are bold when these say so", () => {
  const names = { "ABCDEF+DejaVuSans-Bold": "DejaVu Sans", "DejaVu-Sans": "DejaVu Sans", "Gill-Sans-Light": "Gill Sans", "TimesNewRomanPS-BoldMT": "Times New Roman", "HiraKakuProN-W3": "Hiragino Kaku Gothic ProN", "PingFangSC-Regular": "PingFang SC", "NotoSansDevanagari-Regula": "Noto Sans Devanagari", "SofiaPro-SemiBold": "Sofia Pro", "Lato-Black": "Lato", "ProximaNova-Extrabld": "Proxima Nova", "HiraginoSans-W6": "Hiragino Sans" };
  const [page] = readDocument(openPdf(anyLetters(Object.keys(names).map((name, row) => [60, 100 + 40 * row, 10, "Some words", name])))).pages;
  const styles = paragraphsOf(page!.blocks).flatMap(({ runs }) => runs.map((run) => run.style));
  expect(styles.map((style) => style.font)).toEqual(Object.values(names));
  expect(styles.flatMap((style, index) => (style.bold ? [Object.keys(names)[index]] : []))).toEqual(["ABCDEF+DejaVuSans-Bold", "TimesNewRomanPS-BoldMT", "SofiaPro-SemiBold", "Lato-Black", "ProximaNova-Extrabld", "HiraginoSans-W6"]);
});

test("the turned titles of a table are in their cells, and turned in Excel", async () => {
  const pdf = new mupdf.PDFDocument();
  const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const lines = [...[40, 100, 160, 220].map((x) => `${x} 500 m ${x} 640 l S`), ...[500, 520, 540, 560, 640].map((y) => `40 ${y} m 220 ${y} l S`)];
  const titles = [["Marsh", "Avenue"], ["18th", "Street"], ["Main", "Hall"]].flatMap((words, column) => words.map((word, line) => `BT /F 10 Tf 0 1 -1 0 ${68 + 60 * column + 12 * line} 566 Tm (${word}) Tj ET`));
  const times = [0, 1, 2].flatMap((row) => [0, 1, 2].map((column) => `BT /F 10 Tf ${55 + 60 * column} ${506 + 20 * row} Td (1${row}:${column}5) Tj ET`));
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: font } }, [...lines, ...titles, ...times].join("\n")));
  const bytes = pdf.saveToBuffer("").asUint8Array().slice();
  expect(inside((await convert("pdf-to-csv", "times", bytes)).files[0]!)).toMatch(/^"Marsh\nAvenue","18th\nStreet","Main\nHall"\r\n12:05/);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await convert("pdf-to-excel", "times", bytes)).files[0]!.bytes as never);
  const { value, alignment } = book.worksheets[0]!.getCell("A1");
  expect([value, alignment.textRotation]).toEqual(["Marsh\nAvenue", 90]);
  expect(book.worksheets[0]!.rowCount).toBe(4);
});

test.each([
  ["runs in a spreadsheet, and gets a quote mark", "'", ['=HYPERLINK("http://evil.test","x")', "=1+1", " =1+1", "@SUM(1+1)", "+1+cmd|X", "-2+3+cmd|' /C calc'!A0", "-SUM(A1:A9)", "-A1", "\uff1d1+1"]],
  ["is a number or a sign, and stays", "", ["-12,50", "+1 234.50 €", "-1\u202f234,50\u00a0€", "-$1,234.50", "- 12.00 CHF", "-EUR 12.00", "-", "--", "+/-", "+33 6 12 34 56 78", "+33 (0)6 12 34 56 78", "-5 %", "-3 °C", "-1.2E-05", "01/02/2026", "2026-02-01", "12,50-"]],
])("a cell that %s", async (_, before, values) => {
  const read = (bytes: Uint8Array): string[] => readCsv(new TextDecoder().decode(bytes)).map(([cell]) => cell!);
  expect(read(writeCsv(values.map((value) => [value, "word"]), "comma"))).toEqual(values.map((value) => before + value));
  const shown = values.filter((value) => /^[ -&*-~]+$/.test(value) && value.trim() === value && value.length < 20).slice(0, 4); // what a plain font can write
  const pdf = new mupdf.PDFDocument();
  const lines = [40, 200, 360].map((x) => `${x} 500 m ${x} ${500 + 20 * shown.length} l S`).concat([...shown, ""].map((_, row) => `40 ${500 + 20 * row} m 360 ${500 + 20 * row} l S`));
  const texts = shown.flatMap((value, row) => [[44, value], [204, "word"]].map(([x, words]) => `BT /F 9 Tf ${x} ${486 + 20 * (shown.length - row)} Td (${words}) Tj ET`));
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin") } }, [...lines, ...texts].join("\n")));
  expect(read((await convert("pdf-to-csv", "cells", pdf.saveToBuffer("").asUint8Array().slice())).files[0]!.bytes)).toEqual(shown.map((value) => before + value));
});

test.each([
  ["x;=cmd|'/C calc'!A0", "x;'=cmd|'/C calc'!A0"], ["x,=1+1", "x,'=1+1"], ["x\t=1+1", "x\t'=1+1"], ["+1\n=1+1", "'+1\n'=1+1"], ["12;+1+cmd|X", "12;'+1+cmd|X"], ['x;"=1+1"', "x;'\"=1+1\""],
  ["1;-2", "1;-2"], ["-12,50 €", "-12,50 €"], ["Paris, +33 6 12 34 56 78", "Paris, +33 6 12 34 56 78"], ["a@b.fr, c@d.fr", "a@b.fr, c@d.fr"], ["a = b; c-d", "a = b; c-d"],
])("a formula behind another separator gets its own quote mark: %j", (value, expected) => {
  for (const separator of ["comma", "semicolon"]) expect(readCsv(`sep=${separator === "comma" ? "," : ";"}\n${new TextDecoder().decode(writeCsv([["a", value]], separator))}`)).toEqual([["a", expected]]);
});

test("a thin outline drawn as a filled ring is an outline, not a dark box", () => {
  const pdf = new mupdf.PDFDocument();
  const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const ring = "0.1 g 100 500 m 300 500 l 300 600 l 100 600 l 100 500 l 100.2 500.2 l 100.2 599.8 l 299.8 599.8 l 299.8 500.2 l 100.2 500.2 l h f";
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: font } }, `${ring} BT /F 10 Tf 120 560 Td (A note in a box) Tj 0 -14 Td (on two lines) Tj ET`));
  const [box] = readDocument(pdf).pages[0]!.blocks;
  expect(box!.kind === "table" && [box!.frame, box!.cells[0]!.fill, box!.cells[0]!.borders.top?.color]).toEqual([true, undefined, "#1a1a1a"]);
});

test.each([["to the sides of its page", 0], ["to its bottom", 36]])("a cover with a color %s stays on one page in Word, without the footer of the others", async (_, side) => {
  const pdf = new mupdf.PDFDocument();
  const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const text = (x: number, y: number, size: number, words: string): string => `0 g BT /F ${size} Tf ${x} ${y} Td (${words}) Tj ET`;
  const pages = [`0.2 0.4 0.8 rg 0 370 595 472 re f 0.9 g ${side} 0 ${595 - 2 * side} 370 re f ${text(40, 600, 40, "User guide")} ${text(40, 80, 12, "June 2026")}`, ...["Settings", "Results"].map((title, index) => `${PROSE.match(/.{1,80}( |$)/g)!.map((line, row) => text(60, 700 - 14 * row, 11, line)).join(" ")} ${text(400, 36, 8, title)} ${text(540, 36, 8, String(index + 2))}`)];
  for (const content of pages) pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: font } }, content));
  const bytes = pdf.saveToBuffer("").asUint8Array().slice();
  expect(readDocument(openPdf(bytes)).pages.map((page) => paragraphsOf(page.footer).map(plain))).toEqual([[], ["Settings\t2"], ["Results\t3"]]);
  const parts = unzipSync((await convert("pdf-to-word", "guide", bytes)).files[0]!.bytes), document = strFromU8(parts["word/document.xml"]!);
  expect([document.split("<w:tbl>").length - 1, document.split("<wp:anchor").length - 1]).toEqual([0, 2]);
  const footers = [...document.matchAll(/<w:footerReference [^>]*r:id="(\w+)"/g)].map(([, id]) => new RegExp(`Id="${id}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${id}"`).exec(strFromU8(parts["word/_rels/document.xml.rels"]!))!.slice(1).join(""));
  expect(footers.map((name) => strFromU8(parts[`word/${name}`]!).replace(/<[^>]+>/g, ""))).toEqual(["", expect.stringContaining("Settings"), expect.stringContaining("Results")]); // an empty one, or Word shows the one before
  expect(document).not.toContain("<w:pPr><w:sectPr>"); // an empty line after a table, that has no room
});

test("a text on a color at the bottom of a page is its footer in Word", async () => {
  const parts = unzipSync((await convert("pdf-to-word", "leaflet", drawnPages([write(60, 700, "Bring your toaster and your bike."), "0.1 0.2 0.3 rg 0 0 595 36 re f 1 g BT /F 9 Tf 60 14 Td (Old Fire Station) Tj ET"]))).files[0]!.bytes);
  expect(["document", "footer1"].map((name) => ["Old Fire Station", 'fill="1a334d"'].map((text) => strFromU8(parts[`word/${name}.xml`]!).includes(text)))).toEqual([[false, false], [true, true]]);
});

/** A table with a box in each cell: colored, outlined, or two in one. Under it a form, an outlined box whose lines inside do not go to its bottom, with texts across its edges. */
function boxesInCells(): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const text = (x: number, y: number, words: string): string => `0 g BT /F 10 Tf ${x} ${y} Td (${words}) Tj ET`;
  const lines = [...[40, 200, 360, 520].map((x) => `${x} 600 m ${x} 780 l S`), ...[600, 660, 720, 780].map((y) => `40 ${y} m 520 ${y} l S`)];
  const colored = [0, 1, 2].flatMap((row) => [0, 1].map((column) => `0.9 0.9 1 rg ${45 + 160 * column} ${604 + 60 * row} 150 52 re f ${text(60 + 160 * column, 626 + 60 * row, `Stop ${"ABCDEF"[2 * row + column]} at 1${row}:${column}5`)}`));
  const outlined = `370 610 140 40 re S ${text(380, 632, "Only on")} ${text(380, 618, "weekdays")} 0.9 1 0.9 rg 365 665 70 50 re 445 665 70 50 re f ${text(370, 690, "Quay left")} ${text(450, 690, "Quay right")} ${text(370, 750, "Plain")}`;
  const form = `40 400 480 120 re S 40 490 m 520 490 l S 40 460 m 520 460 l S 180 520 m 180 460 l S 360 520 m 360 460 l S ${text(50, 500, "Date")} ${text(190, 500, "To")} ${text(370, 500, "From")} ${text(50, 440, "Message")} ${text(250, 517.1, "Caption")} ${text(8, 474, "Outer words inside")}`;
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: font } }, [...lines, ...colored, outlined, form].join("\n")));
  return pdf.saveToBuffer("").asUint8Array().slice();
}

test("a color that fills most of a cell is the color of the cell, and an outlined form keeps its lines", () => {
  const layout = readDocument(openPdf(boxesInCells())), [table, form] = tablesOf(layout.pages[0]!.blocks);
  expect([table!.cells[0]!.fill, table!.cells[0]!.blocks.map((block) => block.kind)]).toEqual(["#e5e5ff", ["paragraph"]]);
  expect(form!.cells.filter((cell) => cell.row === 0).map((cell) => paragraphsOf(cell.blocks).map(plain).join())).toEqual(["Date", "To", "From"]);
});

test.each(["report", "slides", "boxes in cells"])("the slides of %s follow the standard", async (name) => {
  const { files } = await convert("pdf-to-powerpoint", "file", name === "boxes in cells" ? boxesInCells() : fixture(name));
  const parts = unzipSync(files[0]!.bytes), read = (part: string): string => strFromU8(parts[part]!);
  for (const slide of Object.keys(parts).filter((part) => /slides\/slide\d+\.xml$/.test(part))) for (const [paragraph] of read(slide).matchAll(/<a:p>[^]*?<\/a:p>/g)) {
    // At most one description of the paragraph, before its texts.
    expect(paragraph.replace(/<a:(pPr|r|endParaRPr)\b(?:[^>]*\/>|[^]*?<\/a:\1>)/g, "$1 ")).toMatch(/^<a:p>\s*(pPr )?\s*((r|<a:br\/>)\s*)*(endParaRPr )?\s*<\/a:p>$/);
  }
  for (const [, part] of read("[Content_Types].xml").matchAll(/PartName="\/([^"]+)"/g)) expect(Object.keys(parts)).toContain(part);
  expect(read("ppt/presentation.xml")).toMatch(/<\/p:sldMasterIdLst><p:notesMasterIdLst>.*<\/p:notesMasterIdLst><p:sldIdLst>/);
});

test.each(["chrome", "columns", "invoice", "latex", "report", "slides", "a statement", "Arabic", "boxes in cells"])("no word of %s is lost without a note", async (name) => {
  const made: Record<string, () => Uint8Array> = { "a statement": statement, Arabic: arabic, "boxes in cells": boxesInCells };
  const bytes = made[name]?.() ?? fixture(name);
  const pdf = openPdf(bytes);
  const pages = Array.from({ length: pdf.countPages() }, (_, page) => pdf.loadPage(page).toStructuredText("preserve-whitespace").asText());
  // Words cut at the end of a line are whole again in the results.
  const expected = Map.groupBy(wordsIn(pages.join("\n").replace(/\p{L}+[-\u00ad\u2010]\s*\n\s*\p{L}+/gu, " ")), (word) => word);
  for (const tool of ["pdf-to-text", "pdf-to-csv", "pdf-to-excel", "pdf-to-word", "pdf-to-powerpoint"]) {
    if (tool === "pdf-to-csv" && ["columns", "latex", "Arabic"].includes(name)) continue; // they have no table
    const { files, notes } = await convert(tool, "file", bytes, { sheets: "page" });
    const said = notes!.join("\n"), found = Map.groupBy(wordsIn(files.map((file) => shown(tool, file)).join("\n")), (word) => word);
    if (said.includes("only the tables are in the result")) continue;
    // Word and PowerPoint number their lists and Word its pages by themselves, and the note about page numbers shows only the first one.
    const excused = (word: string): boolean => wordsIn(said).includes(word) || (/word|powerpoint/.test(tool) ? /^\d$/.test(word) || pages.every((page) => wordsIn(page).includes(word)) : said.includes("come back") && Number(word) <= pages.length);
    const missing = [...expected].filter(([word, all]) => (found.get(word)?.length ?? 0) < all.length && !excused(word));
    expect(missing.map(([word, all]) => `${tool}: ${word} ${found.get(word)?.length ?? 0}/${all.length}`)).toEqual([]);
  }
});

test.each<[string, string[]]>([["auto", ["Pages 1 to 3"]], ["page", ["Page 1", "Page 2", "Page 3"]], ["one", ["PDF"]]])("the sheets of a bank statement: %s", async (sheets, names) => {
  const { files } = await convert("pdf-to-excel", "statement", statement(true), { sheets });
  expect([...inside(files[0]!).matchAll(/<sheet [^>]*?name="([^"]+)"/g)].map(([, name]) => name)).toEqual(names);
});

test.each([false, true])("a table without lines keeps its rows and its columns from page to page, with titles on each: %s", async (isTitled) => {
  const { files, notes } = await convert("pdf-to-csv", "statement", statement(isTitled));
  expect(notes!.filter((note) => note.includes("are written once: “Date”, “Description”, “Paid out”")).length).toBe(isTitled ? 1 : 0);
  expect(files).toHaveLength(1);
  const rows = inside(files[0]!).trim().split("\r\n");
  expect(rows).toHaveLength(80);
  expect([rows[0], rows[37], rows[39], rows[79]]).toEqual(["Date,Description,Paid out,Paid in,Balance", '09 Nov 2026,Card payment SHOP 0042,259.47,,"2,137.11"', '11 Nov 2026,Salary ACME LTD,,"2,450.00","4,139.11"', '23 Nov 2026,Salary ACME LTD,,"2,450.00","8,179.11"']);
});

const PROSE = "The committee recommended straightforward improvements to neighbourhood infrastructure, although representatives questioned the unprecedented administrative responsibilities of the council and asked for an independent examination of every contract signed since the beginning.";
/** A paragraph 250 points wide whose lines end at the same place, each word placed on its own. */
function justified(x: number, y: number): Placed[] {
  const face = new mupdf.Font("Helvetica");
  const long = (word: string): number => [...word].reduce((sum, letter) => sum + 10 * face.advanceGlyph(face.encodeCharacter(letter.codePointAt(0)!)), 0);
  const lines: string[][] = [[]];
  for (const word of PROSE.split(" ")) (long([...lines.at(-1)!, word].join(" ")) > 250 ? lines[lines.push([]) - 1]! : lines.at(-1)!).push(word);
  return lines.flatMap((words, row) => {
    const space = row === lines.length - 1 ? long(" ") : (250 - words.reduce((sum, word) => sum + long(word), 0)) / (words.length - 1);
    return words.map((word, at): Placed => [x + words.slice(0, at).reduce((sum, other) => sum + long(other) + space, 0), y + 12 * row, word]);
  });
}

const PRICES = (x: number, y: number): Placed[] => ["Tea", "Coffee", "Fresh juice", "Water"].flatMap((name, row): Placed[] => [[x, y + 16 * row, name], [x + 200, y + 16 * row, `${row + 2}.50`, "right"]]);
const CLAUSES: Placed[] = [
  [40, 100, "1.1"], [76, 100, "The supplier carries out the services described in the first schedule with"], [76, 114, "all the care of a professional."], [76, 134, "(a)"], [104, 134, "one report for each month;"],
  [76, 154, "(b)"], [104, 154, "one final report, with:"], [104, 174, "(i)"], [132, 174, "one summary of two pages;"], [104, 194, "(ii)"], [132, 194, "the figures."],
];
test.each<[text: string, texts: Placed[], expected: string, grid?: Grid, next?: Placed[]]>([
  ["an address above a table", [
    [40, 50, "Mr John Example"], [390, 50, "Account 00012345"], [40, 62, "12 Lilac Street"], [390, 62, "March 2026"], [40, 95, "Date"], [90, 95, "Label"], [410, 95, "Debit"], [490, 95, "Credit"], [90, 111, "Opening balance"], [555, 111, "1204.55", "right"],
    ...[["12.30", 479], ["30.07", 555], ["47.84", 479], ["65.61", 479]].flatMap(([amount, x], row): Placed[] => [[40, 127 + 16 * row, "01/03"], [90, 127 + 16 * row, "Card payment at the bakery on the main street of town"], [Number(x), 127 + 16 * row, String(amount), "right"]]),
  ], "Date\tLabel\tDebit\tCredit\n\tOpening balance\t\t1204.55\n01/03\tCard payment at the bakery on the main street of town\t12.30\t\n01/03\tCard payment at the bakery on the main street of town\t\t30.07\n"],
  ["the entries of a contents page", ["How do I find my route and my stop", "How much does it cost and how do I", "Where do I buy my pass for one year"].map((title, row): Placed => [72, 100 + 14 * row, `${title} ${".".repeat(60)} ${row + 2}`]), `How do I find my route and my stop ${".".repeat(60)} 2\n\nHow much does it cost and how do I ${".".repeat(60)} 3\n\n`],
  ["two lists of prices side by side", [...PRICES(40, 100), ...PRICES(320, 106)], "Tea\t2.50\nCoffee\t3.50\nFresh juice\t4.50\nWater\t5.50\n\nTea\t2.50\nCoffee\t3.50\n"],
  ["totals under a table", [
    ...["Item", "Window", "Door", "Lock"].flatMap((name, row): Placed[] => [[40, 100 + 16 * row, name], [420, 100 + 16 * row, row ? String(row) : "Qty", "right"], [429, 100 + 16 * row, row ? "120.50" : "Rate"], [555, 100 + 16 * row, row ? `${row}20.50` : "Total", "right"]]),
    [400, 172, "Total net"], [555, 172, "660.50", "right"], [400, 188, "Tax"], [555, 188, "132.10", "right"], [400, 204, "Total due"], [555, 204, "792.60", "right"],
  ], "Lock\t3\t120.50\t320.50\n\nTotal net\t660.50\nTax\t132.10\nTotal due\t792.60\n"],
  ["amounts between the two lines of their row", [
    [40, 100, "Date"], [120, 100, "Label"], [400, 100, "Debit", "right"], [500, 100, "Credit", "right"],
    ...["2.00", "80.19", "59.38", "38.57"].flatMap((amount, row): Placed[] => [[120, 118 + 30 * row, "Transfer from Dupont 0"], [40, 124 + 30 * row, "01/12/2026"], [row ? 400 : 500, 124 + 30 * row, amount, "right"], [120, 130 + 30 * row, "Reference 1000"]]),
  ], "Date\tLabel\tDebit\tCredit\n01/12/2026\tTransfer from Dupont 0 Reference 1000\t\t2.00\n01/12/2026\tTransfer from Dupont 0 Reference 1000\t80.19\t\n"],
  ["titles on the left and numbers on the right", [
    [40, 100, "Name"], [250, 100, "Base"], [330, 100, "Rate"], [410, 100, "Amount"], [490, 100, "Share"],
    ...["Basic salary", "Health", "Pension", "Night"].flatMap((name, row): Placed[] => [[40, 116 + 16 * row, name], ...(row ? [] : [[320, 116, "160.00", "right"]] as Placed[]), [400, 116 + 16 * row, `${row + 7}.30`, "right"], [480, 116 + 16 * row, `12${row}.00`, "right"], ...(row === 1 ? [[550, 132, "89.00", "right"]] as Placed[] : [])]),
  ], "Basic salary\t160.00\t7.30\t120.00\t\nHealth\t\t8.30\t121.00\t89.00\n"],
  ["totals in the columns of the table", [
    ...["Item", "Window", "Door"].flatMap((name, row): Placed[] => [[40, 100 + 18 * row, name], [420, 100 + 18 * row, row ? "120.50" : "Rate", "right"], [555, 100 + 18 * row, row ? `${row}20.50` : "Total", "right"]]),
    ...["Subtotal", "Tax", "Due"].flatMap((name, row): Placed[] => [[420, 149 + 13 * row, name, "right"], [555, 149 + 13 * row, `66${row}.50`, "right"]]),
  ], "Door\t120.50\t220.50\n\tSubtotal\t660.50\n\tTax\t661.50\n\tDue\t662.50\n"],
  ["a word that goes over the edge of its cell", [[42, 110, "Name"], [122, 110, "Date"], [42, 130, "Long names, Leni"], [125, 130, "20/05/2026"]], "Long names, Leni\t20/05/2026\n", [[40, 98], [80, 80], [18, 20]]],
  ["two justified columns", [...justified(40, 100), ...justified(301, 106)], `${PROSE}\n\n${PROSE}\n`],
  ["rows under two texts drawn over each other", [[40, 100, "Contract for the year 2026"], [60, 100, "DRAFT"], ...["1.50", "2.50", "4.50"].flatMap((amount, row): Placed[] => [[40, 116 + 16 * row, `Item number ${row + 1}`], [400, 116 + 16 * row, amount, "right"]])], "Item number 1\t1.50\nItem number 2\t2.50\n"],
  ["a table that goes on with a mark beside it", PRICES(40, 700), "Water\t5.50\n-\t\nTea\t2.50\n", undefined, [[31.5, 40, "-"], ...PRICES(40, 56)]],
  ["a table without lines between its rows", [[50, 112, "Item"], [300, 112, "Price", "right"], [400, 112, "Total", "right"], [50, 134, "Goods"], [50, 150, "Oak shelf"], [300, 150, "45.00", "right"], [400, 150, "90.00", "right"], [50, 166, "Discount"], [400, 166, "-10.00", "right"], [50, 182, "Steel bracket to hang a coat on"], [300, 182, "3.10", "right"], [400, 182, "37.20", "right"], [50, 194, "the wall"]], "Item\tPrice\tTotal\nGoods\t\t\nOak shelf\t45.00\t90.00\nDiscount\t\t-10.00\nSteel bracket to hang a coat on the wall\t3.10\t37.20\n", [[40, 98], [160, 110, 100], [20, 90]]],
  ["numbers close to the texts on their right, under titles on two lines", [[50, 100, "District"], [180, 94, "Saving", "right"], [180, 106, "per home", "right"], [186, 100, "Remark"], ...[["North", "312", "Long distances"], ["Centre", "1,188", "Mostly flats"], ["South", "254", ""]].flatMap(([name, saving, remark], row): Placed[] => [[50, 126 + 18 * row, name!], [180, 126 + 18 * row, saving!, "right"], [186, 126 + 18 * row, remark!]])], "District\tSaving per home\tRemark\nNorth\t312\tLong distances\nCentre\t1,188\tMostly flats\nSouth\t254\t\n"],
  ["prices and discounts that are not in each row", [[40, 100, "Item"], [200, 100, "Price", "right"], [246, 100, "Discount", "right"], [330, 100, "Total", "right"], ...[["Chair", "32.50", "", "32.50"], ["Guide", "12.00", "", "12.00"], ["Desk", "89.90", "10 %", "80.91"], ["Lamp", "250.00", "100 %", "0.00"]].flatMap(([name, price, discount, total], row): Placed[] => [[40, 120 + 18 * row, name!], [200, 120 + 18 * row, price!, "right"], [246, 120 + 18 * row, discount!, "right"], [330, 120 + 18 * row, total!, "right"]])], "Item\tPrice\tDiscount\tTotal\nChair\t32.50\t\t32.50\nGuide\t12.00\t\t12.00\nDesk\t89.90\t10 %\t80.91\nLamp\t250.00\t100 %\t0.00\n"],
  ["dates close to descriptions of nearly the same length", ["751.37", "1,482.74", "45.48", "776.85"].flatMap((amount, row): Placed[] => [[45, 100 + 15 * row, `11/0${row + 2}`], [76, 100 + 15 * row, `Debit card purchase - TRADER #1${row} SAN FRANCISCO CA`], [500, 100 + 15 * row, amount, "right"]]), "11/02\tDebit card purchase - TRADER #10 SAN FRANCISCO CA\t751.37\n11/03\t"],
  ["dates at little more than a space from descriptions", ["(751.37)", "(1,482.74)", "(45.48)", "(776.85)"].flatMap((amount, row): Placed[] => [[45, 100 + 15 * row, `11/0${row + 2}`], [73.7, 100 + 15 * row, `Debit card purchase - TRADER #1${row} SAN FRANCISCO CA`], [500, 100 + 15 * row, amount, "right"]]), "11/02\tDebit card purchase - TRADER #10 SAN FRANCISCO CA\t(751.37)\n11/03\t"],
  ["texts drawn twice at one place", [...PRICES(40, 100), ...PRICES(40.4, 100.4)], "Tea\t2.50\nCoffee\t3.50\nFresh juice\t4.50\nWater\t5.50\n"],
  ["a numbered list", ["1.", "2.", "3.", "4."].flatMap((marker, row): Placed[] => [[60, 100 + 14 * row, marker], [80, 100 + 14 * row, "The seller delivers the goods"]]), "1. The seller delivers the goods\n2. The seller delivers the goods\n3."],
  ["a list with degree signs", ["1\\260", "2\\260", "3\\260"].flatMap((marker, row): Placed[] => [[60, 100 + 16 * row, marker], [84, 100 + 16 * row, "The rent is paid each month"]]), "1° The rent is paid each month\n2° The rent is paid each month\n3°"],
  ["skills with the sign of their number under it, beside a text", [
    ...["English", "Spanish", "Excel", "Python"].flatMap((name, row): Placed[] => [[48, 170 + 30 * row, name], [281, 163 + 30 * row, `${9 - row}0`], [281, 177 + 30 * row, "%"]]),
    ...["2021 to 2026 Harbour Ltd, team of", "eight people and a budget of two million.", "2017 to 2021 Mill Studio, events for", "museums and for all of the schools."].map((line, row): Placed => [340, 162 + 12 * row + 12 * Number(row > 1), line]),
  ], "English\t90 %\nSpanish\t80 %\nExcel\t70 %\nPython\t60 %\n"],
  ["lines that end at the right", ["Number 1088", "Date 4 March 2026", "Due 3 April 2026"].map((text, row): Placed => [550, 100 + 12 * row, text, "right"]), "Number 1088\nDate 4 March 2026\nDue 3 April 2026\n"],
  ["words and what they mean", [["Household", "All people who live at one address and share a kitchen."], ["District", "Pipes that bring hot water from a central plant to many"], ["network", "buildings in the older parts of the city."], ["Visit", "One hour with an adviser, at home and free of charge."]].flatMap(([word, meaning], row): Placed[] => [[40, [100, 115, 126, 141][row]!, word!], [120, [100, 115, 126, 141][row]!, meaning!]]), "Household\tAll people who live at one address and share a kitchen.\nDistrict network\tPipes that bring hot water from a central plant to many buildings in the older parts of the city.\nVisit\tOne hour"],
  ["clauses with a number and lists", CLAUSES, "1.1\tThe supplier carries out the services described in the first schedule with all the care of a professional.\n\n(a) one report for each month;\n(b) one final report, with:\n  (i) one summary of two pages;\n  (ii) the figures.\n"],
])("the columns of %s are kept apart", async (_, texts, expected, grid, next) => {
  expect(inside((await convert("pdf-to-text", "file", place(next ? [texts, next] : [texts], grid))).files[0]!)).toContain(expected);
});

test("the number of a clause hangs before its lines in Word", async () => {
  const document = strFromU8(unzipSync((await convert("pdf-to-word", "contract", place([CLAUSES]))).files[0]!.bytes)["word/document.xml"]!);
  expect(document).toMatch(/w:hanging="720".*?>1\.1<.*?<w:tab\/>.*?>The supplier/s);
  expect(document).not.toContain("<w:tbl>");
});

test("Arabic is read from right to left, with its numbers, its brackets and its direction in Word", async () => {
  const line = "رقم لاعقد (نسخة) 2026.";
  expect(inside((await convert("pdf-to-text", "arabic", arabic())).files[0]!)).toBe(`${line}\n\nرقم 2026-06\n`);
  const document = inside((await convert("pdf-to-word", "arabic", arabic())).files[0]!);
  expect(document).toMatch(/<w:bidi\/>/);
  expect(document.replace(/<\/w:p>.*/s, "").replace(/<[^>]*>/g, "")).toContain(line);
});

test("a text read from the right starts at the right in Word, a title is in the middle, a line far below a list is not in it, and the items start at one place in PowerPoint", async () => {
  const at = (right: number, y: number, size: number, text: string): Parameters<typeof anyLetters>[0][number] => [right - [...text].reduce((sum, letter) => sum + (letter > "\u00ff" ? 1 : 0.5), 0) * size, y, size, [...text].reverse().join("")];
  const items = ["הכניסה חופשית", "נא להביא כרטיס", "יש חניה ליד הבית"].map((text, row) => at(535, 200 + 16 * row, 11, `• ${text}`));
  const texts = [at(389.5, 70, 16, "הודעה לשכנים"), at(535, 100, 11, "הספרייה תהיה סגורה ביום ראשון בגלל עבודות"), ...items, at(535, 262, 11, "לשאלות אפשר לפנות אלינו בכל יום")];
  const document = strFromU8(unzipSync((await convert("pdf-to-word", "notice", anyLetters(texts))).files[0]!.bytes)["word/document.xml"]!);
  const slide = strFromU8(unzipSync((await convert("pdf-to-powerpoint", "notice", anyLetters(texts))).files[0]!.bytes)["ppt/slides/slide1.xml"]!);
  expect(new Set(Array.from(slide.matchAll(/<a:pPr rtl="1"[^>]* marL="(\d+)" indent="-(\d+)"[^>]*>(?:(?!<\/a:pPr>)[^])*<a:buChar/g), ([, inset, hanging]) => Math.round((Number(inset) - Number(hanging)) / 12700)))).toEqual(new Set([0]));
  const list = /<a:off x="(\d+)"[^>]*><a:ext cx="(\d+)"(?:(?!<\/p:sp>)[^])*<a:buChar/.exec(slide.split("<p:sp>").find((shape) => shape.includes("<a:buChar"))!)!;
  expect((Number(list[1]) + Number(list[2])) / 12700).toBeCloseTo(535, 0);
  expect(document.match(/<w:p>.*?<\/w:p>/gs)!.map((paragraph) => [/<w:jc w:val="(\w+)"/.exec(paragraph)?.[1], /<w:numPr>/.test(paragraph), paragraph.replace(/<[^>]*>/g, "")])).toEqual([
    ["center", false, "הודעה לשכנים"], ["left", false, "הספרייה תהיה סגורה ביום ראשון בגלל עבודות"], ["left", true, "הכניסה חופשית"], ["left", true, "נא להביא כרטיס"], ["left", true, "יש חניה ליד הבית"], ["left", false, "לשאלות אפשר לפנות אלינו בכל יום"],
  ]);
});

/** "Hello", which the file says to read as "Bonjour". */
const spoken = (): Uint8Array => writePdf({
  1: "<</Type/Catalog/Pages 2 0 R>>", 2: "<</Type/Pages/Count 1/Kids[3 0 R]>>", 3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 600]/Resources<</Font<</F 5 0 R>>>>/Contents 4 0 R>>",
  4: ["", "/Span <</ActualText(Bonjour)>> BDC BT /F 20 Tf 20 500 Td (Hello) Tj ET EMC"], 5: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
});

test.each([["slides", false], ["macos", false], ["a text to be read in another way", true]])("PDF/A keeps the letters of %s, or says that it does not", async (name, changed) => {
  const bytes = name.includes(" ") ? spoken() : fixture(name);
  const { files, notes } = await (await pdfOps["pdf-to-pdfa"]!())([{ name: "file.pdf", bytes }], { level: "2" }, { progress: () => {} });
  const read = (pdf: Uint8Array): string => openPdf(pdf).loadPage(name === "slides" ? 1 : 0).toStructuredText("preserve-whitespace").asText();
  if (changed) expect(read(files[0]!.bytes)).toContain("Hello");
  else expect(read(files[0]!.bytes).split(/\s+/)).toEqual(read(bytes).split(/\s+/));
  expect(notes!.some((note) => note.includes("page 1 look the same, but searching"))).toBe(changed);
});

test("in Markdown, the bars beside a table leave no empty column, and two lines side by side are one", async () => {
  const drawn = [...[["Metal", "Found"], ["Zinc", "11.8"], ["Copper", "0.9"], ["Sodium", "141"]].flatMap(([name, found], row) => [write(60, 700 - 18 * row, name!), write(160, 700 - 18 * row, found!), ...(row ? [`0.8 0.9 0.8 rg 250 ${700 - 18 * row} 110 8 re f 0.8 0.2 0.2 rg ${270 + 20 * row} ${701 - 18 * row} 6 6 re f`] : [])]), "0.5 w 60 560 m 260 560 l S 320 560 m 520 560 l S", write(60, 546, "For the mine")];
  const text = inside((await convert("pdf-to-markdown", "metals", drawnPages(drawn))).files[0]!);
  expect(text).toMatch(/^\| Metal \| Found \|\n[^]*\| Sodium \| 141 \|\n\n---\n\nFor the mine/);
});

test("on a page of Hebrew, a line with more Latin letters is read from the right too, and lines that start with their names are apart", async () => {
  const drawn = (right: number, y: number, text: string): Parameters<typeof anyLetters>[0][number] => [right - [...text].reduce((sum, letter) => sum + (letter > "\u00ff" ? 1 : 0.5), 0) * 11, y, 11, text];
  const turned = (text: string): string => [...text].reverse().join("");
  const lines = [turned("הספרייה תהיה סגורה ביום ראשון בגלל עבודות"), `)Whole wheat( ${turned("קמח מלא")}`, `www.example.org !${turned("תודה רבה")}`];
  const names = [`14 ,${turned("רחוב הירקון")} :${turned("לכבוד")}`, `14.01.2027 :${turned("תאריך")}`];
  const bytes = anyLetters([...lines.map((text, row) => drawn(535, 100 + 40 * row, text)), ...names.map((text, row) => drawn(535, 300 + 14 * row, text)), drawn(300, 400, "Thank you for all")]);
  expect(paragraphsOf(readDocument(openPdf(bytes)).pages[0]!.blocks).map((paragraph) => [paragraph.rtl, plain(paragraph)])).toEqual([
    [true, "הספרייה תהיה סגורה ביום ראשון בגלל עבודות"], [true, "קמח מלא (Whole wheat)"], [true, "תודה רבה! www.example.org"], [true, "לכבוד: רחוב הירקון, 14\nתאריך: 14.01.2027"], [undefined, "Thank you for all"],
  ]);
});

test("on a page of Hebrew, years are read from the right, and the bullets at the right of a list, or before a Hebrew word, are kept", () => {
  const turned = (text: string): string => [...text].reverse().join("");
  const at = (right: number, y: number, text: string): Parameters<typeof anyLetters>[0][number] => [right - [...text].reduce((sum, letter) => sum + (letter > "\u00ff" ? 1 : 0.5), 0) * 10, y, 10, text];
  const items = [turned("עברית"), "English (C1)", "Français"], y = (row: number): number => 842 - 297 - 14 * row;
  const dots = items.map((_, row) => ` 520 ${y(row)} m 520 ${y(row) + 2.7} 525 ${y(row) + 2.7} 525 ${y(row)} c 525 ${y(row) - 2.7} 520 ${y(row) - 2.7} 520 ${y(row)} c f`).join("");
  const bytes = anyLetters([at(535, 100, turned("מתרגמת ועורכת מאז שנת אלפיים וחמש עשרה")), at(535, 140, "2026 - 2020"), ...items.map((text, row) => at(510, 300 + 14 * row, text))], "Title", dots);
  const paragraphs = paragraphsOf(readDocument(openPdf(bytes)).pages[0]!.blocks);
  expect(paragraphs.slice(1).map((paragraph) => [paragraph.rtl, paragraph.list?.marker, plain(paragraph)])).toEqual([
    [true, undefined, "2020 - 2026"], [true, "•", "עברית"], [true, "•", "English (C1)\u200e"], [true, "•", "Français"],
  ]);
  const mixed = anyLetters([[60, 60, 10, "Words that go from one language to another"], ...[`${turned("ספר")}: a book`, "table"].map((text, row): Parameters<typeof anyLetters>[0][number] => [60, 100 + 14 * row, 10, `• ${text}`])]);
  expect(paragraphsOf(readDocument(openPdf(mixed)).pages[0]!.blocks).slice(1).map((paragraph) => [paragraph.list?.marker, Math.round(paragraph.indent)])).toEqual([["•", -15], ["•", -15]]);
});

test("on a page of Hebrew, a line under one without letters, or under the end of a short sentence, does not go on with it, and one under a full line does", async () => {
  const drawn = (y: number, text: string, shown = [...text].reverse().join("")): Parameters<typeof anyLetters>[0][number] => [535 - [...text].reduce((sum, letter) => sum + (letter > "\u00ff" ? 1 : 0.5), 0) * 10, y, 10, shown];
  const long = "מחר נפתח את הספרייה בשעה תשע בבוקר ונסגור אותה.", bytes = anyLetters([
    drawn(60, long), drawn(76, "גם בערב."), drawn(120, "0".repeat(26), "0170 555 03 / 0170 555 054"), drawn(136, "45.00-", "45.00-"), drawn(152, "12", "12"),
    drawn(200, "התשובה של כולם היא כן."), drawn(216, "השאלה היא מתי."), drawn(232, "מחר."),
  ]);
  expect(inside((await convert("pdf-to-text", "lines", bytes)).files[0]!).trim().split(/\n+/)).toEqual([`${long} גם בערב.`, "054 555 0170 / 03 555 0170", "-45.00", "12", "התשובה של כולם היא כן.", "השאלה היא מתי.", "מחר."]);
});

test("short lines are not joined to the paragraph under them, whose lines are closer to each other", () => {
  const lines = ["Wear old shoes.", "No bikes.", "Open - 9 to 6", "The mill behind the church opens at eight in the morning, and the last guests go out when", "the clock rings at five. Nobody has to pay, but a small box stands by the door for those who", "want to give something for the roof."];
  const [page] = readDocument(openPdf(drawnPages([lines.map((line, index) => write(60, [700, 683, 666, 649, 637, 625][index]!, line)).join(" ")]))).pages;
  expect(paragraphsOf(page!.blocks).map(plain)).toEqual([lines.slice(0, 3).join("\n"), lines.slice(3).join(" ")]);
});

test.each([
  ["days typed from the right", ["17:00 - 9:00", "20:00 - 8:00", "23:00 - 12:00"], ["9:00 - 17:00", "8:00 - 20:00", "12:00 - 23:00"]],
  ["days beside a night", ["20:00 - 8:00", "8:00 - 20:00", "6:00 - 22:00"], ["8:00 - 20:00", "8:00 - 20:00", "6:00 - 22:00"]],
  ["days typed from the left", ["9:00 - 17:00", "8:00 - 20:00", "22:00 - 6:00"], ["9:00 - 17:00", "8:00 - 20:00", "6:00 - 22:00"]],
])("on a page of Hebrew, a range has its earlier end first whatever the others of its table are: %s", async (_, shown, expected) => {
  const drawn = (right: number, y: number, text: string): Parameters<typeof anyLetters>[0][number] => [right - [...text].reduce((sum, letter) => sum + (letter > "\u00ff" ? 1 : 0.5), 0) * 10, y, 10, /[\u0590-\u05ff]/.test(text) ? [...text].reverse().join("") : text];
  const names = ["יום ראשון", "יום שני", "יום שלישי"], edges = [540, 440, 320];
  const grid = [...[0, 1, 2, 3].map((row) => `320 ${656 - 30 * row} m 540 ${656 - 30 * row} l S`), ...edges.map((x) => `${x} 656 m ${x} 566 l S`)].join(" ");
  const bytes = anyLetters([drawn(535, 60, "השעות של כל אחד מימי השבוע"), ...shown.flatMap((hours, row) => [drawn(530, 205 + 30 * row, names[row]!), drawn(430, 205 + 30 * row, hours)])], "Title", ` 0.5 w ${grid}`);
  expect(inside((await convert("pdf-to-text", "hours", bytes)).files[0]!).trim().split("\n").slice(-3)).toEqual(expected.map((hours, row) => `${names[row]}\t${hours}`));
});

/** What a page of Hebrew shows from left to right, what it says on a line of its own, after a text in Hebrew, and in a cell, where the direction is known only from the numbers. */
const SHOWN: [what: string, shown: string, line: string, cell: string][] = [
  ["telephone", "0170 555 3 972+", "+972 3 555 0170", "+972 3 555 0170"], ["telephone of the country", "03-555-0170", "03-555-0170", "03-555-0170"],
  ["negative", "45.00-", "-45.00", "45.00-"], ["amount after its sign", "218.00 ₪", "₪ 218.00", "218.00 ₪"], ["amount before its sign", "₪ 218.00", "218.00 ₪", "₪ 218.00"],
  ["score", "3 - 5", "5 - 3", "3 - 5"], ["subtraction", "30 - 100", "100 - 30", "30 - 100"], ["amounts", "900 - 1,500", "1,500 - 900", "900 - 1,500"], ["percentage", "15%", "15%", "15%"],
  ["article", "12-345-6", "12-345-6", "12-345-6"], ["date", "14/01/2027", "14/01/2027", "14/01/2027"], ["dates", "14/01/2027 - 01/02/2026", "01/02/2026 - 14/01/2027", "01/02/2026 - 14/01/2027"],
  ["hour", "9:30", "9:30", "9:30"], ["hours", "17:00 - 9:00", "9:00 - 17:00", "9:00 - 17:00"], ["years", "2026 - 2020", "2020 - 2026", "2020 - 2026"],
];
test("numbers alone on a line and in the cells of a page of Hebrew are stored in the order of reading, whatever stands above them", async () => {
  const wide = (text: string): number => [...text].reduce((sum, letter) => sum + (letter > "\u00ff" ? 1 : 0.5), 0) * 10;
  const drawn = (right: number, y: number, text: string): Parameters<typeof anyLetters>[0][number] => [right - wide(text), y, 10, /[\u0590-\u05ff]/.test(text) ? [...text].reverse().join("") : text];
  const intro = drawn(535, 60, "מספרים שונים אחרי שורה של טקסט רגיל בעברית");
  const alone = anyLetters([intro, ...SHOWN.map(([, shown], row) => drawn(535, 100 + 40 * row, shown))]);
  const names = SHOWN.map((_, row) => `שורה ${"אבגדהוזחטיכלמנס"[row]}`), y = (row: number): number => 842 - 186 - 30 * row;
  const grid = [...Array.from({ length: SHOWN.length + 1 }, (_, row) => `200 ${y(row)} m 540 ${y(row)} l S`), ...[200, 440, 540].map((x) => `${x} ${y(0)} m ${x} ${y(SHOWN.length)} l S`)].join(" ");
  const table = anyLetters([intro, ...SHOWN.flatMap(([, shown], row) => [drawn(530, 205 + 30 * row, names[row]!), drawn(430, 205 + 30 * row, shown)])], "Title", ` 0.5 w ${grid}`);
  const wordOf = async (bytes: Uint8Array): Promise<string[]> => Array.from(strFromU8(unzipSync((await convert("pdf-to-word", "numbers", bytes)).files[0]!.bytes)["word/document.xml"]!).matchAll(/<w:p>.*?<\/w:p>/gs), ([paragraph]) => Array.from(paragraph.matchAll(/<w:t[^>]*>([^<]*)/g), ([, text]) => text).join("")).filter(Boolean).slice(1);
  const { default: ExcelJS } = await import("exceljs");
  const cellsOf = async (bytes: Uint8Array): Promise<unknown[][]> => {
    const book = new ExcelJS.Workbook(), rows: unknown[][] = [];
    await book.xlsx.load((await convert("pdf-to-excel", "numbers", bytes)).files[0]!.bytes as never);
    book.worksheets[0]!.eachRow((row) => rows.push((row.values as unknown[]).slice(1)));
    return rows.slice(1);
  };
  const lines = async (tool: string, bytes: Uint8Array): Promise<string[]> => inside((await convert(tool, "numbers", bytes)).files[0]!).replace("\ufeff", "").split(/\r?\n/).filter(Boolean);
  expect(await cellsOf(alone)).toEqual(SHOWN.map(([, , line]) => [line]));
  const stored = new Map<string, unknown>([["15%", 0.15], ["14/01/2027", new Date("2027-01-14")]]);
  expect(await cellsOf(table)).toEqual(SHOWN.map(([, , , cell], row) => [names[row], stored.get(cell) ?? cell]));
  expect((await lines("pdf-to-text", alone)).slice(1)).toEqual(SHOWN.map(([, , line]) => line));
  expect(await wordOf(alone)).toEqual(SHOWN.map(([, , line]) => line));
  expect((await lines("pdf-to-text", table)).slice(1)).toEqual(SHOWN.map(([, , , cell], row) => `${names[row]}\t${cell}`));
  expect(await lines("pdf-to-csv", table)).toEqual(SHOWN.map(([, , , cell], row) => `${names[row]},${cell.includes(",") ? `"${cell}"` : cell}`));
  expect(await wordOf(table)).toEqual(SHOWN.flatMap(([, , , cell], row) => [names[row], cell]));
});

test.each([
  ["an English page", ["Words and their scores in this team", "They won in the spring and in the autumn"], [["שלום", "5-3"], ["בית", "4-1"], ["open", "2-2"]], "שלום\t5-3\nבית\t4-1\nopen\t2-2", false, "שלום"],
  ["a Hebrew page", ["מתרגמת ועורכת מאז שנת אלפיים", "עבדה בבית הוצאה קטן ליד הים"], [["12.50", "Milk"], ["8.00", "Bread"], ["3.20", "Tea"]], "Milk\t12.50\nBread\t8.00\nTea\t3.20", true, "Milk"],
  ["a Hebrew page, all in English,", ["מתרגמת ועורכת מאז שנת אלפיים", "עבדה בבית הוצאה קטן ליד הים"], [["Milk", "white"], ["Bread", "brown"], ["Tea", "green"]], "Milk\twhite\nBread\tbrown\nTea\tgreen", false, "Milk"],
])("a table on %s has its columns in the right direction, also in a sheet", async (_, texts, rows, expected, rtl, first) => {
  const drawn = (x: number, y: number, text: string): Parameters<typeof anyLetters>[0][number] => [x, y, 10, /[\u0590-\u05ff]/.test(text) ? [...text].reverse().join("") : text];
  const grid = [...[0, 1, 2, 3].map((row) => `56 ${656 - 20 * row} m 300 ${656 - 20 * row} l S`), ...[56, 180, 300].map((x) => `${x} 656 m ${x} 596 l S`)].join(" ");
  const bytes = anyLetters([...texts.map((text, row) => drawn(60, 60 + 40 * row, text)), ...rows.flatMap((row, index) => row.map((text, column) => drawn([60, 220][column]!, 200 + 20 * index, text)))], "Title", ` 0.5 w ${grid}`);
  expect(inside((await convert("pdf-to-text", "scores", bytes)).files[0]!)).toContain(expected);
  const { default: ExcelJS } = await import("exceljs"), book = new ExcelJS.Workbook();
  const { bytes: xlsx } = (await convert("pdf-to-excel", "scores", bytes)).files[0]!;
  await book.xlsx.load(xlsx as never);
  const [sheet] = book.worksheets, column = (sheet!.getSheetValues() as unknown[][]).find((row) => row?.includes(first))!.indexOf(first);
  expect([strFromU8(unzipSync(xlsx)["xl/worksheets/sheet1.xml"]!).includes('rightToLeft="1"'), column]).toEqual([rtl, 1]);
  const [ods] = (await convert("pdf-to-ods", "scores", bytes)).files;
  expect(strFromU8(unzipSync(ods!.bytes)["content.xml"]!)).toContain(`style:writing-mode="${rtl ? "rl" : "lr"}-tb"`);
});

test("dots of several colors one under the other keep them, bars beside cards and texts are kept, and a strip along the page is only drawn", async () => {
  const round = (x: number, y: number): string => `${x} ${y + 3} m ${x} ${y + 6} ${x + 6} ${y + 6} ${x + 6} ${y + 3} c ${x + 6} ${y} ${x} ${y} ${x} ${y + 3} c f`;
  const states = [["Gym", "high", "0.8 0.1 0.1"], ["House", "fair", "0.9 0.6 0"], ["Shed", "good", "0.1 0.7 0.3"]];
  const drawn = ["0.4 0.1 0.2 rg 0 100 10 742 re f 0.9 0.95 1 rg 60 760 160 40 re f", "0.1 0.5 0.7 RG 3 w 60 760 m 60 800 l S 2 w 60 500 m 60 512 l S", write(70, 776, "38 tons"), write(68, 503, "The cheapest is the one that you do not use."),
    "0.8 G 0.5 w", ...states.flatMap(([name, state, color], row) => [write(64, 700 - 20 * row, name!), write(300, 700 - 20 * row, state!), `${color} rg ${round(286, 700 - 20 * row)}`, `60 ${694 - 20 * row} m 400 ${694 - 20 * row} l S`])];
  const layout = readDocument(openPdf(drawnPages(drawn))), [page] = layout.pages;
  expect(paragraphsOf(page!.blocks).flatMap(({ list, runs }) => (runs[0]!.text.startsWith("●") ? [[list, runs[0]!.style.color]] : []))).toEqual([[undefined, "#cc1a1a"], [undefined, "#e59900"], [undefined, "#1ab24d"]]);
  const { default: ExcelJS } = await import("exceljs"), book = new ExcelJS.Workbook(), colored: unknown[] = [];
  await book.xlsx.load((await convert("pdf-to-excel", "states", drawnPages(drawn))).files[0]!.bytes as never);
  book.worksheets[0]!.eachRow((row) => row.eachCell(({ value }) => {
    if (value && typeof value === "object" && "richText" in value) colored.push(value.richText.map(({ text, font }) => [text, font?.color?.argb]));
  }));
  expect(colored).toEqual([["high", "FFCC1A1A"], ["fair", "FFE59900"], ["good", "FF1AB24D"]].map(([name, color]) => [["● ", color], [name, "FF000000"]]));
  expect(page!.blocks.flatMap((block) => (block.kind === "table" && block.frame ? [block.cells[0]!.borders.left?.color] : []))).toEqual(["#1a80b2"]);
  expect(page!.backdrop.map(({ box }) => Math.round(box[2] - box[0])).toSorted((a, b) => a - b)).toEqual([2, 10]);
  expect(page!.blocks.some((block) => block.kind === "columns" || block.kind === "picture")).toBe(false);
});

test("a mark larger than its item raises no text, and the small digits that a font has for notes are raised", () => {
  const [page] = readDocument(openPdf(drawnPages(["BT /F 12 Tf 60 700 Td (\\(i\\)) Tj /F 10 Tf ( ) Tj 18 2 Td (lights off at ten) Tj ET", write(60, 660, "On the 11 of May we counted 31 lamps."), "BT /F 10 Tf 60 620 Td (See the plan.) Tj 45 Tz (1) Tj ET"]))).pages;
  const paragraphs = paragraphsOf(page!.blocks);
  expect(paragraphs.map(({ runs }) => runs.map((run) => run.style.rise))).toEqual([[0], [0], [0, 1]]);
  expect(paragraphs[0]!.list?.marker).toBe("(i)");
});

test("the lines of a large title that end at one place by chance are not spread out", () => {
  const bytes = drawnPages(["BT /F 84 Tf 60 700 Td (garden tools) Tj 0 -88 Td (garden tools) Tj ET", write(60, 500, "How to look after them")]);
  expect(paragraphsOf(readDocument(openPdf(bytes)).pages[0]!.blocks)[0]!.align).toBe("left");
  const mixed = anyLetters([[40, 100, 60, "Garden tools"], [40, 170, 60, "Tools: 手册册"], [40, 300, 10, "2026"]]);
  expect(paragraphsOf(readDocument(openPdf(mixed)).pages[0]!.blocks)[0]).toMatchObject({ wraps: false, align: "left" });
});

test("the answer of round buttons is the text of the choice, to a list and back", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 400]), group = pdf.getForm().createRadioGroup("choice");
  for (const [index, option] of ["Oui", "Non"].entries()) group.addOptionToPage(option, page, { x: 80 + 40 * index, y: 260, width: 15, height: 15 });
  group.select("Oui");
  const read = async (bytes: Uint8Array): Promise<string> => strFromU8((await (await pdfOps["form-to-csv"]!())([{ name: "form.pdf", bytes }], { separator: "comma" }, { progress: () => {} })).files[0]!.bytes);
  const bytes = new Uint8Array(await pdf.save());
  expect(await read(bytes)).toContain("form.pdf,Oui");
  const { files } = await (await pdfOps["fill-from-list"]!())([{ name: "form.pdf", bytes }], { list: { name: "list.csv", bytes: strToU8("choice\nNon\n") } }, { progress: () => {} });
  expect(await read(files[0]!.bytes)).toContain("form.pdf,Non");
});

test("reading pages with gradients leaves the memory of MuPDF whole", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  for (let round = 0; round < 25; round++) for (const name of ["chrome", "slides"]) {
    const pdf = openPdf(fixture(name));
    readDocument(pdf);
    pdf.destroy();
    collect();
    await new Promise((done) => setTimeout(done, 2)); // what was collected is freed now
  }
});

test.each<[text: string, good: boolean]>([["the others", true], ["nothing", false]])("a batch with an empty and a damaged PDF converts %s, and names them", async (_, good) => {
  const files = [{ name: "empty.pdf", bytes: new Uint8Array() }, { name: "damaged.pdf", bytes: strToU8("%PDF-1.7 nothing here") }, ...(good ? [{ name: "invoice.pdf", bytes: fixture("invoice") }] : [])];
  const work = (await convertOps["pdf-to-text"]!())(files, {}, { progress: () => {} });
  if (!good) return expect(work).rejects.toThrow(/^None of these files could be converted\. empty\.pdf: This file is empty\. damaged\.pdf: This PDF is damaged/);
  const { files: made, warnings } = await work;
  expect(made.map(({ name }) => name)).toEqual(["invoice.txt"]);
  expect(warnings).toEqual(["empty.pdf: This file is empty.", expect.stringMatching(/^damaged\.pdf: This PDF is damaged/)]);
});

test.each<[kind: string, texts: Placed[], grid?: Grid]>([
  ["columns", [["Name", "Total"], ["Door", "1.50"], ["Lock", "2.50"], ["Window", "13.00"], ["Key", "4.50"]].flatMap(([name, amount], row): Placed[] => [[40, 100 + 16 * row, name!], [300, 100 + 16 * row, amount!, "right"]]).concat([[240, 148, "12.00"]])],
  ["rows", ["1.50", "2.50", "4.50"].flatMap((amount, row): Placed[] => [[50, 120 + 20 * row, "Door"], [300, 129 + 20 * row, amount, "right"]]), [[40, 100], [200, 80], [80]]],
])("a table whose %s are not clear is announced", async (kind, texts, grid) => {
  const { notes } = await convert("pdf-to-csv", "table", place([texts], grid));
  expect(notes!.some((note) => note.includes(`a table on page 1 has no lines to show the ${kind}`))).toBe(true);
});

test("a drawing on the left of all the texts is kept, with its words", async () => {
  const lines = ["Sales by city", "Lyon and its area", "Nantes and its area"].map((text, row) => `BT /F 10 Tf 330 ${520 - 40 * row} Td (${text}) Tj ET`).join("\n");
  const pdf = writePdf({
    1: "<</Type/Catalog/Pages 2 0 R>>", 2: "<</Type/Pages/Count 1/Kids[3 0 R]>>", 3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 600]/Resources<</Font<</F 5 0 R>>>>/Contents 4 0 R>>",
    4: ["", `0.3 0.5 0.7 rg 60 420 m 240 440 l 150 560 l h f 0 g BT /F 10 Tf 140 470 Td (30) Tj ET\n${lines}`], 5: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
  });
  expect(inside((await convert("pdf-to-text", "chart", pdf)).files[0]!).split(/\s+/)).toContain("30");
});

test("a slide keeps its drawings one over the other, its thin lines and its texts on cards", async () => {
  const pdf = new mupdf.PDFDocument();
  const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const round = (x: number, y: number, w: number, h: number): string => `${x} ${y + h / 2} m ${x} ${y + h} ${x + w} ${y + h} ${x + w} ${y + h / 2} c ${x + w} ${y} ${x} ${y} ${x} ${y + h / 2} c f`;
  const write = (x: number, y: number, size: number, text: string): string => `BT /F ${size} Tf ${x} ${y} Td (${text}) Tj ET`;
  const cards = ["Faster", "Fewer", "Fair"].map((word, index) => `0.8 0.9 1 rg ${round(40 + 300 * index, 200, 260, 260)} 0 g ${write(160 + 300 * index, 380, 20, String(index + 1))} ${write(140 + 300 * index, 330, 20, word)}`);
  const box = `0.9 g 40 40 400 120 re f 1 0 0 rg ${round(60, 80, 40, 40)} 0 g ${write(120, 110, 10, "A plain text that is long enough to be the text of this page")} ${write(120, 90, 10, "and that goes on a second line in the same box")}`;
  pdf.insertPage(-1, pdf.addPage([0, 0, 960, 540], 0, { Font: { F: font } }, `${cards.join(" ")} ${box} q 600 0 0 0.5 40 180 cm 4 w 0 0 1 RG 0 0 m 1 0 l S Q 0 1 0 RG 40 500 m 640 500 l S`));
  const { files } = await convert("pdf-to-powerpoint", "slide", pdf.saveToBuffer("").asUint8Array().slice());
  const slide = strFromU8(unzipSync(files[0]!.bytes)["ppt/slides/slide1.xml"]!);
  const shapes = slide.match(/<p:(sp|pic|graphicFrame)>.*?<\/p:\1>/gs)!;
  expect(slide.includes("<a:tbl>")).toBe(false);
  expect(slide).toContain("00FF00"); // a line above all the texts
  expect(shapes.findIndex((shape) => shape.includes("E5E5E5"))).toBeLessThan(shapes.findLastIndex((shape) => shape.startsWith("<p:pic>")));
  expect(Number(/cy="(\d+)"/.exec(shapes.find((shape) => shape.includes("0000FF"))!)![1])).toBeLessThan(3 * 12700);
});

test("an unexpected failure names its page and keeps its cause", () => {
  const pdf = openPdf(fixture("report")), load = pdf.loadPage.bind(pdf), cause = new TypeError("odd");
  pdf.loadPage = (index) => { if (index === 1) throw cause; return load(index); };
  expect(() => readDocument(pdf)).toThrow(expect.objectContaining({ message: "Page 2 could not be read: odd", cause }));
});

const LEVELS = [0, 100, 200, 300], VISITS = [120, 250, 180];
const write = (x: number, y: number, text: number | string): string => `0 g BT /F 10 Tf ${x} ${y} Td (${text}) Tj ET`;
const COLUMNS = [
  "100 400 m 100 700 l S", ...LEVELS.map((value) => `100 ${400 + value} m 500 ${400 + value} l S ${write(80, 397 + value, value)}`),
  ...VISITS.map((value, index) => `0 0 1 rg ${130 + 120 * index} 400 60 ${value} re f ${write(150 + 120 * index, 404 + value, value)}`),
];
test.each<[kind: string, drawn: string[], words: string]>([
  ["lines behind its bars", COLUMNS, "0 100 200 300 120 250 180"],
  ["marks under its axis", [...COLUMNS, ...[100, 220, 340, 460].map((x) => `${x} 400 m ${x} 394 l S`)], "0 100 200 300 120 250 180"],
  ["bars from left to right", [
    "100 400 m 400 400 l S", ...LEVELS.map((value) => `${100 + value} 400 m ${100 + value} 700 l S ${write(95 + value, 385, value)}`),
    ...VISITS.map((value, index) => `0 0 1 rg 100 ${430 + 90 * index} ${value} 50 re f ${write(105 + value, 450 + 90 * index, value)}`),
  ], "0 100 200 300 120 250 180"],
  ["no line on its side and names under it", [...COLUMNS.slice(1), ...["Jan", "Feb", "Mar"].map((name, index) => write(150 + 120 * index, 385, name))], "0 100 200 300 120 250 180 Jan Feb Mar"],
  ["bars on others and a legend, without lines", [
    ...LEVELS.map((value) => write(80, 397 + value, value)), ...VISITS.map((value, index) => `0 0 1 rg ${130 + 120 * index} 400 60 ${value} re f 1 0 0 rg ${130 + 120 * index} ${400 + value} 60 40 re f`),
    `0 0 1 rg 520 550 7 7 re f ${write(531, 550, "Site")} 1 0 0 rg 520 530 7 7 re f ${write(531, 530, "Shop")}`,
  ], "0 100 200 300 Site Shop"],
  ["a curve and a legend, without lines", [...LEVELS.map((value) => write(80, 397 + value, value)), `0 0 1 RG 110 450 m 240 520 l 370 480 l 490 640 l S 510 550 m 526 550 l S ${write(531, 547, "Site")}`], "0 100 200 300 Site"],
  ["points", [...LEVELS.map((value) => write(80, 397 + value, value)), ...Array.from({ length: 8 }, (_, index) => `0 0 1 rg ${130 + 40 * index} ${430 + 47 * (index * 3 % 5)} m ${133 + 40 * index} ${434 + 47 * (index * 3 % 5)} l ${136 + 40 * index} ${430 + 47 * (index * 3 % 5)} l h f`)], "0 100 200 300"],
  ["bars from left to right with their numbers, without lines", VISITS.map((value, index) => `0 0 1 rg 150 ${430 + 40 * index} ${value} 15 re f ${write(155 + value, 434 + 40 * index, value)} ${write(120, 434 + 40 * index, "Shop")}`), "120 Shop 250 Shop 180 Shop"],
  ["bars that go on in other colors, with their numbers in them", [["Nursery", 72, 20, 8], ["First year", 61, 27, 12], ["Fourth year", 40, 33, 27]].map(([name, ...parts], row) => {
    const at = parts.map((_, index) => 150 + 3 * (parts as number[]).slice(0, index).reduce((sum, part) => sum + part, 0));
    return `${write(80, 604 - 30 * row, String(name))} ${parts.map((part, index) => `${["0 0.2 0.4", "0.7 0.2 0.4", "0.9 0.8 0.7"][index]} rg ${at[index]} ${596 - 30 * row} ${3 * Number(part)} 22 re f ${write(at[index]! + 1.5 * Number(part) - 5, 604 - 30 * row, String(part))}`).join(" ")}`;
  }), "Nursery 72 20 8 First year 61 27 12 Fourth year 40 33 27"],
  ["bars beside their names, over an axis of powers", ["0.6 w 150 520 250 100 re S", ...[["All of them", 230], ["Forest", 140], ["Linear", 20]].map(([name, long], row) => `${write(143 - 5 * String(name).length, 597 - 30 * row, String(name))} 0.3 0.4 0.7 rg 150 ${590 - 30 * row} ${long} 20 re f`), ...[0, 1, 2].map((power) => `${write(170 + 90 * power, 506, "10")} BT /F 6 Tf ${181 + 90 * power} 510 Td (${power}) Tj ET`), write(230, 492, "Time to train")], "All of them Forest Linear 100 101 102 Time to train"],
  ["the fractions of a formula", ["0.5 w", write(200, 500, "s ="), write(224, 507, "n + 1"), "222 503 m 252 503 l S", write(234, 493, "2"), write(256, 500, ", t ="), write(284, 507, "1"), "282 503 m 292 503 l S", write(284, 493, "3")], "s = n + 1 2 , t = 1 3"],
  ["a fraction under a line and a sum after it", ["0.5 w", write(200, 500, "x ="), write(226, 507, "1"), "224 503 m 234 503 l S", write(226, 493, "n S"), write(250, 500, "y"), write(500, 500, "\\(1\\)")], "x = 1 n S y"],
  ["a matrix, with its lines between large brackets", [write(200, 500, "M = \\("), write(224, 507, "2     1"), write(224, 494, "1     3"), write(248, 500, "\\)"), write(262, 500, "det M = 5")], "M = (2 1 1 3) det M = 5"],
  ["shapes on squared paper", ["0.8 G 0.4 w", ...Array.from({ length: 21 }, (_, at) => `100 ${400 + 10 * at} m 400 ${400 + 10 * at} l S`), ...Array.from({ length: 31 }, (_, at) => `${100 + 10 * at} 400 m ${100 + 10 * at} 600 l S`), "0 G 1 w 120 440 80 60 re S 240 440 m 290 560 l 340 440 l h S", write(155, 466, "A"), write(286, 466, "B")], "A B"],
  ["a picture of colors between two axes", [`q 280 0 0 180 100 420 cm BI /W 2 /H 2 /BPC 8 /CS /RGB /F /AHx ID ff0000 00ff00 0000ff ffff00> EI Q`, ...["Mon", "Tue", "Wed"].map((day, row) => write(74, 567 - 60 * row, day)), ...[0, 6, 12, 18].map((hour, index) => write(130 + 70 * index, 405, hour))], "Mon Tue Wed 0 6 12 18"],
  ["parts of a circle and a legend", [`0 0 1 rg 200 500 m 300 500 l 300 600 200 600 200 600 c h f 1 0 0 rg 200 500 m 200 600 l 100 600 100 500 100 500 c h f 0 0 1 rg 340 550 7 7 re f ${write(351, 550, "Site")} 1 0 0 rg 340 530 7 7 re f ${write(351, 530, "Shop")}`], "Site Shop"],
])("a chart with %s is a drawing, not a table", (_, drawn, words) => {
  const pdf = new mupdf.PDFDocument();
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin") } }, `${drawn.join(" ")} BT /F 10 Tf 80 300 Td (The visits of each month of the last quarter of the year.) Tj ET`));
  const [page] = readDocument(pdf).pages;
  expect(tablesOf(page!.blocks)).toEqual([]);
  expect(picturesOf(page!.blocks).map((picture) => picture.words)).toEqual([words]);
});

test.each([true, false])("the short lines around the cells of a table are not those of fractions, with lines between its columns: %s", (isBoxed) => {
  const rows = [["No. AA", "5 - 3"], ["No. BB", "1900 - 1800 = 100"], ["No. CC", "1,500 - 900"], ["No. DD", "12"], ["No. EE", "7"]], edges = [60, 110, 250];
  const drawn = rows.flatMap((texts, row) => texts.flatMap((text, column) => {
    const [left, right] = edges.slice(column), top = 700 - 19 * row;
    const sides = isBoxed ? [left, right].map((x) => `${x} ${top} m ${x} ${top - 19} l S`) : [];
    return [write(left! + (column ? 3 : 9), top - 13, text), ...[top, top - 19].map((y) => `${left} ${y} m ${right} ${y} l S`), ...sides];
  }));
  const [page] = readDocument(openPdf(drawnPages(["0.5 w", ...drawn, write(60, 500, "The numbers of each month of the last quarter of the year.")]))).pages;
  expect(tablesOf(page!.blocks).map(({ cells }) => cells.map(({ blocks }) => blocks.map((block) => (block.kind === "paragraph" ? plain(block) : block.kind)).join()))).toEqual([rows.flat()]);
});

test("a large word behind the texts of a slide is no wider than its place when its font is replaced by a wider one", () => {
  const layout = readDocument(openPdf(drawnPages(...[1, 2, 3].map((page) => ["0.9 g BT /T 120 Tf 60 400 Td (DRAFT) Tj ET", write(60, 700, `What was decided on day ${page}`)]))));
  const [word] = slidesOf(layout).slides[0]!.items.flatMap((item) => (item.kind === "text" && plain(item.paragraphs[0]!) === "DRAFT" ? item.paragraphs : []));
  expect(word!.runs[0]!.style.size).toBeGreaterThan(90);
  expect(linesIn(word!.runs.map(({ text, style }) => ({ text, size: style.size, bold: style.bold })), 1.03 * (word!.box[2] - word!.box[0]))).toBe(1);
});

test("the footer of a page goes with it, also when the pages between are left out", () => {
  const { pages } = readDocument(openPdf(drawnPages(...[12, 13, 40].map((page) => [write(60, 700, `What was decided in room ${page}`), write(60, 30, "Gardens and allotments"), write(520, 30, String(page))]))));
  expect(pages.map((page) => paragraphsOf(page.footer).map(plain))).toEqual([12, 13, 40].map((page) => [`Gardens and allotments\t${page}`]));
});

test("a page that is one chart is one picture, with its title", () => {
  const [page] = readDocument(openPdf(drawnPages(["q 1.25 0 0 2 -95 -680 cm", ...COLUMNS, "Q", write(200, 800, "Visits by quarter")]))).pages;
  expect(page!.blocks.map((block) => block.kind === "picture" && block.words)).toEqual(["0 100 200 300 120 250 180 Visits by quarter"]);
});

test("a large word across a page is apart from the texts over it, and alone in its picture", () => {
  const pdf = new mupdf.PDFDocument();
  const lines = ["The supplier carries out the services", "that are described in the schedule", "with all the care of a professional"].map((text, row) => `BT /F 10 Tf 60 ${540 - 14 * row} Td (${text}) Tj ET`).join(" ");
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin") } }, `1 0 0 rg BT /F 120 Tf 50 490 Td (DRAFT) Tj ET 0 0 1 rg ${lines}`));
  const [page] = readDocument(pdf).pages;
  expect(paragraphsOf(page!.blocks).map(plain)).toEqual(["The supplier carries out the services that are described in the schedule with all the care of a professional"]);
  expect(page!.turned.map(({ picture }) => picture.words)).toEqual(["DRAFT"]);
  const pixmap = new mupdf.Image(page!.turned[0]!.picture.bytes).toPixmap(), pixels = pixmap.getPixels(), parts = pixmap.getNumberOfComponents();
  const has = (red: number, blue: number): boolean => pixels.some((_, index) => index % parts === 0 && pixels[index] === red && pixels[index + 2] === blue);
  expect([has(255, 0), has(0, 255)]).toEqual([true, false]);
});

test.each<[kind: string, drawn: string[], texts: string[]]>([
  ["a table with colors", ["Lyon", "Nantes", "Lille", "Paris"].flatMap((name, row) => [write(70, 560 - 20 * row, name), ...[5, 4, 3].map((value, column) => `0.${7 + (row + column) % 3} 1 0.8 rg ${200 + 80 * column} ${554 - 20 * row} 80 20 re f ${write(230 + 80 * column, 560 - 20 * row, 10 * (value - row))}`)]), ["Nantes", "40", "30", "20"]],
  ["a table with colors in one column", ["Baker", "Mill", "Orchard", "Vale"].flatMap((name, row) => [
    ...(row % 2 ? [] : [`1 0.8 0.5 rg 200 ${554 - 20 * row} 80 20 re f`]), write(70, 560 - 20 * row, name), write(150, 560 - 20 * row, 340 + row), write(255, 560 - 20 * row, 12 + row),
  ]), ["Orchard", "342", "14"]],
  ["a calendar with a key", [
    ...Array.from({ length: 20 }, (_, day) => `${day % 5 > 2 ? "1 0.7 0.5" : "0.8 0.9 1"} rg ${100 + 50 * (day % 5)} ${560 - 22 * Math.floor(day / 5)} 50 22 re f ${write(120 + 50 * (day % 5), 567 - 22 * Math.floor(day / 5), day + 1)}`),
    `1 0.7 0.5 rg 100 470 7 7 re f ${write(111, 470, "Holidays")} 0.8 0.9 1 rg 180 470 7 7 re f ${write(191, 470, "Work days")}`,
  ], ["6", "7", "8", "9", "10"]],
])("%s is a table, not a chart", (_, drawn, texts) => {
  const pdf = new mupdf.PDFDocument();
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin") } }, drawn.join(" ")));
  expect(grid(readDocument(pdf))).toContainEqual(texts);
});

test("cards of several heights with numbers are not a chart", () => {
  const pdf = new mupdf.PDFDocument();
  const cards = [82, 60, 45, 71].map((tall, index) => `0.1 0.2 0.4 rg ${50 + 100 * index} 500 90 ${tall} re f 1 g BT /F 18 Tf ${80 + 100 * index} 515 Td (${tall}) Tj ET ${write(75 + 100 * index, 485, "Orders")}`);
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin") } }, cards.join(" ")));
  expect(texts(readDocument(pdf))).toEqual(expect.arrayContaining(["82", "60", "45", "71"]));
});

test("titles with a color behind them are a row of their own, and show the columns", () => {
  const pdf = new mupdf.PDFDocument();
  const edges = [36, 66, 260, 340, 440], line = (y: number, texts: [number, string][]): string => texts.map(([x, text]) => write(x, y, text)).join(" ");
  const titles = edges.slice(1).map((edge, index) => `0.8 g ${edges[index]} 700 ${edge - edges[index]!} 14 re f`).join(" ");
  const rows = ["Oven service", "Thermostat", "Call-out"].map((name, row) => line(690 - 16 * row, [[57, String(row + 1)], [68, name], [325, "2"], [400, `${row + 1}40.00`]]));
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin") } }, [titles, line(703, [[40, "#"], [68, "Description"], [310, "Qty"], [390, "Amount"]]), ...rows].join(" ")));
  expect(grid(readDocument(pdf)).slice(0, 2)).toEqual([["#", "Description", "Qty", "Amount"], ["1", "Oven service", "2", "140.00"]]);
});

test("the columns of colored cells are as wide as their colors, with the numbers in their middle", () => {
  const drawn = ["Q1", "Q2", "Q3"].map((title, column) => write(170 + 68 * column, 700, title)).concat(["North", "South", "East"].flatMap((name, row) => [write(85, 680 - 20 * row, name), ...[0, 1, 2].flatMap((column) => [`0.${5 + column} 0.9 0.${6 + row} rg ${142 + 68 * column} ${673 - 20 * row} 68 20 re f`, write(170.5 + 68 * column, 680 - 20 * row, 10 * row + 41 + column)])]));
  const [table] = tablesOf(readDocument(openPdf(drawnPages(drawn))).pages[0]!.blocks);
  expect(table!.columns.slice(1)).toEqual([142, 210, 278, 346]);
  expect(table!.rows.at(-1)).toBe(842 - 633);
  expect(new Set(table!.cells.filter((cell) => cell.column).flatMap((cell) => paragraphsOf(cell.blocks)).map((paragraph) => paragraph.align))).toEqual(new Set(["center"]));
});

const things = ["Organ", "Choir", "Dance"], hours = ["11:00", "15:00", "20:00"];
test.each<[string, string[], number[], number]>([
  ["lines drawn cell by cell give the columns, to the end of the lines", things.flatMap((thing, row) => [write(51, 700 - 24 * row, hours[row]!), write(148, 700 - 24 * row, thing), `0.5 w 43 ${692 - 24 * row} m 139 ${692 - 24 * row} l S 139 ${692 - 24 * row} m 540 ${692 - 24 * row} l S`]), [43, 139, 540], 3],
  ["a color behind the first column, with lines that go on beside it, is no frame", ["0.95 g 60 640 200 72 re f 0 g", ...things.flatMap((thing, row) => [write(66, 700 - 24 * row, thing), write(350, 700 - 24 * row, `${row + 4}.50`), `0.5 w 60 ${688 - 24 * row} m 380 ${688 - 24 * row} l S`])], [60, 260, 380], 3],
  ["a first column with its texts in the middle, beside colors, is as wide on both sides of them", ["District", "North", "Isle"].flatMap((thing, row) => ["0 g", write([83.7, 86.8, 91.2][row]!, 700 - 20 * row, thing), ...[0, 1].flatMap((column) => [`0.${5 + column} 0.9 0.${6 + row} rg ${140 + 60 * column} ${693 - 20 * row} 60 20 re f 0 g`, write(164 + 60 * column, 700 - 20 * row, 10 * row + 41 + column)])]), [58, 140, 200, 260], 3],
  ["a sentence in the middle under a list of prices is not in it", things.flatMap((thing, row) => [write(20, 700 - 14 * row, `${thing} with a coffee`), write(180, 700 - 14 * row, `${row + 4}.50`)]).concat(write(50, 648, "Thank you all for your visit!"), write(54, 636, "Keep this for the returns")), [], 3],
])("%s", (_, drawn, columns, rows) => {
  const [page] = readDocument(openPdf(drawnPages(drawn))).pages, [table] = tablesOf(page!.blocks);
  expect(table!.rows).toHaveLength(rows + 1);
  if (columns.length) expect(table!.columns.map(Math.round)).toEqual(columns);
});

test("a small picture before a name is beside it", () => {
  const drawn = ["0.2 0.4 0.3 rg 60 694 22 22 re f 0.9 0.4 0.3 rg 66 700 8 8 re f 0 g", write(90, 702, "Elm Street Clinic"), ...["7 Elm Street, Dover", "01304 555 019", "www.example.org"].map((text, row) => write(430, 714 - 12 * row, text)), write(60, 640, "Your appointment on 9 March")];
  const [columns] = readDocument(openPdf(drawnPages(drawn))).pages[0]!.blocks as Columns[];
  const [logo] = columns!.columns[0]!.blocks as Columns[];
  expect(logo!.columns.map((column) => column.blocks.map((block) => (block.kind === "paragraph" ? plain(block) : block.kind)))).toEqual([["picture"], ["Elm Street Clinic"]]);
});

test("lines at both sides of a title are only drawn, at their place", () => {
  const [page] = readDocument(openPdf(drawnPages(["0.8 w 200 703 m 256 703 l S 349 703 m 405 703 l S", write(276, 700, "Main dishes"), write(60, 670, "Soup of the day")]))).pages;
  expect([page!.blocks.map((block) => block.kind), page!.backdrop.map(({ box }) => Math.round(box[0]))]).toEqual([["paragraph", "paragraph"], [200, 349]]);
});

test("three lines that end at one place stay at the right, a bar beside a text is drawn, and a badge keeps room at both sides of its word, apart from the text after it", () => {
  const right = (y: number, text: string, wide: number): string => write(539 - wide, y, text);
  const [page] = readDocument(openPdf(drawnPages([write(56, 780, "Halden"), right(780, "OFFER 7", 43.9), right(766, "12 January 2027", 74.5), right(752, "Valid for a month", 77.3), "0.7 0.2 0.2 rg 55 680 3 42 re f", write(65, 710, "To: Ekvik 12"), write(65, 697, "For the attention of the board"),
    "0.1 0.2 0.3 rg 56 596 34 14 re f 1 g BT /F 10 Tf 60 600 Td (NEW ) Tj ET", write(90, 600, "A corner to sew in")]))).pages;
  const paragraphs = paragraphsOf(page!.blocks);
  expect(paragraphs.find((paragraph) => plain(paragraph).startsWith("OFFER"))!.align).toBe("right");
  expect(page!.backdrop.map(({ box }) => box.map(Math.round))).toEqual([[55, 120, 58, 162]]);
  expect(paragraphs.at(-1)!.runs.map(({ text, style }) => [text, style.highlight])).toEqual([[" NEW  ", "#1a334d"], [" A corner to sew in", undefined]]);
});

test("a small square of the color of the text before it is the mark of a list", () => {
  const pdf = new mupdf.PDFDocument();
  const items = ["two trips in January", "one trip in March"].map((text, row) => `0 g 60 ${702 - 16 * row} 4 4 re f ${write(74, 700 - 16 * row, text)}`);
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin") } }, items.join(" ")));
  const [page] = readDocument(pdf).pages;
  expect(page!.blocks.map((block) => (block.kind === "paragraph" ? [block.list?.marker, plain(block)] : block.kind))).toEqual([["•", "two trips in January"], ["•", "one trip in March"]]);
});

test("the items of a list start at the left, even when their middles are one under the other", () => {
  const items: Placed[] = [[60, 100, "1."], [74, 100, "Counting at the door."], [58.1, 116, "2."], [72.1, 116, "Survey of 400 people."], [40, 160, "The visitors were counted at each of the doors of the museum all year long."]];
  expect(paragraphsOf(readDocument(openPdf(place([items]))).pages[0]!.blocks).map((paragraph) => paragraph.align)).toEqual(["left", "left", "left"]);
  const term: Placed[] = [[500, 100, "Automatic draft deadline requires the deadline option to be enabled in the settings, the way", "right"], [500, 112, "of counting to be one of the two that are written in the first list of this part below", "right"]];
  expect(paragraphsOf(readDocument(openPdf(place([term]))).pages[0]!.blocks).map(({ align, indent }) => [align === "right", indent < -10])).toEqual([[false, true]]);
});

test.each([true, false])("bars beside their numbers stay in the table, behind the text, with lines between the rows: %s", (isRuled) => {
  const pdf = new mupdf.PDFDocument();
  const rows = ["Website", "Shop", "Archive", "Move"].map((name, row) => `${isRuled ? `0.8 G 60 ${572 - 20 * row} m 400 ${572 - 20 * row} l S` : ""} ${write(70, 560 - 20 * row, name)} 0 0.6 0 rg 160 ${560 - 20 * row} ${15 + 20 * row} 7 re f ${write(245, 560 - 20 * row, `${15 + 20 * row} %`)} ${write(330, 560 - 20 * row, `1${row}/03`)}`);
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin") } }, rows.join(" ")));
  const layout = readDocument(pdf);
  expect(grid(layout)).toContainEqual(["Shop", "35 %", "11/03"]);
  expect(layout.pages[0]!.backdrop.map(({ shape }) => shape?.fill)).toEqual(Array(4).fill("#009900"));
});

test("the squares of a color key are signs of their color before their names", () => {
  const pdf = new mupdf.PDFDocument();
  const key = [["Paid", "0 1 0"], ["Late", "1 0 0"]].map(([name, color], index) => `${color} rg ${60 + 80 * index} 500 7 7 re f ${write(71 + 80 * index, 500, name!)}`);
  pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin") } }, key.join(" ")));
  const [page] = readDocument(pdf).pages;
  expect(page!.blocks.map((block) => (block.kind === "paragraph" ? block.runs.map(({ text, style }) => [text.trim(), style.color]).filter(([text]) => text) : block.kind))).toEqual([[["■", "#00ff00"], ["Paid", "#000000"], ["■", "#ff0000"], ["Late", "#000000"]]]);
});

/** Pages with these drawings, in Helvetica (F), Courier (C) and Times (T). */
function drawnPages(...pages: string[][]): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  const Font = Object.fromEntries([["F", "Helvetica"], ["C", "Courier"], ["T", "Times-Roman"], ["B", "Helvetica-Bold"]].map(([key, name]) => [key, pdf.addSimpleFont(new mupdf.Font(name!), "Latin")]));
  for (const drawn of pages) pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font }, drawn.join(" ")));
  return pdf.saveToBuffer("").asUint8Array().slice();
}

const INDEX = ["excluded_phases, 245", "flags, 245", "instantiate, 244", "name, 244", "phase, 245"];
test.each<[what: string, drawn: string[], paragraphs: string[]]>([
  ["lines of code keep their ends", ["L2 L#6 (1024KB) + L1 L#6 (64KB) + Core L#6 + PU L#6 (P#6)", "L2 L#7 (1024KB) + L1 L#7 (64KB) + Core L#7 + PU L#7 (P#7)"].map((text, row) => `0 g BT /C 8 Tf 90 ${600 - 10 * row} Td (${text.replace(/[()]/g, "\\$&")}) Tj ET`), ["L2 L#6 (1024KB) + L1 L#6 (64KB) + Core L#6 + PU L#6 (P#6)\nL2 L#7 (1024KB) + L1 L#7 (64KB) + Core L#7 + PU L#7 (P#7)"]],
  ["a stretched space after a sentence is a space", [write(70, 700, "Each object contains a set of the units that it has."), write(301.3, 700, "These may be"), `91.4 Tz ${write(70, 688, "used for binding, and the library offers an interface in its header for them.")}`], ["Each object contains a set of the units that it has. These may be used for binding, and the library offers an interface in its header for them."]],
  ["boxes to tick are signs, and lines to write on are tabs", ["0.5 w", write(60, 700, "Name"), "95 698 m 250 698 l S", write(256, 700, "Town"), "290 698 m 500 698 l S", write(292, 700, "Lyon"), "60 670 8 8 re S", write(72, 671, "Car"), "100 670 8 8 re S", write(101.5, 671, "x"), write(112, 671, "Van")], ["Name\t\t\tTown\tLyon\t", "☐ Car\t☒ Van"]],
  ["gaps to fill in are in their sentence, beside the marks of each question", ["0.5 w", ...["Tick the right answer.", "Label the drawing.", "Fill the gaps."].flatMap((title, row) => [write(60, 740 - 20 * row, title), write(490, 740 - 20 * row, "\\(2 marks\\)")]),
    write(75, 684, "Water enters the root by"), "187 682 m 262 682 l S", write(262, 684, ". It rises through the"), "355 682 m 430 682 l S", write(433, 684, "and leaves by a pore")],
    ["Tick the right answer.\t(2 marks)", "Label the drawing.\t(2 marks)", "Fill the gaps.\t(2 marks)", "Water enters the root by \t. It rises through the \t and leaves by a pore"]],
  ["a title in the middle of the page is below the line above it, and not beside it", [write(60, 740, "Biology, year 10"), write(60, 726, "room 4"), write(400, 740, "Name: Lea"), "0 g BT /F 14 Tf 234 710 Td (Test 3: the living cell) Tj ET", write(60, 680, "Time: 45 minutes"), write(471, 680, "Marks: 30")], ["Biology, year 10\tName: Lea", "room 4", "Test 3: the living cell", "Time: 45 minutes\tMarks: 30"]],
  ["numbers side by side are there once each", [write(60, 700, "The hours of the day are under this line."), ...[0, 5, 10, 15, 20].map((hour, index) => write(60 + 38 * index, 670, hour))], ["The hours of the day are under this line.", "0\t5\t10\t15\t20"]],
  ["the lines of a text beside a list of things go on", [...[["800 g", "leeks"], ["600 g", "potatoes"], ["2 l", "stock"], ["20 cl", "cream"]].flatMap((row, index) => row.map((text, column) => write(60 + 50 * column, 700 - 17 * index, text))), ...["Wash the leeks with care and cut them small. Let them soften in", "butter for ten minutes. Add the potatoes and the stock, and cook", "for twenty minutes. Stir in the cream off the fire."].map((text, row) => write(224, 700 - 17 * row, text))],
    ["800 g", "leeks", "600 g", "potatoes", "2 l", "stock", "20 cl", "cream", "Wash the leeks with care and cut them small. Let them soften in butter for ten minutes. Add the potatoes and the stock, and cook for twenty minutes. Stir in the cream off the fire."]],
  ["a word in bold letters is no end of the text that starts further, above it", ["Norwegian", "English"].flatMap((name, row) => [`0 g BT /B 10 Tf 60 ${700 - 32 * row} Td (${name}) Tj ET`, write(84, 684 - 32 * row, ["mother tongue", "fluent"][row]!)]), ["Norwegian", "mother tongue", "English", "fluent"]],
  ["a short gap between two texts is a line to fill in", ["0.5 w", write(400, 700, "Total: "), "431 698 m 455 698 l S", write(458, 700, "/ 15")], ["Total:\t/ 15"]],
  ["dots that start a little after a name follow it", ["0.8 w [0.8 1.6] 0 d", write(60, 700, "Pumpkin soup"), "131 698 m 380 698 l S [] 0 d", write(385, 700, "7.50")], ["Pumpkin soup \t7.50"]],
  ["letters far apart are words", [`2 Tc ${write(60, 700, "DATA ANALYST")} 0 Tc`, write(60, 670, "Eight years in transport")], ["DATA ANALYST", "Eight years in transport"]],
  ["hours and addresses keep their lines", ["April to June: 10:00 to 17:00", "July and August: 9:30 to 20:00", "September: 10:00 to 17:00"].map((text, row) => write(60, 700 - 12 * row, text)).concat(["+420 601 222 333", "lena@novak.example", "Brno, Czechia"].map((text, row) => write(60, 640 - 12 * row, text))), ["April to June: 10:00 to 17:00\nJuly and August: 9:30 to 20:00\nSeptember: 10:00 to 17:00", "+420 601 222 333\nlena@novak.example\nBrno, Czechia"]],
  ["small squares between a name and its price are a dotted line", ["Lasagne", "Risotto"].flatMap((name, row) => [write(60, 700 - 30 * row, name), ...Array.from({ length: 90 }, (_, dot) => `${110 + 2 * dot} ${700 - 30 * row} 0.8 0.8 re f`), write(292, 700 - 30 * row, `1${row}.50`)]), ["Lasagne \t10.50", "Risotto \t11.50"]],
  ["a large first letter goes back to its word", ["0 g BT /F 26 Tf 60 688 Td (V) Tj ET", write(80, 700, "isitors do not walk through a museum as its plans expect"), write(80, 688, "them to, and the counts of a whole year show it for each"), write(60, 676, "of the eight rooms, whatever the season and the weather.")], ["Visitors do not walk through a museum as its plans expect them to, and the counts of a whole year show it for each of the eight rooms, whatever the season and the weather."]],
  ["dots with spaces between them lead to a page", ["A short history", "Bread for a crowd"].map((name, row) => write(60, 700 - 14 * row, `${name} ${". ".repeat(40)}${12 + row}`)), ["A short history \t12", "Bread for a crowd \t13"]],
  ["a bullet right before its text starts an item", ["\\225Late delivery of the chargers for the depot of the north", "\\225Drivers are hard to find in spring and in summer"].map((text, row) => write(60, 700 - 13 * row, text)), ["Late delivery of the chargers for the depot of the north", "Drivers are hard to find in spring and in summer"]],
  ["a large first letter ends between two lines, and more of them stand beside it", ["0 g BT /F 34 Tf 60 681 Td (V) Tj ET", ...["isitors do not walk through a museum as its plans expect", "them to, and the counts of a whole year show it for each", "of the eight rooms, whatever the season and the weather", "outside, so that the plan of next year starts from these"].map((text, row) => write(84, 700 - 11 * row, text)), write(60, 656, "counts and not from the wishes of those who draw the plan.")], ["Visitors do not walk through a museum as its plans expect them to, and the counts of a whole year show it for each of the eight rooms, whatever the season and the weather outside, so that the plan of next year starts from these counts and not from the wishes of those who draw the plan."]],
  ["entries of an index are apart", INDEX.map((text, row) => write(86, 700 - 12 * row, text)), INDEX],
])("%s", (_, drawn, paragraphs) => expect(texts(readDocument(openPdf(drawnPages(drawn))))).toEqual(paragraphs));

test("empty boxes that share their edges are the cells of a table, and an empty box alone is kept", () => {
  const drawn = ["0.5 w", write(60, 700, "Date of birth"), ...[0, 1, 2, 3].map((index) => `${140 + 12 * index} 696 12 14 re S`), write(60, 640, "Signature"), "60 560 200 60 re S"];
  expect(tablesOf(readDocument(openPdf(drawnPages(drawn))).pages[0]!.blocks).map((table) => table.cells.length)).toEqual([4]);
  expect(readDocument(openPdf(drawnPages(drawn))).pages[0]!.blocks.filter((block) => block.kind === "table" && block.frame)).toHaveLength(1);
});

const ROW = (y: number, widths: number[]): string => `0.6 0.8 0.7 rg ${widths.map((wide, index) => `${60 + widths.slice(0, index).reduce((sum, other) => sum + other, 0)} ${y - 5} ${wide} 16 re f`).join(" ")}`;
test.each<[what: string, drawn: string[], tables: [frame: boolean, cells: number][], pictures: number]>([
  ["a title across a table is one of its rows", [ROW(700, [150, 100]), ROW(652, [250]), ...["Plant", "Rose", "Olive", "", "Soil", "Bark"].flatMap((name, row) => (name ? [write(64, 700 - 16 * row, name), write(214, 700 - 16 * row, row ? `${row}.50` : "Price")] : [write(64, 652, "For the garden")]))], [[false, 12]], 0],
  ["an outline of short lines is a frame", ["2 w", ...[600, 640].flatMap((y) => Array.from({ length: 26 }, (_, dash) => `${60 + 8 * dash} ${y} m ${65 + 8 * dash} ${y} l S`)), ...[60, 265].flatMap((x) => Array.from({ length: 5 }, (_, dash) => `${x} ${600 + 8.75 * dash} m ${x} ${605 + 8.75 * dash} l S`)), write(75, 616, "On Saturdays, 10 % off")], [[true, 1]], 0],
  ["pictures whose lines go on in those of a table are its first column, and the word beside a drawing in a small box is in its picture", ["0.8 G 0.5 w", ...["Walking boots", "Wool socks", "Laces"].flatMap((name, row) => [
    `60 ${660 - 40 * row} 46 30 re S 0.2 0.6 0.4 rg 64 ${670 - 40 * row} m 70 ${682 - 40 * row} l 76 ${670 - 40 * row} l h f 0 g BT /F 8 Tf 79 ${672 - 40 * row} Td (SHOP) Tj ET`, write(124, 680 - 40 * row, name), write(480, 680 - 40 * row, ["89.90", "17.40", "4.50"][row]!), `56 ${655 - 40 * row} m 118 ${655 - 40 * row} l S 118 ${655 - 40 * row} m 520 ${655 - 40 * row} l S`])], [[false, 9]], 3],
  ["a table in a frame has the rows and the columns that are drawn", ["0.6 w 60 560 440 160 re S", write(70, 700, "How do you find them?"), ...[680, 655, 630, 605].map((y) => `70 ${y} m 490 ${y} l S`), ...[70, 290, 340, 400, 490].map((x) => `${x} 605 m ${x} 680 l S`),
    ...["Good", "Fair", "Not at all"].map((title, column) => write([302, 360, 422][column]!, 663, title)), ...["Buses", "Parks"].map((name, row) => write(74, 638 - 25 * row, name))], [[true, 1], [false, 12]], 0],
  ["a small table with a title above and under it is a table", ["0.5 w", write(56, 700, "In short"), ...[["At the start", "2,310.55"], ["Added", "5,550.00"], ["Taken", "2,204.18"], ["Fees", "0.00"]].flatMap(([name, value], row) => [write(62, 682 - 18 * row, name!), write(255, 682 - 18 * row, value!), `56 ${677 - 18 * row} m 306 ${677 - 18 * row} l S`]), write(56, 593, "In detail"), ...["Tea", "Milk", "Bread"].flatMap((name, row) => [write(56, 576 - 18 * row, `0${row + 1}/02`), write(116, 576 - 18 * row, name), write(420, 576 - 18 * row, `${row + 3}.50`), write(523, 576 - 18 * row, `${90 - row}.10`)])], [[false, 8], [false, 12]], 0],
  ["a title with a line under it that goes further than the table above ends this table", ["0.5 w", ...["Work", "Studies"].flatMap((title, part) => [write(60, 700 - 100 * part, title), `60 ${695 - 100 * part} m 520 ${695 - 100 * part} l S`,
    ...["Baker", "Cook", "Driver"].flatMap((name, row) => [write(60, 680 - 100 * part - 20 * row, 2020 - 4 * part - row), write(160, 680 - 100 * part - 20 * row, `${name} in Bergen`)])])], [[false, 6], [false, 6]], 0],
  ["a larger title under the last line of a table whose lines are drawn cell by cell ends this table", ["0.8 G 0.8 w", ...[["Milk", "2", "3.10"], ["Bread", "1", "2.40"], ["Total", "3", "5.50"]].flatMap((row, index) => [
    ...row.map((text, column) => write([60, 330, 460][column]!, 700 - 23 * index, text)), ...[[450, 540], [320, 450], [56, 320]].map(([from, to]) => `0.6 g ${from} ${693 - 23 * index} ${to! - from!} 0.8 re f 0 g`)]), "BT /F 16 Tf 460 620 Td (To pay) Tj ET", write(460, 600, "In 30 days")], [[false, 9]], 0],
  ["words in round outlines side by side are a box each", ["0.6 G 0.75 w", ...["Timber", "Drawing", "First aid"].flatMap((name, index) => {
    const [x, wide] = [60 + 64 * index, 60];
    return [`${x + 6} 600 m ${x + wide - 6} 600 l ${x + wide} 600 ${x + wide} 606 ${x + wide} 606 c ${x + wide} 608 l ${x + wide} 614 ${x + wide - 6} 614 ${x + wide - 6} 614 c ${x + 6} 614 l ${x} 614 ${x} 608 ${x} 608 c ${x} 606 l ${x} 600 ${x + 6} 600 ${x + 6} 600 c h S`, write(x + 8, 604, name)];
  })], [[true, 1], [true, 1], [true, 1]], 0],
  ["bars beside the rows of a table are its last column, and a sentence under it is no row", [...[["Iron", "14.2", "mg", "12 to 16"], ["Zinc", "11.8", "mg", "8 to 11"], ["Copper", "0.9", "mg", "1 to 2"], ["Sodium", "141", "mg", "135 to 145"]].flatMap((row, index) => [
    ...row.map((text, column) => write([60, 160, 220, 280][column]!, 700 - 18 * index, text)), `0.8 0.9 0.8 rg 370 ${700 - 18 * index} 110 8 re f 0.8 0.2 0.2 rg ${390 + 20 * index} ${701 - 18 * index} 6 6 re f`]),
    write(54, 622, "Remark. A number beside its red mark is higher than what is usual here. Speak with those who took it first.")], [[false, 20]], 4],
  ["a text on a round badge stays a text", ["0.7 0.5 0.2 rg 100 600 m 100 640 160 640 160 600 c 160 560 100 560 100 600 c f", write(118, 597, "2026"), write(60, 500, "The guild gives this paper to those who finish the course.")], [], 0],
])("%s", (_, drawn, tables, pictures) => {
  const [page] = readDocument(openPdf(drawnPages(drawn))).pages;
  const found = (blocks: Block[]): Table[] => blocks.flatMap((block) => (block.kind === "columns" ? block.columns.flatMap((column) => found(column.blocks)) : block.kind === "table" ? [block, ...block.cells.flatMap((cell) => found(cell.blocks))] : []));
  expect(found(page!.blocks).map((table) => [table.frame, table.cells.length])).toEqual(tables);
  expect(picturesOf(page!.blocks)).toHaveLength(pictures);
  expect(paragraphsOf(page!.blocks).map(plain)).toEqual(Array.from(drawn.join().matchAll(/\(([^()]*)\) Tj/g), ([, text]) => text).filter((text) => text !== "SHOP"));
});

test("the lines between two columns and under the first texts of the page are kept", async () => {
  const lines = ["The committee met twice in the autumn", "and heard from nine speakers. Most of", "them asked for longer opening hours, and"];
  const pdf = drawnPages(["0.5 w", write(60, 750, "No. 1,204"), write(420, 750, "11 December"), "60 742 m 540 742 l S 0 g BT /F 14 Tf 60 713 Td (Ferry back) Tj ET 300 480 m 300 710 l S", ...[60, 320].flatMap((x) => [0, 1, 2, 3].flatMap((part) => lines.map((line, row) => write(x, 700 - 48 * part - 12 * row, line))))]);
  const [page] = readDocument(openPdf(pdf)).pages;
  const drawn = [...page!.blocks.flatMap((block) => (block.kind === "separator" ? [block.box] : [])), ...page!.blocks.flatMap((block) => (block.kind === "columns" ? block.lines.map((line) => line.box) : []))];
  expect(drawn.map((box) => box.map(Math.round))).toEqual([[60, 100, 540, 100], [300, 132, 300, 362]]);
  for (const [tool, line] of [["pdf-to-word", /<w:cols [^>]*w:sep="(true|1)"/], ["pdf-to-odt", /<style:column-sep /], ["pdf-to-rtf", /\\linebetcol/]] as const) expect(inside((await convert(tool, "columns", pdf)).files[0]!)).toMatch(line);
});

test.each<[what: string, drawn: string, panels: object[], rules: [at: number, from: number, to: number, dotted?: 1][]]>([
  ["between two contours is a frame, by the rule of odd and even", "60 600 300 60 re 61 601 298 58 re f*", [{ box: [60, 182, 360, 242], border: { width: 1 } }], []],
  ["between two contours that turn against each other is a frame", "60 600 m 360 600 l 360 660 l 60 660 l h 61 601 m 61 659 l 359 659 l 359 601 l h f", [{ box: [60, 182, 360, 242], border: { width: 1 } }], []],
  ["between two contours that turn together is a ground", "60 600 300 60 re 61 601 298 58 re f", [{ box: [60, 182, 360, 242], fill: "#333333" }, { box: [61, 183, 359, 241], fill: "#333333" }], []],
  ["with sides that differ is as many lines", "60 600 300 60 re 64 601 296 59 re f*", [{ box: [60, 182, 64, 241], fill: "#333333" }], [[241.5, 60, 360]]],
  ["seen through a row of dots is a dotted line", `q ${Array.from({ length: 100 }, (_, dot) => `${60 + 3 * dot} 600 1 1 re`).join(" ")} W n 60 580 300 21 re f Q`, [], [[241.5, 60, 358, 1]]],
  ["seen through round corners has them", "q 70 600 m 350 600 l 360 600 360 610 360 610 c 360 650 l 360 660 350 660 350 660 c 70 660 l 60 660 60 650 60 650 c 60 610 l 60 600 70 600 70 600 c h W n 60 600 300 60 re W n 60 600 300 60 re f Q", [{ box: [60, 182, 360, 242], fill: "#333333", radius: 10 }], []],
  ["of each side, cut at its corners, is a line", "60 600 m 360 600 l 359 601 l 61 601 l f 60 600 m 60 660 l 61 659 l 61 601 l f", [], [[241.5, 60, 360], [60.5, 182, 242]]],
])("a shape %s", (_, drawn, panels, rules) => {
  const found = readDrawings(openPdf(drawnPages([`0.2 g ${drawn}`])).loadPage(0), [0, 0, 595, 842]);
  expect(found.arts).toEqual([]);
  expect(found.panels.map(({ box, ...panel }) => ({ box: box.map(Math.round), ...panel }))).toEqual(panels.map((panel) => expect.objectContaining("border" in panel ? { ...panel, border: expect.objectContaining(panel.border) } : panel)));
  expect(found.rules.map(({ at, from, to, dotted }) => [...[at, from, to].map((value) => Math.round(10 * value) / 10), ...(dotted ? [1] : [])])).toEqual(rules);
});

const NUMBERS = [["Hall", 1], ["Garden", 2], ["Tower", 3], ["Library", 4]] as const;
test.each<[what: string, pages: string[][], grounds: [fill: string, text: string][]]>([
  ["a box whose lines are painted apart from its ground keeps it", [["1 0.9 0.6 rg 60 600 300 60 re f", "0.4 w", "59.8 599 m 59.8 661 l S 360.2 599 m 360.2 661 l S 59 660.2 m 361 660.2 l S 59 599.8 m 361 599.8 l S", write(75, 626, "Close the lid before you start.")]], [["#ffe599", "Close the lid before you start."]]],
  ["a thick line under white letters is their ground", [["0 0.4 0.6 RG 16 w 60 704 m 150 704 l S 1 g BT /F 10 Tf 66 700 Td (KEY FIGURES) Tj ET", write(60, 600, "What the year has shown")]], [["#006699", "KEY FIGURES"]]],
  ["the band of a footer goes with it", [1, 2, 3].map((page) => [...["Visitors", "Members", "Groups"].map((text, row) => write(60, 700 - 40 * page - 90 * row, `${text} of year ${page} came back`)), `0 0.4 0.6 rg 0 0 595 42 re f 1 g BT /F 9 Tf 60 17 Td (Museum report ${page}) Tj ET`]), [1, 2, 3].map((page) => ["#006699", `Museum report ${page}`])],
  ["numbers side by side are in columns, though no line stands between them", [["0.5 w", ...[700, 670, 600].map((y) => `60 ${y} m 460 ${y} l S`), ...[60, 460].map((x) => `${x} 600 m ${x} 700 l S`), "160 670 m 160 700 l S 160 600 m 160 656 l S",
    ...["Spring", "Summer", "Autumn"].map((title, column) => write(190 + 100 * column, 682, title)), write(64, 660, "Where the visits of the whole year ended"),
    ...NUMBERS.flatMap(([name, value], row) => [row < 3 ? `0.8 g ${160 + 100 * row} ${643 - 14 * row} 100 13 re f` : "", write(64, 646 - 14 * row, name), ...[0, 1, 2].map((column) => write(238 + 100 * column, 646 - 14 * row, `${value}${column}.5`))])]], [["#cccccc", "10.5"], ["#cccccc", "21.5"], ["#cccccc", "32.5"]]],
])("%s", (_, pages, grounds) => {
  const cells = readDocument(openPdf(drawnPages(...pages))).pages.flatMap((page) => [...page.header, ...page.blocks, ...page.footer]).flatMap((block) => (block.kind === "table" ? block.cells : []));
  const found = cells.map((cell) => ({ fill: cell.fill, runs: paragraphsOf(cell.blocks).flatMap(({ runs }) => runs) }));
  expect(found.filter(({ fill }) => fill).map(({ fill, runs }) => [fill, runs.map((run) => run.text).join("")])).toEqual(grounds);
  expect(found.some(({ runs }) => runs.some((run) => run.style.strike))).toBe(false);
});

test("a large pale word that comes back on each page is apart from the texts, also where none is under it", () => {
  const pdf = new mupdf.PDFDocument(), F = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  for (const y of [500, 500, 700]) pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F }, ExtGState: { G: { ca: 0.2 } } }, `q /G gs 1 0 0 rg BT /F 120 Tf 50 490 Td (DRAFT) Tj ET Q ${["The supplier carries out the services", "that are described in the schedule", "with all the care of a professional"].map((text, row) => write(60, y - 14 * row, text)).join(" ")}`));
  expect(readDocument(pdf).pages.map(({ turned }) => turned.map(({ paragraph }) => [plain(paragraph), paragraph.runs[0]!.style.color]))).toEqual([0, 1, 2].map(() => [["DRAFT", "#ffcccc"]]));
});

test("in Word, drawings are one over the other as on the page, and the marks of a list have its color", async () => {
  const drawn = ["0.1 0.2 0.4 rg 0 0 595 842 re f", "1 0.8 0 RG 2 w 20 20 555 802 re S", "1 g BT /F 12 Tf 60 700 Td (\\225  Students account for half of the growth) Tj 0 -20 Td (\\225  Trips of the weekend doubled) Tj ET"];
  const parts = unzipSync((await convert("pdf-to-word", "slide", drawnPages(drawn))).files[0]!.bytes);
  const orders = Array.from(strFromU8(parts["word/document.xml"]!).matchAll(/relativeHeight="(\d+)"/g), ([, order]) => Number(order));
  expect(orders).toEqual([1, 2, 3, 4]);
  expect(strFromU8(parts["word/numbering.xml"]!)).toMatch(/w:val="•"(?:(?!<\/w:lvl>)[^])*<w:color w:val="ffffff"\/>/);
});

const LINES = ["The council reviewed the plan for the road", "and asked for a second study of the traffic", "since residents near the mill say that the", "first deliveries of a day start before six"];
const COLUMN = (x: number, top: number, count: number): string[] => Array.from({ length: count }, (_, row) => write(x, top - 12 * row, LINES[row % 4]!));
test.each<[what: string, drawn: string[], left: string[], right: string[]]>([
  ["the end of a text beside a title", [`0 g BT /F 16 Tf 120 740 Td (Night buses in three small towns) Tj ET`, write(60, 708, "1 Introduction"), ...COLUMN(60, 692, 12), ...["Town", "Alder", "Brook", "Colm"].flatMap((name, row) => [name, row ? `1,20${row}` : "Riders", row ? `3.${row}4` : "Cost"].map((text, column) => write([70, 150, 220][column]!, 530 - 16 * row, text))),
    write(310, 708, "from the first page of this report."), ...COLUMN(310, 680, 20), "0 g BT /F 8 Tf 310 420 Td (Chart 2: riders by hour) Tj ET"], ["1 Introduction", "Alder 1,201 3.14"], ["from the first page of this report.", "The council reviewed"]],
  ["prices beside a paragraph", [`0 g BT /F 14 Tf 60 740 Td (Repair of what you have at home, by the people of the old town) Tj ET`, write(60, 708, "Do not throw it away"), ...COLUMN(60, 684, 8), ...["Entrance", "Coffee", "Small parts"].flatMap((name, row) => [write(310, 709 - 15 * row, name), write(490, 709 - 15 * row, `${row}.50`)]), write(310, 640, "Lend a hand"), ...COLUMN(310, 615, 4)], ["Do not throw it away", "since residents near the mill say that the"], ["Coffee 1.50", "Lend a hand", "first deliveries"]],
])("a page in columns is read one column after the other: %s", (_, drawn, left, right) => {
  const [, block, ...others] = readDocument(openPdf(drawnPages(drawn))).pages[0]!.blocks;
  expect(block!.kind).toBe("columns");
  expect(paragraphsOf(others).map(plain).join()).toBe(drawn.join().match(/Chart 2[^)]*/)?.join() ?? ""); // far below both
  const read = (block as Columns).columns.map((column) => paragraphsOf(column.blocks).map(plain).join(" ").replace(/\s+/g, " "));
  expect(read).toHaveLength(2);
  for (const [side, texts] of [left, right].entries()) expect(texts.filter((text) => !read[side]!.includes(text))).toEqual([]);
});

test("an index in two columns is columns, even when a long name goes over the second one", () => {
  const names = (start: string): string[] => Array.from({ length: 12 }, (_, row) => (row % 2 ? `Helpers for the ${start}, ${180 + row}` : `${start}_get_${"long_name_".repeat(row === 6 && start === "device" ? 4 : 1)}${row}`));
  const drawn = [[71, "device"], [303, "object"]].flatMap(([x, start]) => names(String(start)).map((text, row) => write(Number(x) + 20 * (row % 2), 760 - 12 * row, text)));
  const [block] = readDocument(openPdf(drawnPages(drawn))).pages[0]!.blocks;
  if (block?.kind !== "columns") throw new Error("There are no columns");
  expect([block.flowing, block.columns[0]!.box[2] < block.columns[1]!.box[0], paragraphsOf([block]).every((paragraph) => paragraph.align === "left")]).toEqual([true, true, true]);
});

test.each([["word", [/<w:pgNumType w:start="412"\/>/, />PAGE</]], ["rtf", [/\\pgnrestart\\pgnstarts412\b/, /fldinst PAGE/]], ["odt", [/style:page-number="412"/, /<text:page-number\/>/]]])("pages 412 to 414 keep counting from there in %s", async (format, expected) => {
  const pages = [412, 413, 414].map((number) => [...Array.from({ length: 40 }, (_, row) => write(60, 780 - 17 * row, `Line ${row} of the text of this part, that says something else on page ${number}`)), write(540, 40, String(number))]);
  const written = inside((await convert(`pdf-to-${format}`, "part", drawnPages(...pages))).files[0]!);
  for (const pattern of expected) expect(written).toMatch(pattern);
});

test("a color painted line by line behind a text is one box", () => {
  const strips = ["local size = 1", "local gain = 2", "return size"].map((text, row) => `0.9 g 80 ${590 - 15 * row} 400 20 re f ${write(100, 596 - 15 * row, text)}`);
  const { blocks, backdrop } = readDocument(openPdf(drawnPages(strips))).pages[0]!;
  expect([blocks.map((block) => block.kind === "table" && [block.frame, block.cells.length]), backdrop.length]).toEqual([[[true, 1]], 0]);
});

test("a title at the top of the texts of some pages is no header", () => {
  const pages = [["Merge", "Joins two pictures"], ["Pixel", "Reads one point"], ["Color", "Holds four numbers"]].map(([title, text]) => [write(60, 780, title!), write(60, 760, "Summary"), ...Array.from({ length: 30 }, (_, row) => write(60, 740 - 20 * row, `${text} ${row}`))]);
  expect(readDocument(openPdf(drawnPages(...pages))).pages.map((page) => [page.header.length, paragraphsOf(page.blocks).some((paragraph) => plain(paragraph).includes("Summary"))])).toEqual(Array(3).fill([0, true]));
});

test("a footer keeps its place in OpenDocument when another page, without one, has texts that go lower", async () => {
  const pages = ["", "Settings", "Results", "Notes"].map((title, index) => [...PROSE.match(/.{1,80}( |$)/g)!.map((line, row) => write(60, 700 - 14 * row, line)), title ? `${write(400, 36, title)} ${write(540, 36, String(index + 1))}` : write(60, 12, "Printed on recycled paper")]);
  const styles = strFromU8(unzipSync((await convert("pdf-to-odt", "guide", drawnPages(...pages))).files[0]!.bytes)["styles.xml"]!);
  const [, below, height] = /fo:margin-bottom="([\d.]+)pt"[^>]*>(?:(?!<\/style:page-layout>)[^])*<style:footer-style><style:header-footer-properties fo:min-height="([\d.]+)pt"/.exec(styles)!;
  expect(Number(below)).toBeCloseTo(33.8, 0);
  expect(Number(height)).toBeGreaterThan(10);
});

const AT = [60, 200, 222, 252];
test.each<[what: string, drawn: string[], expected: RegExp[]]>([
  ["white titles keep the dark color that makes them readable", [
    ...["Item", "Qty", "Price", "Total"].map((title, index) => `0.1 0.2 0.4 rg ${AT[index]} 700 ${(AT[index + 1] ?? 300) - AT[index]!} 18 re f 1 g BT /F 10 Tf ${AT[index]! + 3} 706 Td (${title}) Tj ET`),
    ...["Tea", "Coffee", "Water"].flatMap((name, row) => [name, String(row + 2), `${row}.50`, `${row + 3}.00`].map((text, index) => write(AT[index]! + 3, 684 - 18 * row, text))),
  ], ["Item", "Qty", "Price", "Total"].map((title) => new RegExp(`<a:t>${title}</a:t>(?:(?!<a:tc[ >])[^])*?<a:tcPr[^>]*>(?:(?!</a:tcPr>)[^])*<a:solidFill><a:srgbClr val="1A3366"/></a:solidFill>\\s*</a:tcPr>`))],
  ["a line to write on ends where it is drawn", ["0.5 w", write(60, 700, "Name"), "95 698 m 250 698 l S", write(270, 700, "Town"), "300 698 m 500 698 l S"], [/<a:ext cx="1968500"/]],
  ["lines are never closer than the size of their letters", ["0 g BT /F 12 Tf 60 700 Td (Repair of the oven) Tj ET", "0 g BT /F 12 Tf 60 691 Td (with its thermostat) Tj ET"], [/<a:spcPts val="1200"\/>/]],
  ["the first line of a paragraph starts further, and a tab goes to its place", [
    write(80, 700, "The supplier carries out the services that are described in the"), write(60, 688, "schedule with all the care of a professional and with the means"), write(60, 676, "that are needed for them."), write(60, 640, "Reference"), write(160, 640, "The number of the order"),
  ], [/marL="0" indent="254000"/, /<a:tab pos="1270000" algn="l"\/>/]],
  ["the items under an item of a list start further, with their letters", [["1. A ball falls from a tower.", 60], ["a\\) How long does it take?", 74], ["b\\) What is its speed?", 74], ["2. Complete the table.", 60]].map(([text, x], row) => write(Number(x), 700 - 15 * row, text!)), [/<a:buFontTx\/><a:buAutoNum type="arabicPeriod" startAt="1"\/>/, /marL="(2[5-9]|3\d)\d{4}"[^>]*>(?:(?!<a:t>)[^])*<a:buAutoNum type="alphaLcParenR" startAt="1"\/>(?:(?!<a:t>)[^])*<a:t>How long[^]*startAt="1"\/>(?:(?!<a:t>)[^])*<a:t>What is[^]*startAt="1"\/>(?:(?!<a:t>)[^])*<a:t>Complete/]],
  ["the numbers of a list are Roman or letters as their neighbors say", ["\\(i\\) one report", "\\(ii\\) one plan", "\\(iii\\) one key", "h\\) one lamp", "i\\) one bench", "j\\) one gate"].map((text, row) => write(74, 700 - 15 * row - (row > 2 ? 40 : 0), text)), [...Array<string>(3).fill("romanLcParenBoth").flatMap((kind, row) => [new RegExp(`type="${kind}" startAt="1"/>(?:(?!<a:t>)[^])*<a:t>${["one report", "one plan", "one key"][row]}<`)]), /type="alphaLcParenR" startAt="8"\/>(?:(?!<a:t>)[^])*<a:t>one bench</]],
  ["a bar over its ground is two shapes", ["0.3 0.4 0.5 rg 60 600 200 6 re f 0.9 0.5 0.2 rg 60 600 120 6 re f", write(60, 620, "Spreadsheets")], [/cx="2540000"[^]*4D6680[^]*cx="1524000"[^]*E58033/]],
  ["letters far apart are as far from each other", [`2 Tc ${write(60, 700, "DATA ANALYST")} 0 Tc`], [/spc="200"[^>]*>(?:(?!<a:t>)[^])*<a:t>DATA ANALYST</]],
  ["an empty cell is no taller than its row", ["0.5 w", ...[0, 1, 2, 3, 4].map((row) => `60 ${702 - 12 * row} m 480 ${702 - 12 * row} l S`), ...[60, 200, 340, 480].map((x) => `${x} 702 m ${x} 654 l S`), ...[0, 1, 2, 3].flatMap((row) => [write(64, 693 - 12 * row, `Name ${row}`), ...(row ? [] : [write(204, 693, "Paid"), write(344, 693, "Due")])])], [/<a:tc>(?:(?!<\/a:tc>)[^])*?<a:p><a:pPr>(?:(?!<a:r>)[^])*?<a:endParaRPr[^>]* sz="[1-9]\d\d"/, /^(?![^]*<a:endParaRPr(?![^>]* sz="[1-9]\d\d"))/]],
])("in PowerPoint, %s", async (_, drawn, expected) => {
  const slide = strFromU8(unzipSync((await convert("pdf-to-powerpoint", "slide", drawnPages(drawn))).files[0]!.bytes)["ppt/slides/slide1.xml"]!);
  for (const pattern of expected) expect(slide).toMatch(pattern);
});

const GOODS = [["B-12", "Raised bed, larch", "4", "86.00", "344.00"], ["S-03", "Topsoil, bulk bag", "6", "52.50", "315.00"], ["T-40", "Hand trowel, small", "24", "3.95", "94.80"]];
test.each<[what: string, drawn: string[], expected: [cell: string, value: string | number][]]>([
  ["the totals under a table are in its last columns", [
    ...["Ref", "Item", "Qty", "Price", "Total"].map((title, column) => write([63, 97, 425, 460, 509][column]!, 612, title)),
    ...GOODS.flatMap((row, index) => row.map((text, column) => write([63, 97, 437, 456, 499][column]!, 592 - 18 * index, text))),
    ...[["Subtotal", 447, "753.80", 500], ["VAT 20 %", 441, "150.76", 500], ["To pay", 455, "904.56", 500]].flatMap(([name, x, value, at], row) => [write(Number(x), 530 - 16 * row, String(name)), write(Number(at), 530 - 16 * row, String(value))]), "0.5 w 438 510 m 539 510 l S",
  ], [["E2", 344], ["D5", "Subtotal"], ["E5", 753.8], ["D6", "VAT 20 %"], ["E6", 150.76], ["D7", "To pay"], ["E7", 904.56]]],
  ["the titles under a title across the columns have a cell each", ["0.5 w 40 600 420 100 re S 140 600 m 140 700 l S",
    write(230, 688, "Age of the gardener"), ...["Under 30", "30 to 39", "40 to 49"].map((title, column) => write(160 + 100 * column, 674, title)),
    ...["Too much work", "Moved away", "Health", "Other"].flatMap((name, row) => [write(44, 656 - 14 * row, name), ...[0, 1, 2].map((column) => write(180 + 100 * column, 656 - 14 * row, `${row + 1}${column}.5`))]),
  ], [["C1", "Age of the gardener"], ["B2", "Under 30"], ["C2", "30 to 39"], ["D2", "40 to 49"], ["A3", "Too much work"], ["D3", 12.5]]],
])("in Excel, %s", async (_, drawn, expected) => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await convert("pdf-to-excel", "goods", drawnPages(drawn))).files[0]!.bytes as never);
  expect(expected.map(([cell]) => [cell, book.worksheets[0]!.getCell(cell).value])).toEqual(expected);
});

test("two lines to write on, one under the other, are two lines in Word, and a list with its pages has each number once in PowerPoint", async () => {
  const drawn = ["0.5 w 50 500 400 100 re S", write(60, 584, "What would you change first?"), "60 550 m 440 550 l S 60 520 m 440 520 l S", ...["A short history", "Bread for a crowd"].map((name, row) => write(60, 700 - 14 * row, `${row + 1}. ${name} ${". ".repeat(40)}${12 + row}`))];
  const [word, slide] = await Promise.all([["pdf-to-word", "word/document.xml"], ["pdf-to-powerpoint", "ppt/slides/slide1.xml"]].map(async ([tool, part]) => strFromU8(unzipSync((await convert(tool as "pdf-to-word", "lines", drawnPages(drawn))).files[0]!.bytes)[part!]!)));
  // Word draws one line for two paragraphs that follow each other with the same line.
  const lined = word!.split("<w:p>").slice(1).map((paragraph) => paragraph.includes("<w:pBdr>"));
  expect([lined.filter(Boolean).length, lined.some((own, index) => own && lined[index + 1])]).toEqual([2, false]);
  expect(slide!.match(/<a:buAutoNum/g)).toHaveLength(2);
});

test("in Word, the lists of two cells start each at its place", async () => {
  const drawn = ["0.5 w 40 600 510 100 re S 40 670 m 550 670 l S 290 600 m 290 700 l S", ...[["Risks", "Late delivery", "Few drivers"], ["Answers", "Two suppliers, with penalties", "Hiring starts in January"]].flatMap(([title, ...items], column) => [write(50 + 300 * column, 680, title!), ...items.flatMap((item, row) => [write(54 + 300 * column, 650 - 16 * row, "\\225"), write(64 + 300 * column, 650 - 16 * row, item)])])];
  const parts = unzipSync((await convert("pdf-to-word", "slide", drawnPages(drawn))).files[0]!.bytes);
  const [text, lists] = ["word/document.xml", "word/numbering.xml"].map((part) => strFromU8(parts[part]!)) as [string, string];
  const used = Array.from(text.matchAll(/<w:numId w:val="(\d+)"/g), ([, id]) => id);
  expect([used.length, new Set(used).size]).toEqual([4, 2]);
  const [first, second] = Array.from(lists.matchAll(/<w:lvl w:ilvl="0"[^]*?w:left="(\d+)"/g), ([, left]) => Number(left) / 20).slice(-2);
  expect(second! - first!).toBeCloseTo(50, 0); // farther from the edge of its cell
});

const HEADS = [["Item", 62], ["Description", 122], ["Qty", 300], ["Unit", 340]] as const;
test("in Excel, titles stand above their columns, numbers are numbers and white texts can be read", async () => {
  const drawn = [
    ...HEADS.map(([title, x], index) => `0.1 0.2 0.4 rg ${x - 2} 698 ${(HEADS[index + 1]?.[1] ?? 402) - x} 14 re f 1 g BT /F 9 Tf ${x} 702 Td (${title}) Tj ET`),
    ...["Bearing", "Filter", "Freight"].flatMap((name, row) => [`A-${row}`, name, String(row + 2), `${row + 4}1.50`].map((text, index) => write(HEADS[index]![1], 684 - 16 * row, text))),
    "0.4 0 0 rg 60 500 300 60 re f", "1 g BT /F 14 Tf 80 525 Td (The next quarter) Tj ET", write(60, 460, "Delivery"), write(300, 460, "12.50"),
  ];
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await convert("pdf-to-excel", "goods", drawnPages(drawn))).files[0]!.bytes as never);
  const sheet = book.worksheets[0]!, rows: unknown[] = [];
  sheet.eachRow((row) => rows.push((row.values as unknown[]).slice(1)));
  expect(rows.slice(0, 2)).toEqual([HEADS.map(([title]) => title), ["A-0", "Bearing", 2, 41.5]]);
  expect(rows.at(-1)).toEqual(["Delivery", 12.5]);
  sheet.eachRow((row) => row.eachCell((cell) => expect([cell.font.color?.argb, cell.fill?.type === "pattern"]).not.toEqual(["FFFFFFFF", false])));
});

test("panels side by side are columns with their colors, not a table, and a stamp leaves the texts under it", () => {
  const panels = ["0.9 0.95 1", "0 0.4 0.6", "0.5 0.1 0.1"].flatMap((color, index) => [`${color} rg ${198 * index} 0 198 842 re f`, `${index ? 1 : 0} g`, ...["Prices", "Opening hours", "How to get here", "What to see", "Groups", "Contact"].map((text, row) => `BT /F 12 Tf ${198 * index + 20} ${760 - (40 + 7 * index) * row} Td (${text} ${index}) Tj ET`)]);
  const [block] = readDocument(openPdf(drawnPages(panels))).pages[0]!.blocks;
  expect(block?.kind === "columns" && block.columns.map((column) => column.blocks.map((own) => own.kind === "table" && own.frame && own.cells[0]!.fill))).toEqual([["#e5f2ff"], ["#006699"], ["#801a1a"]]);
  const rows = ["Item", "Lamp", "Door", "Lock"].flatMap((name, row) => [write(60, 700 - 16 * row, name), write(300, 700 - 16 * row, row ? `${row}.50` : "Price")]);
  const stamp = ["q 0.97 0.26 -0.26 0.97 280 660 cm 1 0 0 RG 1 0 0 rg 2 w 0 0 90 34 re S BT /F 26 Tf 8 8 Td (PAID) Tj ET Q"];
  const [page] = readDocument(openPdf(drawnPages([...rows, ...stamp]))).pages;
  expect(tablesOf(page!.blocks).map((table) => table.cells.map((cell) => paragraphsOf(cell.blocks).map(({ runs }) => runs.map((run) => run.text).join("")).join()))).toEqual([["Item", "Price", "Lamp", "1.50", "Door", "2.50", "Lock", "3.50"]]);
  expect(page!.turned).toHaveLength(1);
});

test("a text beside another one has a column and a row of its size in Excel", async () => {
  const text = "Before and after the use of the command that selects a whole sentence", book = new ExcelJS.Workbook();
  await book.xlsx.load((await convert("pdf-to-excel", "rows", drawnPages([write(60, 700, "Figure 1"), write(160, 700, text)]))).files[0]!.bytes as never);
  const [sheet] = book.worksheets, { width } = sheet!.getColumn(2);
  expect(sheet!.getCell("B1").value).toBe(text);
  expect(sheet!.getRow(1).height * width! * 5.2).toBeGreaterThan(text.length * 0.47 * 10 * 13); // the room for its lines
});

test.each([
  ["a last line far below the others leaves", [write(400, 40, "Total: 12 / 15")]],
  ["notes under a line at the foot of a page leave", ["0.5 w 60 64 m 200 64 l S", write(70, 52, "* Or the one on your phone."), write(70, 40, "** Without the holidays.")]],
])("%s some room in Word, so as to stay on the page", async (_, foot) => {
  const bytes = drawnPages([write(60, 700, "Explain the difference."), ...foot]);
  const [first, last] = readDocument(openPdf(bytes)).pages[0]!.blocks as [Paragraph, Paragraph];
  const document = strFromU8(unzipSync((await convert("pdf-to-word", "test", bytes)).files[0]!.bytes)["word/document.xml"]!);
  const above = Math.max(...Array.from(document.matchAll(/w:before="(\d+)"/g), ([, space]) => Number(space) / 20));
  expect(last.box[1] - first.box[3] - above).toBeGreaterThan(8);
});

test("turned names stand over the colors of their cells in Word", async () => {
  const cells = ["Main Street", "Twin Hill Mall"].map((name, index) => `0.1 0.3 0.7 rg ${100 + 60 * index} 600 60 100 re f 1 g BT /F 10 Tf 0 1 -1 0 ${134 + 60 * index} 612 Tm (${name}) Tj ET`);
  const times = [0, 1, 2].map((row) => [0, 1].map((index) => write(116 + 60 * index, 584 - 18 * row, `${6 + row}:${15 + index}`)).join(" "));
  const document = strFromU8(unzipSync((await convert("pdf-to-word", "stops", drawnPages([...cells, ...times]))).files[0]!.bytes)["word/document.xml"]!);
  const over = document.match(/<wp:anchor[^>]*behindDoc="0"/g) ?? [];
  expect(over.length + document.split("<w:textDirection").length - 1).toBe(2); // none is under the color
});

test.each([["Haifa", 400, [60, 90]], ["חיפה", 400, [60, 96.9]], ["חיפה", 94, [60, 94]]])("a cell just as wide as %s, in a place that ends at %d, goes %j", (word, right, expected) => {
  const [paragraph] = paragraphsOf(readDocument(openPdf(drawnPages([write(61, 700, "Haifa")]))).pages[0]!.blocks) as [Paragraph];
  const box: [number, number, number, number] = [60, 690, 90, 710];
  const table: Table = { kind: "table", box, frame: false, rtl: false, radius: 0, columns: [60, 90], rows: [690, 710], cells: [{ row: 0, column: 0, rowSpan: 1, columnSpan: 1, box, borders: {}, blocks: [{ ...paragraph, box: [61, 692, 89.1, 706], runs: [{ ...paragraph.runs[0]!, text: word }] }] }] };
  expect(edgesOf(table, { left: 60, right, y: 0, tight: 1, spare: 0 }).map((edge) => Math.round(10 * edge) / 10)).toEqual(expected);
});

test("the lines of a full page are closer when its font is replaced by a wider one", () => {
  const words = PROSE.match(/.{1,95}( |$)/g)!, bytes = drawnPages(Array.from({ length: 52 }, (_, row) => `0 g BT /T 11 Tf 60 ${790 - 14 * row} Td (${words[row % words.length]!.trim()}) Tj ET`));
  const { pages } = readDocument(openPdf(bytes)), file = { name: "page.pdf", bytes };
  const tight = (): number => partsOf(pages, file, [])[0]!.groups[0]!.place.tight;
  expect(tight()).toBe(1);
  for (const paragraph of paragraphsOf(pages[0]!.blocks)) for (const { style } of paragraph.runs) style.font = "Calluna";
  expect(tight()).toBeGreaterThanOrEqual(0.85);
  expect(tight()).toBeLessThan(1);
  // A large title may use the margin, so it keeps its place on a cover.
  const cover = readDocument(openPdf(drawnPages(["BT /F 84 Tf 50 200 Td (Garden tools) Tj ET", write(50, 40, "2026")])));
  for (const { runs } of paragraphsOf(cover.pages[0]!.blocks)) for (const run of runs) run.style = { ...run.style, bold: true, font: "Calluna" };
  expect(partsOf(cover.pages, file, [])[0]!.groups[0]!.place.tight).toBe(1);
});

test.each([["right above another one", 12, 9.3, 10.9], ["with room under it", 60, 11, 11]])("a text of a slide %s has letters of a size that can be read when its font is replaced by a wider one", (_, below, least, most) => {
  const texts = [95, 88].flatMap((long, index) => { const lines = Array.from(PROSE.matchAll(new RegExp(`.{1,${long}}( |$)`, "g")), ([line]) => line.trim()), top = 790 - 400 * index; return [...lines.map((line, row) => `0 g BT /T 11 Tf 60 ${top - 14 * row} Td (${line}) Tj ET`), `0 g BT /F 16 Tf 60 ${top - 14 * lines.length - below} Td (What comes next) Tj ET`]; });
  const layout = readDocument(openPdf(drawnPages(texts)));
  const sizes = (): number[] => slidesOf(layout).slides[0]!.items.flatMap((item) => (item.kind === "text" ? item.paragraphs.flatMap(({ runs }) => runs.map(({ style }) => style.size)) : [])).filter((size) => size < 12);
  expect(new Set(sizes())).toEqual(new Set([11]));
  for (const { runs } of paragraphsOf(layout.pages[0]!.blocks)) for (const { style } of runs) if (style.size === 11) style.font = "Calluna";
  expect(new Set(sizes()).size).toBe(1); // one size for the texts of a page
  expect(sizes()[0]).toBeGreaterThanOrEqual(least);
  expect(sizes()[0]).toBeLessThanOrEqual(most);
});

/** A record of a Windows drawing (EMF), and a drawing of such records, on a screen of 1000 dots and this many millimeters. */
const record = (type: number, ...values: number[]): number[] => [type, 8 + 4 * values.length, ...values];
const metafile = (records: number[], millimeters = 300): Uint8Array => new Uint8Array(new Int32Array([...record(1, 0, 0, 99, 99, 0, 0, 10000, 10000, 0x464d4520, 0x10000, 0, 0, 0, 0, 0, 0, 1000, 1000, millimeters, millimeters), ...records].map((value) => value | 0)).buffer);
const BOX = record(43, 0, 0, 50, 50);
test.each<[what: string, drawing: Uint8Array, shapes: number]>([
  ["more points than it holds", metafile([...BOX, ...record(4, 0, 0, 0, 0, 1e6, 0, 0)]), 1],
  ["fewer than no points", metafile([...BOX, ...record(4, 0, 0, 0, 0, -5, 0, 0)]), 1],
  ["more parts than it holds", metafile([...BOX, ...record(8, 0, 0, 0, 0, 0x7fffffff, 1, 0, 0)]), 1],
  ["parts that go past its points", metafile([...BOX, ...record(8, 0, 0, 0, 0, 1, 2, 900, 0, 0, 9, 9)]), 1],
  ["a text longer than itself", metafile([...BOX, ...record(84, 0, 0, 0, 0, 0, 0, 0, 0, 0, 900, 52, 0x410041)]), 1],
  ["no place for what it says, at the end of the file", metafile([...BOX, ...record(43)]), 1],
  ["a way back to states that never were", metafile([...BOX, ...Array.from({ length: 10 }, () => record(34, -2147483648)).flat(), ...BOX]), 2],
  ["the points of all the records after it", metafile(Array.from({ length: 7000 }, () => record(4, 0, 0, 0, 0, 12000)).flat()), 0],
  ["a screen of no size", metafile(BOX, 0), 0],
])("a damaged drawing of Windows is drawn without the record that claims %s", (_, drawing, shapes) => {
  const start = performance.now();
  expect(emfToSvg(drawing)?.match(/<(path|text) /g)?.length ?? 0).toBe(shapes);
  expect(performance.now() - start).toBeLessThan(500);
});

test("the places kept for drawings say their number once written in a PDF", () => {
  const numbers = [...Array.from({ length: 1000 }, (_, at) => at + 1), ...Array.from({ length: 258 }, (_, at) => 65279 + at)];
  const buffer = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buffer, "pdf", "compress=yes");
  for (const number of numbers) {
    writer.beginPage([0, 0, 100, 100]).fillImage(placeOf(number), [100, 0, 0, 100, 0, 0], 1);
    writer.endPage();
  }
  writer.close();
  const pdf = openPdf(buffer.asUint8Array().slice());
  const read = numbers.map((_, page) => { let found: number | undefined; pdf.findPage(page).get("Resources", "XObject").forEach((picture) => { found = numberOf(pdf, picture); }); return found; });
  expect(read).toEqual(numbers);
});

test("thousands of short strokes are read at once, and dashes among them are one line", () => {
  const dashes = Array.from({ length: 20 }, (_, at) => `${100 + 5 * at} 400.5 m ${103 + 5 * at} 400.5 l S`);
  const strokes = Array.from({ length: 12000 }, (_, at) => [20 + ((at * 7919) % 5600) / 10, 20 + ((at * 104729) % 3700) / 10]).map(([x, y]) => `${x} ${y} m ${x! + 3} ${y} l S`);
  const page = openPdf(drawnPages(["0.5 w", ...strokes, ...dashes])).loadPage(0);
  const start = performance.now();
  expect(readDrawings(page, [0, 0, 595, 842]).rules).toContainEqual(expect.objectContaining({ from: 100, to: 198, dotted: true }));
  expect(performance.now() - start).toBeLessThan(1500);
});
