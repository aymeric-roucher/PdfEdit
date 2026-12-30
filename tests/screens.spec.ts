import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import * as mupdf from "mupdf";
import { makePdf } from "./make-pdf";
import { makeScan } from "./scan";

const pdf = (name: string, bytes: Uint8Array) => ({ name, mimeType: "application/pdf", buffer: Buffer.from(bytes) });
const give = (page: Page, ...files: ReturnType<typeof pdf>[]) => page.getByTestId("file-input").setInputFiles(files);
const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
const drawn = (page: Page) => page.locator("canvas[data-drawn]").first().waitFor();

async function result(page: Page): Promise<mupdf.PDFDocument> {
  const download = page.waitForEvent("download");
  await press(page, "Download again");
  return mupdf.Document.openDocument(await readFile(await (await download).path()), "application/pdf").asPDF()!;
}
const text = (document: mupdf.PDFDocument, page: number) => document.loadPage(page).toStructuredText("").asText();
const titles = (document: mupdf.PDFDocument) => Array.from({ length: document.countPages() }, (_, page) => text(document, page).trim().split("\n")[0]);

/** What the site keeps in this browser, as text. */
const keptIn = (page: Page, change?: [key: string, value: unknown]) => page.evaluate(async (change) => {
  const done = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  const store = (await done(indexedDB.open("everypdf", 1))).transaction("kept", "readwrite").objectStore("kept");
  if (change) await done(store.put(change[1], change[0]));
  return JSON.stringify(await done(store.getAll()), (_, value: unknown) => (value instanceof Uint8Array ? new TextDecoder().decode(value) : value));
}, change);

test("organize: drag, delete, turn, and keep links, fields and bookmarks", async ({ page, isMobile }) => {
  await page.goto("/organize-pdf");
  await give(page, pdf("a.pdf", makePdf(4)), pdf("b.pdf", makePdf(1, "Other")));
  await expect(page.locator(".tile")).toHaveCount(5);
  await drawn(page);
  const [from, to] = [(await page.locator(".tile").nth(0).boundingBox())!, (await page.locator(".tile").nth(1).boundingBox())!];
  const [start, end] = [[from.x + 40, from.y + 60], [to.x + to.width - 15, to.y + 60]] as [[number, number], [number, number]];
  if (isMobile) {
    const touch = await page.context().newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: start[0], y: start[1] }] });
    await expect(page.locator(".ghost")).toBeVisible(); // after a long press
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: end[0], y: end[1] }] });
    await expect(page.locator(".drop-before")).toHaveAttribute("data-index", "2");
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(...end, { steps: 5 });
    await expect(page.locator(".drop-before")).toHaveAttribute("data-index", "2");
    await page.mouse.up();
  }
  await page.getByText("Delete", { exact: true }).first().click();
  await page.getByRole("button", { name: "Page 3" }).click();
  await page.getByText("Turn", { exact: true }).click();
  await page.getByRole("button", { name: "Page 1" }).click();
  await press(page, "Save without 1 page");
  const made = await result(page);
  expect(titles(made)).toEqual(["Page 2", "Page 1", "Page 4", "Other 1"]);
  expect(made.findPage(0).get("Rotate").asNumber()).toBe(90);
  expect(made.loadOutline()!.map(({ title, page: at }) => [title, at])).toEqual([["Chapter 1", 1], ["Chapter 2", 0], ["Chapter 4", 2], ["Chapter 1", 3]]);
  expect(made.resolveLink(made.loadPage(1).getLinks()[0]!)).toBe(2);
  expect([0, 1, 2, 3].flatMap((at) => made.loadPage(at).getWidgets().map((field) => `${field.getName()}: ${field.getValue()}`))).toEqual(["field2: value 2", "field1: value 1", "field4: value 4", "field1 (2): value 1"]);
});

test("extract: the pages written, one file each", async ({ page }) => {
  await page.goto("/extract-pages");
  await give(page, pdf("Payslips.pdf", makePdf(4)));
  await page.getByLabel("Pages to select").fill("2-3");
  await page.getByLabel("One file per page").check();
  await press(page, "Extract 2 pages");
  await expect(page.getByText("Your 2 files are ready")).toBeVisible();
  await expect(page.locator(".outputs .file-name")).toHaveText(["Payslips-page-2.pdf", "Payslips-page-3.pdf"]);
  await expect(page.locator(".sent")).toContainText("Payslips (2 files).zip");
  await page.getByRole("button", { name: "Change something" }).click();
  await page.getByLabel("One file per page").uncheck();
  for (const [pages, button, name] of [["2-3", "Extract 2 pages", "Payslips-pages-2-3.pdf"], ["4", "Extract 1 page", "Payslips-page-4.pdf"], ["1, 3", "Extract 2 pages", "Payslips-pages.pdf"]] as const) {
    await page.getByLabel("Pages to select").fill(pages);
    await press(page, button);
    await expect(page.locator(".sent")).toContainText(name);
    await page.getByRole("button", { name: "Change something" }).click();
  }
});

