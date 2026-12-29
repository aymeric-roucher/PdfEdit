import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import * as mupdf from "mupdf";
import { makeAsian } from "./make-pdf";

test("merges two PDFs from the page", async ({ page }) => {
  await page.goto("/merge-pdf");
  await page.getByTestId("file-input").setInputFiles("tests/fixtures/chrome.pdf");
  await expect(page.getByRole("button", { name: "Merge", exact: true })).toHaveCount(0);
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Add one more file" }).click()]);
  await chooser.setFiles("tests/fixtures/latex.pdf");
  await expect(page.locator("canvas")).toHaveCount(2);
  for (const [press, name] of [["Merge", "merged.pdf"], ["Download again", "merged.pdf"]] as const) { // saved without another press
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: press, exact: true }).click();
    expect((await download).suggestedFilename()).toBe(name);
  }
  await expect(page.locator(".result")).toContainText("Sent to your downloads as merged.pdf");
  await page.getByRole("button", { name: "Change something" }).click();
  await expect(page.locator(".file-name")).toHaveText(["chrome.pdf", "latex.pdf"]);
});

test("back goes from the next tool to the result, then to the files, and forward the other way", async ({ page }) => {
  let saved = 0;
  page.on("download", () => saved++);
  await page.goto("/merge-pdf");
  await page.getByTestId("file-input").setInputFiles(["tests/fixtures/chrome.pdf", "tests/fixtures/latex.pdf"]);
  await page.getByRole("button", { name: "Merge", exact: true }).click();
  const names = page.locator("main:not([hidden]) .file-name"), result = page.locator("main:not([hidden]) .result");
  await expect(result).toContainText("merged.pdf");
  await page.getByRole("button", { name: "Edit PDF" }).click();
  await page.locator(".text-box").first().click();
  await page.keyboard.type("Zut");
  for (const [way, seen] of [["goBack", result], ["goBack", names.nth(1)], ["goForward", result], ["goForward", page.locator(".text-box", { hasText: "Zut" }).first()]] as const) {
    await page[way]();
    await expect(seen).toBeVisible();
  }
  await expect(page.locator(".editor-top")).toContainText("1 change");
  await page.locator(".editor-top .primary").click();
  await expect(result).toContainText("merged-edited.pdf");
  await page.goBack();
  await expect(page.locator(".text-box", { hasText: "Zut" }).first()).toBeVisible();
  await expect.poll(() => saved).toBe(2); // each once
  expect(await page.evaluate(() => history.state)).toEqual({ step: 2 }); // the files are nowhere but in memory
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

/** A PDF that opens at once and takes minutes to draw: each drawing holds ten times the next, eight levels deep. */
function slowPdf(): Buffer {
  const levels = 9;
  const drawing = (level: number) => (level === levels ? "0 0 200 200 re f" : "/D Do ".repeat(10));
  const stream = (level: number, dictionary: string) => `<<${dictionary}/Length ${drawing(level).length}${level < levels ? `/Resources<</XObject<</D ${level + 5} 0 R>>>>` : ""}>>stream\n${drawing(level)}\nendstream`;
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Count 1/Kids[3 0 R]>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</XObject<</D 5 0 R>>>>>>", stream(0, "")];
  for (let level = 1; level <= levels; level++) objects.push(stream(level, "/Type/XObject/Subtype/Form/BBox[0 0 200 200]"));
  return Buffer.from(`%PDF-1.7\n${objects.map((object, index) => `${index + 1} 0 obj${object}endobj\n`).join("")}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\n%%EOF`, "latin1");
}

for (const [slow, file, sign] of [["open", heavyPdf, "Opening"], ["draw", slowPdf, "1 page"]] as const) test(`a file that is slow to ${slow} can be removed, and the others open`, async ({ page }) => {
  await page.goto("/merge-pdf");
  await page.getByTestId("file-input").setInputFiles({ name: "heavy.pdf", mimeType: "application/pdf", buffer: file() });
  await expect(page.getByText(sign)).toBeVisible();
  await page.getByTestId("file-input").setInputFiles("tests/fixtures/chrome.pdf");
  await page.getByRole("button", { name: "Remove heavy.pdf" }).click();
  await expect(page.getByText("1 page, 89 kB")).toBeVisible();
});

for (const [tool, names, message] of [
  ["word-to-pdf", ["word.doc", "chart.xls"], /chart\.xls cannot be used here/],
  ["watermark-pdf", ["invoice.pdf", "chart.xls"], /chart\.xls cannot be used here/],
] as const) test(`${tool} names the dropped files that it leaves out`, async ({ page }) => {
  await page.goto(`/${tool}`);
  await page.getByTestId("file-input").first().setInputFiles(names.map((name) => `tests/fixtures/${name}`));
  await expect(page.locator(".problem")).toHaveText(message);
  await expect(page.locator("#said")).toContainText(message);
  await expect(page.getByText(names[0]).first()).toBeVisible();
});

test("a tool that could not be downloaded says so, and opens the file on the next try", async ({ page }) => {
  await page.route(/mupdf-wasm[^/]*\.wasm/, (route) => route.abort());
  await page.goto("/merge-pdf");
  await page.getByTestId("file-input").setInputFiles("tests/fixtures/chrome.pdf");
  await expect(page.locator(".download-notice")).toContainText("The tool could not be downloaded");
  await page.unrouteAll();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("1 page, 89 kB")).toBeVisible();
  await expect(page.locator(".download-notice")).toHaveCount(0);
  await expect(page.locator("#said")).toContainText("The tool is ready");
  await expect(page.locator(".files")).toBeFocused();
  await expect(page.locator(".files")).toHaveCSS("outline-style", "none"); // no frame around the whole list
});

test("the engine loads before a file is chosen, and a slow download is explained", async ({ page }) => {
  const loading = page.waitForRequest(/mupdf-wasm[^/]*\.wasm/);
  await page.route(/mupdf-wasm[^/]*\.wasm/, async (route) => { await new Promise((done) => setTimeout(done, 3000)); await route.continue(); });
  await page.goto("/merge-pdf");
  await loading;
  const notice = page.locator(".download-notice").getByText(/Getting the tool ready, only once: \d\.\d of 3 MB/);
  await expect(notice).toHaveCount(0); // nobody waits for it yet
  await page.getByTestId("file-input").setInputFiles("tests/fixtures/chrome.pdf");
  await expect(notice).toBeVisible();
  await expect(page.getByText("1 page, 89 kB")).toBeVisible({ timeout: 15_000 });
  await expect(notice).toHaveCount(0);
});

const FONT = /asian-font[^/]*\.ttf/, asian = (name: string) => ({ name, mimeType: "application/pdf", buffer: Buffer.from(makeAsian()) });

test("the font for Chinese, Japanese and Korean only comes for a file that needs it, once", async ({ page }) => {
  let asked = 0;
  page.on("request", (request) => { if (FONT.test(request.url())) asked++; });
  await page.goto("/merge-pdf");
  const input = page.getByTestId("file-input"), drawn = page.locator("canvas:not([width='210'])");
  await input.setInputFiles(["tests/fixtures/chrome.pdf", "tests/fixtures/latex.pdf"]);
  await expect(drawn).toHaveCount(2);
  expect(asked).toBe(0);
  await input.setInputFiles([asian("one.pdf"), asian("two.pdf")]);
  await expect(drawn).toHaveCount(4);
  expect(asked).toBe(1);
});

test("without the font for Chinese, Japanese and Korean, nothing is made with empty letters, and the next try works", async ({ page }) => {
  const refuse = () => page.route(FONT, (route) => route.request().headers()["cache-control"] ? route.abort() : route.fulfill({ body: "<p>Sign in to this network</p>" }));
  await refuse();
  await page.goto("/pdf-to-jpg");
  await page.getByTestId("file-input").setInputFiles(asian("one.pdf"));
  const notice = page.locator(".download-notice"), drawn = page.locator("canvas:not([width='210'])"), convert = page.getByRole("button", { name: /^Convert/ });
  await expect(notice).toContainText("could not be downloaded");
  await expect(drawn).toHaveCount(0);
  await page.unrouteAll();
  await expect(drawn).toHaveCount(1); // the page comes by itself
  await expect(notice).toHaveCount(0);
  await refuse();
  await convert.click();
  await expect(page.locator(".problem")).toContainText("The letters for Chinese, Japanese and Korean could not be downloaded");
  await page.unrouteAll();
  const download = page.waitForEvent("download");
  await convert.click();
  await download;
});

test("the colors of the system still tell what is on, and the end page fits a narrow screen", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 740 });
  const background = (selector: string) => page.locator(selector).first().evaluate((element) => getComputedStyle(element).backgroundColor);
  await page.goto("/protect-pdf");
  await page.getByTestId("file-input").setInputFiles("tests/fixtures/chrome.pdf");
  await page.getByText("More options").click();
  const on = await background("[role=switch]:checked");
  await page.locator("[role=switch]").first().click();
  expect(await background("[role=switch]:not(:checked)")).not.toBe(on);
  expect(await background("nav [aria-current]")).toBe(on);
  await page.getByLabel("Password", { exact: true }).fill("open");
  await page.getByRole("button", { name: "Protect", exact: true }).click();
  await expect(page.locator(".result .next")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

/** Many pages, all the same. */
function longPdf(count: number): Buffer {
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${count}/Kids[${Array.from({ length: count }, (_, index) => `${index + 4} 0 R`).join(" ")}]>>`, "<</Length 22>>stream\n0 0 200 200 re f      \nendstream", ...Array.from({ length: count }, () => "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 3 0 R>>")];
  return Buffer.from(`%PDF-1.7\n${objects.map((object, index) => `${index + 1} 0 obj${object}endobj\n`).join("")}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\n%%EOF`, "latin1");
}

test("the key or the click that starts a tool does not stop it", async ({ page }) => {
  await page.goto("/merge-pdf");
  await page.getByTestId("file-input").setInputFiles(["tests/fixtures/chrome.pdf", "tests/fixtures/latex.pdf"]);
  const merge = page.getByRole("button", { name: "Merge", exact: true }), stop = page.getByRole("button", { name: "Stop" });
  await expect(merge).toBeEnabled();
  await page.route(/mupdf-wasm[^/]*\.wasm/, async (route) => { await new Promise((done) => setTimeout(done, 1500)); await route.continue(); });
  await merge.focus();
  await page.keyboard.down("Enter");
  await expect(stop).toBeFocused();
  for (let again = 0; again < 3; again++) await page.keyboard.down("Enter"); // held: the key repeats, now on Stop
  await page.keyboard.up("Enter");
  await stop.dispatchEvent("click", { detail: 2 }); // the second half of a double click, on what took the place of the button
  await expect(page.locator(".result h2")).toBeVisible();
});

test("stopping a tool gives its button back for good", async ({ page }) => {
  await page.goto("/pdf-to-jpg");
  await page.getByTestId("file-input").setInputFiles({ name: "long.pdf", mimeType: "application/pdf", buffer: longPdf(2000) });
  for (let time = 0; time < 3; time++) {
    await page.getByRole("button", { name: /^Convert/ }).click();
    await expect.poll(() => page.locator("progress").evaluate((bar: HTMLProgressElement) => bar.value)).toBeGreaterThan(0.005);
    await page.waitForTimeout(500); // before that, Stop takes the second half of a double click
    await page.getByRole("button", { name: "Stop" }).click();
    await page.waitForTimeout(700);
    await expect(page.getByRole("button", { name: /^Convert/ })).toBeEnabled();
    await expect(page.locator("progress")).toHaveCount(0);
  }
});

for (const path of ["/merge-pdf", "/compress-pdf", "/word-to-pdf", "/protect-pdf"]) test(`the main button is in view as soon as files are there: ${path}`, async ({ page }) => {
  await page.goto(path);
  const names = path === "/word-to-pdf" ? ["word.doc"] : ["chrome.pdf", "latex.pdf"];
  await page.getByTestId("file-input").setInputFiles(names.map((name) => `tests/fixtures/${name}`));
  await expect(page.locator(".file-name")).toHaveCount(names.length);
  await expect(page.locator(".panel .button.primary")).toBeInViewport({ ratio: 1 });
});

test("protect asks for one password, and an empty one says what to do", async ({ page }) => {
  await page.goto("/protect-pdf");
  await page.getByTestId("file-input").setInputFiles("tests/fixtures/chrome.pdf");
  await expect(page.locator(".field:visible")).toHaveCount(1);
  await page.getByRole("button", { name: "Protect", exact: true }).click();
  await expect(page.locator(".problem")).toContainText("Write a password");
  await expect(page.getByLabel("Password", { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Choose another file" })).toHaveCount(0);
  await page.getByLabel("Password", { exact: true }).fill("lilas");
  await page.locator("summary").click();
  await page.getByRole("switch", { name: "Readers may print" }).click();
  await page.getByRole("button", { name: "Protect", exact: true }).click();
  await expect(page.locator(".result")).toContainText("Your own password, made for you");
});

for (const [button, path, name] of [["Turn it into a PDF", "convert-to-pdf", "photo.png"], ["Make it lighter", "compress-images", "photo.png"]] as const) test(`a wrong file goes on with a tool that takes it: ${button}`, async ({ page }) => {
  await page.goto("/compress-pdf");
  await page.getByTestId("file-input").setInputFiles({ name, mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64") });
  await expect(page.locator(".problem")).toContainText("photo.png cannot be used here");
  await page.getByRole("button", { name: button }).click();
  await expect(page).toHaveURL(new RegExp(path));
  await expect(page.locator(".file-name")).toHaveText(name);
});

test("a file with a password opens where it is chosen, among the options too", async ({ page }) => {
  const locked = { name: "locked.pdf", mimeType: "application/pdf", buffer: Buffer.from(mupdf.Document.openDocument(readFileSync("tests/fixtures/chrome.pdf"), "application/pdf").asPDF()!.saveToBuffer("encrypt=aes-256,user-password=secret,owner-password=secret").asUint8Array()) };
  await page.goto("/overlay-pdf");
  await page.getByTestId("file-input").setInputFiles(locked);
  await expect(page.locator(".action-bar")).toHaveText("Write the password of locked.pdf to go on");
  await page.getByLabel("Password of locked.pdf").fill("secret");
  await page.keyboard.press("Enter");
  await expect(page.locator(".action-bar")).toHaveText("Overlay");
  await page.locator(".file-field input[type=file]").setInputFiles(locked);
  await page.getByLabel("Password of locked.pdf").fill("secret");
  await page.keyboard.press("Enter");
  await expect(page.locator(".file-field")).toContainText("locked.pdf");
  await expect(page.getByLabel("Password of locked.pdf")).toHaveCount(0);
  await page.getByRole("button", { name: "Overlay", exact: true }).click();
  await expect(page.locator(".result h2")).toBeVisible();
});

test("a screen that could not be loaded is loaded again by itself, and keeps the files that were chosen or brought", async ({ page }) => {
  const screen = /\/(src\/screens\/Organize\.tsx|assets\/Organize-[^/]+\.js)/; // while developing, or once built
  // A file chosen while the screen comes would be lost with the page: it stays, and the file with it.
  const cut = Promise.withResolvers<void>();
  await page.route(screen, async (route) => { await cut.promise; await route.abort(); });
  await page.goto("/organize-pdf");
  await page.getByTestId("file-input").setInputFiles("tests/fixtures/chrome.pdf");
  await expect(page.getByText("Opening chrome.pdf")).toBeVisible();
  cut.resolve();
  await expect(page.locator(".problem")).toContainText("could not be downloaded");
  await page.unrouteAll();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".tile")).toHaveCount(1);
  // Nothing would be lost: it is loaded again.
  await page.route(screen, (route) => route.abort(), { times: 1 });
  await page.goto("/organize-pdf");
  await expect(page.locator(".organize-screen")).toBeVisible(); // the box alone is there before
  // The page was loaded again a moment ago, or files would be lost: it says so instead.
  await page.goto("/");
  await page.getByTestId("file-input").setInputFiles("tests/fixtures/chrome.pdf");
  await page.route(screen, (route) => route.abort());
  await page.getByRole("link", { name: /^Organize pages/ }).click();
  await expect(page.locator(".problem")).toContainText("could not be downloaded");
  await expect(page.locator("#said")).toContainText("could not be downloaded");
  await page.unrouteAll();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".tile")).toHaveCount(1);
});

test("a photo of an iPhone shows what is in it", async ({ page }) => {
  await page.goto("/jpg-to-pdf");
  await page.getByTestId("file-input").setInputFiles("tests/fixtures/photo.heic");
  await expect(page.getByRole("img", { name: "First page of photo.heic" })).toBeVisible();
});

for (const [shape, width, height] of [["portrait", 300, 900], ["landscape", 900, 300], ["square", 600, 600]] as const) for (const count of [1, 3]) test(`a ${shape} picture stays in its card, over no text: ${count}`, async ({ page }) => {
  const buffer = Buffer.from(new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, width, height], false).asPNG());
  await page.goto("/merge-pdf");
  await page.getByTestId("file-input").setInputFiles(Array.from({ length: count }, (_, index) => ({ name: `${index}.png`, mimeType: "image/png", buffer })));
  const pictures = page.locator(".picture img");
  await expect(pictures).toHaveCount(count);
  for (const window of [390, 1280]) {
    await page.setViewportSize({ width: window, height: 800 });
    await expect.poll(() => pictures.evaluateAll((all) => all.every((image) => {
      const own = image.getBoundingClientRect(), box = image.parentElement!.getBoundingClientRect(), name = image.closest("li")!.querySelector(".file-name")!.getBoundingClientRect();
      return own.height > 0 && own.top >= box.top - 1 && own.left >= box.left - 1 && own.right <= box.right + 1 && own.bottom <= Math.min(box.bottom, name.top) + 1;
    })), `${window} px wide`).toBe(true);
  }
});

test("page numbers: from closer, only the added number has a color", async ({ page }) => {
  const made = new mupdf.PDFDocument(), font = made.addSimpleFont(new mupdf.Font("Helvetica"));
  made.insertPage(0, made.addPage([0, 0, 595, 842], 0, { Font: { F: font } }, "BT /F 12 Tf 320 30 Td (888) Tj ET"));
  await page.goto("/page-numbers");
  await page.getByTestId("file-input").setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: Buffer.from(made.saveToBuffer("").asUint8Array()) });
  const strip = page.locator(".closer");
  await expect(strip.locator("canvas")).toHaveCount(2);
  await expect.poll(async () => {
    const pixels = new mupdf.Image(await strip.screenshot()).toPixmap(), data = pixels.getPixels(), size = pixels.getNumberOfComponents() + pixels.getAlpha(), kinds = { black: false, colored: false };
    for (let at = 0; at < data.length; at += size) {
      const [red, , blue] = [data[at]!, data[at + 1]!, data[at + 2]!];
      if (red < 60 && blue < 60) kinds.black = true;
      if (red - blue > 80) kinds.colored = true;
    }
    return kinds;
  }).toEqual({ black: true, colored: true });
});
