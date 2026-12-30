import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import ExcelJS from "exceljs";
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import * as mupdf from "mupdf";
import PptxGenJS from "pptxgenjs";
import { CFB, utils, write } from "xlsx";
import ZAHL from "xlsx/dist/xlsx.zahl.mjs";
import { convertOps } from "../src/ops/convert";
import { makePdf } from "./make-pdf";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function download(page: Page): Promise<mupdf.PDFDocument> {
  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download again", exact: true }).click();
  return mupdf.Document.openDocument(await readFile(await (await waiting).path()), "application/pdf").asPDF()!;
}
const textOf = (document: mupdf.PDFDocument, page: number) => document.loadPage(page).toStructuredText("").asText().replace(/\s+/g, " ");

function sheet(bookType: "xls" | "xlsx" | "xlsm" | "ods" | "fods" | "numbers"): Uint8Array {
  const book = utils.book_new();
  const prices = utils.aoa_to_sheet([["Name", "Price"], ["Été", 1234.5], ["Debt", -5]]);
  if (bookType === "xlsx") prices.B3.z = "0;[Red]-0";
  prices.B2.z = "#,##0.00 €";
  utils.book_append_sheet(book, prices, "Prices");
  utils.book_append_sheet(book, utils.aoa_to_sheet([["Second"]]), "Other");
  return new Uint8Array(write(book, { type: "array", bookType, numbers: ZAHL }) as ArrayBuffer);
}