test("crop: what is outside is really removed", async ({ page }) => {
  await page.goto("/crop-pdf");
  await give(page, pdf("a.pdf", makePdf(2)));
  await press(page, "Crop");
  await expect(page.locator(".error")).toContainText("Drag the frame");
  await page.getByText("More", { exact: true }).click();
  await page.getByLabel("Unit").selectOption("pt");
  await page.getByLabel("Top", { exact: true }).fill("150");
  await page.getByLabel("Really delete").check();
  await page.getByRole("button", { name: "Bottom right corner" }).press("ArrowLeft");
  await press(page, "Crop");
  const made = await result(page);
  expect(made.loadPage(1).getBounds()).toEqual([0, 0, 594, 692]);
  made.findPage(1).delete("CropBox");
  made.findPage(1).put("MediaBox", [0, 0, 595, 842]);
  expect(text(made, 1)).not.toContain("Page 2");
  expect(made.loadPage(1).getWidgets()).toHaveLength(1);
});

test("bookmarks: rename, nest and add", async ({ page }) => {
  await page.goto("/bookmarks");
  await give(page, pdf("a.pdf", makePdf(3)));
  await page.getByLabel("Title").nth(1).fill("Inside");
  await press(page, "Inner");
  await page.getByLabel("Title").nth(2).click();
  await press(page, "Add");
  await expect(page.getByLabel("Title").nth(3)).toBeFocused();
  await page.getByLabel("Title").nth(3).fill("Last");
  await press(page, "Save PDF");
  const outline = (await result(page)).loadOutline()!;
  expect(outline.map(({ title, page: at }) => [title, at])).toEqual([["Chapter 1", 0], ["Chapter 3", 2], ["Last", 2]]);
  expect(outline[0]!.down!.map(({ title, page: at }) => [title, at])).toEqual([["Inside", 1]]);
});

test("metadata: the same in both places", async ({ page }) => {
  await page.goto("/edit-metadata");
  await page.getByTestId("file-input").setInputFiles("tests/fixtures/latex.pdf");
  await page.getByLabel("Title").fill("Été & <hiver>");
  await page.getByText("More", { exact: true }).click();
  await page.getByLabel("Language").selectOption("fr");
  await press(page, "Save PDF");
  const made = await result(page);
  expect(made.getMetaData("info:Title")).toBe("Été & <hiver>");
  expect(made.getTrailer().get("Root", "Lang").asString()).toBe("fr");
  const xmp = made.getTrailer().get("Root", "Metadata").readStream().asString();
  expect(xmp).toContain("Été &amp; &lt;hiver&gt;");
  expect(xmp).not.toContain("MindShift");
  expect(xmp).toContain("arXiv"); // what the form does not show stays
});

test("reader: password, search and links in 500 pages", async ({ page }) => {
  const document = mupdf.Document.openDocument(makePdf(500, "Page", (at) => (at % 100 === 7 ? "a haystack" : "nothing")), "application/pdf").asPDF()!;
  await page.goto("/pdf-reader");
  await give(page, pdf("a.pdf", document.saveToBuffer("encrypt=aes-256,user-password=secret,owner-password=secret").asUint8Array().slice()));
  await page.getByPlaceholder("Password").fill("wrong");
  await press(page, "Open");
  await expect(page.getByText("Wrong password")).toBeVisible();
  await page.getByPlaceholder("Password").fill("secret");
  await press(page, "Open");
  await drawn(page);
  await press(page, "Search");
  await page.getByLabel("Text to find").fill("HAYSTACK");
  await press(page, "Find");
  await expect(page.getByText("1 of 5", { exact: true })).toBeVisible({ timeout: 30_000 });
  await press(page, "Next result");
  await expect(page.locator('.scroller canvas[aria-label="Page 108"][data-drawn]')).toBeVisible();
  await expect(page.locator(".hit.current")).toBeInViewport();
  expect(await page.locator(".scroller canvas").count()).toBeLessThan(12);
  await press(page, "Contents");
  await page.getByRole("button", { name: "Chapter 1 1", exact: true }).click();
  await page.locator(".scroller").getByRole("button", { name: "Go to page 500" }).click();
  await expect(page.locator('.scroller canvas[aria-label="Page 500"][data-drawn]')).toBeVisible();
});

test("compare: the words that changed, on both sides", async ({ page, isMobile }) => {
  const version = (years: number, end: string) => makePdf(3, "Page", (at) => (at === 1 ? `It lasts ${years} years${end}` : "Same text"));
  await page.goto("/compare-pdf");
  await give(page, pdf("old.pdf", version(4, "")), pdf("new.pdf", version(9, " plus tax")));
  await expect(page.getByText("2 changes")).toBeVisible();
  await press(page, "Next change");
  await expect(page.locator(isMobile ? ".mark-after.current" : ".mark-before.current")).toBeInViewport();
  if (isMobile) await press(page, "List");
  await expect(page.locator(".changes li button")).toHaveText(["Page 249", "Page 2plus tax"]);
  await expect(page.getByRole("button", { name: /^Change \d/ })).toHaveCount(0); // the list has them
  const pages = page.getByRole("region", { name: "Pages after: new.pdf" });
  await page.keyboard.press("Tab");
  await pages.focus();
  expect(await pages.evaluate((element) => [getComputedStyle(element).outlineStyle, getComputedStyle(element).outlineOffset])).toEqual(["solid", "-2px"]);
  await press(page, "Overlay");
  await expect(page.getByRole("main").getByText("No visible change.", { exact: true })).toBeVisible();
  await press(page, "Next page with changes");
  await expect(page.getByLabel("Page", { exact: false }).locator("input")).toHaveValue("2");
});

