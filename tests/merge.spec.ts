import { expect, test } from "@playwright/test";

test("merges two PDFs from the page", async ({ page }) => {
  await page.goto("/merge-pdf");
  await page.getByTestId("file-input").setInputFiles(["tests/fixtures/chrome.pdf", "tests/fixtures/latex.pdf"]);
  await expect(page.locator("canvas")).toHaveCount(2);
  await page.getByRole("button", { name: "Merge", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).click();
  expect((await download).suggestedFilename()).toBe("merged.pdf");
});

/** A PDF that takes minutes to open: its pages are listed 200,000 times. */
function heavyPdf(): Buffer {
  const count = 200_000;
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${count}/Kids[${Array.from({ length: count }, (_, index) => `${index + 3} 0 R`).join(" ")}]>>`];
  for (let index = 0; index < count; index++) objects.push("<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>");
  let text = "%PDF-1.7\n";
  const starts = objects.map((object, index) => { const start = text.length; text += `${index + 1} 0 obj${object}endobj\n`; return start; });
  const table = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${starts.map((start) => `${String(start).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${table}\n%%EOF`;
  return Buffer.from(text, "latin1");
}

test("a file that is slow to open can be removed, and the others open", async ({ page }) => {
  await page.goto("/merge-pdf");
  await page.getByTestId("file-input").setInputFiles({ name: "heavy.pdf", mimeType: "application/pdf", buffer: heavyPdf() });
  await expect(page.getByText("Opening")).toBeVisible();
  await page.getByTestId("file-input").setInputFiles("tests/fixtures/chrome.pdf");
  await page.getByRole("button", { name: "Remove heavy.pdf" }).click();
  await expect(page.getByText("1 page, 89 kB")).toBeVisible();
});