/** A workbook as programs that compute nothing write it, with a header and a footer. */
async function planned(): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook();
  const plan = book.addWorksheet("Plan");
  plan.addRows([["Rent", 1200], ["Food", 300.5]]);
  plan.getCell("B3").value = { formula: "SUM(B1:B2)" } as ExcelJS.CellFormulaValue;
  plan.getCell("B4").value = { formula: 'IF(B3>Rates!A1,"Too much",0/0)' } as ExcelJS.CellFormulaValue;
  plan.getCell("B5").value = { formula: 'WEBSERVICE("x")' } as ExcelJS.CellFormulaValue;
  plan.headerFooter = { oddHeader: '&L&"Arial,Bold"Budget&R&A', oddFooter: "&CPage &P of &N" };
  book.addWorksheet("Rates").addRow([1000]);
  const wide = book.addWorksheet("Wide", { pageSetup: { fitToPage: true, fitToWidth: 1, fitToHeight: 1 } });
  for (let row = 0; row < 90; row++) wide.addRow(Array.from({ length: 30 }, (_, column) => `${row}-${column}`));
  return new Uint8Array(await book.xlsx.writeBuffer() as ArrayBuffer);
}
/** A chart whose days are plain numbers in it, and dates in the cells that it calls. */
function charted(): Uint8Array {
  const book = utils.book_new();
  utils.book_append_sheet(book, { A1: { t: "n", v: 46356, z: "dd/mm/yyyy" }, B1: { t: "n", v: 812 }, "!ref": "A1:B1" }, "Sales");
  const parts = unzipSync(new Uint8Array(write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer));
  const link = (type: string, target: string): Uint8Array => strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="x/${type}" Target="${target}"/></Relationships>`);
  const numbers = (kind: string, cell: string, value: number): string => `<c:${kind}><c:numRef><c:f>Sales!$${cell}$1</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="1"/><c:pt idx="0"><c:v>${value}</c:v></c:pt></c:numCache></c:numRef></c:${kind}>`;
  parts["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(parts["xl/worksheets/sheet1.xml"]!).replace("</worksheet>", '<drawing xmlns:r="r" r:id="r1"/></worksheet>'));
  return zipSync({
    ...parts, "xl/worksheets/_rels/sheet1.xml.rels": link("drawing", "../drawings/drawing1.xml"), "xl/drawings/_rels/drawing1.xml.rels": link("chart", "../charts/chart1.xml"),
    "xl/drawings/drawing1.xml": strToU8('<d:wsDr xmlns:d="d" xmlns:a="a" xmlns:c="c" xmlns:r="r"><d:twoCellAnchor><d:from><d:col>0</d:col><d:row>2</d:row></d:from><d:to><d:col>5</d:col><d:row>20</d:row></d:to><d:graphicFrame><a:graphic><a:graphicData><c:chart r:id="r1"/></a:graphicData></a:graphic></d:graphicFrame></d:twoCellAnchor></d:wsDr>'),
    "xl/charts/chart1.xml": strToU8(`<c:chartSpace xmlns:c="c"><c:chart><c:plotArea><c:barChart><c:ser><c:tx><c:v>Income</c:v></c:tx>${numbers("cat", "A", 46356)}${numbers("val", "B", 812)}</c:ser></c:barChart></c:plotArea><c:legend/></c:chart></c:chartSpace>`),
  });
}
/** The first of October 2026, a little before half past two, in many formats. */
const DATES: [format: string, text: string][] = [
  ["dd.mm.yy", "01.10.26"],
  ["d. mmm yy", "1. Oct 26"],
  ["[$-407]d. mmmm yyyy;@", "1. Oktober 2026"],
  ["[$-40C]dddd d mmmm yyyy", "jeudi 1 octobre 2026"],
  ["[$-415]d mmmm yyyy", "1 października 2026"],
  ["[$-de-CH]ddd dd.mm.yyyy hh:mm", "Do 01.10.2026 14:29"],
  ["hh.mm.ss", "14.29.46"],
  ["[h]:mm", "1111118:29"],
  ["mm:ss.0", "29:45.6"],
  ["h.mm AM/PM", "2.29 PM"],
  ["yyyy. m. d.", "2026. 10. 1."],
  ["yyyy年m月d日", "2026年10月1日"],
  ["TT.MM.JJJJ", "01.10.2026"],
  ["jj/mm/aaaa", "01/10/2026"],
  ["[$-F800]dddd, mmmm dd, yyyy", "Thursday, October 1, 2026"],
  ["m/d/yy", "10/1/26"],
  ["0.00", "46296.60"],
];
function dated(): Uint8Array {
  const book = utils.book_new();
  utils.book_append_sheet(book, { ...Object.fromEntries(DATES.map(([z], at) => [`A${at + 1}`, { t: "n", v: 46296.604, z }])), "!ref": `A1:A${DATES.length}` }, "Dates");
  return new Uint8Array(write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}
/** Paragraphs with a tab and a hanging indent, justified or not, that go over several lines. */
async function hanging(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  for (const at of [0, 1, 2]) slide.addText("mark", { x: 1, y: 1 + at, w: 4, h: 1, fontSize: 12, margin: 0 });
  const parts = unzipSync(new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer));
  const looks = ['algn="just"', 'algn="l"', 'algn="just"'];
  let at = 0;
  const path = "ppt/slides/slide1.xml";
  parts[path] = strToU8(strFromU8(parts[path]!).replace(/<a:p>.*?<\/a:p>/gs, () => `<a:p><a:pPr ${looks[at]} marL="457200" indent="-457200"><a:buNone/>${at === 2 ? "" : '<a:tabLst><a:tab pos="457200" algn="l"/></a:tabLst>'}</a:pPr><a:r><a:rPr lang="en-US" sz="1200"/><a:t>${++at}.1\t${"Hanging words ".repeat(8)}end</a:t></a:r></a:p>`));
  return zipSync(parts);
}
/** A list for each kind of number, from 27 on for the first one. */
async function lettered(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  for (const [at, style] of ["alphaLcPeriod", "alphaLcParenBoth", "alphaUcParenBoth", "romanLcParenBoth", "romanLcParenR", "romanUcParenBoth", "romanUcParenR", "circleNumDbPlain", "arabicParenBoth"].entries()) {
    slide.addText([1, 2].map(() => ({ text: "x", options: { bullet: { type: "number", style: style as "alphaLcPeriod", numberStartAt: at ? 1 : 27 }, breakLine: true } })), { x: 1 + 3 * (at % 3), y: 0.5 + Math.floor(at / 3), w: 2, h: 0.8, margin: 0, fontSize: 12, valign: "top" });
  }
  return new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer);
}
/** Tables whose style is only named: a grid, then Medium Style 3 with a first row, a first column and a last row. */
async function gridded(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  for (const y of [0.5, 2.5]) slide.addTable(["Head", "Body", "Foot"].map((name) => [{ text: name }, { text: "x" }]), { x: 1, y, w: 4, h: 1.5, rowH: 0.5 });
  const parts = unzipSync(new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer));
  const styles = ["{5940675A-B579-460E-94D1-54222C63F5DA}", "{85BE263C-DBD7-4A20-BB59-AAB30ACAA65A}"];
  const xml = strFromU8(parts["ppt/slides/slide1.xml"]!).replace(/<a:tblPr\b[^>]*?(\/>|>.*?<\/a:tblPr>)/gs, () => { const id = styles.shift()!; return `<a:tblPr firstRow="1" bandRow="1"${styles.length ? "" : ' firstCol="1" lastRow="1"'}><a:tableStyleId>${id}</a:tableStyleId></a:tblPr>`; }).replace(/<a:tcPr\b[^>]*?(\/>|>.*?<\/a:tcPr>)/gs, "<a:tcPr/>");
  return zipSync({ ...parts, "ppt/slides/slide1.xml": strToU8(xml) });
}
/** Lines asked 17 points high, that hold a power (^), larger letters (_) and letters of another font (*). */
const EXACT = [["One"], ["Two", "^2", " up"], ["Three ", "*Ω≤", " x"], ["Four ", "_big"], ["Five"]];
async function exact(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  const run = (text: string) => ({ text: text.replace(/^[\^*_]/, ""), options: { fontSize: text.startsWith("_") ? 24 : 15, fontFace: text.startsWith("*") ? "Cambria" : "Arial", superscript: text.startsWith("^") } });
  slide.addText(EXACT.flatMap((line) => line.map((text, at) => ({ ...run(text), options: { ...run(text).options, breakLine: at === line.length - 1 } }))), { x: 1, y: 1, w: 4, h: 2, margin: 0, valign: "top", lineSpacing: 17 });
  return new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer);
}
/** A table read from the right, whose texts are read from the left. */
async function mirrored(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  deck.addSlide().addTable([[{ text: "2026 - 2020" }, { text: "abc (x)" }]], { x: 1, y: 1, w: 6, h: 0.5, border: { type: "none" } });
  const parts = unzipSync(new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer));
  const name = "ppt/slides/slide1.xml";
  return zipSync({ ...parts, [name]: strToU8(strFromU8(parts[name]!).replace("<a:tblPr", '<a:tblPr rtl="1"')) });
}
/** Rules one point thick, across and down, as those under the titles of slides. */
async function thin(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  slide.addShape("rect", { x: 1, y: 1, w: 7, h: 1 / 72, fill: { color: "FF0000" } });
  slide.addShape("rect", { x: 1, y: 2, w: 1 / 72, h: 3, fill: { color: "0000FF" } });
  return new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer);
}
/** The same in a Word file: a filled shape, and a line that has no height. */
const ruling = (y: number, height: number, look: string): string => `<w:p xmlns:p="p"><w:r><w:drawing><p:anchor><p:positionH relativeFrom="page"><p:posOffset>914400</p:posOffset></p:positionH><p:positionV relativeFrom="page"><p:posOffset>${y * 12700}</p:posOffset></p:positionV><p:extent cx="5080000" cy="${height * 12700}"/><p:wrapNone/><p:graphic><p:graphicData><p:wsp><p:spPr>${look}</p:spPr></p:wsp></p:graphicData></p:graphic></p:anchor></w:drawing></w:r></w:p>`;
/** A line without height on a slide of OpenDocument. */
const DRAWN_LINE = `<?xml version="1.0"?><office:document ${["office", "drawing", "style", "svg-compatible"].map((name) => `xmlns:${name === "drawing" ? "draw" : name.slice(0, name.startsWith("svg") ? 3 : 9)}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`).join(" ")} office:mimetype="application/vnd.oasis.opendocument.presentation"><office:automatic-styles><style:style style:name="g" style:family="graphic"><style:graphic-properties draw:stroke="solid" svg:stroke-color="#ff0000" svg:stroke-width="2pt"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:line draw:style-name="g" svg:x1="72pt" svg:y1="100pt" svg:x2="472pt" svg:y2="100pt"/></draw:page></office:presentation></office:body></office:document>`;
const INK = '<p:solidFill><p:srgbClr val="FF0000"/></p:solidFill>';
/** A Windows drawing (EMF) of 100 by 100 points, with a red rectangle on its right half. */
function metafile(): Uint8Array {
  const record = (type: number, ...values: number[]): number[] => [type, 8 + 4 * values.length, ...values];
  const body = [
    ...record(39, 1, 0, 0x0000ff, 0), ...record(37, 1), ...record(37, 0x80000008), // a red brush, and no pen
    ...record(43, 50, 0, 100, 100), ...record(14, 0, 0, 20),
  ];
  const head = record(1, 0, 0, 99, 99, 0, 0, 10000, 10000, 0x464d4520, 0x10000, 88 + 4 * body.length, 6, 2, 0, 0, 0, 100, 100, 100, 100);
  return new Uint8Array(new Int32Array([...head, ...body].map((value) => value | 0)).buffer);
}
/** What slides ask that the library leaves out: drawings of Windows, hidden axes, turned text, margins at the right, texts that go past their box. */
async function asked(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const [first, second] = [deck.addSlide(), deck.addSlide()];
  first.addImage({ data: `image/gif;base64,${TWO_FRAMES.toString("base64")}`, x: 1, y: 1, w: 1, h: 1 });
  first.addChart(deck.ChartType.bar, [{ name: "A", labels: ["x"], values: [25] }, { name: "B", labels: ["x"], values: [25] }], { x: 3, y: 1, w: 2, h: 2, barGrouping: "stacked", barDir: "col", chartColors: ["0000FF", "FF0000"], barGapWidthPct: 0, layout: { x: 0, y: 0, w: 1, h: 1 } });
  first.addText("Upward words", { x: 6, y: 1, w: 0.5, h: 2, fontSize: 12, margin: 0, vert: "vert270" });
  first.addText("Last line\n".repeat(9), { x: 7, y: 4.5, w: 2, h: 1, fontSize: 18, margin: 0, valign: "top", fill: { color: "EEEEEE" } });
  first.addShape("triangle", { x: 1, y: 3, w: 2, h: 1, fill: { color: "ABCDEF" } });
  second.addText("Large words stay large", { x: 1, y: 1, w: 3, h: 0.2, fontSize: 24, margin: 0, align: "right", valign: "top", fit: "resize" });
  second.addText("Narrow", { x: 1, y: 3, w: 4, h: 1, fontSize: 12, margin: 0 });
  second.addText("\u2060\u2062\u2061\u2062\u2062\u2060Marked", { x: 1, y: 4, w: 4, h: 1, fontSize: 12, margin: 0 });
  second.addText(["One", "Two", "Three"].map((text, at) => ({ text, options: { bullet: { type: "number" }, indentLevel: Number(at === 1), breakLine: true } })), { x: 6, y: 3, w: 3, h: 1, fontSize: 12, margin: 0 });
  second.addText("v", { x: 6, y: 1, w: 1, h: 1, fontSize: 12, margin: 0, fontFace: "Wingdings" });
  const parts = unzipSync(new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer));
  const change = (name: RegExp, by: (xml: string) => string): void => { for (const path of Object.keys(parts)) if (name.test(path)) parts[path] = strToU8(by(strFromU8(parts[path]!))); };
  const picture = Object.keys(parts).find((path) => path.endsWith(".gif"))!;
  parts[picture.replace(/gif$/, "emf")] = new Uint8Array(metafile());
  change(/slides\/_rels|Content_Types/, (xml) => xml.replaceAll(".gif", ".emf").replaceAll('"gif"', '"emf"').replaceAll("image/gif", "image/x-emf"));
  change(/charts\/chart\d+\.xml$/, (xml) => xml.replace(/<c:(cat|tx)>.*?<\/c:\1>/gs, "").replace(/(<c:valAx>.*?<c:scaling>).*?(<\/c:scaling>)\s*<c:delete val="0"\/>/s, '$1<c:orientation val="minMax"/><c:max val="100"/><c:min val="0"/>$2<c:delete val="1"/>'));
  change(/slides\/slide2\.xml$/, (xml) => xml.replace(/<a:pPr[^>]*?(\/?)>((?:(?!<a:p>).)*Narrow)/s, '<a:pPr algn="r" marR="1828800"$1>$2'));
  // A triangle filled with that drawing.
  change(/slides\/slide1\.xml$/, (xml) => xml.replace(/<a:solidFill><a:srgbClr val="ABCDEF"[^]*?<\/a:solidFill>/, `<a:blipFill><a:blip r:embed="${/r:embed="([^"]+)"/.exec(xml)![1]}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>`));
  return zipSync(parts);
}
/** A chart whose long title stands over its legend and its names, and one with two rings. */
async function headed(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  const labels = ["North", "South", "East"];
  slide.addChart(deck.ChartType.bar, [{ name: "Sales", labels, values: [30, 45, 12] }, { name: "Costs", labels, values: [20, 25, 40] }], { x: 0.5, y: 0.5, w: 3, h: 3, showTitle: true, title: "A long title that goes over two lines", titleFontSize: 18, showLegend: true, legendPos: "t" });
  slide.addChart(deck.ChartType.doughnut, [{ name: "Sales", labels, values: [30, 45, 12] }], { x: 5, y: 1, w: 4, h: 4, holeSize: 40, chartColors: ["FF0000", "00FF00", "0000FF"], showPercent: true, showLabel: true, dataLabelFontSize: 8 });
  const parts = unzipSync(new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer));
  const path = Object.keys(parts).find((name) => /charts\/chart\d+\.xml$/.test(name) && strFromU8(parts[name]!).includes("doughnutChart"))!;
  parts[path] = strToU8(strFromU8(parts[path]!).replace(/<c:ser>.*?<\/c:ser>/s, (ring) => ring + ring.replace('<c:order val="0"/>', '<c:order val="1"/>').replace(/<c:v>(30|45|12)<\/c:v>/g, "<c:v>10</c:v>")));
  return zipSync(parts);
}
/** A deck whose chart and picture stay beside its slides, and that never says how large its letters are. */
async function elsewhere(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  slide.addText("Open hours", { x: 1, y: 0.2, w: 4, h: 0.5, margin: 0, align: "right" });
  slide.addImage({ data: `image/png;base64,${PIXEL}`, x: 6, y: 1, w: 1, h: 1 });
  slide.addChart(deck.ChartType.bar, [{ name: "Lane", labels: ["Mon"], values: [5] }], { x: 1, y: 1, w: 3, h: 3, chartColors: ["0000FF"], barGapWidthPct: 0, layout: { x: 0, y: 0, w: 1, h: 1 } });
  const parts = unzipSync(new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer));
  return zipSync(Object.fromEntries(Object.entries(parts).map(([path, bytes]) => {
    if (!/\.(xml|rels)$/.test(path)) return [path.replace("ppt/media/", "ppt/slides/media/"), bytes];
    const xml = strFromU8(bytes).replace(/"\.\.\/(charts|media)\//g, '"/ppt/slides/$1/').replace(/\/ppt\/(charts|media)\//g, "/ppt/slides/$1/").replace(/<p:(defaultTextStyle|txStyles)>.*?<\/p:\1>/s, "");
    return [path.replace("ppt/charts/", "ppt/slides/charts/"), strToU8(path === "ppt/slides/slide1.xml" ? xml.replace(/ sz="\d+"/g, "") : xml)];
  })));
}
/** Bars on one another that go up and down, a pie where one part has a color of its own, and axes with little room for their numbers. */
async function counted(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  const bars = [{ name: "Up", labels: ["A"], values: [9] }, { name: "Down", labels: ["A"], values: [-4] }];
  const looks = { barGapWidthPct: 0, chartColors: ["0000FF", "FF0000"], valAxisLabelFontSize: 18, catAxisHidden: true };
  slide.addChart("bar", bars, { ...looks, x: 0, y: 0, w: 4, h: 3, barGrouping: "stacked", showValAxisTitle: true, valAxisTitle: "Visits" });
  slide.addChart("bar", bars, { ...looks, x: 0, y: 3, w: 4, h: 2.5, barGrouping: "percentStacked", barDir: "bar" });
  slide.addChart("pie", [{ name: "Repairs", labels: ["Paint", "Glass", "Wood"], values: [52, 45, 3] }], { x: 5, y: 1, w: 4, h: 4, showValue: true, showPercent: false, dataLabelFormatCode: '0"%"', dataLabelPosition: "bestFit", chartColors: ["00FF00", "0000FF", "FF0000"] });
  const parts = unzipSync(new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer));
  const path = Object.keys(parts).find((name) => /charts\/chart\d+\.xml$/.test(name) && strFromU8(parts[name]!).includes("pieChart"))!;
  let at = 0;
  parts[path] = strToU8(strFromU8(parts[path]!).replace(/<c:dPt>.*?<\/c:dPt>/gs, (own) => (at++ ? "" : own)));
  return zipSync(parts);
}
/** Eight hundred small drawings on a slide. */
async function crowded(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  for (let at = 0; at < 800; at++) slide.addShape("triangle", { x: 0.2 * (at % 40) + 1, y: 0.2 * Math.floor(at / 40) + 1, w: 0.2, h: 0.2, fill: { color: at % 2 ? "FF0000" : "0000FF" } });
  slide.addText("End", { x: 1, y: 0.2, w: 2, h: 0.5 });
  slide.addText("Name\t", { x: 1, y: 5.1, w: 4, h: 0.3, margin: 0, fontSize: 48, color: "FF0000", underline: { style: "sng" }, tabStops: [{ position: 3 }] }); // two lines to write on
  slide.addShape("rect", { x: 6, y: 382 / 72, w: 3, h: 0.008, fill: { color: "0000FF" } });
  return new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer);
}
/** A radar whose names are wide, and a column whose label says no font and no size. */
async function spread(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  const labels = ["Performance", "Affordability", "Dependability", "Accessibility", "Sustainability"];
  slide.addChart(deck.ChartType.radar, [{ name: "Us", labels, values: [4, 3, 5, 2, 4] }], { x: 0.5, y: 0.5, w: 4, h: 3, catAxisLabelFontSize: 18, valAxisHidden: true });
  slide.addChart(deck.ChartType.bar, [{ name: "Us", labels: ["Mon"], values: [5] }], { x: 5, y: 0.5, w: 4, h: 3, showValue: true, valAxisHidden: true, catAxisHidden: true });
  const parts = unzipSync(new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer));
  const root = '<c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr sz="1800"/></a:pPr></a:p></c:txPr></c:chartSpace>';
  return zipSync(Object.fromEntries(Object.entries(parts).map(([path, bytes]) => [path, /charts\/chart\d+\.xml$/.test(path) && strFromU8(bytes).includes("barChart") ? strToU8(strFromU8(bytes).replace(/(<c:dLbls>.*?)<c:txPr>.*?<\/c:txPr>/gs, "$1").replace(/<c:txPr>(?:(?!<\/c:txPr>).)*<\/c:txPr>(?=<c:externalData|<\/c:chartSpace>)/s, "").replace("</c:chartSpace>", root)) : bytes])));
}
/** A text in two columns, a number wider than its indent, a box that only holds a line to write on, and a shape with a shadow. */
async function columned(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  slide.addText("word ".repeat(60).trim(), { x: 1, y: 1, w: 6, h: 1, margin: 0, fontSize: 12, valign: "top" });
  slide.addText([{ text: "Wide", options: { bullet: { type: "number", style: "arabicParenR", indent: 10 } } }], { x: 1, y: 3, w: 6, h: 1, margin: 0, fontSize: 48, valign: "top" });
  slide.addText("\t", { x: 1, y: 4.5, w: 6, h: 0.5, margin: 0, fontSize: 48, color: "FF0000", underline: { style: "sng" }, tabStops: [{ position: 3 }] });
  slide.addText([{ text: "for", options: { breakLine: false } }, { text: "    plant", options: { softBreakBefore: true } }], { x: 1, y: 2.3, w: 6, h: 0.6, margin: 0, fontSize: 12, fontFace: "Courier New" });
  slide.addShape("rect", { x: 8, y: 1, w: 1, h: 1, fill: { color: "FF0000" }, shadow: { type: "outer", blur: 1, offset: 10, angle: 45, color: "000000", opacity: 1 } });
  const parts = unzipSync(new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer));
  const path = "ppt/slides/slide1.xml";
  return zipSync({ ...parts, [path]: strToU8(strFromU8(parts[path]!).replace("<a:bodyPr ", '<a:bodyPr numCol="2" spcCol="914400" ')) });
}
/** Amounts in formats that the library does not know. */
function priced(): Uint8Array {
  const book = utils.book_new();
  utils.book_append_sheet(book, { A1: { t: "n", v: 1234.5, z: "£#,##0.00" }, B1: { t: "n", v: 1234.5, z: "# ##0,00" }, "!ref": "A1:B1" }, "Prices");
  return new Uint8Array(write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}
/** A sheet with the numbers 1 to 4 in each column, and a rule of conditional formatting for each. The first cell that they find is red. */
const RULES = [
  '<cfRule type="cellIs" operator="greaterThan" dxfId="0" priority="1"><formula>3</formula></cfRule>',
  '<cfRule type="cellIs" operator="between" dxfId="0" priority="2"><formula>$A$2</formula><formula>3</formula></cfRule>',
  '<cfRule type="expression" dxfId="0" priority="3"><formula>MOD(A1,2)=0</formula></cfRule>',
  '<cfRule type="top10" bottom="1" rank="2" dxfId="0" priority="4"/>',
  '<cfRule type="aboveAverage" dxfId="0" priority="5"/>',
  '<cfRule type="uniqueValues" dxfId="0" priority="6"/>',
  '<cfRule type="colorScale" priority="7"><colorScale><cfvo type="min"/><cfvo type="max"/><color rgb="FFFF0000"/><color rgb="FF0000FF"/></colorScale></cfRule>',
  '<cfRule type="dataBar" priority="8"><dataBar><cfvo type="num" val="3"/><cfvo type="max"/><color rgb="FFFF0000"/></dataBar></cfRule>',
];
const RULED = ["fff fff fff f00", "fff f00 f00 fff", "fff f00 fff f00", "f00 f00 fff fff", "fff fff f00 f00", "f00 f00 f00 f00", "f00 a05 50a 00f", "fff fff fff f22"];
function ruled(): Uint8Array {
  const book = utils.book_new();
  utils.book_append_sheet(book, { ...utils.aoa_to_sheet([1, 2, 3, 4].map((row) => RULES.map(() => row))), "!cols": RULES.map(() => ({ wpx: 64 })) }, "Rules");
  const parts = unzipSync(new Uint8Array(write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer));
  const change = (path: string, from: RegExp, to: string): void => { parts[path] = strToU8(strFromU8(parts[path]!).replace(from, to)); };
  change("xl/worksheets/sheet1.xml", /(?<=<\/sheetData>)/, RULES.map((rule, at) => { const column = utils.encode_col(at); return `<conditionalFormatting sqref="${column}1:${column}1048576">${rule.replace("A1", `${column}1`)}</conditionalFormatting>`; }).join(""));
  change("xl/styles.xml", /<dxfs[^>]*\/>/, '<dxfs count="1"><dxf><fill><patternFill><bgColor rgb="FFFF0000"/></patternFill></fill></dxf></dxfs>');
  return zipSync(parts);
}
/** The same rules at the end of an OpenDocument sheet, or the first ones in the styles of its cells, as older programs write them. */
function openRuled(isOld: boolean): string {
  const condition = (value: string): string => `<calcext:condition calcext:apply-style-name="Red" calcext:value="${value}" calcext:base-cell-address="Rules.A1"/>`;
  const limit = (name: string, type: string, color = ""): string => `<calcext:${name} calcext:value="3" calcext:type="${type}" ${color && `calcext:color="${color}"`}/>`;
  const rules = [
    condition("&gt;3"), condition("between([.$A$2],3)"), condition("formula-is(MOD([.A1];2)=0)"), condition("bottom-elements(2)"), condition("above-average"), condition("unique"),
    `<calcext:color-scale>${limit("color-scale-entry", "minimum", "#ff0000")}${limit("color-scale-entry", "maximum", "#0000ff")}</calcext:color-scale>`,
    `<calcext:data-bar calcext:positive-color="#ff0000">${limit("formatting-entry", "number")}${limit("formatting-entry", "maximum")}</calcext:data-bar><calcext:date-is calcext:style="Red" calcext:date="today"/>`,
  ];
  const map = (column: string, condition: string): string => `<style:style style:name="${column}" style:family="table-cell"><style:map style:condition="${condition}" style:apply-style-name="Red" style:base-cell-address="Rules.${column}1"/></style:style>`;
  const rows = (styles: string[]): string => `<table:table table:name="Rules">${[1, 2, 3, 4].map((row) => `<table:table-row>${styles.map((style) => `<table:table-cell table:style-name="${style}" office:value-type="float" office:value="${row}"><text:p>${row}</text:p></table:table-cell>`).join("")}</table:table-row>`).join("")}`;
  const names = ["urn:oasis:names:tc:opendocument:xmlns:", "office table text style", "fo"];
  return `<?xml version="1.0"?><office:document ${names[1]!.split(" ").map((name) => `xmlns:${name}="${names[0]}${name}:1.0"`).join(" ")} xmlns:fo="${names[0]}xsl-fo-compatible:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0" office:mimetype="application/vnd.oasis.opendocument.spreadsheet"><office:styles><style:style style:name="Red" style:family="table-cell"><style:table-cell-properties fo:background-color="#ff0000"/></style:style>${map("A", "cell-content()&gt;3")}${map("B", "cell-content-is-between([.$A$2],3)")}${map("C", "of:is-true-formula(MOD([.C1];2)=0)")}</office:styles><office:body><office:spreadsheet>`
    + (isOld ? rows(["A", "B", "C"]) : `${rows(rules.map(() => "Plain"))}<calcext:conditional-formats>${rules.map((rule, at) => { const column = utils.encode_col(at); return `<calcext:conditional-format calcext:target-range-address="Rules.${column}1:Rules.${column}1048576">${rule.replaceAll("A1", `${column}1`)}</calcext:conditional-format>`; }).join("")}</calcext:conditional-formats>`)
    + `</table:table></office:spreadsheet></office:body></office:document>`;
}
/** A sheet read from the right, whose texts are read from the left. */
function mirroredSheet(last = "abc (x)", options = ""): Uint8Array {
  const book = utils.book_new();
  utils.book_append_sheet(book, Object.assign(utils.aoa_to_sheet([["2026 - 2020", last]]), { "!cols": [{ wch: 13 }, { wch: 13 }] }), "A");
  book.Workbook = { Views: [{ RTL: true }] };
  const parts = unzipSync(new Uint8Array(write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer));
  const sheet = "xl/worksheets/sheet1.xml";
  parts[sheet] = strToU8(strFromU8(parts[sheet]!).replace("</sheetData>", `</sheetData>${options}`));
  return zipSync(parts);
}
/** Texts of a usual sheet: one that begins with a Hebrew letter, one said by hand to be read from the right, and one read from the left. */
const READ = ["מחיר: 20 ₪", "1 - 2", "abc (x)"];
function readSheet(): Uint8Array {
  const book = utils.book_new();
  utils.book_append_sheet(book, Object.assign(utils.aoa_to_sheet([READ]), { "!cols": READ.map(() => ({ wch: 20 })) }), "A");
  const parts = unzipSync(new Uint8Array(write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer));
  const [sheet, styles] = ["xl/worksheets/sheet1.xml", "xl/styles.xml"];
  parts[sheet!] = strToU8(strFromU8(parts[sheet!]!).replace('r="B1"', 'r="B1" s="1"'));
  parts[styles!] = strToU8(strFromU8(parts[styles!]!).replace(/<cellXfs.*<\/cellXfs>/s, '<cellXfs count="2"><xf fontId="0"/><xf fontId="0"><alignment readingOrder="2"/></xf></cellXfs>'));
  return zipSync(parts);
}
/** A table in a style of Excel, in a sheet that tells neither its widths nor its theme. */
function styled(style: string): Uint8Array {
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet([["Name", "May"], ["A", 1], ["B", 2], ["Total", 3], ["A remark that goes over the empty cells beside it"]]), "Table");
  const parts = unzipSync(new Uint8Array(write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer));
  parts["xl/worksheets/_rels/sheet1.xml.rels"] = strToU8('<Relationships><Relationship Id="t" Type="x/table" Target="../tables/table1.xml"/></Relationships>');
  parts["xl/tables/table1.xml"] = strToU8(`<table ref="A1:B4" totalsRowCount="1"><tableStyleInfo name="${style}" showRowStripes="1" showFirstColumn="1"/></table>`);
  delete parts["xl/theme/theme1.xml"];
  return zipSync(parts);
}
/** A small workbook with a value in its last cell, and a text that doubles in each row. */
function traps(): Uint8Array {
  const book = utils.book_new();
  utils.book_append_sheet(book, { A1: { t: "s", v: "first" }, B2: { t: "s", v: "last" }, "!ref": "A1:B2" }, "Far");
  const cells = Object.fromEntries(Array.from({ length: 39 }, (_, at) => [`A${at + 2}`, { t: "n", f: `A${at + 1}&A${at + 1}` }]));
  utils.book_append_sheet(book, { A1: { t: "s", v: "x".repeat(1000) }, ...cells, B1: { t: "n", f: "1+1" }, B2: { t: "n", f: 'REPT("ab",900000000)' }, "!ref": "A1:B40", "!rows": Array.from({ length: 40 }, (_, at) => ({ hidden: at > 0 })) }, "Formulas");
  const parts = unzipSync(new Uint8Array(write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer));
  parts["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(parts["xl/worksheets/sheet1.xml"]!).replace('r="2"', 'r="1048576"').replaceAll("B2", "XFD1048576"));
  const path = "xl/worksheets/sheet2.xml";
  parts[path] = strToU8(strFromU8(parts[path]!).replace(/<\/f><v>[^<]*<\/v>/g, "</f>"));
  return zipSync(parts);
}
/** An OpenDocument text with a table style that says no width. */
const openText = (body: string, styles = ""): string => `<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:mimetype="application/vnd.oasis.opendocument.text"><office:automatic-styles>${styles}<style:style style:name="T" style:family="table"><style:table-properties table:align="center"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document>`;
/** An OpenDocument sheet with these rows. */
const openSheet = (rows: string, styles = ""): string => `<?xml version="1.0" encoding="UTF-8"?><office:document xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:mimetype="application/vnd.oasis.opendocument.spreadsheet"><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:spreadsheet><table:table table:name="A">${rows}</table:table></office:spreadsheet></office:body></office:document>`;
/** A long text between two full cells, or beside an empty one, and what is seen of the line: it stops at the edge of the next full cell. */
const LONG = ["One two three four five six", "אחת שתיים שלוש ארבע חמש שש"] as const;
const cutSheet = (text: string, align: string, right: boolean, beside: string, before = "a"): string => openSheet(
  `<table:table-column table:number-columns-repeated="3"/><table:table-row>${[before, text, beside].map((word, at) => `<table:table-cell office:value-type="string"${at === 1 && align ? ' table:style-name="by-hand"' : ""}>${word && `<text:p>${word}</text:p>`}</table:table-cell>`).join("")}</table:table-row>`,
  `<style:style style:name="mirrored" style:family="table"><style:table-properties style:writing-mode="${right ? "rl-tb" : "lr-tb"}"/></style:style><style:style style:name="by-hand" style:family="table-cell"><style:table-cell-properties style:text-align-source="fix"/><style:paragraph-properties fo:text-align="${align}"/></style:style>`,
).replace('table:name="A"', 'table:name="A" table:style-name="mirrored"').replace("<office:document ", '<office:document xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" ');
/** A Word document with these paragraphs and tables. */
const word = (body: string, more: Zippable = {}): Uint8Array => zipSync({
  ...more,
  "_rels/.rels": strToU8('<Relationships><Relationship Id="a" Type="x/officeDocument" Target="word/document.xml"/></Relationships>'),
  "word/document.xml": strToU8(`<w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`),
});
/** An animated picture: a red point, then a blue one. */
const TWO_FRAMES = Buffer.from("R0lGODlhAQABAIAAAP8AAAAA/yH5BAAKAAAALAAAAAABAAEAAAICRAEAIfkEAAoAAAAsAAAAAAEAAQAAAgJMAQA7", "base64");

/** The sign that some programs leave where a picture was. */
function withoutPicture(file: Buffer): Uint8Array {
  const words = file.indexOf("appears here", 0, "utf16le");
  file.writeUInt16LE(0xfffc, words + 2 * "appears".length);
  return new Uint8Array(file);
}
/** The first bytes of a Word document: its version, and whether it has a password. */
function oldWord(version: number, flags: number): Uint8Array {
  const box = CFB.utils.cfb_new();
  const start = new Uint8Array(4096);
  start.set([0xec, 0xa5, version, 0, 0, 0, 0, 0, 0, 0, flags & 255, flags >> 8]);
  for (const name of ["WordDocument", "0Table"]) CFB.utils.cfb_add(box, `/${name}`, start);
  return Uint8Array.from(CFB.write(box, { type: "array" }) as number[]);
}

/** A ZIP that does not say that its names are in UTF-8, as Macs make them. */
function unmarked(files: Zippable): Uint8Array {
  const zip = Buffer.from(zipSync(files));
  for (const [sign, flag] of [["PK\x03\x04", 7], ["PK\x01\x02", 9]] as const) for (let at = zip.indexOf(sign, 0, "latin1"); at >= 0; at = zip.indexOf(sign, at + 1, "latin1")) zip[at + flag]! &= ~8;
  return zip;
}
/** A table where only the first row is a title, with a cell that goes down into the second one. */
function titled(): Uint8Array {
  const cell = (text: string, look = ""): string => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${look}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  return word(`<w:tbl><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(3)}</w:tblGrid>
    <w:tr><w:trPr><w:tblHeader/></w:trPr>${cell("Service", '<w:vMerge w:val="restart"/>')}${cell("Price", '<w:gridSpan w:val="2"/>')}</w:tr>
    <w:tr>${cell("", "<w:vMerge/>")}${cell("2026", '<w:shd w:val="clear" w:fill="FF0000"/>')}${cell("2027")}</w:tr><w:tr>${cell("Fuel")}${cell("1")}${cell("2")}</w:tr></w:tbl>`);
}
/** Lines on small pages, where only the third one has a footer: neither the first page nor the even ones. */
function footed(): Uint8Array {
  const line = (text: string): string => `<w:p><w:pPr><w:spacing w:line="400" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  return word(`${Array.from({ length: 20 }, (_, index) => line(`L${index + 1}`)).join("")}<w:sectPr><w:footerReference w:type="default" w:id="f"/><w:titlePg/><w:pgSz w:w="6000" w:h="4000"/><w:pgMar w:top="400" w:bottom="400" w:left="400" w:right="400" w:header="400" w:footer="800"/></w:sectPr>`, {
    "word/_rels/document.xml.rels": strToU8('<Relationships><Relationship Id="f" Type="x/footer" Target="footer.xml"/><Relationship Id="s" Type="x/settings" Target="settings.xml"/></Relationships>'),
    "word/footer.xml": strToU8(`<w:ftr xmlns:w="w">${line("Foot").repeat(3)}</w:ftr>`), "word/settings.xml": strToU8('<w:settings xmlns:w="w"><w:evenAndOddHeaders/></w:settings>'),
  });
}
/** Red pages with a wide column and a thin one: the first texts are cut by a column break, and the last ones go from column to column. */
function sided(shown: boolean): Uint8Array {
  const text = (words: string, before = ""): string => `<w:p><w:r>${before}<w:t>${words}</w:t></w:r></w:p>`;
  const parts = unzipSync(word(`${text(`${"wide ".repeat(12)}end`)}${text("Thin", '<w:br w:type="column"/>')}${text("many words ".repeat(12))}${text("Next", '<w:br w:type="column"/>')}${text("flowing ".repeat(16)).repeat(5)}${text("last")}
    <w:sectPr><w:pgSz w:w="8000" w:h="4000"/><w:pgMar w:top="400" w:bottom="400" w:left="400" w:right="400"/><w:cols w:num="2" w:equalWidth="0" w:space="100"><w:col w:w="5400" w:space="400"/><w:col w:w="1400"/></w:cols></w:sectPr>`, {
    "word/_rels/document.xml.rels": strToU8('<Relationships><Relationship Id="s" Type="x/settings" Target="settings.xml"/></Relationships>'),
    "word/settings.xml": strToU8(`<w:settings xmlns:w="w">${shown ? "<w:displayBackgroundShape/>" : ""}</w:settings>`),
  }));
  parts["word/document.xml"] = strToU8(strFromU8(parts["word/document.xml"]!).replace("<w:body>", '<w:background w:color="FF0000"/><w:body>'));
  return zipSync(parts);
}
/** A picture placed from the edges of the page, before the second of two short lines. */
const placed = `<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:mimetype="application/vnd.oasis.opendocument.text">
  <office:automatic-styles><style:page-layout style:name="P"><style:page-layout-properties fo:page-width="300pt" fo:page-height="200pt" fo:margin="50pt"/></style:page-layout>
    <style:style style:name="I" style:family="paragraph"><style:paragraph-properties fo:margin-left="30pt"/></style:style>
    ${["run-through", "parallel"].map((wrap) => `<style:style style:name="${wrap}" style:family="graphic"><style:graphic-properties style:wrap="${wrap}" style:run-through="background" style:horizontal-pos="from-left" style:horizontal-rel="page" style:vertical-pos="from-top" style:vertical-rel="page"/></style:style>`).join("")}</office:automatic-styles>
  <office:master-styles><style:master-page style:name="Standard" style:page-layout-name="P"/></office:master-styles>
  <office:body><office:text><text:p>One</text:p><text:p text:style-name="I">${[["run-through", 10, 150], ["parallel", 200, 60]].map(([style, x, y]) => `<draw:frame draw:style-name="${style}" text:anchor-type="char" svg:x="${x}pt" svg:y="${y}pt" svg:width="40pt" svg:height="40pt"><draw:image><office:binary-data>${PIXEL}</office:binary-data></draw:image></draw:frame>`).join("")}Two</text:p></office:text></office:body></office:document>`;