test("scan: a photo of a sheet becomes an A4 page", async ({ page }) => {
  await page.goto("/scan-to-pdf");
  // A light sheet at an angle on a brown table.
  const photo = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 900, height: 1200 });
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#6b4428";
    context.fillRect(0, 0, 900, 1200);
    context.fillStyle = "#e9e5da";
    context.beginPath();
    for (const [x, y] of [[190, 150], [760, 210], [820, 1010], [90, 960]] as const) context.lineTo(x, y);
    context.fill();
    context.fillStyle = "#222";
    context.fillRect(300, 400, 300, 30);
    return canvas.toDataURL("image/jpeg", 0.9).split(",")[1]!;
  });
  await page.getByTestId("file-input").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.from(photo, "base64") });
  await drawn(page);
  await page.getByText("Gray", { exact: true }).click();
  await page.getByLabel("Paper").selectOption("a4");
  await press(page, "Create PDF");
  const made = await result(page);
  expect(made.loadPage(0).getBounds().map(Math.round)).toEqual([0, 0, 595, 842]);
  const picture = made.loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray);
  const at = (x: number, y: number) => picture.getPixels()[y * picture.getStride() + x]!;
  for (const [x, y] of [[6, 6], [588, 6], [588, 835], [6, 835]] as const) expect(at(x, y)).toBeGreaterThan(240); // no table left
  expect(at(280, 320)).toBeLessThan(60); // the ink
});

test("invoice: right sums, and the next one has the next number", async ({ page }) => {
  await page.goto("/create-invoice");
  await page.getByLabel("Invoice number").fill("F-009");
  await page.getByRole("group", { name: "You" }).getByLabel("Name", { exact: true }).fill("Dupont");
  await page.getByRole("group", { name: "Client" }).getByLabel("Name", { exact: true }).fill("Martin");
  await page.getByLabel("Currency").selectOption("EUR");
  await page.getByLabel("Description").first().fill("Chairs");
  await page.getByLabel("Quantity").first().fill("3");
  await page.getByLabel("Unit price").first().fill("33.335");
  await page.getByLabel("Tax, in percent").first().fill("20");
  await expect(page.locator(".sums .total")).toContainText("120.01");
  await page.getByLabel("Electronic invoice").check();
  await press(page, "Create invoice");
  await expect(page.locator(".action-bar .error")).toContainText("your tax number");
  for (const [who, number] of [["You", "FR32123456789"], ["Client", "DE123456789"]] as const) {
    await page.getByRole("group", { name: who }).getByLabel("Tax number").fill(number);
    await page.getByRole("group", { name: who }).getByLabel("Country").selectOption(number.slice(0, 2));
  }
  await press(page, "Create invoice");
  const made = await result(page);
  for (const part of ["F-009", "Dupont", "Martin", "Chairs", "€120.01"]) expect(text(made, 0)).toContain(part);
  const attached = Object.values(made.getEmbeddedFiles()).map((file) => made.getEmbeddedFileContents(file)!.asString());
  expect(attached.join()).toContain("<ram:GrandTotalAmount>120.01</ram:GrandTotalAmount>");
  await press(page, "Start over");
  await expect(page.getByLabel("Invoice number")).toHaveValue("F-010");
  await expect.poll(() => keptIn(page)).toMatch(/Dupont.*Martin/);
  await page.getByText("More", { exact: true }).last().click();
  page.once("dialog", (dialog) => dialog.accept());
  await press(page, "Forget my details");
  await expect(page.getByRole("group", { name: "You" }).getByLabel("Name", { exact: true })).toHaveValue("");
  await expect.poll(() => keptIn(page)).not.toMatch(/Dupont|Martin|FR32123456789|F-0/);
});

test("workflow: two tools in a row, kept for next time", async ({ page }) => {
  await page.goto("/workflow");
  await page.getByRole("button", { name: /^Draft to share/ }).click();
  await page.getByText("Options").first().click();
  await page.getByRole("textbox", { name: "Text", exact: true }).fill("COPY");
  await page.getByLabel("Name of this workflow").fill("Mine");
  await press(page, "Save");
  await expect(page.getByText("Saved on this device")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: /^Mine/ }).click();
  await give(page, pdf("a.pdf", makePdf(2)));
  await press(page, "Run");
  const made = await result(page);
  expect(text(made, 1)).toContain("COPY");
  expect(made.loadPage(1).getWidgets()).toHaveLength(0);
});

test("workflow: the certificate, the password and the list are never kept, even by a workflow saved before", async ({ page }) => {
  await page.goto("/workflow");
  await expect(page.getByRole("button", { name: /^Draft to share/ })).toBeVisible();
  await keptIn(page, ["workflows", [{ name: "Old", steps: [{ tool: "certify-pdf", options: { certificate: { name: "old.p12", bytes: [1] }, password: "old-secret", reason: "Agreed", place: "" } }] }, { name: "People", steps: [{ tool: "fill-from-list", options: { list: { name: "people.csv", bytes: [1] } } }] }]]);
  await page.reload();
  await expect(page.getByRole("button", { name: /^Old/ })).toBeVisible();
  await expect.poll(() => keptIn(page)).not.toMatch(/old\.p12|old-secret|people\.csv/);
  await page.getByRole("button", { name: /^Old/ }).click();
  await expect(page.getByLabel("Reason")).toHaveValue("Agreed");
  const certificate = page.getByLabel("Certificate", { exact: true });
  await expect(certificate).toHaveValue("");
  await certificate.setInputFiles({ name: "new.p12", mimeType: "application/x-pkcs12", buffer: Buffer.from("key") });
  await page.getByLabel("Password of the certificate").fill("new-secret");
  await press(page, "Save");
  await expect(page.getByText("Saved on this device, without passwords, certificates or lists.")).toBeVisible();
  const kept = await keptIn(page);
  expect(kept).toContain("Agreed");
  expect(kept).not.toMatch(/new\.p12|new-secret/);
});

