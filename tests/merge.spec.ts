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