/** Small letters in paragraphs whose own letters are large, on lines of 20 points, then on lines of at least 50 points. */
const high = placed.replace(/<style:style.*<\/style:style>/s, ["fo:line-height=\"20pt\"", "style:line-height-at-least=\"50pt\""].map((line, at) => `<style:style style:name="H${at}" style:family="paragraph"><style:paragraph-properties ${line}/><style:text-properties fo:font-size="40pt"/></style:style>`).join("") + '<style:style style:name="S" style:family="text"><style:text-properties fo:font-size="8pt"/></style:style>')
  .replace(/<office:text>.*<\/office:text>/s, `<office:text>${[0, 0, 0, 0, 0, 1, 1, 1].map((at) => `<text:p text:style-name="H${at}"><text:span text:style-name="S">line${at}</text:span></text:p>`).join("")}</office:text>`);
/** A picture and a blue rectangle at their places on the page, and a table inside the cell of another one. */
const shapedText = ((): string => {
  const shape = (left: number, top: number, rest: string): string => `{\\shp{\\*\\shpinst\\shpleft${left}\\shptop${top}\\shpright${left + 800}\\shpbottom${top + 800}\\shpbxpage\\shpbypage\\shpwr3\\shpfblwtxt1${rest}}}`;
  const property = (name: string, value: string | number): string => `{\\sp{\\sn ${name}}{\\sv ${value}}}`;
  const drawn = shape(200, 3000, property("shapeType", 75) + property("pib", `{\\pict\\pngblip\\picwgoal800\\pichgoal800 ${Buffer.from(PIXEL, "base64").toString("hex")}}`)) + shape(5000, 3000, property("shapeType", 1) + property("fillColor", 0xff0000) + property("fLine", 0));
  const inner = (texts: string[]): string => `${texts.map((text) => `\\pard\\intbl\\itap2 ${text}\\nestcell{\\nonesttables\\par}`).join("")}{\\*\\nesttableprops\\trowd\\trgaph0\\cellx1000\\cellx2000\\nestrow}{\\nonesttables\\par}`;
  const outer = "\\trowd\\trgaph0\\cellx2000\\cellx4000";
  return `{\\rtf1\\paperw6000\\paperh4000\\margl1000\\margr1000\\margt1000\\margb400\\fs20{\\colortbl;\\red255\\green0\\blue0;} ${drawn}\\brdrb\\brdrs\\brdrw80\\brdrcf1 Text\\par\\pard ${outer}${inner(["Mon", "Tue"])}${inner(["Wed", "Thu"])}\\pard\\intbl Below\\cell Beside\\cell${outer}\\row\\pard End\\par}`;
})();
async function spoken(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  slide.addText("Shown", { x: 1, y: 1, w: 4, h: 1 });
  slide.addTable(["One", "Two", "Total"].map((name) => [{ text: name }]), { x: 1, y: 3, w: 4, h: 0.3 });
  slide.addNotes("Said");
  return new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer);
}
/** Shapes behind the text in another order than in the file, a picture cut to an ellipse, and writing that is turned. */
function shaped(): Uint8Array {
  const anchor = (order: number, x: number, y: number, width: number, height: number, inside: string): string => `<w:r><w:drawing><anchor behindDoc="1" relativeHeight="${order}"><positionH relativeFrom="page"><posOffset>${x * 12700}</posOffset></positionH><positionV relativeFrom="page"><posOffset>${y * 12700}</posOffset></positionV><extent cx="${width * 12700}" cy="${height * 12700}"/><wrapNone/><graphic><graphicData>${inside}</graphicData></graphic></anchor></w:drawing></w:r>`;
  const box = (color: string): string => `<wsp><spPr><prstGeom prst="rect"/><solidFill><srgbClr val="${color}"/></solidFill></spPr></wsp>`;
  const turned = '<w:r><w:pict><shape style="position:absolute;margin-left:200pt;margin-top:200pt;width:200pt;height:20pt;rotation:90" fillcolor="#ff0000"><textpath string="████"/></shape></w:pict></w:r>';
  return word(`<w:p>${anchor(3, 20, 20, 40, 40, box("00FF00"))}${anchor(1, 0, 0, 200, 400, box("0000FF"))}${anchor(2, 10, 10, 60, 60, box("FF0000"))}
    ${anchor(4, 20, 200, 100, 100, '<pic><blipFill><blip embed="p"/></blipFill><spPr><prstGeom prst="ellipse"/></spPr></pic>')}${turned}<w:r><w:t>Text</w:t></w:r></w:p>`, {
    "word/_rels/document.xml.rels": strToU8('<Relationships><Relationship Id="p" Type="x/image" Target="media/a.png"/></Relationships>'), "word/media/a.png": Buffer.from(PIXEL, "base64"),
  });
}
/** A slide with a thick line, a picture cut to an ellipse, and a ring beside its legend. */
async function ringed(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  const slide = deck.addSlide();
  slide.addShape("line", { x: 1, y: 4, w: 3, h: 0, line: { color: "FF0000", width: 8 } });
  slide.addImage({ data: `image/png;base64,${PIXEL}`, x: 1, y: 1, w: 3, h: 2, rounding: true });
  slide.addChart("doughnut", [{ name: "a", labels: ["North", "South"], values: [3, 1] }], { x: 5, y: 1, w: 4, h: 4, showLegend: true, legendPos: "r", chartColors: ["FF0000", "0000FF"], showPercent: false, showLabel: false });
  return new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer);
}
/** A ring that takes the name of its series as its title. */
async function named(): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  deck.addSlide().addChart("doughnut", [{ name: "Shares", labels: ["North", "South"], values: [1, 1] }], { x: 1, y: 1, w: 4, h: 3, chartColors: ["FF0000", "0000FF"], showPercent: false, showLabel: false });
  const parts = unzipSync(new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer));
  const path = Object.keys(parts).find((name) => /charts\/chart\d+\.xml$/.test(name))!;
  return zipSync({ ...parts, [path]: strToU8(strFromU8(parts[path]!).replace(/<c:autoTitleDeleted val="1"\/>/, '<c:autoTitleDeleted val="0"/>').replace(/<c:layout>.*?<\/c:layout>|<c:txPr>.*?<\/c:txPr>/gs, "").replace("</c:chartSpace>", '<c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr sz="1800"/></a:pPr></a:p></c:txPr></c:chartSpace>')) });
}
/** The color of the page at a point, or the color of the letters of a word. */
function colorOf(pdf: mupdf.PDFDocument, at: string | [x: number, y: number]): string {
  const hex = (color: number[]): string => color.map((part) => Math.round(part / 17).toString(16)).join("");
  if (typeof at !== "string") {
    const picture = pdf.loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB);
    return hex([...picture.getPixels().slice((at[1] * picture.getWidth() + at[0]) * 3, (at[1] * picture.getWidth() + at[0]) * 3 + 3)]);
  }
  let [text, colors]: [string, string[]] = ["", []];
  pdf.loadPage(0).toStructuredText("").walk({ onChar: (letter, _origin, _font, _size, _quad, color) => { text += letter; colors.push(hex(color.map((part) => part * 255))); } });
  return colors[text.indexOf(at)]!;
}
interface Case { tool: string; name: string; content: string | Uint8Array; pages: RegExp[]; links?: string[]; outline?: string[]; note?: RegExp; refused?: RegExp; others?: Record<string, string | Uint8Array>; size?: [number, number]; colors?: [at: string | [x: number, y: number], color: string][]; lefts?: Record<string, number>; within?: number; apart?: number; across?: string }