test("write: the tools are on one row", async ({ page, isMobile }) => {
  await page.goto("/create-pdf");
  for (const width of isMobile ? [360, 412] : [620, 768, 960, 1024, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    expect((await page.getByRole("toolbar", { name: "Writing" }).boundingBox())!.height, `${width}`).toBeLessThan(75);
  }
});

test("write: the draft is still there after closing the page, and becomes a PDF", async ({ page, isMobile }) => {
  await page.goto("/create-pdf");
  const paper = page.getByRole("textbox", { name: "Your document" });
  await paper.click();
  await page.getByLabel("Style").selectOption("h1");
  await page.keyboard.type("Plan");
  await page.keyboard.press("Enter");
  await press(page, "Bold");
  await page.keyboard.type("Strong");
  await press(page, "Bold");
  await page.keyboard.type(" words");
  if (isMobile) await press(page, "More");
  await press(page, "Table");
  await expect(paper.locator("td")).toHaveCount(9);
  await page.waitForTimeout(1500); // the draft is kept shortly after typing
  await page.reload();
  await expect(paper.locator("h1")).toHaveText("Plan");
  await expect(paper.locator("b, strong")).toHaveText("Strong");
  await expect(paper.locator("td")).toHaveCount(9);
  await page.getByLabel("Paper").selectOption("A5");
  await press(page, "Create PDF");
  const made = await result(page);
  expect(text(made, 0)).toMatch(/Plan\s+Strong words/);
  expect(made.loadPage(0).getBounds().map(Math.round)).toEqual([0, 0, 420, 595]);
});

const focused = (page: Page) => page.evaluate(() => { const { activeElement: element } = document; return element === document.body ? "nothing" : (element!.getAttribute("aria-label") ?? element!.textContent!).trim(); });
const said = (page: Page) => page.locator("#said");
/** Choose files with the keyboard. */
async function chooseBy(page: Page, button: string | RegExp, ...files: ReturnType<typeof pdf>[]): Promise<void> {
  const chooser = page.waitForEvent("filechooser"); // before the focus: Chrome cancels the choice when it learns only just before the key that a test takes it over
  await page.getByRole("button", { name: button }).focus();
  await page.keyboard.press("Enter");
  await (await chooser).setFiles(files);
}

test("with the keyboard and a screen reader: the focus is never lost, and each step is told", async ({ page, isMobile }) => {
  const step = async (name: string, focus: string | RegExp, words: string | RegExp) => {
    await expect.poll(() => focused(page), name).toMatch(focus);
    if (words) await expect(said(page), name).toContainText(words);
  };
  const enter = async (name: string | RegExp) => {
    const button = page.getByRole("button", { name }).first();
    await expect(button).toBeEnabled(); // while the files open, the main one cannot have the focus
    await button.focus();
    await page.keyboard.press("Enter");
  };
  await page.goto("/merge-pdf");
  await chooseBy(page, "Choose files", ...["file 10.pdf", "file 2.pdf", "file 1.pdf"].map((name) => pdf(name, makePdf(1))));
  await step("chosen", /^Files$/, "3 files added");
  await enter("Move file 2.pdf earlier");
  await step("moved first", "Move file 2.pdf later", "file 2.pdf is now 1 of 3");
  await enter("Remove file 1.pdf");
  await step("removed", /^Files$/, "file 1.pdf removed");
  await chooseBy(page, "Add files", ...["file 3.pdf", "b.pdf"].map((name) => pdf(name, makePdf(1))));
  await step("added", "Add files", "2 files added");
  await enter("Sort by name");
  await expect(page.locator(".file-name")).toHaveText(["b.pdf", "file 2.pdf", "file 3.pdf", "file 10.pdf"]);
  if (!isMobile) { // a phone only has room for the two other arrows
    await enter("Move file 10.pdf to the start");
    await step("moved to the start", "Move file 10.pdf later", "file 10.pdf is now 1 of 4");
  }
  await enter(/^Merge$/);
  await step("done", "Your file is ready", "sent to your downloads");
  await enter("Compress PDF");
  await step("continue", /Compress/, "merged.pdf added");
  await expect(page).toHaveURL(/compress-pdf/);
  await enter("Remove merged.pdf");
  await step("none left", /Choose files/, "merged.pdf removed");
  await page.goto("/split-pdf");
  await chooseBy(page, /^Choose/, pdf("a.pdf", makePdf(2)));
  await step("chosen", /^Files$/, "a.pdf added");
  await page.getByRole("textbox").first().fill("9-12");
  await enter(/^Split$/);
  await step("error", "Problem", /pages/);
});

test("stop gives the focus back, and a mouse sees no ring", async ({ page, isMobile }) => {
  await page.goto("/pdf-to-jpg");
  await give(page, pdf("a.pdf", makePdf(400)));
  const action = page.getByRole("button", { name: /^Convert/ }), ring = () => page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
  await expect(action).toBeEnabled();
  await action.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => focused(page)).toBe("Stop");
  await expect(said(page)).toContainText("Working");
  expect(await ring()).not.toBe("none");
  await page.keyboard.press("Enter"); // a second press on the main button
  await page.waitForTimeout(600);
  expect(await focused(page)).toBe("Stop");
  await page.keyboard.press("Enter");
  await expect.poll(() => focused(page)).toMatch(/^Convert/);
  await expect(page.getByRole("main").getByText("Stopped")).toBeVisible();
  await expect(said(page)).toContainText("Stopped");
  if (isMobile) await action.tap(); else await action.click();
  await expect.poll(() => focused(page)).toBe("Stop");
  expect(await ring()).toBe("none");
});

