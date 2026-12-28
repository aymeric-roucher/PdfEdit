import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import * as mupdf from "mupdf";
import { CFB, utils, write } from "xlsx";
import ZAHL from "xlsx/dist/xlsx.zahl.mjs";
import { convertOps } from "../src/ops/convert";
import { makePdf } from "./make-pdf";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function download(page: Page): Promise<mupdf.PDFDocument> {
  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  return mupdf.Document.openDocument(await readFile(await (await waiting).path()), "application/pdf").asPDF()!;
}
const textOf = (document: mupdf.PDFDocument, page: number) => document.loadPage(page).toStructuredText("").asText().replace(/\s+/g, " ");

function sheet(bookType: "xls" | "xlsx" | "xlsm" | "ods" | "numbers"): Uint8Array {
  const book = utils.book_new();
  const prices = utils.aoa_to_sheet([["Name", "Price"], ["Été", 1234.5]]);
  prices.B2.z = "#,##0.00 €";
  utils.book_append_sheet(book, prices, "Prices");
  utils.book_append_sheet(book, utils.aoa_to_sheet([["Second"]]), "Other");
  return new Uint8Array(write(book, { type: "array", bookType, numbers: ZAHL }) as ArrayBuffer);
}

/** The first bytes of a Word document: its version, and whether it has a password. */
function oldWord(version: number, flags: number): Uint8Array {
  const box = CFB.utils.cfb_new();
  const start = new Uint8Array(4096);
  start.set([0xec, 0xa5, version, 0, 0, 0, 0, 0, 0, 0, flags & 255, flags >> 8]);
  for (const name of ["WordDocument", "0Table"]) CFB.utils.cfb_add(box, `/${name}`, start);
  return Uint8Array.from(CFB.write(box, { type: "array" }) as number[]);
}

interface Case { tool: string; name: string; content: string | Uint8Array; pages: RegExp[]; links?: string[]; outline?: string[]; note?: RegExp; refused?: RegExp }