const cases: Case[] = [
  {
    tool: "html-to-pdf", name: "page.html", links: ["https://example.com/a", "#page=2"], outline: ["Report"],
    content: `<!doctype html><script>document.body.textContent = "ran"</script><h1>Report</h1><ol start="3"><li>Efficient</li></ol><p style="text-transform:uppercase">loud</p><p>日本語 한국어 Ελληνικά</p><a href="https://example.com/a">Site</a> <a href="#end">End</a><img src="https://example.com/x.png"><div style="break-after:page"></div><p id="end">Second</p>`,
    pages: [/Report 3\. Efficient LOUD 日本語 한국어 Ελληνικά Site End/, /^Second/], note: /one picture is on the web/,
  },
  { tool: "markdown-to-pdf", name: "a.md", content: "# One\n\n- [x] done\n\n| A | B |\n|--|--|\n| x | 1 |\n\n## Two", pages: [/One.*☑ done.*A B x 1 Two/], outline: ["One"] },
  { tool: "text-to-pdf", name: "a.txt", content: Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x0c, 0x80]), pages: [/^Café/, /^€/] },
  { tool: "csv-to-pdf", name: "a.csv", content: 'Name;Price\n"Pen; ""blue""";1,50', pages: [/Name Price Pen; "blue" 1,50/] },
  { tool: "xml-to-pdf", name: "a.xml", content: '<a id="1"><b>Text</b><c/></a>', pages: [/<a id="1"> <b>Text<\/b> <c\/> <\/a>/] },
  {
    tool: "email-to-pdf", name: "a.eml", pages: [/Subject Hello From Ann <ann@example\.com> To bob@example\.com .*Attachments notes\.txt Dear Bob/],
    content: ['From: Ann <ann@example.com>', "To: bob@example.com", "Subject: Hello", "Date: Mon, 1 Jan 2024 10:00:00 +0000", 'Content-Type: multipart/mixed; boundary="x"', "", "--x", "Content-Type: text/html", "", '<p>Dear Bob</p><img src="cid:p">', "--x", "Content-Type: image/png", "Content-ID: <p>", "Content-Transfer-Encoding: base64", "", PIXEL, "--x", "Content-Type: text/plain", 'Content-Disposition: attachment; filename="notes.txt"', "", "notes", "--x--", ""].join("\r\n"),
  },
  {
    tool: "epub-to-pdf", name: "a.epub", pages: [/Chapter • ○ inner .*بية/], lefts: { Chapter: 33 },
    content: zipSync({
      mimetype: strToU8("application/epub+zip"), "a.xhtml": strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><style>@page { margin: 10px }</style></head><body><h1>Chapter</h1><ul><li><ul><li>inner</li></ul></li></ul><p>العربية</p></body></html>'),
      "META-INF/container.xml": strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
      "c.opf": strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata/><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>'),
    }),
  },
  { tool: "ps-to-pdf", name: "a.eps", content: "%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 200 100\n/Helvetica findfont 20 scalefont setfont 10 40 moveto (Hello) show showpage\n", pages: [/Hello/] },
  {
    tool: "word-to-pdf", name: "old.doc", content: readFileSync("tests/fixtures/word.doc"), links: ["http://tika.apache.org/"],
    pages: [/^This is the header text\..*Footnote appears here1 .*• Bullet 1 .*2\) Number bullet 2 .*Row 1 Col 1 Row 1 Col 2 Row 1 Col 3 Row 2 Col 1 .*1 This is a footnote\./, /^This is the header text\..*Row 2 column 2/],
  },
  { tool: "word-to-pdf", name: "gone.doc", content: withoutPicture(readFileSync("tests/fixtures/word.doc")), pages: [/Footnote appearshere1 /, /./], note: /A picture that is not inside the file is not shown/ },
  { tool: "word-to-pdf", name: "word-95.doc", content: oldWord(104, 0), pages: [], refused: /older than Word 97.*save it as \.docx/ },
  { tool: "word-to-pdf", name: "locked.doc", content: oldWord(193, 0x100), pages: [], refused: /protected with a password/ },
  ...([["excel-to-pdf", "xls", "xls", /pictures and charts/], ["excel-to-pdf", "xlsx", "xlsx"], ["excel-to-pdf", "xltm", "xlsm", /macros are left out/], ["ods-to-pdf", "ods", "ods"], ["convert-to-pdf", "fods", "fods"], ["convert-to-pdf", "numbers", "numbers"]] as const).map(([tool, kind, format, note]): Case =>
    ({ tool, name: `old.${kind}`, content: sheet(format), pages: [/^xl/.test(kind) ? /Name Price Été 1,234\.50 ?€/ : /Name Price Été 1234\.5/, /^Second/], outline: ["Prices", "Other"], note })),
  { tool: "powerpoint-to-pdf", name: "old.ppt", content: readFileSync("tests/fixtures/slides.ppt"), pages: [/^This is a test title/, /^This is the title on page 2/] },
  {
    tool: "odg-to-pdf", name: "a.fodg", pages: [/Inside/], note: /shapes are shown as rectangles/,
    content: `<o:document xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:d="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:s="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><o:body><o:drawing><d:page><d:custom-shape s:x="2cm" s:y="2cm" s:width="5cm" s:height="3cm"><t:p>Inside</t:p><d:enhanced-geometry d:type="cloud"/></d:custom-shape></d:page></o:drawing></o:body></o:document>`,
  },
  { tool: "convert-to-pdf", name: "good.txt", content: "Good", pages: [], others: { "bad.docx": "PK\x03\x04 cut", "none.pdf": "" }, note: /bad\.docx is damaged/ },
  { tool: "convert-to-pdf", name: "none.pdf", content: "", others: { "bad.docx": "PK\x03\x04 cut" }, pages: [], refused: /None of these files.*none\.pdf: This file is empty.*bad\.docx is damaged/ },
  { tool: "convert-to-pdf", name: "cut.xlsx", content: sheet("xlsx").slice(0, 3000), pages: [], refused: /cut\.xlsx is damaged/ },
  { tool: "excel-to-pdf", name: "plan.xlsx", content: await planned(), pages: [/^Budget Plan Page 1 of 3 Rent 1200 Food 300\.5 1500\.5 Too much$/, /^1000/, /^0-0 .*89-29$/], note: /formulas have no result in the file, and were computed here\. Check these cells: Plan!B3, Plan!B4\./ },
  {
    tool: "rtf-to-pdf", name: "world.rtf", pages: [/🌍 हिन्दी नमूना ไทย ตัวอย่าง End/],
    content: `{\\rtf1\\ansi ${[..."🌍 हिन्दी नमूना ไทย ตัวอย่าง"].map((letter) => (letter === " " ? "{ }" : Array.from({ length: letter.length }, (_, at) => `\\u${letter.charCodeAt(at)}?`).join(""))).join("")} {\\deleted gone}End\\par}`, note: /tracked changes are shown as accepted/,
  },
  { tool: "word-to-pdf", name: "asia.docx", content: word("<w:p><w:r><w:t>合同编号 ご確認</w:t></w:r></w:p>"), pages: [/合同编号 ご確認/] },
  { tool: "gif-to-pdf", name: "two.gif", content: TWO_FRAMES, pages: [/^$/], note: /two\.gif is animated: the PDF shows its first picture/ },
  { tool: "jpg-to-pdf", name: "lying.jpg", content: Buffer.from(PIXEL, "base64"), pages: [/^$/] },
  {
    tool: "html-to-pdf", name: "print.html", pages: [/^Paper$/], size: [842, 595], note: /not in the file, and left out: plan\.png/,
    content: '<style>@page { size: A4 landscape } .paper { display: none } @media print { .paper { display: block } } @media screen { .paper { color: red } }</style><p class="paper">Paper</p><p style="display:none">Screen</p><img src="plan.png">',
  },
  { tool: "markdown-to-pdf", name: "note.md", content: "A fact[^1].\n\n- [ ] later\n\n[^1]: Its source.", pages: [/A fact1 ?\. .*☐ later 1\. Its source\./] },
  { tool: "markdown-to-pdf", name: "math.md", content: "So $a^2+b^2$, $\\frac{1}{x_1}$ and `$c$`, from $5 to $6, US$7 and CA$ or $\\foo$.\n\n$$\\sum_{i=1}^{n} \\sqrt{i} \\leq \\alpha\n$$", pages: [/^So a2 \+ b2, 1 x1 and \$c\$ , from \$5 to \$6, US\$7 and CA\$ or \$\\foo\$\. n ∑ i = 1 √i ≤ ?α$/], note: /A formula that holds a sign not known here/ },
  { tool: "csv-to-pdf", name: "long.csv", content: `Name;Price\n${"Pen;1,50\n".repeat(60)}`, pages: [/^Name Price/, /^Name Price/] },
  { tool: "text-to-pdf", name: "a.json", content: '{"a": 1}', pages: [/\{"a": 1\}/] },
  { tool: "zip-to-pdf", name: "a.zip", content: zipSync({ "10.pdf": makePdf(1, "Last"), "2.txt": strToU8("First"), "x.odd": strToU8("?") }), pages: [/^First/, /Last/], outline: ["2", "10"], note: /x\.odd/ },
  // Small files that would keep the page busy for ever.
  { tool: "excel-to-pdf", name: "far.xlsx", content: traps(), pages: [/^first last/, /^x+ 2/], note: /empty rows or columns in the sheet "Far" are left out/ },
  { tool: "excel-to-pdf", name: "double.xlsx", content: traps(), pages: [], note: /could not be computed here as Excel does, and are left empty: Formulas!B2, Formulas!A7, / },
  { tool: "ods-to-pdf", name: "grid.fods", content: openSheet('<table:table-row table:number-rows-repeated="1048576"><table:table-cell table:number-columns-repeated="16384" office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell></table:table-row>'), pages: [], refused: /has 1,048,576 rows and 16,384 columns/ },
  { tool: "csv-to-pdf", name: "wide.csv", content: `${",".repeat(20000)}a`, pages: [], refused: /has 20,001 columns/ },
  { tool: "rtf-to-pdf", name: "size.rtf", content: "{\\rtf1\\paperw2000000000\\paperh1\\fs2000000 A\\par}", pages: [], refused: /pages of 3,527,336\.9 by 0 cm/ },
  { tool: "word-to-pdf", name: "space.docx", content: word('<w:p><w:pPr><w:spacing w:before="2000000000"/></w:pPr><w:r><w:t>A</w:t></w:r></w:p>'), pages: [], refused: /would make about [\d,]+ pages/ },
  { tool: "word-to-pdf", name: "signed.docx", content: word(["single", "dotted"].map((line) => `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="1000"/><w:tab w:val="left" w:pos="6000"/></w:tabs></w:pPr><w:r><w:t>Name</w:t></w:r><w:r><w:tab/></w:r><w:r><w:rPr><w:color w:val="FF0000"/><w:sz w:val="96"/><w:u w:val="${line}"/></w:rPr><w:tab/></w:r><w:r><w:t>End</w:t></w:r></w:p>`).join("")), pages: [/^Name End Name End$/], colors: [[[200, 126], "f00"]] },
  { tool: "word-to-pdf", name: "sided.docx", content: sided(true), pages: [/^(wide ){12}end Thin( many words){12}$/, /^Next flowing .*last$/], colors: [[[1, 1], "f00"], [[398, 198], "f00"]], lefts: { wide: 20, Thin: 310 }, within: 381 },
  { tool: "word-to-pdf", name: "plain.docx", content: sided(false), pages: [/^wide/, /^Next/], colors: [[[1, 1], "fff"]] },
  { tool: "odt-to-pdf", name: "placed.fodt", content: placed, pages: [/^One Two$/], colors: [[[12, 152], "f88"], [[48, 188], "f88"], [[202, 80], "f88"], [[62, 190], "fff"]], lefts: { One: 50, Two: 80 } },
  { tool: "odt-to-pdf", name: "chess.fodt", content: openText(`<text:p>S <draw:frame text:anchor-type="as-char"><draw:object><math xmlns="http://www.w3.org/1998/Math/MathML"><mo>=</mo><mfrac><mrow><mi>w</mi><mo>+</mo><mn>2</mn></mrow><mi>n</mi></mfrac></math></draw:object></draw:frame></text:p><table:table table:style-name="T"><table:table-column table:number-columns-repeated="2"/><table:table-row>${["Age", "Year"].map((name) => `<table:table-cell><text:p>${name}</text:p></table:table-cell>`).join("")}</table:table-row></table:table>`), pages: [/^S = w \+ 2 n Age Year$/], lefts: { Age: 56, Year: 298 } },
  { tool: "word-to-pdf", name: "equation.docx", content: word('<w:p><m:oMath xmlns:m="m"><m:r><m:t>S=</m:t></m:r><m:f><m:num><m:r><m:t>w+2</m:t></m:r></m:num><m:den><m:r><m:t>n</m:t></m:r></m:den></m:f></m:oMath></w:p>'), pages: [/^S = w \+ 2 n$/] },
  { tool: "odt-to-pdf", name: "high.fodt", content: high, pages: [/^(line0 ?){5}$/, /^line1 line1$/, /^line1$/] },
  { tool: "rtf-to-pdf", name: "drawing.rtf", content: `{\\rtf1\\paperw12240\\paperh15840\\margl1440\\margt1440 {\\pict\\emfblip\\picwgoal2000\\pichgoal2000 ${Buffer.from(metafile()).toString("hex")}}\\par Under\\par}`, pages: [/^Under$/], colors: [[[90, 100], "fff"], [[150, 100], "f00"]] },
  { tool: "rtf-to-pdf", name: "damaged.rtf", content: `{\\rtf1 {\\pict\\emfblip ${Buffer.from(metafile()).fill(255, 88).toString("hex")}}\\par Under\\par}`, pages: [/^Under$/], note: /old Windows format/ },
  { tool: "rtf-to-pdf", name: "shapes.rtf", content: shapedText, pages: [/^Text Mon Tue Wed Thu Below Beside End$/], colors: [[[12, 152], "f88"], [[48, 188], "f88"], [[252, 152], "00f"], [[288, 188], "00f"], [[150, 63], "f00"]], lefts: { Mon: 50, Tue: 100, Wed: 50, Thu: 100, Below: 50, Beside: 150, End: 50 } },
  { tool: "word-to-pdf", name: "columns.docx", content: word('<w:p><w:r><w:rPr><w:sz w:val="2000000000"/></w:rPr><w:t>A</w:t></w:r></w:p><w:sectPr><w:cols w:num="2000000000"/></w:sectPr>'), pages: [/^A$/] },
  { tool: "zip-to-pdf", name: "names.zip", content: zipSync({ "a.txt": strToU8("A"), "b\u202efdp.exe": strToU8("?"), [`${"n".repeat(400)}.bar`]: strToU8("?") }), pages: [/^A/], note: /here: bfdp\.exe, n{26}…n{10}\.bar\.$/ },
  { tool: "html-to-pdf", name: "mac.zip", content: unmarked({ "page.html": strToU8('<p>Hi</p><img src="img/%C3%A9t%C3%A9%201.png"><img src="img/hiver%20gel%C3%A9.png">'), "img/été 1.png": Buffer.from(PIXEL, "base64") }), pages: [/^Hi$/], note: /^A picture is not in the file, and left out: img\/hiver gelé\.png\.$/ },
  { tool: "excel-to-pdf", name: "dates.xlsx", content: dated(), pages: [new RegExp(`^${DATES.map(([, text]) => text.replace(/[.[\]]/g, "\\$&")).join(" ")}$`)] },
  { tool: "powerpoint-to-pdf", name: "hanging.pptx", content: await hanging(), pages: [/^1\.1 (Hanging words ){8}end 2\.1 (Hanging words ){8}end 3\.1 (Hanging words ){8}end$/], lefts: { "1.1": 72, "2.1": 72, "3.1": 72, Hanging: 108 }, within: 361 },
  { tool: "powerpoint-to-pdf", name: "gridded.pptx", content: await gridded(), pages: [/^Head x Body x Foot x Head x Body x Foot x$/], colors: [[[200, 85], "fff"], [[300, 200], "e73"], [[300, 230], "eee"], [[200, 230], "e73"], [[200, 270], "fff"]] },
  { tool: "powerpoint-to-pdf", name: "lettered.pptx", content: await lettered(), pages: [/^aa\. x bb\. x \(a\) x \(b\) x \(A\) x \(B\) x \(i\) x \(ii\) x i\) x ii\) x \(I\) x \(II\) x I\) x II\) x ① x ② x \(1\) x \(2\) x$/] },
  { tool: "powerpoint-to-pdf", name: "exact.pptx", content: await exact(), pages: [/^One Two2 up Three Ω≤ x Four big Five$/], apart: 17 },
  { tool: "powerpoint-to-pdf", name: "mirrored.pptx", content: await mirrored(), pages: [/^(2026 - 2020 abc \(x\)|abc \(x\) 2026 - 2020)$/], across: "abc(x)2026-2020" },
  { tool: "word-to-pdf", name: "mirrored.docx", content: word(`<w:tbl><w:tblPr><w:bidiVisual/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid><w:tr>${["2026 - 2020", "abc (x)"].map((text) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr></w:tbl><w:p/>`), pages: [/^(2026 - 2020 abc \(x\)|abc \(x\) 2026 - 2020)$/], across: "abc(x)2026-2020" },
  { tool: "rtf-to-pdf", name: "mirrored.rtf", content: "{\\rtf1\\trowd\\rtlrow\\cellx4000\\cellx8000\\intbl 2026 - 2020\\cell abc (x)\\cell\\row\\pard}", pages: [/^(2026 - 2020 abc \(x\)|abc \(x\) 2026 - 2020)$/], across: "abc(x)2026-2020" },
  { tool: "odt-to-pdf", name: "mirrored.fodt", content: openText('<table:table table:style-name="right"><table:table-column table:number-columns-repeated="2"/><table:table-row><table:table-cell><text:p text:style-name="left">2026 - 2020</text:p></table:table-cell><table:table-cell><text:p text:style-name="left">abc (x)</text:p></table:table-cell></table:table-row></table:table>', '<style:style style:name="right" style:family="table"><style:table-properties style:writing-mode="rl-tb"/></style:style><style:style style:name="left" style:family="paragraph"><style:paragraph-properties style:writing-mode="lr-tb"/></style:style>'), pages: [/^(2026 - 2020 abc \(x\)|abc \(x\) 2026 - 2020)$/], across: "abc(x)2026-2020" },
  { tool: "excel-to-pdf", name: "mirrored.xlsx", content: mirroredSheet(), pages: [/^(2026 - 2020 abc \(x\)|abc \(x\) 2026 - 2020)$/], across: "abc(x)2026-2020", lefts: { 2026: 514 } },
  { tool: "excel-to-pdf", name: "beside.xlsx", content: mirroredSheet("One two three four five six"), pages: [/One/], across: "Onetwothreefourfivesix2026-2020" },
  { tool: "excel-to-pdf", name: "centred.xlsx", content: mirroredSheet("One two three four five six", '<printOptions horizontalCentered="1"/>'), pages: [/One/], across: "Onetwothreefourfivesix2026-2020", lefts: { 2026: 320 } },
  { tool: "excel-to-pdf", name: "read.xlsx", content: readSheet(), pages: [/abc \(x\)/], across: "₪20:ריחמ2-1abc(x)" },
  { tool: "ods-to-pdf", name: "read.fods", content: openSheet(`<table:table-row>${READ.map((text, at) => `<table:table-cell office:value-type="string"${at === 1 ? ' table:style-name="right"' : ""}><text:p>${text}</text:p></table:table-cell>`).join("")}</table:table-row>`, '<style:style style:name="right" style:family="table-cell"><style:table-cell-properties style:writing-mode="rl-tb"/></style:style>'), pages: [/abc \(x\)/], across: "₪20:ריחמ2-1abc(x)" },
  { tool: "ods-to-pdf", name: "over.fods", content: openSheet('<table:table-column table:number-columns-repeated="5"/><table:table-row><table:table-cell office:value-type="string"><text:p>מחיר ארוך מאוד שעובר את התא: 20 ₪</text:p></table:table-cell><table:table-cell/><table:table-cell/><table:table-cell/><table:table-cell office:value-type="string"><text:p>z</text:p></table:table-cell></table:table-row>', '<style:style style:name="mirrored" style:family="table"><style:table-properties style:writing-mode="rl-tb"/></style:style>').replace('table:name="A"', 'table:name="A" table:style-name="mirrored"'), pages: [/₪/], across: "z₪20:אתהתארבועשדואמךוראריחמ" },
  ...([[LONG[0], "", false, "z", "aOnetwothreez"], [LONG[0], "left", false, "z", "aOnetwothreez"], [LONG[0], "center", false, "z", "awothreefourfiz"], [LONG[0], "right", false, "z", "aeefourfivesixz"], [LONG[1], "", false, "z", "aשםייתשתחאz"], [LONG[0], "", true, "z", "zOnetwothreea"], [LONG[1], "", true, "z", "zשםייתשתחאa"], [LONG[0], "", true, "", "Onetwothreefourfivesixa"], [LONG[1], "", true, "", "שששמחעבראשולשםייתשתחאa"], [LONG[0], "center", true, "", "Onetwothreefourfia"], [LONG[0], "right", true, "z", "zOnetwothreefourfivesix", ""], [LONG[0], "", true, "z", "zOnetwothreefourfivesix", ""], [LONG[1], "", false, "z", "מחעבראשולשםייתשתחאz", ""], [LONG[1], "left", true, "z", "zשששמחעבראשולשםייתשת", ""], [LONG[0], "", false, "z", "Onetwothreez", ""], [LONG[0], "right", false, "", "aeefourfivesix"]] as const)
    .map(([text, align, right, beside, across, before], at): Case => ({ tool: "ods-to-pdf", name: `cut-${at}.fods`, content: cutSheet(text, align, right, beside, before), pages: [/./], across })),
  { tool: "ods-to-pdf", name: "centred.fods", content: cutSheet("b", "", true, "z").replace('style:name="mirrored"', 'style:name="mirrored" style:master-page-name="M"').replace("<office:body>", '<office:master-styles><style:master-page style:name="M" style:page-layout-name="P"/></office:master-styles><office:body>').replace("<office:automatic-styles>", '<office:automatic-styles><style:page-layout style:name="P"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" style:table-centering="horizontal"/></style:page-layout>'), pages: [/./], across: "zba", lefts: { a: 395 } },
  { tool: "word-to-pdf", name: "exact.docx", content: word(EXACT.map((line) => `<w:p><w:pPr><w:spacing w:line="340" w:lineRule="exact"/></w:pPr>${line.map((text) => { const font = text.startsWith("*") ? "Cambria" : "Arial"; return `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="${text.startsWith("_") ? 48 : 30}"/>${text.startsWith("^") ? '<w:vertAlign w:val="superscript"/>' : ""}</w:rPr><w:t>${text.replace(/^[\^*_]/, "")}</w:t></w:r>`; }).join("")}</w:p>`).join("")), pages: [/^One Two2 up Three Ω≤ x Four big Five$/], apart: 17 },
  { tool: "odt-to-pdf", name: "exact.fodt", content: openText(EXACT.map((line) => `<text:p text:style-name="exact">${line.map((text) => `<text:span text:style-name="${{ "^": "up", _: "big", "*": "other" }[text[0]!] ?? ""}">${text.replace(/^[\^*_]/, "")}</text:span>`).join("")}</text:p>`).join(""), `<style:style style:name="exact" style:family="paragraph"><style:paragraph-properties fo:line-height="17pt"/><style:text-properties fo:font-family="Arial" fo:font-size="15pt"/></style:style>${[["up", 'style:text-position="super 58%"'], ["big", 'fo:font-size="24pt"'], ["other", 'fo:font-family="Cambria"']].map(([name, look]) => `<style:style style:name="${name}" style:family="text"><style:text-properties ${look}/></style:style>`).join("")}`), pages: [/^One Two2 up Three Ω≤ x Four big Five$/], apart: 17 },
  { tool: "rtf-to-pdf", name: "exact.rtf", content: `{\\rtf1{\\fonttbl{\\f0 Arial;}{\\f1 Cambria;}}\\sl-340\\slmult0\\f0\\fs30 One\\par Two{\\super 2} up\\par Three {\\f1\\u937 ?\\u8804 ?} x\\par Four {\\fs48 big}\\par Five\\par}`, pages: [/^One Two2 up Three Ω≤ x Four big Five$/], apart: 17 },
  { tool: "powerpoint-to-pdf", name: "thin.pptx", content: await thin(), pages: [/^$/], colors: [[[74, 72], "f11"], [[570, 72], "f11"], [[72, 146], "11f"], [[72, 355], "11f"], [[74, 75], "fff"]] },
  { tool: "word-to-pdf", name: "thin.docx", content: word(ruling(100, 1, `<p:prstGeom prst="rect"/>${INK}`) + ruling(200, 0, `<p:prstGeom prst="line"/><p:ln w="25400">${INK}</p:ln>`)), pages: [/^$/], colors: [[[75, 100], "f11"], [[465, 100], "f11"], [[75, 103], "fff"], [[75, 200], "f11"], [[465, 200], "f11"]] },
  { tool: "convert-to-pdf", name: "thin.fodp", content: DRAWN_LINE, pages: [/^$/], colors: [[[75, 100], "f11"], [[465, 100], "f11"]] },
  { tool: "html-to-pdf", name: "thin.html", content: '<body style="margin:0"><svg width="400" height="1" style="display:block"><rect width="400" height="1" fill="#f00"/></svg>', pages: [/^$/], colors: [[[52, 51], "f44"], [[345, 51], "f44"]] },
  { tool: "convert-to-pdf", name: "thin.svg", content: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="1"><rect width="400" height="1" fill="#f00"/></svg>', pages: [/^$/], size: [300, 1], colors: [[[2, 0], "f33"], [[295, 0], "f33"]] },
  { tool: "powerpoint-to-pdf", name: "asked.pptx", content: await asked(), pages: [/Upward words/, /^Large words stay large Narrow \W*Marked 1. One 1. Two 2. Three ❖$/], lefts: { Large: 73, Narrow: 179 }, colors: [[[90, 108], "fff"], [[126, 108], "f00"], [[288, 90], "fff"], [[288, 160], "f00"], [[288, 190], "00f"], [[130, 280], "fff"], [[155, 280], "f00"]] },
  { tool: "powerpoint-to-pdf", name: "headed.pptx", content: await headed(), pages: [/ North South East A long title that goes over two lines Sales Costs North 34% South 52% East 14% North 33%/], colors: [] },
  { tool: "powerpoint-to-pdf", name: "counted.pptx", content: await counted(), pages: [/^Visits -6 -4 -2 0 2 4 6 8 10 -100% -50% 0% 50% 100% 52% 45% 3%$/], colors: [[[160, 80], "00f"], [[160, 150], "f00"], [[130, 290], "f00"], [[185, 290], "00f"], [[430, 260], "e73"], [[500, 130], "aaa"]] },
  { tool: "powerpoint-to-pdf", name: "elsewhere.pptx", content: await elsewhere(), pages: [/Open hours/], colors: [[[180, 250], "00f"], [[468, 108], "f88"]], lefts: { Open: 274 } },
  { tool: "powerpoint-to-pdf", name: "spread.pptx", content: await spread(), pages: [/^Performance( \w+ity){4} 5$/], within: 505 },
  { tool: "powerpoint-to-pdf", name: "columned.pptx", content: await columned(), pages: [/^(word ){60}1\) Wide for\s+plant$/i], lefts: { plant: 101 }, colors: [[[200, 362], "f00"], [[651, 120], "000"]], within: 500 },
  { tool: "powerpoint-to-pdf", name: "crowded.pptx", content: await crowded(), pages: [/^End Name$/], colors: [[[79, 84], "00f"], [[94, 84], "f00"], [[280, 170], "00f"], [[295, 170], "f00"], [[641, 357], "f00"], [[200, 397], "f00"], [[540, 382], "44f"]] },
  { tool: "html-to-pdf", name: "strange.html", content: `<p>Before</p><img src="data:image/svg+xml;base64,${Buffer.from('\ufeff<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40"/></svg>', "utf16le").toString("base64")}"><img src="data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40">${Array.from({ length: 5000 }, (_, at) => `<clipPath id="c${at + 1}" clip-path="url(#c${at})"><path d="M0 0H9V9"/></clipPath>`).join("")}<rect width="9" height="9" clip-path="url(#c5000)"/></svg>`).toString("base64")}"><p>After</p>`, pages: [/^Before After$/], note: /2 drawings in it cannot be read, and are missing/ },
  { tool: "powerpoint-to-pdf", name: "spoken.pptx", content: await spoken(), pages: [/^Shown One Two Total$/], note: /The speaker notes are left out/ },
  { tool: "word-to-pdf", name: "shapes.docx", content: shaped(), pages: [/Text/], colors: [[[40, 40], "0f0"], [[15, 15], "f00"], [[150, 150], "00f"], [[23, 203], "00f"], [[371, 200], "f00"]] },
  { tool: "powerpoint-to-pdf", name: "ring.pptx", content: await ringed(), pages: [/^North South$/], colors: [[[610, 224], "00f"], [[150, 285], "f00"], [[150, 291], "f00"], [[76, 76], "fff"]] },
  { tool: "powerpoint-to-pdf", name: "named.pptx", content: await named(), pages: [/^Shares$/], colors: [[[220, 107], "fff"], [[270, 200], "f00"]] },
  { tool: "excel-to-pdf", name: "debt.xlsx", content: sheet("xlsx"), pages: [/-5/, /^Second/], colors: [["-5", "f00"], ["1,234", "000"]] },
  { tool: "html-to-pdf", name: "joined.html", content: "<p>👩🏽‍💻 ❤️‍🔥 👨‍⚕️</p>", pages: [/^👩🏽‍💻 ❤‍🔥 👨‍⚕$/u] },
  { tool: "word-to-pdf", name: "parts.docx", content: word('<w:p><w:r><w:t>One</w:t></w:r></w:p><w:p><w:pPr><w:sectPr/></w:pPr></w:p><w:p><w:pPr><w:spacing w:before="480"/><w:pageBreakBefore/></w:pPr><w:r><w:t>Two</w:t></w:r></w:p>'), pages: [/^One$/, /^Two$/] },
  { tool: "word-to-pdf", name: "titles.docx", content: titled(), pages: [/^Service Price 2026 2027 Fuel 1 2$/], colors: [[[220, 95], "f00"]] },
  { tool: "word-to-pdf", name: "footed.docx", content: footed(), pages: [/^L1 .*L8$/, /^L9 .*L16$/, /^(Foot ){3}L17 .*L20$|^L17 .*L20( Foot){3}$/] },
  { tool: "html-to-pdf", name: "thick.html", content: '<body style="margin:0"><p style="margin:0;font:bold 100px/120px Arial">一粗', pages: [/^一粗$/], colors: [[[85, 89], "000"]] },
  { tool: "csv-to-pdf", name: "japanese.csv", content: Uint8Array.from([0x95, 0x69, 0x96, 0xbc, 0x2c, 0x90, 0x94, 0x97, 0xca]), pages: [/^品名 数量$/], note: /read as Japanese/ },
  { tool: "html-to-pdf", name: "lined.html", content: `<style>body { margin: 0 } td { width: 40px; height: 40px; padding: 0 } td.a { border-bottom: 16px solid #f00 } td.b { background: #00f }</style><table style="border-collapse:collapse"><tr><td class="a"></td></tr><tr><td class="b"></td></tr></table><hr style="border:0;border-top:16px dashed #f00;margin:20px 0">End`, pages: [/^End$/], colors: [[[65, 90], "f00"], [[65, 110], "00f"], [[65, 144], "f00"], [[99, 144], "fff"]] },
  { tool: "excel-to-pdf", name: "ruled.xlsx", content: ruled(), pages: [/^1 1 1 .* 4 4$/], colors: RULED.flatMap((found, column) => found.split(" ").map((color, row): [[number, number], string] => [[Math.round(36 + 59.3 * column) + 10, 36 + 15 * row + 7], color])) },
  { tool: "ods-to-pdf", name: "ruled.fods", content: openRuled(false), pages: [/^1 1 1 .* 4 4$/], note: /Some rules of conditional formatting are not known/, colors: RULED.flatMap((found, column) => found.split(" ").map((color, row): [[number, number], string] => [[46 + 36 * column, Math.round(42 + 12.8 * row)], color])) },
  { tool: "ods-to-pdf", name: "styles.fods", content: openRuled(true), pages: [/^1 1 1 .* 4 4$/], colors: RULED.slice(0, 3).flatMap((found, column) => found.split(" ").map((color, row): [[number, number], string] => [[46 + 36 * column, Math.round(42 + 12.8 * row)], color])) },
  { tool: "excel-to-pdf", name: "styled.xlsx", content: styled("TableStyleMedium2"), pages: [/^Name May A 1 B 2 Total 3 A remark/], colors: [[[60, 40], "47c"], [[60, 58], "dde"], [[60, 73], "fff"], ["May", "fff"], [[130, 40], "fff"]] },
  { tool: "excel-to-pdf", name: "dark.xlsx", content: styled("TableStyleDark1"), pages: [/^Name May A 1 B 2 Total 3 A remark/], colors: [[[103, 40], "000"], [[90, 58], "444"], [[60, 73], "444"], [[90, 73], "777"], [[90, 88], "222"]] },
  { tool: "excel-to-pdf", name: "pounds.xlsx", content: priced(), pages: [/^£1,234\.50 1234\.5$/], note: /The number format # ##0,00 is not known here/ },
  { tool: "excel-to-pdf", name: "charted.xlsx", content: charted(), pages: [/^30\/11\/2026 812 .*Income.* 30\/11\/2026/] },
  { tool: "rtf-to-pdf", name: "lines.rtf", content: "{\\rtf1\\paperw6000\\margl1000 One\\u8232 ?Two\\par}", pages: [/^One Two$/], lefts: { Two: 50 } },
  { tool: "html-to-pdf", name: "scripted.html", content: '<table><tr><th>Day<script>document.write("<tr><td>1 Jan")</script></table><details open><summary>More</summary>Words</details>', pages: [/^Day ▾ ?More Words$/], note: /a part of its content with scripts/ },
  { tool: "odt-to-pdf", name: "empty.fodt", content: "<x/>", pages: [], refused: /empty\.fodt is damaged/ },
  { tool: "email-to-pdf", name: "remote.eml", content: 'From: a@b.c\nSubject: S\nContent-Type: text/html\n\nHello <img src="https://example.com/x.png">', pages: [/Hello/], note: /one picture is on the web and not in the file/ },
];