test("organize tells each change, and the name of a page says what became of it", async ({ page }) => {
  await page.goto("/organize-pdf");
  await chooseBy(page, "Choose files", pdf("a.pdf", makePdf(3)));
  await expect.poll(() => focused(page)).toBe("Page 1");
  await expect(said(page)).toContainText("a.pdf added");
  for (const [key, words, name] of [["r", "Page 1 turned right", "Page 1, turned 90 degrees"], ["Alt+ArrowRight", "Page 1 moved to place 2 of 3", "Page 2, turned 90 degrees"], ["Delete", "Page 2 deleted", "Page 2, turned 90 degrees, deleted"]] as const) {
    await page.keyboard.press(key);
    await expect(said(page)).toHaveText(words);
    await expect.poll(() => focused(page)).toContain(name);
  }
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(said(page)).toHaveText("Undone");
});

for (const [path, way] of [["/", "press"], ["/", "key"], ["/", "drop"], ["/", "search"], ["/merge-pdf", "press"], ["/edit-pdf", "key"], ["/organize-pdf", "drop"], ["/organize-pdf", "slow choice"], ["/speech-to-text", "refused"]] as const) test(`written in advance: what is done before the script comes counts: ${path} ${way}`, async ({ page }) => {
  const problems: string[] = [], asked: string[] = [], script = Promise.withResolvers<void>();
  page.on("console", (message) => { if (["error", "warning"].includes(message.type())) problems.push(message.text()); });
  page.on("pageerror", ({ message }) => problems.push(message));
  page.on("request", (request) => asked.push(request.url().split("/").at(-1)!));
  await page.route(/assets\/.*\.js/, async (route) => { await script.promise; await route.continue(); });
  const written = await (await page.goto(path, { waitUntil: "commit" }))!.text();
  test.skip(!written.includes("<main"), "the development server writes no page in advance");
  const choose = page.getByLabel(/^Choose (a )?file/), box = page.getByRole("searchbox"), file = pdf("early.pdf", makePdf(1));
  if (way === "search") {
    await box.fill("merge");
    await box.press("Enter"); // the page stays
    script.resolve();
    await expect(page.locator(".tools a").first()).toHaveAttribute("href", "/merge-pdf");
    await expect(box).toHaveValue("merge");
  } else {
    if (way === "drop" || way === "refused") await choose.setInputFiles(file); // what a browser does with a drop on a file input
    else {
      const chooser = page.waitForEvent("filechooser");
      if (way === "key") {
        await expect.poll(async () => { await page.keyboard.press("Tab"); return choose.evaluate((element) => element === document.activeElement); }, { intervals: [20] }).toBe(true);
        await page.keyboard.press("Enter");
      } else await choose.click();
      const chosen = await chooser;
      if (way === "slow choice") { // the tool comes while the person looks for the file
        script.resolve();
        await expect(page.locator(".organize-screen")).toBeVisible();
      }
      await chosen.setFiles(file);
    }
    if (way !== "slow choice") {
      await expect(page.locator(".drop input"), "the box shows the name of the file").toHaveCSS("opacity", "1");
      await expect(page.locator(".drop .button")).toHaveCSS("visibility", "hidden");
      await page.screenshot({ path: `tmp/editor/early-${path.slice(1) || "home"}-${test.info().project.name}.png` });
    }
    script.resolve();
    if (path === "/") {
      await expect.poll(() => focused(page)).toBe("What do you want to do?");
      await expect(page.locator(".lead")).toContainText("early.pdf");
    }
    if (path === "/merge-pdf") await expect.poll(() => focused(page)).toBe("Files");
    if (path === "/edit-pdf") await expect(page.locator("canvas.raster").first()).toBeVisible();
    if (path === "/organize-pdf") await expect.poll(() => focused(page)).toBe("Page 1");
    if (way === "refused") await expect(page.getByRole("group", { name: "Problem" })).toContainText("early.pdf cannot be used here");
  }
  expect(problems).toEqual([]);
  const engine = asked.findIndex((name) => name.startsWith("mupdf-wasm")), code = asked.findIndex((name) => /^(editor|Organize)-.*js$/.test(name));
  if (engine >= 0) expect(engine, "the engine comes after the code of the tool").toBeGreaterThan(code);
});