const cases: Case[] = [
  {
    tool: "html-to-pdf", name: "page.html", links: ["https://example.com/a", "#page=2"], outline: ["Report"],
    content: `<!doctype html><script>document.body.textContent = "ran"</script><h1>Report</h1><ol start="3"><li>Efficient</li></ol><p style="text-transform:uppercase">loud</p><p>日本語 한국어 Ελληνικά</p><a href="https://example.com/a">Site</a> <a href="#end">End</a><img src="https://example.com/x.png"><div style="break-after:page"></div><p id="end">Second</p>`,
    pages: [/Report 3\. Efficient LOUD 日本語 한국어 Ελληνικά Site End/, /^Second/], note: /one picture is on the web/,
  },
  { tool: "markdown-to-pdf", name: "a.md", content: "# One\n\n- [x] done\n\n| A | B |\n|--|--|\n| x | 1 |\n\n## Two", pages: [/One.*✓ done.*A B x 1 Two/], outline: ["One"] },
  { tool: "text-to-pdf", name: "a.txt", content: Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x0c, 0x80]), pages: [/^Café/, /^€/] },
  { tool: "csv-to-pdf", name: "a.csv", content: 'Name;Price\n"Pen; ""blue""";1,50', pages: [/Name Price Pen; "blue" 1,50/] },
  { tool: "xml-to-pdf", name: "a.xml", content: '<a id="1"><b>Text</b><c/></a>', pages: [/<a id="1"> <b>Text<\/b> <c\/> <\/a>/] },
  {
    tool: "email-to-pdf", name: "a.eml", pages: [/Subject Hello From Ann <ann@example\.com> To bob@example\.com .*Attachments notes\.txt Dear Bob/],
    content: ['From: Ann <ann@example.com>', "To: bob@example.com", "Subject: Hello", "Date: Mon, 1 Jan 2024 10:00:00 +0000", 'Content-Type: multipart/mixed; boundary="x"', "", "--x", "Content-Type: text/html", "", '<p>Dear Bob</p><img src="cid:p">', "--x", "Content-Type: image/png", "Content-ID: <p>", "Content-Transfer-Encoding: base64", "", PIXEL, "--x", "Content-Type: text/plain", 'Content-Disposition: attachment; filename="notes.txt"', "", "notes", "--x--", ""].join("\r\n"),
  },
  {
    tool: "epub-to-pdf", name: "a.epub", pages: [/Chapter .*بية/],
    content: zipSync({
      mimetype: strToU8("application/epub+zip"), "a.xhtml": strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter</h1><p>العربية</p></body></html>'),
      "META-INF/container.xml": strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
      "c.opf": strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata/><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>'),
    }),
  },
  { tool: "ps-to-pdf", name: "a.eps", content: "%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 200 100\n/Helvetica findfont 20 scalefont setfont 10 40 moveto (Hello) show showpage\n", pages: [/Hello/] },
  {
    tool: "word-to-pdf", name: "old.doc", content: readFileSync("tests/fixtures/word.doc"), links: ["http://tika.apache.org/"],
    pages: [/^This is the header text\..*Footnote appears here1 .*• Bullet 1 .*2\) Number bullet 2 .*Row 1 Col 1 Row 1 Col 2 Row 1 Col 3 Row 2 Col 1 .*1 This is a footnote\./, /^This is the header text\..*Row 2 column 2/],
  },
  { tool: "word-to-pdf", name: "word-95.doc", content: oldWord(104, 0), pages: [], refused: /older than Word 97.*save it as \.docx/ },
  { tool: "word-to-pdf", name: "locked.doc", content: oldWord(193, 0x100), pages: [], refused: /protected with a password/ },
  ...([["excel-to-pdf", "xls", "xls", /pictures and charts/], ["excel-to-pdf", "xlsx", "xlsx"], ["excel-to-pdf", "xltm", "xlsm", /macros are left out/], ["ods-to-pdf", "ods", "ods"], ["convert-to-pdf", "numbers", "numbers"]] as const).map(([tool, kind, format, note]): Case =>
    ({ tool, name: `old.${kind}`, content: sheet(format), pages: [/^xl/.test(kind) ? /Name Price Été 1,234\.50 ?€/ : /Name Price Été 1234\.5/, /^Second/], outline: ["Prices", "Other"], note })),
  { tool: "powerpoint-to-pdf", name: "old.ppt", content: readFileSync("tests/fixtures/slides.ppt"), pages: [/^This is a test title/, /^This is the title on page 2/] },
  {
    tool: "odg-to-pdf", name: "a.fodg", pages: [/Inside/], note: /shapes are shown as rectangles/,
    content: `<o:document xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:d="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:s="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><o:body><o:drawing><d:page><d:custom-shape s:x="2cm" s:y="2cm" s:width="5cm" s:height="3cm"><t:p>Inside</t:p><d:enhanced-geometry d:type="cloud"/></d:custom-shape></d:page></o:drawing></o:body></o:document>`,
  },
  { tool: "zip-to-pdf", name: "a.zip", content: zipSync({ "10.pdf": makePdf(1, "Last"), "2.txt": strToU8("First"), "x.odd": strToU8("?") }), pages: [/^First/, /Last/], outline: ["2", "10"], note: /x\.odd/ },
];

test("every kind of file becomes a PDF with its text", async ({ page }) => {
  test.slow(); // one page for each format
  for (const { tool, name, content, pages, links, outline, note, refused } of cases) await test.step(tool, async () => {
    await page.goto(`/${tool}`);
    await page.getByTestId("file-input").setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(content) });
    await page.getByRole("button", { name: "Convert to PDF" }).click();
    if (refused) return expect(page.getByText(refused)).toBeVisible();
    if (note) await expect(page.getByText(note)).toBeVisible();
    const pdf = await download(page);
    expect(pdf.countPages()).toBe(pages.length);
    for (const [index, words] of pages.entries()) expect(textOf(pdf, index).trim()).toMatch(words);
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