test("every kind of file becomes a PDF with its text", async ({ page }) => {
  test.slow(); // one page for each format
  for (const { tool, name, content, pages, links, outline, note, refused, others = {}, size, colors = [], lefts = {}, within = Infinity, apart, across } of cases) await test.step(`${tool} ${name}`, async () => {
    await page.goto(`/${tool}`);
    await page.getByTestId("file-input").setInputFiles(Object.entries({ [name]: content, ...others }).map(([name, bytes]) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(bytes) })));
    await page.getByRole("button", { name: "Convert to PDF" }).click();
    if (refused) return expect(page.getByText(refused)).toBeVisible();
    if (note) await expect(page.locator(".result").getByText(note)).toBeVisible();
    if (!pages.length) return;
    const pdf = await download(page);
    if (size) expect(pdf.loadPage(0).getBounds().slice(2).map(Math.round)).toEqual(size);
    expect(pdf.countPages()).toBe(pages.length);
    expect(colors.map(([at]) => [at, colorOf(pdf, at)])).toEqual(colors);
    for (const [index, words] of pages.entries()) expect(textOf(pdf, index).trim()).toMatch(words);
    const lines = pages.flatMap((_, index) => (JSON.parse(pdf.loadPage(index).toStructuredText("").asJSON()) as { blocks: { lines: { text: string; y: number; bbox: { x: number; w: number } }[] }[] }).blocks.flatMap(({ lines }) => lines));
    if (across) {
      const letters: [string, number][] = [];
      pdf.loadPage(0).toStructuredText("").walk({ onChar: (letter, [x]) => { if (letter.trim()) letters.push([letter, x]); } });
      expect(letters.sort(([, one], [, other]) => one - other).map(([letter]) => letter).join("")).toBe(across); // as the eye reads them
    }
    if (apart) {
      for (const [index, { text, y }] of lines.entries()) expect(Math.abs(y - lines[0]!.y - index * apart), text).toBeLessThanOrEqual(1);
      let power = 0;
      pdf.loadPage(0).toStructuredText("").walk({ onChar: (letter, [, y]) => { if (letter === "2") power = y; } });
      expect(lines[1]!.y - power).toBeGreaterThan(2);
    }
    for (const [word, left] of Object.entries(lefts)) expect(lines.find(({ text }) => text.startsWith(word))!.bbox.x).toBeCloseTo(left, -1);
    expect(Math.max(0, ...lines.map(({ bbox }) => bbox.x + bbox.w))).toBeLessThan(within);
    if (links) expect(pdf.loadPage(0).getLinks().map((link) => link.getURI())).toEqual(expect.arrayContaining(links.map((link) => expect.stringContaining(link))));
    if (outline) expect(pdf.loadOutline()!.map(({ title }) => title)).toEqual(outline);
  });
});