test("home: the search opens its first tool with Enter, proposes others when nothing matches, and keeps to what the chosen file can do", async ({ page }) => {
  await page.goto("/");
  const box = page.getByRole("searchbox"), cards = page.locator(".tools a");
  await box.fill("zzzz");
  await expect(page.getByRole("heading", { name: "No tool has these words" })).toBeVisible();
  await expect(cards).toHaveCount(6);
  await box.press("Enter");
  await expect(page).toHaveURL("/");
  await box.fill("fusioner");
  await expect(cards.first()).toHaveAttribute("href", "/merge-pdf");
  await box.press("Enter");
  await expect(page).toHaveURL("/merge-pdf");

  await page.goto("/");
  await give(page, pdf("a.pdf", makePdf(2)));
  await box.fill("word");
  await expect(cards.first()).toHaveAttribute("href", "/pdf-to-word");
  await expect(page.locator('.tools a[href="/word-to-pdf"]')).toHaveCount(0);
  await box.fill("tourner");
  await box.press("Enter");
  await expect(page).toHaveURL("/rotate-pdf");
  await expect(page.locator(".drop:not(.compact)")).toHaveCount(0); // the file came along
});

test("a PDF is split by chapter when it has some, and says when it has none", async ({ page }) => {
  await page.goto("/split-pdf");
  await give(page, pdf("a.pdf", makePdf(3)));
  await page.getByRole("radio", { name: "By chapter" }).click();
  await press(page, "Split");
  await expect(page.locator(".outputs li")).toHaveCount(3);
  await page.goto("/split-pdf");
  await page.getByTestId("file-input").setInputFiles("tests/fixtures/chrome.pdf");
  await expect(page.getByText("this file has none marked")).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(4);
});

test("the home page says that a file is locked, and offers first what a file asks for", async ({ page }) => {
  const locked = mupdf.Document.openDocument(makePdf(1), "application/pdf").asPDF()!.saveToBuffer("encrypt=aes-256,user-password=lilas,owner-password=lilas").asUint8Array().slice();
  for (const [bytes, first, words] of [[locked, "Unlock PDF", "This file has a password."], [makePdf(1), "Fill", "With a.pdf."]] as const) {
    await page.goto("/");
    await give(page, pdf("a.pdf", bytes));
    await expect(page.locator(".chosen .tools a").first()).toContainText(first);
    await expect(page.locator(".chosen .lead")).toContainText(words);
  }
});

test("changes left in the editor behind are not dropped without a question", async ({ page }) => {
  const questions: string[] = [];
  let answer = false;
  page.on("dialog", (dialog) => { questions.push(dialog.message()); void (answer ? dialog.accept() : dialog.dismiss()); });
  await page.goto("/flatten-pdf");
  await give(page, pdf("a.pdf", makePdf(2)));
  await press(page, "Flatten");
  await press(page, "Edit PDF");
  const typed = page.locator(".text-box", { hasText: "Zut" }).first();
  await page.locator(".text-box").first().click();
  await page.keyboard.type("Zut");
  await page.goBack();
  await expect(page.locator("main:not([hidden]) .result")).toBeVisible();
  expect(questions).toEqual([]); // nothing is lost yet: forward brings them back
  await press(page, "Compress PDF");
  await page.goBack();
  await press(page, "Flatten"); // the result would take the place of the editor
  await expect(page.locator("main:not([hidden]) .files")).toBeVisible();
  expect(questions).toEqual(Array(2).fill("Leave without saving your changes?"));
  await page.goForward();
  await page.goForward();
  await expect(typed).toBeVisible();
  await page.goBack();
  answer = true;
  await press(page, "Compress PDF");
  await expect(page).toHaveURL(/compress-pdf/);
  expect(questions).toHaveLength(3);
  await press(page, "Compress"); // nothing more to lose, and no question
  await expect(page.locator("main:not([hidden]) .result")).toBeVisible();
  expect(questions).toHaveLength(3);
});

test("what is said ends each sentence with one point", async ({ page }) => {
  await page.goto("/protect-pdf");
  await give(page, pdf("a.pdf", makePdf(1)));
  await page.getByLabel("Password", { exact: true }).fill("lilas");
  await page.locator("summary").click();
  await page.getByRole("switch", { name: "Readers may print" }).click();
  await press(page, "Protect");
  await expect(said(page)).toContainText(/without the limits\. Keep it: \S{24}\. Open it once/);
  await expect(said(page)).not.toContainText("..");
});

test("back leaves the editor for what was there before, and forward returns to its changes and its result", async ({ page }) => {
  page.on("dialog", (dialog) => { throw new Error(`Nothing is lost, but it asks: ${dialog.message()}`); });
  await page.goto("/edit-pdf");
  await give(page, pdf("a.pdf", makePdf(1)));
  await page.locator(".text-box").first().click();
  await page.keyboard.type("Zut");
  await page.locator(".editor-top .primary").click();
  const shown = page.locator("main:not([hidden])"), result = shown.locator(".result"), editor = shown.locator(".editor-shell:not([hidden])");
  await expect(result).toBeVisible();
  await press(page, "Change something");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.goBack();
  await expect(shown.getByRole("button", { name: "Choose a file" })).toBeVisible();
  await expect(editor).toHaveCount(0);
  await press(page, "Go back to a.pdf");
  await expect(editor).toBeVisible();
  await expect(page.getByRole("button", { name: "Redo", exact: true })).toBeEnabled();
  await page.goForward();
  await expect(result).toContainText("a-edited.pdf");
});

test("a scan is offered text recognition first", async ({ page }) => {
  for (const [bytes, first] of [[makeScan(makePdf(1), {}), "OCR PDF"], [await readFile("tests/fixtures/chrome.pdf"), "Edit PDF"]] as const) {
    await page.goto("/");
    await give(page, pdf("a.pdf", bytes));
    await expect(page.locator(".chosen .tools a").first()).toContainText(first);
  }
});

