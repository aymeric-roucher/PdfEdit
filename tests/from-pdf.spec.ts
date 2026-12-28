import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { readFileSync } from "node:fs";

/** The formats whose libraries could behave differently in the browser than in Node. */
const formats: [tool: string, name: string, part: string, content: string][] = [
  ["pdf-to-word", "invoice.docx", "word/document.xml", "Website design"],
  ["pdf-to-excel", "invoice.xlsx", "xl/worksheets/sheet1.xml", "<v>3230</v>"],
  ["pdf-to-powerpoint", "invoice.pptx", "ppt/slides/slide1.xml", "Website design"],
  ["pdf-to-epub", "invoice.epub", "book/chapter-1.xhtml", "Website design"],
  ["pdf-to-webp", "invoice.webp", "", "WEBP"],
];

for (const [tool, name, part, content] of formats) {
  test(`${tool} gives ${name}`, async ({ page }) => {
    await page.goto(`/${tool}`);
    await page.getByTestId("file-input").setInputFiles("tests/fixtures/invoice.pdf");
    await page.locator("main").getByRole("button", { name: /^(Convert|Get|Make|Save)/ }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: /^Download/ }).or(page.getByRole("link", { name: /^Download/ })).first().click();
    const saved = await download;
    expect(saved.suggestedFilename()).toBe(name);
    const bytes = new Uint8Array(readFileSync(await saved.path()));
    expect(part ? strFromU8(unzipSync(bytes)[part]!) : strFromU8(bytes.slice(0, 16), true)).toContain(content);
  });
}
