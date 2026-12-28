import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import * as mupdf from "mupdf";
import { makePdf } from "./make-pdf";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function download(page: Page): Promise<mupdf.PDFDocument> {
  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  return mupdf.Document.openDocument(await readFile(await (await waiting).path()), "application/pdf").asPDF()!;
}
const textOf = (document: mupdf.PDFDocument, page: number) => document.loadPage(page).toStructuredText("").asText().replace(/\s+/g, " ");

interface Case { tool: string; name: string; content: string | Uint8Array; pages: RegExp[]; links?: string[]; outline?: string[]; note?: RegExp }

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
    tool: "epub-to-pdf", name: "a.epub", pages: [/Chapter العربية/],
    content: zipSync({
      mimetype: strToU8("application/epub+zip"), "a.xhtml": strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter</h1><p>العربية</p></body></html>'),
      "META-INF/container.xml": strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
      "c.opf": strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata/><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>'),
    }),
  },
  { tool: "ps-to-pdf", name: "a.eps", content: "%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 200 100\n/Helvetica findfont 20 scalefont setfont 10 40 moveto (Hello) show showpage\n", pages: [/Hello/] },
  { tool: "zip-to-pdf", name: "a.zip", content: zipSync({ "10.pdf": makePdf(1, "Last"), "2.txt": strToU8("First"), "x.odd": strToU8("?") }), pages: [/^First/, /Last/], outline: ["2", "10"], note: /x\.odd/ },
];

test("every kind of file becomes a PDF with its text", async ({ page }) => {
  for (const { tool, name, content, pages, links, outline, note } of cases) await test.step(tool, async () => {
    await page.goto(`/${tool}`);
    await page.getByTestId("file-input").setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(content) });
    await page.getByRole("button", { name: "Convert to PDF" }).click();
    if (note) await expect(page.getByText(note)).toBeVisible();
    const pdf = await download(page);
    expect(pdf.countPages()).toBe(pages.length);
    for (const [index, words] of pages.entries()) expect(textOf(pdf, index).trim()).toMatch(words);
    if (links) expect(pdf.loadPage(0).getLinks().map((link) => link.getURI())).toEqual(expect.arrayContaining(links.map((link) => expect.stringContaining(link))));
    if (outline) expect(pdf.loadOutline()!.map(({ title }) => title)).toEqual(outline);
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