test("a PDF that was just protected opens in the next tool, and its password is kept nowhere", async ({ page }) => {
  await page.goto("/protect-pdf");
  await give(page, pdf("a.pdf", makePdf(2)));
  await page.getByLabel(/^Password/).first().fill("Sesame-42");
  await press(page, "Protect");
  await press(page, "Compress PDF");
  const shown = page.locator("main:not([hidden])");
  await shown.getByRole("button", { name: /^Compress/ }).click();
  await expect(shown.locator(".result")).toContainText("The new file has no password");
  await expect(shown.locator(".result")).toContainText("a-compressed.pdf");
  expect(await page.evaluate(() => indexedDB.databases().then((all) => JSON.stringify([location.href, history.state, { ...localStorage }, { ...sessionStorage }, all])))).toBe(JSON.stringify([page.url(), { step: 3 }, {}, {}, []]));
});

test("a scan that cannot be converted takes its file along to text recognition, and each tool after says that the password is gone", async ({ page }) => {
  test.slow(); // it reads a page
  await page.goto("/pdf-to-word");
  await give(page, pdf("scan.pdf", mupdf.Document.openDocument(makeScan(makePdf(1), {}), "application/pdf").asPDF()!.saveToBuffer("encrypt=aes-256,user-password=secret,owner-password=secret").asUint8Array()));
  await page.getByLabel("Password of scan.pdf").fill("secret");
  await page.keyboard.press("Enter");
  await press(page, "Convert to Word");
  await press(page, "Recognize its text");
  await expect(page).toHaveURL(/ocr-pdf/);
  const shown = page.locator("main:not([hidden])");
  await expect(shown.locator(".file-name")).toHaveText("scan.pdf");
  await expect(shown.locator(".stage .note")).toContainText("back to PDF to Word");
  await shown.getByRole("button", { name: /^Recognize/ }).last().click();
  await expect(shown.locator(".result")).toContainText("The new file has no password", { timeout: 60_000 });
  await expect(shown.getByRole("button", { name: "Go on with PDF to Word" })).toBeVisible();
  await press(page, "Compress PDF");
  await shown.getByRole("button", { name: /^Compress/ }).click();
  await expect(shown.locator(".result")).toContainText("The new file has no password");
});

test("an address that does not exist has the search of the tools", async ({ page }) => {
  await page.goto("/nothing-here");
  await page.getByRole("searchbox").fill("merge");
  await expect(page.locator(".tools a").first()).toContainText("Merge PDF");
});

for (const path of ["/create-pdf", "/create-invoice", "/scan-to-pdf", "/compare-pdf"]) test(`nothing jumps when the tool comes: ${path}`, async ({ page }) => {
  await page.addInitScript(() => {
    const seen = Object.assign(window, { shift: 0, isEarly: false });
    requestAnimationFrame(function look() { // the text under the tool would be pushed down by the tool. In a frame, the styles have come
      const [header, guide] = [document.querySelector("main > header"), document.querySelector(".guide")].map((element) => element?.getBoundingClientRect());
      seen.isEarly ||= Boolean(guide?.height) && guide!.top - header!.bottom < 200;
      requestAnimationFrame(look);
    });
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) seen.shift += (entry as PerformanceEntry & { value: number }).value; }).observe({ type: "layout-shift", buffered: true });
  });
  await page.route(/screens\/\w+\.tsx|assets\/\w+-.*\.js/, async (route) => { await new Promise((done) => setTimeout(done, 300)); await route.continue(); });
  await page.goto(path);
  await expect(page.locator(".guide h2").first()).toBeAttached();
  await page.waitForTimeout(1000);
  const { shift, isEarly } = await page.evaluate(() => { const { shift, isEarly } = window as unknown as { shift: number; isEarly: boolean }; return { shift, isEarly }; });
  expect(isEarly).toBe(false);
  expect(shift).toBeLessThan(0.02);
});

for (const path of ["/merge-pdf", "/edit-pdf", "/compress-pdf", "/organize-pdf", "/crop-pdf"]) for (const isEarly of [false, true]) test(`nothing jumps when a file comes${isEarly ? " at once" : ""}: ${path}`, async ({ page }) => {
  await page.addInitScript(() => {
    const seen = Object.assign(window, { shifts: [] as { value: number; moved: string[] }[], tops: [] as number[] });
    requestAnimationFrame(function look() {
      const top = document.querySelector("main > header h1")?.getBoundingClientRect().top;
      if (top !== undefined && Math.abs(top - (seen.tops.at(-1) ?? Infinity)) > 1) seen.tops.push(top);
      requestAnimationFrame(look);
    });
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) { const { value, sources } = entry as PerformanceEntry & { value: number; sources: { node: Element; previousRect: DOMRect; currentRect: DOMRect }[] }; seen.shifts.push({ value, moved: sources.map(({ node, previousRect: from, currentRect: to }) => `${node.nodeName} ${node.className} from ${from.y} (${from.height}) to ${to.y} (${to.height})`) }); } }).observe({ type: "layout-shift", buffered: true });
  });
  await page.route(/screens\/\w+\.tsx|assets\/\w+-.*\.js/, async (route) => { await new Promise((done) => setTimeout(done, 200)); await route.continue(); });
  await page.goto(path, { waitUntil: isEarly ? "commit" : "load" });
  if (!isEarly) await page.waitForTimeout(1200);
  await give(page, pdf("a.pdf", makePdf(2)));
  await expect(page.locator(path === "/edit-pdf" ? ".sheet" : path === "/organize-pdf" ? ".tile" : "canvas").first()).toBeVisible();
  await page.waitForTimeout(1200);
  const { shifts, tops } = await page.evaluate(() => { const { shifts, tops } = window as unknown as { shifts: { value: number }[]; tops: number[] }; return { shifts, tops }; });
  expect(tops, "the title only goes up").toEqual(tops.toSorted((a, b) => b - a));
  expect(shifts.reduce((sum, { value }) => sum + value, 0), JSON.stringify(shifts)).toBeLessThan(0.1);
  if (path !== "/edit-pdf") await expect(page.locator("main h1")).toBeInViewport();
});