test("Office files become PDFs with their text, tables and links", async ({ page }) => {
  test.slow(); // one page for each format
  const report = new Uint8Array(await readFile("tests/fixtures/report.pdf"));
  for (const [from, to, extension] of [["pdf-to-word", "word-to-pdf", "docx"], ["pdf-to-odt", "odt-to-pdf", "odt"], ["pdf-to-rtf", "rtf-to-pdf", "rtf"], ["pdf-to-powerpoint", "powerpoint-to-pdf", "pptx"], ["pdf-to-odp", "odp-to-pdf", "odp"]] as const) await test.step(to, async () => {
    const { files } = await (await convertOps[from]!())([{ name: "report.pdf", bytes: report }], {}, { progress: () => {} });
    await page.goto(`/${to}`);
    await page.getByTestId("file-input").setInputFiles({ name: `report.${extension}`, mimeType: "application/octet-stream", buffer: Buffer.from(files[0]!.bytes) });
    await page.getByRole("button", { name: "Convert to PDF" }).click();
    const pdf = await download(page);
    const texts = Array.from({ length: pdf.countPages() }, (_, index) => textOf(pdf, index));
    expect(texts.length).toBeGreaterThanOrEqual(3);
    expect(texts.length).toBeLessThanOrEqual(4);
    expect(texts[0]).toMatch(/Rapport annuel 2026.*1\. Résultats.*Nord 12 500,00 € 13 750,50 € 10 %/);
    expect(texts.join(" ")).toContain("Prestation numéro 34");
    expect(texts.flatMap((_, index) => pdf.loadPage(index).getLinks().map((link) => link.getURI()))).toContain("https://example.org/objectifs");
  });
});

test("a written document becomes a PDF, with its pages where they were cut", async ({ page }) => {
  await page.goto("/create-pdf");
  const paper = page.getByRole("textbox", { name: "Your document" });
  await paper.click();
  await page.getByLabel("Style").selectOption("h1");
  await page.keyboard.type("Plan");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Before");
  const more = page.getByRole("button", { name: "More" });
  if (await more.isVisible()) await more.click(); // on a phone
  await page.getByRole("button", { name: "New page" }).click();
  await page.keyboard.type("After");
  await page.getByLabel("Paper").selectOption("Letter");
  await page.getByRole("button", { name: "Create PDF" }).click();
  const pdf = await download(page);
  expect(pdf.countPages()).toBe(2);
  expect(textOf(pdf, 0)).toMatch(/Plan Before/);
  expect(textOf(pdf, 1)).toMatch(/After/);
  expect(pdf.loadPage(0).getBounds()).toEqual([0, 0, 612, 792]);
});

test("several pictures dropped on the home page give one PDF, or one each", async ({ page }) => {
  const picture = (color: string) => page.evaluate((color) => { const canvas = Object.assign(document.createElement("canvas"), { width: 90, height: 60 }), pen = canvas.getContext("2d")!; pen.fillStyle = color; pen.fillRect(0, 0, 90, 60); return canvas.toDataURL("image/png").split(",")[1]!; }, color);
  await page.goto("/");
  await page.getByTestId("file-input").setInputFiles(await Promise.all(["red", "green", "blue"].map(async (color) => ({ name: `${color}.png`, mimeType: "image/png", buffer: Buffer.from(await picture(color), "base64") }))));
  await page.getByRole("link", { name: /^Convert to PDF/ }).click();
  await expect(page.getByRole("switch", { name: "One PDF with your 3 pictures" })).toBeChecked();
  await page.getByRole("button", { name: "Move blue.png earlier" }).click();
  await page.getByRole("button", { name: "Convert to PDF", exact: true }).click();
  const made = await download(page), at = (index: number) => [...made.loadPage(index).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB).getPixels().slice(0, 3)].map((shade) => Math.round(shade / 255));
  expect([made.countPages(), at(0), at(1)]).toEqual([3, [1, 0, 0], [0, 0, 1]]);
  await expect(page.locator(".sent")).toContainText("pictures.pdf");
  await page.getByRole("button", { name: "Change something" }).click();
  await page.getByRole("switch").click();
  await page.getByRole("button", { name: "Convert to PDF", exact: true }).click();
  await expect(page.locator(".outputs li")).toHaveCount(3);
});