for (const width of [390, 1280]) test(`home keeps the end of a long name at ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/");
  await give(page, pdf("Contrat de location meublée appartement rue de la République signé par les deux parties version finale 2026.pdf", makePdf(1)));
  const name = page.locator(".given-name"), [start, end] = [name.locator("span").first(), name.locator("span").last()];
  await expect(end).toHaveText("ale 2026.pdf.");
  expect(await end.evaluate((element) => element.scrollWidth <= element.clientWidth + 1 && element.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await expect(name).not.toContainText("…");
  if (width === 390) expect(await start.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true); // it is cut once, by the styles
  await page.locator(".given").screenshot({ path: `tmp/editor/name-${width}.png` });
});

/** The engine fails when it is asked for this. */
const failing = (page: Page, method: string) => page.addInitScript((method) => {
  const send = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: { id?: string; path?: string[] }, moved: StructuredSerializeOptions) {
    if (message.path?.at(-1) !== method) return send.call(this, message, moved);
    const value = { isError: true, value: { name: "Error", message: "no more memory", stack: "" } };
    setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data: { id: message.id, type: "HANDLER", name: "throw", value } })));
  } as typeof send;
}, method);
const problem = (page: Page) => page.getByRole("group", { name: "Problem" });

const stuck: [address: string, method: string, files: number][] = [
  ["edit-pdf", "editOpen", 1], ["spellcheck-pdf", "editOpen", 1], ["translate-pdf", "editPage", 1], ["bookmarks", "bookmarks", 1], ["edit-metadata", "properties", 1], ["pdf-to-speech", "paragraphs", 1], ["compare-pdf", "compare", 2], ["chat-pdf", "text", 1],
];
for (const [address, method, count] of stuck) test(`${address} says that it cannot read a file, instead of waiting for ever`, async ({ page }) => {
  await failing(page, method);
  await page.goto(`/${address}`);
  await give(page, ...Array.from({ length: count }, (_, index) => pdf(`${index}.pdf`, makePdf(2))));
  if (address === "compare-pdf") await page.getByRole("button", { name: /^Compare/ }).click({ timeout: 3000 }).catch(() => {}); // it may start on its own
  await expect(problem(page)).toContainText("no more memory");
  await expect(problem(page)).toHaveCount(1);
  await expect(page.locator("#said")).toContainText("no more memory");
});

test("what fails after a press is told once, and can be closed", async ({ page }) => {
  await page.addInitScript(() => { navigator.clipboard.writeText = () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError")); });
  await page.goto("/generate-password");
  await press(page, "Copy");
  await expect(problem(page)).toHaveText(/^Something went wrong: Write permission denied\./);
  await page.evaluate(() => { // none of these is for the person
    void Promise.reject(new DOMException("Stopped", "AbortError"));
    void Promise.reject(Object.assign(new Error("of an extension"), { stack: "Error\n at chrome-extension://abc/page.js:1:1" }));
    dispatchEvent(new ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered notifications." }));
  });
  await page.waitForTimeout(300);
  await expect(problem(page)).toContainText("Write permission denied.");
  await problem(page).getByRole("button", { name: "Close" }).click();
  await expect(problem(page)).toHaveCount(0);
});

test("a tool tells its problem in one place", async ({ page }) => {
  await failing(page, "run");
  await page.goto("/compress-pdf");
  await give(page, pdf("a.pdf", makePdf(1)));
  await page.getByRole("button", { name: /^Compress/ }).click();
  await expect(problem(page)).toContainText("no more memory");
  await page.waitForTimeout(300);
  await expect(problem(page)).toHaveCount(1);
});

for (const [address, action] of [["compress-pdf", "Compress"], ["edit-pdf", ""], ["pdf-to-word", "Convert"], ["organize-pdf", ""]] as const) test(`${address} says in plain words that a PDF is damaged`, async ({ page }) => {
  const said: string[] = [], bytes = Buffer.from(Buffer.from(makePdf(2)).toString("latin1").replace(/\/Root \d+ 0 R/g, "/Root 9999 0 R"), "latin1");
  page.on("console", (message) => said.push(message.text()));
  await page.goto(`/${address}`);
  await give(page, pdf("a.pdf", bytes));
  if (action) await page.getByRole("button", { name: new RegExp(`^${action}`) }).last().click();
  await expect(page.getByText(/(This PDF|a\.pdf) is damaged and/).first()).toBeVisible();
  await expect(page.getByText(/not a dict|is a scan|Something went wrong/)).toHaveCount(0);
  expect(said.join()).toContain("No page was found"); // for us
});
