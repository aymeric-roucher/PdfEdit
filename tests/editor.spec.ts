import { expect, test, type Download, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { makePdf } from "./make-pdf";
import { EditDocument } from "../src/engine/edit-document";
import { countLines, lineRight, textOf, type EditorObject, type FieldObject, type TextBlock } from "../src/engine/edit-types";
import { inOrder, lettersOf } from "../src/engine/edit-traces";
import { mupdf, openPdf, savePdf } from "../src/engine/pdf";
import { ocrLayer } from "../src/ops/ocr-layer";

const sample = (name: string): Buffer => readFileSync(`tests/fixtures/${name}.pdf`);
const pdfOf = (bytes: Uint8Array): EditDocument => new EditDocument(new Uint8Array(bytes));
const objects = <K extends EditorObject["kind"]>(pdf: EditDocument, kind: K, page = 0) => Object.values(pdf.page(page).objects).filter((object): object is Extract<EditorObject, { kind: K }> => object.kind === kind);
const words = (pdf: EditDocument, page = 0): string => objects(pdf, "text", page).map(textOf).join("\n");
const starting = (pdf: EditDocument, start: string): TextBlock => {
  const found = objects(pdf, "text").find((block) => textOf(block).startsWith(start));
  if (!found) throw new Error(`No text starts with ${start} in: ${words(pdf)}`);
  return found;
};

async function open(page: Page, address: string, file: Buffer, name = "sample.pdf"): Promise<Locator> {
  await page.goto(address);
  await page.getByTestId("file-input").setInputFiles({ name, mimeType: "application/pdf", buffer: file });
  const sheet = page.locator(".sheet").first();
  await expect(sheet.locator(".text-box, .field-box, .scan, .field-outline").first()).toBeAttached();
  return sheet;
}

async function save(page: Page): Promise<EditDocument> {
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Save/ }).click()]);
  return pdfOf(readFileSync(await (download as Download).path()));
}

/** Choose a tool, which may be in the menu of the others. */
async function choose(page: Page, name: string): Promise<void> {
  const direct = page.getByRole("navigation", { name: "Tools" }).getByRole("button", { name, exact: true });
  if (await direct.count()) await direct.click();
  else { await page.getByRole("button", { name: "More", exact: true }).click(); await page.getByRole("menuitem", { name, exact: true }).click(); }
}

/** Drag on a page, between two places in points. */
async function drag(page: Page, sheet: Locator, from: [number, number], to: [number, number]): Promise<void> {
  await sheet.evaluate((element, y) => { const view = element.closest(".sheets")!; view.scrollTop = (y * element.clientWidth) / 595 - view.clientHeight / 2; }, from[1]);
  const box = (await sheet.boundingBox())!, scale = box.width / 595;
  await page.mouse.move(box.x + from[0] * scale, box.y + from[1] * scale);
  await page.mouse.down();
  await page.mouse.move(box.x + ((from[0] + to[0]) / 2) * scale, box.y + ((from[1] + to[1]) / 2) * scale, { steps: 4 });
  await page.mouse.move(box.x + to[0] * scale, box.y + to[1] * scale, { steps: 4 });
  await page.mouse.up();
}
async function clickAt(sheet: Locator, x: number, y: number): Promise<void> {
  const scale = (await sheet.boundingBox())!.width / 595;
  await sheet.click({ position: { x: x * scale, y: y * scale } });
}

test.beforeEach(({ page }) => { page.on("pageerror", (error) => { throw error; }); });

const ALL = "ControlOrMeta+a", END = process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End";
const CONTRACT = "Ce contrat remplace tous les accords signés auparavant par les deux parties, et il prend effet à sa signature.";

for (const [name, start, keys, typed, expected, lines] of [
  ["chrome", "Facture de prestation", ALL, "Devis", "Devis", 1],
  ["chrome", "1 500,00 €", ALL, "12 750,00 €", "12 750,00 €", 1],
  ["chrome", "Camille Durand", END, "\nFrance", "75011 Paris\nFrance", 4],
  ["chrome", "Bonjour, voici", END, " Merci de votre confiance, et à très bientôt pour la suite de ce projet.", "la suite de ce projet.", 4],
  ["chrome", "Le présent document", END, " Il est soumis au droit français et relève des tribunaux de Paris.", "tribunaux de Paris.", 4],
  ["chrome", "Le présent document", ALL, CONTRACT, CONTRACT, 2],
  ["libreoffice", "Premier point", ALL, "Zéro défaut", "Zéro défaut", 1],
  ["macos", "Compte rendu", END, " Kévin Świątek", "Kévin Świątek", 4],
  ["latex", "Large language models", END, " We also release every prompt.", "every prompt.", 26],
  ["latex", "arXiv", ALL, "Draft", "Draft", 1],
] as const) test(`a click in the text and typing: ${name}, ${start}, ${typed.slice(0, 12)}`, async ({ page }) => {
  const before = pdfOf(sample(name)), old = starting(before, start);
  const sheet = await open(page, "/edit-pdf", sample(name));
  await sheet.locator(".text-box").filter({ hasText: start.slice(0, 5) }).first().click();
  await page.keyboard.press(keys);
  await page.keyboard.type(typed);
  await expect(page.locator(".document-name")).toContainText("1 change");
  const after = await save(page), edited = starting(after, keys === ALL ? expected.slice(0, 5) : start);
  expect(textOf(edited).endsWith(expected), textOf(edited)).toBe(true);
  expect(countLines(edited)).toBe(lines);
  const edge = (block: TextBlock): number => { const left = block.fragments[0]!.xs[0]!, right = lineRight(block, 0); return { left, right, justify: right, center: (left + right) / 2 }[block.align]; };
  if (countLines(edited) > 1 || old.align !== "justify") expect(Math.abs(edge({ ...edited, align: old.align }) - edge(old))).toBeLessThan(0.6);
  for (let line = 0; line < lines && old.wraps; line++) expect(lineRight(edited, line)).toBeLessThan(old.right + 0.6);
  // The other texts did not move.
  const others = (pdf: EditDocument) => objects(pdf, "text").filter((block) => !textOf(block).startsWith(start) && !textOf(block).startsWith(expected.slice(0, 5))).map((block) => `${textOf(block)} ${block.baseline.toFixed(1)}`).sort();
  expect(others(after)).toEqual(others(before));
});

test("the options of a text stay on one row, with Delete in view", async ({ page, isMobile }) => {
  for (const width of isMobile ? [360, 412] : [768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 740 });
    const sheet = await open(page, "/edit-pdf", sample("chrome")), bar = page.getByRole("toolbar", { name: "Selected object" });
    await sheet.locator(".text-box", { hasText: "Deuxième point" }).click();
    await expect(bar.getByRole("button", { name: "Delete" })).toBeInViewport({ ratio: 1 });
    expect((await bar.boundingBox())!.height, `${width}`).toBeLessThan(64);
    expect(await bar.evaluate((element) => element.scrollWidth - element.clientWidth), `${width}`).toBe(0);
    if (width < 1440) await bar.getByRole("button", { name: "Style" }).click();
    await page.getByRole("button", { name: "Center" }).click();
    await expect(page.getByRole("button", { name: "Center" })).toHaveAttribute("aria-pressed", "true");
  }
});

test("typing in the middle, undo, styles, Tab, move and delete", async ({ page, isMobile }) => {
  const sheet = await open(page, "/edit-pdf", sample("chrome")), bold = page.getByRole("button", { name: "Bold" });
  await sheet.locator(".text-box", { hasText: "Deuxième point" }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
  await page.keyboard.type("Le ");
  await expect(sheet.locator(".text-box", { hasText: "point" }).last()).toHaveText("Le Deuxième point");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator(".document-name")).toContainText("No changes yet");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.keyboard.press("ControlOrMeta+a");
  await bold.click();
  await expect(bold).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Larger" }).click();
  if (isMobile) await page.getByRole("button", { name: "Style" }).click();
  await page.getByRole("button", { name: "Red", exact: true }).click();
  if (isMobile) await page.locator(".backdrop").click({ position: { x: 20, y: 20 } });
  await page.keyboard.press("Tab");
  await expect(sheet.locator(".text-box", { hasText: "Code de suivi" })).toBeFocused();
  await page.keyboard.press("Escape");
  for (let index = 0; index < 10; index++) await page.keyboard.press("ArrowDown");
  await sheet.locator(".text-box", { hasText: "Conseil" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Delete");
  const removed = sheet.locator(".text-box", { hasText: "Conseil" }), message = page.locator(".editor-message");
  await expect(message).toContainText("Undo brings it back");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(removed).toHaveCount(1);
  await expect(message).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(removed).toHaveCount(0);
  const before = pdfOf(sample("chrome")), after = await save(page), changed = starting(after, "Le Deuxième");
  expect(changed.fragments[0]!.style).toMatchObject({ color: "#c0392b" });
  expect(changed.fragments[0]!.style.size).toBeGreaterThan(starting(before, "Deuxième").fragments[0]!.style.size);
  expect(changed.fragments[0]!.style.name).toMatch(/Bold/);
  expect(starting(after, "Code de suivi").baseline).toBeCloseTo(starting(before, "Code de suivi").baseline + 10, 0);
  expect(words(after)).not.toContain("Conseil");
});

test("texts of two pages that have the same rank are never taken for each other", async ({ page, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1920, height: 1300 });
  await open(page, "/edit-pdf", sample("report"));
  const text = (index: number, id: string): Locator => page.locator(`[data-page="${index}"] [data-text="${id}"]`), id = (await page.locator('[data-page="0"] .text-box').first().getAttribute("data-text"))!;
  await expect(text(1, id)).toBeAttached();
  const before = await text(1, id).innerText();
  await text(0, id).click();
  await page.keyboard.press("End");
  await page.keyboard.type("QQQ");
  await expect(text(0, id)).toBeFocused();
  await expect(text(0, id)).toContainText("QQQ");
  await page.locator('[data-page="1"]').scrollIntoViewIfNeeded(); // on a phone the pages grow while one types, and the next one goes far
  expect(await text(1, id).innerText()).toBe(before);
  await text(1, id).focus(); // at once: two changes that follow each other on two pages are still two steps
  await page.keyboard.type("WWW");
  await expect(text(1, id)).toContainText("WWW");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator(".text-box", { hasText: "WWW" })).toHaveCount(0);
  await page.locator('[data-page="0"]').scrollIntoViewIfNeeded(); // a page far from the view is not drawn
  await expect(text(0, id)).toContainText("QQQ");
  const saved = await save(page);
  expect([0, 1, 2].map((index) => words(saved, index).includes("QQQ"))).toEqual([true, false, false]);
});

/** Tell the editor that a page went far from the view, as when the pages grow or scroll, at the very moment when the focus goes into it. */
async function leave(index: number, box: Locator): Promise<void> {
  await box.evaluate((element, index) => {
    const target = document.querySelector(`.sheet[data-page="${index}"]`);
    (window as unknown as { tellPages: (entries: object[]) => void }).tellPages([{ target, isIntersecting: false }]);
    (element as HTMLElement).focus({ preventScroll: true });
  }, index);
}

for (const kind of ["text", "field"]) test(`what is typed on a page that goes far from the view stays: ${kind}`, async ({ page }) => {
  await page.addInitScript(() => {
    const Observer = IntersectionObserver;
    window.IntersectionObserver = class extends Observer {
      constructor(tell: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        super(tell, options);
        if ((options?.root as Element | null)?.matches(".sheets")) Object.assign(window, { tellPages: (entries: IntersectionObserverEntry[]) => tell(entries, this) });
      }
    };
  });
  const field: FieldObject = { kind: "field", type: "text", name: "City", box: { x: 100, y: 700, w: 200, h: 22 }, options: [], choice: "", required: false, readOnly: false, multiline: false, maxLength: 0, size: 0 };
  const { bytes } = await pdfOf(sample("report")).save({ pages: { 1: { a: field } }, values: {} }, {}, []);
  await open(page, "/edit-pdf", Buffer.from(bytes));
  const first = page.locator('[data-page="0"] .text-box').first(), second = page.locator('[data-page="1"]').locator(kind === "text" ? ".text-box" : ".field-box").first();
  const written = async (): Promise<string> => (kind === "text" ? second.innerText() : second.inputValue());
  await first.focus();
  await page.keyboard.type("QQQ");
  await page.locator('[data-page="1"]').scrollIntoViewIfNeeded();
  await expect(second).toBeAttached();
  await leave(1, second);
  await page.keyboard.type("WWW");
  expect(await written()).toContain("WWW");
  await leave(1, second); // and while one types
  await page.keyboard.type("ZZZ");
  expect(await written()).toContain("WWWZZZ");
  await page.keyboard.press("ControlOrMeta+z");
  expect(await written()).not.toContain("WWW");
  await page.locator('[data-page="0"]').scrollIntoViewIfNeeded();
  await expect(first).toContainText("QQQ");
});

for (const wait of [15, 500]) test(`nothing takes the view back to a text once one scrolls away, ${wait} ms after it was chosen`, async ({ page }) => {
  await open(page, "/edit-pdf", sample("report"));
  await page.waitForTimeout(500); // the first zoom
  const [left, now] = await page.evaluate(async (time) => {
    const pause = (length: number) => new Promise((done) => setTimeout(done, length)), view = document.querySelector(".sheets")!;
    document.querySelector<HTMLElement>('[data-page="0"] .text-box')!.focus({ preventScroll: true });
    await pause(time);
    document.querySelector('.sheet[data-page="1"]')!.scrollIntoView({ block: "center" });
    const place = view.scrollTop;
    await pause(200);
    visualViewport!.dispatchEvent(new Event("resize")); // as when a keyboard closes
    await pause(100);
    return [place, view.scrollTop];
  }, wait);
  expect(left).toBeGreaterThan(400);
  expect(Math.abs(now! - left!)).toBeLessThan(5);
});

/** What is asked to the engine waits, from `hold` to `release`. */
async function engineOf(page: Page): Promise<(name: "hold" | "release") => Promise<void>> {
  await page.addInitScript(() => {
    const { postMessage } = Worker.prototype; // what is asked to the engine waits
    let waiting: (() => void)[] | null = null;
    Worker.prototype.postMessage = function (message: unknown, options?: Transferable[] | StructuredSerializeOptions) { const send = () => postMessage.call(this, message, options as StructuredSerializeOptions); if (waiting) waiting.push(send); else send(); };
    Object.assign(window, { hold: () => { waiting = []; }, release: () => { const all = waiting!; waiting = null; for (const send of all) send(); } });
  });
  return (name) => page.evaluate((name) => (window as unknown as Record<string, () => void>)[name]!(), name);
}

for (const change of ["style", "replace", "letters"]) test(`what is typed while the engine works stays, in its order: ${change}`, async ({ page }) => {
  const call = await engineOf(page);
  const sheet = await open(page, "/edit-pdf", sample("chrome")), text = sheet.locator(".text-box", { hasText: "Deuxième point" }), other = sheet.locator(".text-box", { hasText: "Premier point" });
  const undo = () => page.keyboard.press("ControlOrMeta+z");
  if (change === "replace") {
    await page.keyboard.press("ControlOrMeta+f");
    await page.getByLabel("Find", { exact: true }).fill("Deuxième");
    await page.getByLabel("Replace with").fill("Жeuxième");
    await call("hold");
    await page.getByRole("button", { name: "Replace 1" }).click();
  } else {
    await text.click();
    await call("hold");
    if (change === "style") await page.getByRole("button", { name: "Bold" }).click();
  }
  const written = sheet.locator(".text-box", { hasText: "euxième point" });
  await written.focus();
  await page.keyboard.press(END);
  await page.keyboard.type(change === "letters" ? "Ж" : " de plus");
  if (change === "letters") { await other.focus(); await page.keyboard.press(END); await page.keyboard.type(" point"); }
  await call("release");
  if (change === "style") await expect(page.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");
  if (change === "replace") await expect(written).toContainText("Жeuxième");
  if (change === "letters") {
    await page.waitForTimeout(500); // the letters are measured again
    await undo();
    await expect(other).not.toContainText("point point");
    await expect(written).toContainText("Deuxième pointЖ");
    await undo();
    await expect(written).toHaveText("Deuxième point");
    return;
  }
  await expect(written).toContainText("euxième point de plus");
  await page.keyboard.type("!?"); // the cursor is still after what was typed
  await expect(written).toContainText("point de plus!?");
  await undo();
  await expect(written).toContainText("point de plus");
  await expect(written).not.toContainText("!");
  await page.keyboard.type("."); // the cursor was further than the end
  await expect(written).toContainText("euxième point de plus.");
  for (const left of ["point de plus", "Deuxième point de plus", "Deuxième point"]) { await undo(); await expect(written).toContainText(left); }
  await expect(written).toHaveText("Deuxième point");
});

test("new text, shapes, drawing, marks, notes and stamps", async ({ page }) => {
  const sheet = await open(page, "/edit-pdf", sample("macos"));
  await choose(page, "Text");
  await clickAt(sheet, 100, 500);
  await page.keyboard.type("Bonjour à tous");
  await choose(page, "Shapes");
  await drag(page, sheet, [100, 540], [200, 580]);
  await choose(page, "Draw");
  await drag(page, sheet, [250, 540], [350, 580]);
  await choose(page, "Highlight");
  const title = starting(pdfOf(sample("macos")), "Réunion"), y = title.baseline - 4;
  await drag(page, sheet, [title.left + 2, y], [title.left + 60, y]);
  await choose(page, "Note");
  await clickAt(sheet, 400, 500);
  await page.getByLabel("Note", { exact: true }).fill("À vérifier");
  await choose(page, "Stamp");
  await clickAt(sheet, 450, 560);
  await choose(page, "Whiteout");
  await drag(page, sheet, [50, 600], [90, 640]);
  await choose(page, "Fill a form");
  await choose(page, "Check");
  await clickAt(sheet, 150, 620);
  await expect(page.locator(".document-name")).toContainText("8 changes");
  const after = await save(page);
  expect(words(after)).toContain("Bonjour à tous");
  expect(objects(after, "annotation").map(({ type }) => type).sort()).toEqual(["Highlight", "Ink", "Square", "Stamp", "Text"]);
  expect(objects(after, "annotation").find(({ type }) => type === "Text")!.text).toBe("À vérifier");
});

for (const address of ["/fill-pdf", "/add-text"]) test(`each click writes on another line: ${address}`, async ({ page }) => {
  const sheet = await open(page, address, sample("macos")), tools = page.getByRole("navigation", { name: "Tools" }), today = new Date().toLocaleDateString(), isForm = address === "/fill-pdf";
  const wide = async (): Promise<number> => (await sheet.boundingBox())!.width, usual = await wide();
  await expect(tools.getByRole("button", { name: "Text", exact: true })).toHaveAttribute("aria-pressed", "true");
  for (const [index, line] of ["Ada Lovelace", "", "12 rue des Lilas", "Lyon"].entries()) { // nothing is left of the empty one
    await clickAt(sheet, 100, 500 + 30 * index);
    await page.keyboard.type(line);
  }
  await choose(page, isForm ? "Check" : "Date");
  await expect.poll(wide).toBe(usual); // on a phone the page is larger while one types, and a moment after
  if (isForm) {
    for (const x of [300, 340, 340]) await clickAt(sheet, x, 640); // the last one takes the mark that is there
    await expect(page.locator(".object.symbol")).toHaveCount(2);
    await expect(page.locator("[data-frame]")).toBeVisible();
    await choose(page, "Date");
  }
  await clickAt(sheet, 100, 680);
  await expect(page.locator("[data-frame]")).toBeVisible();
  if (isForm) {
    await clickAt(sheet, 300, 700);
    await page.keyboard.type("After the date");
    for (const name of ["Text", "Check", "Date", "Sign"]) await expect(tools.getByRole("button", { name, exact: true })).toBeInViewport();
  }
  await page.screenshot({ path: `tmp/editor/fill-${test.info().project.name}.png` });
  await expect(page.locator(".document-name")).toContainText(isForm ? "7 changes" : "4 changes");
  const after = words(await save(page));
  for (const line of ["Ada Lovelace", "12 rue des Lilas", "Lyon", today, ...(isForm ? ["After the date"] : [])]) expect(after).toContain(line);
});

for (const way of ["Draw", "Type", "Picture"] as const) test(`signature: ${way}`, async ({ page, isMobile }) => {
  const sheet = await open(page, "/sign-pdf", sample("macos")), dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: way }).click();
  if (way === "Draw") {
    const pad = (await page.getByTestId("signature-pad").boundingBox())!;
    await page.mouse.move(pad.x + 40, pad.y + 80);
    await page.mouse.down();
    for (let step = 1; step < 20; step++) await page.mouse.move(pad.x + 40 + step * 10, pad.y + 80 + 30 * Math.sin(step));
    await page.mouse.up();
  } else if (way === "Type") await dialog.getByLabel("Your name").fill("Camille Durand");
  else {
    const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 200, 100], false), data = pixmap.getPixels();
    for (let at = 0; at < data.length; at++) data[at] = Math.floor(at / 600) > 40 && Math.floor(at / 600) < 60 ? 20 : 250;
    await page.getByTestId("signature-input").setInputFiles({ name: "signature.png", mimeType: "image/png", buffer: Buffer.from(pixmap.asPNG()) });
    await expect(dialog.getByAltText("Your signature")).toBeVisible();
  }
  await dialog.getByLabel("Keep it on this device").check();
  await dialog.getByRole("button", { name: "Place it on the page" }).click();
  const place = page.locator("[data-frame]"), middle = async (locator: Locator) => { const { x, y, width, height } = (await locator.boundingBox())!; return [x + width / 2, y + height / 2] as const; };
  if (isMobile) { // it goes where the finger taps, which moves it then
    await expect(page.getByText("Tap where to put your signature").and(page.locator(".hint"))).toBeInViewport();
    await expect(page.locator(".editor-message")).toHaveCount(0);
    await expect(place).toHaveCount(0);
    await sheet.tap({ position: { x: 150, y: 200 } });
    const [x, y] = await middle(place);
    const grip = page.getByRole("button", { name: "Move this text" }), [fromX, fromY] = await middle(way === "Type" ? grip : place), { x: left, y: top, width } = (await sheet.boundingBox())!, scale = width / 595;
    await page.mouse.move(fromX, fromY);
    await page.mouse.down();
    await page.mouse.move(fromX + left + 300 * scale - x, fromY + top + 600 * scale - y, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator(".editor-message")).toHaveCount(0);
  } else {
    await sheet.hover({ position: { x: 200, y: 200 } });
    const ghost = page.locator(".draft"), before = await middle(ghost);
    await sheet.hover({ position: { x: 300, y: 260 } });
    const now = await middle(ghost);
    expect([Math.round(now[0] - before[0]), Math.round(now[1] - before[1])]).toEqual([100, 60]);
    await page.screenshot({ path: "tmp/editor/ghost.png" });
    await clickAt(sheet, 300, 600);
    await expect(ghost).toHaveCount(0);
  }
  await expect(page.getByRole("button", { name: "Delete" })).toBeVisible();
  await expect(page.locator(".tool-button[aria-pressed=true]")).toHaveText("Edit");
  await expect(page.getByRole("navigation", { name: "Tools" }).getByRole("button", { name: "Date", exact: true })).toBeInViewport();
  const after = await save(page), content = after.render(0, 1, { objects: [], lines: {} }), row = (y: number) => Buffer.from(content.getPixels()).subarray(y * content.getStride(), (y + 1) * content.getStride());
  if (way === "Type") expect(words(after)).toContain("Camille Durand");
  if (way === "Picture") expect(objects(after, "picture")).toHaveLength(1);
  expect(Array.from({ length: 40 }, (_, index) => row(580 + index)).some((line) => line.some((value) => value < 120))).toBe(true);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("signatures")!).length)).toBe(1);

  // The next time, it is offered first, and another one is one press away.
  await open(page, "/sign-pdf", sample("macos"));
  await expect(dialog.getByRole("heading", { name: "Your saved signature" })).toBeVisible();
  await expect(dialog).toBeFocused(); // and no button in it, which would look chosen
  await dialog.getByRole("button", { name: "New signature" }).click();
  await expect(dialog.getByRole("tab", { name: "Draw" })).toBeFocused();
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("navigation", { name: "Tools" }).getByRole("button", { name: "Sign", exact: true }).click();
  await dialog.getByRole("button", { name: "Use signature 1" }).click();
  await expect(dialog).toHaveCount(0);
});

test("a signature goes to the second page, and an object dragged to an edge to the page before", async ({ page, isMobile }) => {
  await open(page, "/sign-pdf", sample("report"));
  const dialog = page.getByRole("dialog"), second = page.locator(".sheet[data-page='1']"), frame = page.locator("[data-frame]");
  await dialog.getByRole("tab", { name: "Draw" }).click();
  const pad = (await page.getByTestId("signature-pad").boundingBox())!;
  await page.mouse.move(pad.x + 40, pad.y + 40);
  await page.mouse.down();
  await page.mouse.move(pad.x + 200, pad.y + 90, { steps: 8 });
  await page.mouse.up();
  await dialog.getByRole("button", { name: "Place it on the page" }).click();
  await second.evaluate((element) => { const view = element.closest(".sheets")!; view.scrollTop += element.getBoundingClientRect().top - view.getBoundingClientRect().top - 150; });
  await expect(second.locator(".raster")).toBeVisible();
  if (isMobile) await second.tap({ position: { x: 200, y: 160 } }); else await second.click({ position: { x: 300, y: 160 } });
  await expect(second.locator("[data-frame]")).toBeVisible();

  const box = (await frame.boundingBox())!, view = (await page.locator(".sheets").boundingBox())!, from = [box.x + box.width / 2, box.y + box.height / 2] as const, touch = isMobile ? await page.context().newCDPSession(page) : null;
  const finger = async (type: "touchStart" | "touchMove" | "touchEnd", x: number, y: number) => {
    if (touch) await touch.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    else if (type === "touchMove") await page.mouse.move(x, y); else { await page.mouse.move(x, y); await page.mouse[type === "touchStart" ? "down" : "up"](); }
  };
  await finger("touchStart", ...from);
  for (let step = 1; step <= 6; step++) await finger("touchMove", from[0], from[1] + ((view.y + 12 - from[1]) * step) / 6);
  await expect(page.locator(".sheet[data-page='0'] [data-frame]")).toBeVisible(); // the pages scroll under it
  await finger("touchEnd", from[0], view.y + 12);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(second.locator(".object.ink")).toHaveCount(1); // the whole gesture is undone at once
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Save/ }).click()]);
  expect(download.suggestedFilename()).toBe("sample-signed.pdf");
  const after = pdfOf(readFileSync(await download.path()));
  const looks = (pdf: EditDocument, number: number) => Buffer.from(pdf.render(number, 1, { objects: [], lines: {} }).getPixels()), before = pdfOf(sample("report"));
  expect([0, 1].map((number) => looks(after, number).equals(looks(before, number)))).toEqual([false, true]);
});

for (const covered of ["", "something"]) test(`a text of the PDF goes to the next page, once${covered && ", with the bar over its words"}`, async ({ page, isMobile }) => {
  test.skip(isMobile);
  const sheet = await open(page, covered ? "/redact-pdf" : "/edit-pdf", sample("report"));
  if (covered) {
    const { fragments, baseline, leading } = objects(pdfOf(sample("report")), "text").find((block) => textOf(block).includes(covered))!, { text, xs, line } = fragments.find((fragment) => fragment.text.includes(covered))!, at = text.indexOf(covered), y = baseline + line * leading - 4;
    await page.locator(".option-bar").getByRole("button", { name: "Text", exact: true }).click();
    await drag(page, sheet, [xs[at]! + 1, y], [xs[at + covered.length]! - 1, y]);
    await choose(page, "Edit");
  }
  const words = "building that was made for something else", box = page.locator(".sheet[data-page='0'] .text-box", { hasText: words }), second = page.locator(".sheet[data-page='1']"), count = (pdf: EditDocument, number: number) => objects(pdf, "text", number).filter((block) => textOf(block as TextBlock).includes(words)).length;
  await box.click();
  const grip = (await page.getByRole("button", { name: "Move this text" }).boundingBox())!, view = (await page.locator(".sheets").boundingBox())!;
  await page.mouse.move(grip.x + 10, grip.y + 10);
  await page.mouse.down();
  await page.mouse.move(grip.x + 14, view.y + view.height - 10, { steps: 6 });
  await expect(second.locator(".text-box", { hasText: words })).toBeVisible();
  await page.mouse.up();
  const after = await save(page);
  if (covered) {
    const saved = [0, 1].map((number) => objects(after, "text", number).map(textOf).join(" "));
    expect(saved.map((all) => [all.includes("building that was made for"), all.includes(covered)])).toEqual([[false, false], [true, false]]);
    await expect(page.locator(".result")).toContainText("Removed for good: “something”.");
  } else expect([count(after, 0), count(after, 1)]).toEqual([0, 1]);
});

for (const [way, isTurned] of [["the pictures", false], ["the number", false], ["the number", true]] as const) test(`one goes to a page at once with ${way}${isTurned ? ", after the screen turned and the pages grew" : ""}`, async ({ page, isMobile }) => {
  test.skip(isMobile && !isTurned); // a narrow phone has neither
  await open(page, "/edit-pdf", readFileSync("tests/fixtures/report.pdf"));
  if (isTurned) {
    await page.setViewportSize({ width: 915, height: 600 });
    await page.getByRole("button", { name: "Zoom in" }).click();
  }
  for (const number of [3, 1, 2]) {
    if (way === "the pictures") await page.getByRole("button", { name: `Go to page ${number}`, exact: true }).click();
    else await page.getByLabel("Go to page", { exact: true }).fill(String(number));
    const above = async () => (await page.locator(`.sheet[data-page='${number - 1}']`).boundingBox())!.y - (await page.locator(".sheets").boundingBox())!.y;
    await page.waitForTimeout(600);
    expect(Math.abs((await above()) - 12), `page ${number}`).toBeLessThan(2);
  }
});

test("a number of two digits can be written to go to a page, and the place that is looked at stays when the pages grow", async ({ page, isMobile }) => {
  test.skip(isMobile);
  const pdf = new mupdf.PDFDocument();
  for (let index = 0; index < 14; index++) pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, pdf.newDictionary(), `0 0 1 rg 50 50 ${20 * index + 20} 20 re f`));
  await open(page, "/edit-pdf", Buffer.from(savePdf(pdf)));
  await page.getByLabel("Go to page", { exact: true }).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("12", { delay: 150 });
  const sheet = page.locator(".sheet[data-page='11']"), top = async () => (await sheet.boundingBox())!.y - (await page.locator(".sheets").boundingBox())!.y;
  await expect.poll(async () => Math.abs((await top()) - 12)).toBeLessThan(2);
  const middle = (await page.locator(".sheets").boundingBox())!.height / 2, share = async () => (middle - (await top())) / (await sheet.boundingBox())!.height, before = await share();
  for (let times = 0; times < 3; times++) await page.getByRole("button", { name: "Zoom in" }).click();
  expect(Math.abs((await share()) - before)).toBeLessThan(0.01);
});

test("undo takes a new text away with its first words", async ({ page }) => {
  const sheet = await open(page, "/edit-pdf", sample("macos"));
  await choose(page, "Text");
  await clickAt(sheet, 300, 600);
  await page.keyboard.type("Hello");
  await page.waitForTimeout(1600);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText("No changes yet")).toBeVisible();
});

for (const isLeft of [false, true]) test(`each undo takes one text away${isLeft ? ", also after a click where nothing was written" : ""}`, async ({ page }) => {
  const sheet = await open(page, "/fill-pdf", sample("macos")), changes = page.locator(".document-name small"), undo = page.getByRole("button", { name: "Undo", exact: true });
  for (const [line, words] of ["First", "Second"].entries()) {
    await clickAt(sheet, 100, 500 + 40 * line);
    await page.keyboard.type(words);
    await page.waitForTimeout(1600);
    await page.keyboard.type(" text");
  }
  if (isLeft) await clickAt(sheet, 100, 600);
  for (const left of ["1 change", "No changes yet"]) {
    await undo.click();
    await expect(changes).toHaveText(left);
    await expect(sheet.locator(".text-box", { hasText: "Second" })).toHaveCount(0);
    await expect(sheet.locator(".text-box", { hasText: "First text" })).toHaveCount(left === "1 change" ? 1 : 0);
  }
});

test("a form is made, then filled", async ({ page }) => {
  const sheet = await open(page, "/create-form", sample("macos"));
  await drag(page, sheet, [100, 500], [300, 524]);
  await page.getByLabel("Name", { exact: true }).fill("City");
  await page.getByLabel("Required").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Delete" }).waitFor();
  await page.keyboard.press("Escape");
  await clickAt(sheet, 500, 700); // leaves the field, and makes another one
  await page.keyboard.press("ControlOrMeta+z");
  await choose(page, "Form fields");
  await page.getByRole("button", { name: "Check box" }).click();
  await clickAt(sheet, 120, 560);
  await choose(page, "Form fields");
  await page.getByRole("button", { name: "Dropdown" }).click();
  await clickAt(sheet, 120, 600);
  await page.getByLabel("Choices, one per line").fill("Red\nGreen");
  await choose(page, "Form fields");
  await page.getByRole("button", { name: "Signature" }).click();
  await drag(page, sheet, [100, 640], [260, 675]);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Save/ }).click()]), made = readFileSync(await download.path());
  expect(objects(pdfOf(made), "field").map(({ type, required }: FieldObject) => [type, required])).toEqual([["text", true], ["check", false], ["combo", false], ["signature", false]]);
  const form = await open(page, "/edit-pdf", made);
  await form.getByLabel("City").click();
  await page.keyboard.type("Zürich");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await form.getByLabel("List").selectOption("Green");
  await clickAt(form, 180, 657);
  await page.getByRole("tab", { name: "Type" }).click();
  await page.getByLabel("Your name").fill("Ada");
  await page.getByRole("button", { name: "Place it on the page" }).click();
  const filled = await save(page), signature = starting(filled, "Ada"), { box } = objects(filled, "field").find(({ type }) => type === "signature")!;
  expect(signature.left).toBeGreaterThan(box.x);
  expect(signature.baseline).toBeGreaterThan(box.y);
  expect(signature.baseline).toBeLessThan(box.y + box.h);
  expect(Object.values(filled.page(0).values).filter(Boolean).sort()).toEqual(["Green", "Yes", "Zürich"].sort());
});

test("find and replace, then find and redact", async ({ page }) => {
  await open(page, "/replace-text", sample("chrome"));
  await page.getByLabel("Find", { exact: true }).fill("document");
  await expect(page.getByText("2 found")).toBeVisible();
  await page.getByLabel("Replace with").fill("contrat");
  await page.getByRole("button", { name: "Replace 2" }).click();
  const replaced = words(await save(page));
  expect(replaced).not.toContain("document");
  expect(replaced).toContain("Le présent contrat est établi");

  await open(page, "/replace-text", sample("chrome")); // what holds the words again is not offered again
  await page.getByLabel("Find", { exact: true }).fill("document");
  await page.getByLabel("Replace with").fill("document-type");
  await page.getByRole("button", { name: "Replace 2" }).click();
  await expect(page.getByText("0 found")).toBeVisible();
  await expect(page.locator(".panel-end button")).toBeDisabled();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText("2 found")).toBeVisible();

  await open(page, "/redact-pdf", sample("latex"));
  await page.getByRole("button", { name: "Find words" }).click();
  await page.getByText("Other things to find").click();
  await page.getByLabel("Email addresses").check();
  await expect(page.getByText(/[1-9]\d* found/)).toBeVisible();
  await page.getByRole("button", { name: /^Redact \d/ }).click();
  const after = await save(page);
  expect(words(after)).not.toContain("abdullaeva@");
  expect(words(after)).toContain("Correspondence");
});

test("pictures are added on every page, moved, replaced and deleted, in a file with a password", async ({ page }) => {
  const red = (width: number): Buffer => { const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, width, 50], false); pixmap.getPixels().fill(90); return Buffer.from(pixmap.asPNG()); };
  const two = openPdf(new Uint8Array(sample("macos")));
  two.graftPage(-1, two, 0);
  await page.goto("/add-image");
  await page.getByTestId("file-input").setInputFiles({ name: "locked.pdf", mimeType: "application/pdf", buffer: Buffer.from(two.saveToBuffer("encrypt=aes-256,user-password=secret,owner-password=secret").asUint8Array()) });
  await page.locator("input[type=password]").fill("secret");
  await page.keyboard.press("Enter");
  const sheet = page.locator(".sheet").first(), input = page.getByTestId("picture-input");
  await expect(sheet.locator(".text-box").first()).toBeAttached();
  await page.locator(".sheets").evaluate((view) => { view.scrollTop = 300; });
  await input.setInputFiles({ name: "a.png", mimeType: "image/png", buffer: red(1000) });
  await expect(page.locator("[data-frame]")).toBeInViewport({ ratio: 1 });
  expect((await page.locator("[data-frame]").boundingBox())!.width).toBeLessThan(0.35 * (await sheet.boundingBox())!.width);
  await page.keyboard.press("Shift+ArrowUp");
  await page.getByRole("button", { name: "On every page" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Save/ }).click()]), made = readFileSync(await download.path()), added = pdfOf(made);
  expect([objects(added, "picture", 0).length, objects(added, "picture", 1).length]).toEqual([1, 1]);

  const again = await open(page, "/edit-pdf", made), { box: old } = objects(added, "picture")[0]!;
  await clickAt(again, old.x + old.w / 2, old.y + old.h / 2);
  await drag(page, again, [old.x + old.w / 2, old.y + old.h / 2], [old.x + old.w / 2, old.y + old.h / 2 + 100]);
  await input.setInputFiles({ name: "b.png", mimeType: "image/png", buffer: red(200) });
  await page.locator('[data-page="1"]').scrollIntoViewIfNeeded();
  await clickAt(page.locator('[data-page="1"]'), old.x + old.w / 2, old.y + old.h / 2);
  await page.getByRole("button", { name: "Delete" }).click();
  const after = await save(page), { box } = objects(after, "picture")[0]!;
  expect(objects(after, "picture", 1)).toHaveLength(0);
  expect(box.w / box.h).toBeCloseTo(4, 1);
  expect(box.y + box.h / 2).toBeCloseTo(old.y + old.h / 2 + 100, -1);
});

test("keys on a button act on the button, not on the text that was changed", async ({ page }) => {
  const sheet = await open(page, "/edit-pdf", sample("macos")), old = starting(pdfOf(sample("macos")), "Compte rendu");
  await sheet.locator(".text-box").filter({ hasText: "Compte rendu" }).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Zut");
  await page.keyboard.press("Tab");
  await page.getByRole("button", { name: /^Save/ }).focus();
  for (const key of ["Backspace", "Delete", "ArrowDown", "ArrowRight", "ControlOrMeta+d"]) await page.keyboard.press(key);
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Enter")]);
  const after = starting(pdfOf(readFileSync(await download.path())), "Zut");
  expect(after.baseline).toBeCloseTo(old.baseline, 0);
});

test("leaving with unsaved changes asks first", async ({ page }) => {
  const sheet = await open(page, "/edit-pdf", sample("macos")), questions: string[] = [];
  page.on("dialog", (dialog) => { questions.push(dialog.type()); void (questions.length <= 2 ? dialog.dismiss() : dialog.accept()); });
  await sheet.locator(".text-box").first().click();
  await page.keyboard.type("x");
  await page.evaluate(() => location.reload());
  await expect.poll(() => questions).toEqual(["beforeunload"]);
  const behind = page.locator("header.top a[href='/merge-pdf']");
  expect(await behind.evaluate((link: HTMLElement) => { link.focus(); return document.activeElement === link; })).toBe(false);
  await behind.evaluate((link: HTMLElement) => link.click());
  await expect(sheet).toBeVisible();
  await page.getByRole("button", { name: "Close the editor" }).click();
  await expect(page.getByTestId("file-input")).toBeAttached();
  expect(questions).toEqual(["beforeunload", "confirm", "confirm"]);
});

const LONG = "Tout ce qui suit a été relu, corrigé puis approuvé par les deux parties avant la signature. ";
type Hand = { page: Page; sheet: Locator; text: Locator; select: (words: string, from?: number, to?: number) => Promise<void>; call: (name: "hold" | "release") => Promise<void>; isMobile: boolean };
/** How a text with a covered word can change, and what the letters around the word become. */
const FOLLOWED: Record<string, { act: (hand: Hand) => Promise<void>; said?: (words: string) => string }> = {
  "typing before": { act: async ({ page, select }) => { await select("Le", 0, 0); await page.keyboard.type("Oui, "); }, said: (words) => `Oui, ${words}` },
  "typing the first letter of the word": { act: async ({ page, select }) => { await select("établi", 0, 0); await page.keyboard.type("é "); }, said: (words) => words.replace("est ", "est é ") },
  "typing in the word": { act: async ({ page, select }) => { await select("établi", 3, 3); await page.keyboard.type("XYZ"); } },
  "typing after": { act: async ({ page, select }) => { await select("établi", 6, 6); await page.keyboard.type("e XYZ"); }, said: (words) => words.replace("est ", "est XYZ ") },
  "lines that wrap": { act: async ({ page, select }) => { await select("Le", 0, 0); await page.keyboard.type(LONG); }, said: (words) => LONG + words },
  "size, font and alignment": { act: async ({ page, isMobile }) => {
    await page.getByRole("button", { name: "Larger" }).click();
    await page.getByRole("button", { name: "Bold" }).click();
    if (isMobile || page.viewportSize()!.width < 1440) await page.getByRole("button", { name: "Style" }).click();
    await page.getByRole("button", { name: "Center" }).click();
    await page.locator(".backdrop").click({ position: { x: 20, y: 20 } });
  } },
  width: { act: async ({ page }) => {
    const handle = page.locator(".handle.side.w"), box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
  } },
  moving: { act: async ({ page, text }) => { await text.focus(); await page.keyboard.press("Escape"); for (let index = 0; index < 12; index++) await page.keyboard.press(index % 2 ? "ArrowDown" : "ArrowRight"); } },
  "replacing a word before": { act: async ({ page }) => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+f");
    await page.getByLabel("Find", { exact: true }).fill("présent");
    await page.getByLabel("Replace with").fill("nouveau et beau");
    await page.getByRole("button", { name: "Replace 1" }).click();
    await expect(page.getByText("1 replaced")).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
  }, said: (words) => words.replace("présent", "nouveau et beau") },
  "a late font": { act: async ({ page, select, call }) => { await select("Le", 0, 0); await call("hold"); await page.keyboard.type("ЖЩЮ "); await call("release"); await page.waitForTimeout(500); }, said: (words) => `ЖЩЮ ${words}` },
  "undo and redo": { act: async ({ page, select }) => { await select("Le", 0, 0); await page.keyboard.type("Oui, "); await page.keyboard.press("ControlOrMeta+z"); await page.keyboard.press("ControlOrMeta+Shift+z"); }, said: (words) => `Oui, ${words}` },
  "deleting the word, then undo": { act: async ({ page, select }) => { await select("établi", 0, 6); await page.keyboard.press("Backspace"); await page.keyboard.press("ControlOrMeta+z"); } },
  "deleting the word": { act: async ({ page, select }) => { await select("établi", 0, 6); await page.keyboard.press("Backspace"); } },
  "writing over the word": { act: async ({ page, select }) => { await select("établi", 0, 6); await page.keyboard.type("XYZ"); } },
};
for (const [way, { act, said = (words: string) => words }] of Object.entries(FOLLOWED)) test(`a black bar follows its words: ${way}`, async ({ page, isMobile }) => {
  const call = await engineOf(page), sheet = await open(page, "/redact-pdf", sample("chrome")), block = starting(pdfOf(sample("chrome")), "Le présent document"), text = sheet.locator(".text-box", { hasText: "document est" });
  const { text: line, xs } = block.fragments[0]!, at = line.indexOf("établi"), y = block.baseline - 4;
  await page.locator(".option-bar").getByRole("button", { name: "Text", exact: true }).click();
  await drag(page, sheet, [xs[at]! + 1, y], [xs[at + 6]! - 1, y]);
  await choose(page, "Edit");
  await text.click();
  await act({ page, sheet, text, call, isMobile, select: (words, from = 0, to = words.length) => text.evaluate((element, [words, from, to]) => {
    const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), range = document.createRange();
    for (let node = nodes.nextNode() as Text | null; node; node = nodes.nextNode() as Text | null) {
      const start = node.data.indexOf(words);
      if (start < 0) continue;
      range.setStart(node, start + from);
      range.setEnd(node, start + to);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      return;
    }
    throw new Error(`No ${words}`);
  }, [words, from, to] as const) });
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Save/ }).first().click()]), saved = inOrder(lettersOf(openPdf(new Uint8Array(readFileSync(await download.path()))).loadPage(0))).map(({ text: letter }) => letter).join("");
  const letters = (words: string) => words.replace(/\s/g, "");
  expect(letters(saved)).toContain(letters(said(textOf(block).replace("établi", ""))));
  await expect(page.locator(".result")).toContainText("Removed for good: “établi”.");
  await expect(page.locator(".result")).not.toContainText("no longer");
});

for (const [name, texts, from, to, gone, typed] of [
  ["two lines", ["Le présent"], "reconnaît", "reçu", ["reconnaît", "avoir reçu"], LONG],
  ["two paragraphs", ["Le présent", "Encadré"], "contrat.", "Encadré", ["contrat.", "Encadré"], "Oui, "],
] as const) test(`a black bar over ${name} follows its words`, async ({ page }) => {
  const sheet = await open(page, "/redact-pdf", sample("chrome")), blocks = texts.map((start) => starting(pdfOf(sample("chrome")), start)), letters = (words: string) => words.replace(/\s/g, "");
  const middle = (words: string, isEnd: boolean): [number, number] => {
    for (const { fragments, baseline, leading } of blocks) for (const { text, xs, line } of fragments) if (text.includes(words)) return [xs[text.indexOf(words) + (isEnd ? words.length - 1 : 0)]! + 2, baseline + line * leading - 4];
    throw new Error(`No ${words}`);
  };
  await page.locator(".option-bar").getByRole("button", { name: "Text", exact: true }).click();
  await drag(page, sheet, middle(from, false), middle(to, true));
  await choose(page, "Edit");
  for (const start of texts) {
    await sheet.locator(".text-box", { hasText: start }).click();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home");
    await page.keyboard.type(typed);
  }
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Save/ }).first().click()]), saved = inOrder(lettersOf(openPdf(new Uint8Array(readFileSync(await download.path()))).loadPage(0))).map(({ text }) => text).join("");
  for (const block of blocks) expect(letters(saved)).toContain(letters(gone.reduce<string>((words, part) => words.replace(part, ""), typed + textOf(block).replace(/\s+/g, " "))));
  await expect(page.locator(".result")).toContainText("Removed for good");
  await expect(page.locator(".result")).not.toContainText("no longer");
});

for (const kind of ["written", "recognized on a scan"]) test(`a number found by its digits is still under its bar when another text moves: ${kind}`, async ({ page }) => {
  const document = new mupdf.PDFDocument();
  document.insertPage(0, document.addPage([0, 0, 595, 842], 0, { Font: { F: document.addSimpleFont(new mupdf.Font("Helvetica")) } }, `BT /F 14 Tf ${kind === "written" ? 0 : 3} Tr 60 700 Td (Total 48,500.00, paid) Tj ET BT 0 Tr /F 14 Tf 60 500 Td (Another paragraph) Tj ET`));
  const sheet = await open(page, "/redact-pdf", Buffer.from(savePdf(document)));
  await page.getByRole("button", { name: "Find words" }).click();
  await page.getByRole("textbox", { name: "Find", exact: true }).fill("48500");
  await page.locator(".find-panel .panel-end .button.primary").click();
  await page.locator(".find-panel").getByRole("button", { name: "Close" }).click();
  await choose(page, "Edit");
  await sheet.locator(".text-box", { hasText: "Another paragraph" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" more");
  await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Save/ }).first().click()]);
  await expect(page.locator(".result")).toContainText("Removed for good: “48500”");
  await expect(page.locator(".result")).not.toContainText("no longer");
});

test("a word that leaves a box drawn by hand is told", async ({ page }) => {
  const sheet = await open(page, "/redact-pdf", sample("chrome")), block = starting(pdfOf(sample("chrome")), "Le présent document"), { text, xs } = block.fragments[0]!, at = text.indexOf("établi");
  await drag(page, sheet, [xs[at]! - 1, block.baseline - 9], [xs[at + 6]! + 1, block.baseline + 2]);
  await choose(page, "Edit");
  await sheet.locator(".text-box", { hasText: "Le présent document" }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home");
  await page.keyboard.type("Oui, ");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Save/ }).first().click()]), saved = openPdf(new Uint8Array(readFileSync(await download.path()))).loadPage(0).toStructuredText("").asText();
  await expect(page.locator(".warning").filter({ hasText: "“établi” is no longer all under the black on page 1" })).toBeVisible();
  await expect(page.locator(".result")).not.toContainText("Removed for good");
  expect(saved).toContain("deux exemplaires");
  expect(saved).not.toMatch(/étab|tabli|abli\b/); // the whole word, not only the letters that are still under the box
});

for (const way of ["dragged away", "dragged over a box and away", "duplicated", "cut and pasted", "moved, then back with undo", "pasted, undone, then pasted on another page", "copied, then the box moves by one point"]) test(`a picture under a black box is ${way}`, async ({ page }) => {
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 50, 50], false), document = new mupdf.PDFDocument();
  pixmap.getPixels().fill(90);
  document.insertPage(0, document.addPage([0, 0, 595, 842], 0, { XObject: { P: document.addImage(new mupdf.Image(pixmap)) }, Font: { F: document.addSimpleFont(new mupdf.Font("Helvetica")) } }, "BT /F 14 Tf 60 40 Td (Hello) Tj ET q 100 0 0 100 100 600 cm /P Do Q"));
  for (const number of [1, 2]) document.insertPage(number, document.addPage([0, 0, 595, 842], 0, {}, ""));
  const sheet = await open(page, "/redact-pdf", Buffer.from(savePdf(document))), isUnder = way !== "dragged over a box and away", isTold = isUnder && way !== "moved, then back with undo"; // the picture is from 142 to 242
  await drag(page, sheet, isUnder ? [90, 130] : [90, 330], isUnder ? [150, 200] : [250, 420]);
  await choose(page, "Edit");
  await clickAt(sheet, 180, 220);
  if (way === "duplicated") await page.getByRole("button", { name: "Duplicate" }).click();
  else if (way === "cut and pasted") for (const key of ["ControlOrMeta+c", "Delete", "ControlOrMeta+v"]) { await page.keyboard.press(key); await page.waitForTimeout(300); }
  else if (way === "pasted, undone, then pasted on another page") {
    await page.keyboard.press("ControlOrMeta+c");
    for (const number of [1, 2]) {
      await page.locator(`.sheet[data-page="${number}"]`).evaluate((next) => next.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(500);
      await page.keyboard.press("ControlOrMeta+v");
      await expect(page.locator(`.sheet[data-page="${number}"] .object`)).toHaveCount(1);
      if (number === 1) await page.keyboard.press("ControlOrMeta+z");
    }
  } else if (way === "copied, then the box moves by one point") {
    await page.getByRole("button", { name: "Duplicate" }).click();
    await page.waitForTimeout(300);
    await clickAt(sheet, 100, 140);
    await page.keyboard.press("ArrowLeft");
  } else if (way === "moved, then back with undo") for (const key of ["Shift+ArrowRight", "ControlOrMeta+z"]) await page.keyboard.press(key);
  else {
    const { x, y, width } = (await sheet.boundingBox())!, at = (left: number, top: number): [number, number] => [x + (left * width) / 595, y + (top * width) / 595];
    await page.mouse.move(...at(180, 220));
    await page.mouse.down();
    await page.mouse.move(...at(180, 400), { steps: 6 });
    await page.mouse.move(...at(420, isUnder ? 400 : 230), { steps: 6 });
    await page.mouse.up();
  }
  await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Save/ }).first().click()]);
  await expect(page.locator(".result")).toBeVisible();
  await expect(page.locator(".warning").filter({ hasText: /The (same )?picture (as )?under the black on page 1/ })).toHaveCount(isTold ? 1 : 0);
  await expect(page.getByText("Removed for good: what was under the black box.")).toHaveCount(isTold ? 0 : 1);
});

for (const start of ["Facture de", "Camille Durand", "Bonjour, voici", "Développement", "Le présent", "Deuxième point", "new"]) test(`the handle that moves a text hides no words: ${start}`, async ({ page }) => {
  const sheet = await open(page, "/edit-pdf", sample("chrome")), texts = objects(pdfOf(sample("chrome")), "text");
  if (start === "new") { // at the right of the last line, as a signature
    await choose(page, "Text");
    await clickAt(sheet, 270, 528);
    await page.keyboard.type("Zoé");
    await page.waitForTimeout(400);
    await page.keyboard.press("Escape");
  } else await sheet.locator(".text-box", { hasText: start }).click();
  await page.waitForTimeout(700);
  const grip = page.getByRole("button", { name: "Move this text" }), { x, y, width, height } = (await grip.boundingBox())!, { x: left, y: top, width: whole } = (await sheet.boundingBox())!, zoom = whole / 595;
  const hidden = texts.filter((block) => !textOf(block).startsWith(start)).flatMap(({ fragments, baseline, leading }) => fragments.filter(({ xs, right, line, style: { size } }) => {
    const base = top + (baseline + line * leading) * zoom;
    return left + xs[0]! * zoom < x + width && left + right * zoom > x && base - 0.7 * size * zoom < y + height && base > y;
  }).map(({ text }) => text));
  expect(hidden).toEqual([]);
  await expect(grip).toBeInViewport({ ratio: 1 });
});

test("a copy of a paragraph shows its covered word, which is offered before saving", async ({ page }) => {
  const sheet = await open(page, "/redact-pdf", sample("chrome")), { fragments: [first], baseline } = starting(pdfOf(sample("chrome")), "Le présent document"), at = first!.text.indexOf("établi");
  await page.locator(".option-bar").getByRole("button", { name: "Text", exact: true }).click();
  await drag(page, sheet, [first!.xs[at]! + 1, baseline - 4], [first!.xs[at + 6]! - 1, baseline - 4]);
  await choose(page, "Edit");
  await sheet.locator(".text-box", { hasText: "document est" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+d");
  await expect(sheet.locator(".text-box", { hasText: "document est" })).toHaveCount(2);
  await page.getByRole("button", { name: /^Save/ }).first().click();
  const review = page.getByRole("dialog");
  await expect(review.getByRole("checkbox", { name: /The text of page 1/ })).toBeVisible();
  await review.getByRole("checkbox", { name: /The text of page 1/ }).check();
  const [download] = await Promise.all([page.waitForEvent("download"), review.getByRole("button", { name: /^Clean/ }).click()]), saved = openPdf(new Uint8Array(readFileSync(await download.path()))).loadPage(0).toStructuredText("").asText();
  expect(saved.match(/Le présent document/g)).toHaveLength(2);
  expect(saved).not.toContain("établi");
});

test("redacted words that are elsewhere are listed before saving", async ({ page }) => {
  const document = openPdf(new Uint8Array(sample("macos")));
  document.setMetaData("info:Title", "Réunion d’équipe");
  for (let index = 1; index < 10; index++) document.loadPage(0).createLink([80, 400 + 20 * index, 200, 415 + 20 * index], `https://example.com/Réunion/${index}`);
  const sheet = await open(page, "/redact-pdf", Buffer.from(savePdf(document))), { left, baseline } = starting(pdfOf(sample("macos")), "Réunion");
  await drag(page, sheet, [left - 4, baseline - 16], [left + 220, baseline + 2]);
  await page.getByRole("button", { name: /^Save/ }).first().click();
  const review = page.getByRole("dialog");
  await expect(review.getByRole("checkbox", { name: "The title of the document" })).toBeChecked();
  await expect(review.getByRole("checkbox", { name: "The address of a link" }).first()).not.toBeChecked();
  const more = review.getByRole("button", { name: /more below/ });
  await expect(more).toBeInViewport();
  await page.screenshot({ path: `tmp/editor/review-${test.info().project.name}.png` });
  await review.getByRole("checkbox").last().scrollIntoViewIfNeeded();
  await expect(more).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent("download"), review.getByRole("button", { name: /^Clean/ }).click()]), after = openPdf(new Uint8Array(readFileSync(await download.path())));
  expect(after.getMetaData("info:Title") ?? "").not.toContain("quipe");
  const warning = page.locator(".warning").filter({ hasText: "Still there: the address of a link" }), done = page.getByText("Removed under the black: what was under the black box.");
  await expect(warning).toBeVisible();
  expect((await warning.boundingBox())!.y).toBeLessThan((await done.boundingBox())!.y);
});

for (const rotation of [90, 180]) test(`a page turned by ${rotation}, with a shifted crop box`, async ({ page }) => {
  const document = openPdf(new Uint8Array(sample("chrome"))), leaf = document.findPage(0);
  leaf.put("Rotate", rotation);
  leaf.put("CropBox", [20, 30, 580, 800]);
  const sheet = await open(page, "/edit-pdf", Buffer.from(savePdf(document))), text = sheet.locator(".text-box", { hasText: "Deuxième point" });
  await text.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Second point");
  const after = await save(page);
  expect(words(after)).toContain("Second point");
  expect(words(after)).not.toContain("Deuxième");
  expect(words(after)).toContain("Facture de prestation");
});

test("find words finds a name on both pages, or says which pages cannot be read for certain", async ({ page }) => {
  test.setTimeout(90_000);
  const status = page.locator(".find-panel .found .status"), unsure = page.locator(".find-panel .unsure");
  for (const [name, query, sure] of [
    ["scripts/hebrew", "משה כהן", true], ["scripts/chinese", "王小明", true], ["scripts/japanese", "田中 太郎", true], ["scripts/onlywide", "Helene Marchetti", true], ["scripts/dropcap", "Helene Marchetti", true],
    ["scripts/hi-KohinoorDevanagari", "श्री कृष्ण द्विवेदी", false], ["scripts/ar-Baghdad", "ليلى الأحمد", false], ["scripts/ta-TamilSangamMN", "கார்த்திக் ஸ்ரீனிவாசன்", false],
    ["report", "Zorgblatt", true], ["libreoffice", "Zorgblatt", true],
  ] as const) {
    await page.goto("/redact-pdf");
    await page.getByTestId("file-input").setInputFiles({ name: "sample.pdf", mimeType: "application/pdf", buffer: sample(name) });
    await page.getByRole("button", { name: "Find words" }).click();
    await page.getByRole("textbox", { name: "Find", exact: true }).fill(query);
    await expect(status, name).toHaveText(query === "Zorgblatt" ? "0 found" : sure ? "2 found" : /^\d found$/);
    if (sure) await expect(unsure, name).toHaveCount(0);
    else await expect(unsure, name).toHaveText("Some words of pages 1 and 2 cannot be read for certain: look at them yourself.");
    await expect(page.locator(".find-panel .pictures"), name).toHaveCount(0);
    if (name !== "scripts/hebrew") continue;
    await page.getByRole("button", { name: "Redact 2" }).click();
    await expect(page.locator(".find-panel .note")).toContainText("covered in black");
    expect(await page.locator(".zone").first().evaluate((zone) => { const { fill, fillOpacity } = getComputedStyle(zone); return [fill, fillOpacity]; })).toEqual(["rgb(0, 0, 0)", "1"]); // nothing can be read through it
    await page.getByRole("button", { name: /^Save/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Clean/ }).click();
    await expect(page.locator(".result .note").first()).toHaveText(`Removed for good: “${query}” (2 times).`);
    await expect(page.locator(".result")).toContainText("Words inside pictures, initials and other spellings were not searched");
    await expect(page.getByText(/^Not searched:/)).toBeHidden();
    await page.getByText("what was not searched").click();
    await expect(page.getByText(/^Not searched:/)).toBeVisible();
    expect(await page.locator(".result").evaluate((result) => Boolean(result.querySelector("details")!.compareDocumentPosition(result.querySelector(".next")!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true); // beside the notes
    await page.screenshot({ path: `tmp/editor/result-${test.info().project.name}.png`, fullPage: true });
  }
});

test("find words names the pages whose words are only pictures", async ({ page }) => {
  // The first page becomes a scan with a typed stamp, the second keeps its text, the third is drawn as shapes.
  const document = openPdf(new Uint8Array(sample("chrome"))), picture = new mupdf.Image(document.loadPage(0).toPixmap(mupdf.Matrix.scale(1.5, 1.5), mupdf.ColorSpace.DeviceRGB, false));
  const scan = document.addPage([0, 0, 595, 842], 0, { XObject: { Scan: document.addImage(picture) }, Font: { F: document.addSimpleFont(new mupdf.Font("Helvetica")) } }, "q 595 0 0 842 0 0 cm /Scan Do Q BT /F 12 Tf 40 800 Td (Received on 12 March 2027 by the office) Tj ET");
  document.insertPage(0, scan);
  document.insertPage(2, document.addPage([0, 0, 595, 842], 0, {}, "100 100 m 200 300 l 300 100 l f"));
  document.insertPage(3, document.addPage([0, 0, 595, 842], 0, { Font: { F: document.addSimpleFont(new mupdf.Font("Helvetica")) } }, "BT /F 12 Tf 400 600 Td (Call 06 12 34 56) Tj 0 -14 Td (78 in the morning) Tj ET"));
  while (document.countPages() > 4) document.deletePage(4);
  await page.goto("/redact-pdf");
  await page.getByTestId("file-input").setInputFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from(savePdf(document)) });
  await expect(page.getByRole("button", { name: "Recognize text" })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: `tmp/editor/scan-${test.info().project.name}.png` });
  await page.getByRole("button", { name: "Find words" }).click();
  const notice = page.locator(".find-panel .pictures"), said = "Words inside the pictures of pages 1 and 3 cannot be found: cover them yourself, or use OCR PDF first.";
  await page.getByRole("textbox", { name: "Find", exact: true }).fill("Zorgblatt");
  await expect(notice).toHaveText(said);
  await page.getByRole("textbox", { name: "Find", exact: true }).fill("");
  await expect(notice).toHaveCount(0);
  await page.getByText("Other things to find").click();
  await page.getByLabel("Email addresses").check();
  await expect(notice).toHaveText(said);
  await page.getByLabel("Email addresses").uncheck();
  await page.getByLabel("Phone numbers").check();
  await expect(page.locator(".find-panel .other")).toBeVisible();
  await expect(page.locator(".find-panel li", { hasText: "Page 4" })).toContainText("06 12 34 56 78"); // over the end of a line
  await expect(page.getByRole("button", { name: /^Redact \d/ })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: `tmp/editor/notes-${test.info().project.name}.png` });
  await page.getByRole("button", { name: /^Redact \d/ }).click();
  const after = await save(page);
  expect(words(after, 3)).toMatch(/Call[^\d]*in the morning/);
  await expect(page.locator(".result")).toContainText(said);
  await expect(page.locator(".result")).toContainText("Numbers written in other ways, or cut between two columns or pages, are not found: look at the pages yourself.");
});

test("a straight drag along the words of a scan removes them whole, read by text recognition or not", async ({ page }) => {
  const source = openPdf(new Uint8Array(sample("chrome"))), picture = new mupdf.Image(source.loadPage(0).toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceGray, false)), document = new mupdf.PDFDocument();
  document.insertPage(0, document.addPage([0, 0, 595, 842], 0, { XObject: { Scan: document.addImage(picture) } }, "q 595 0 0 842 0 0 cm /Scan Do Q"));
  const block = starting(pdfOf(sample("chrome")), "Bonjour"), y = block.baseline, left = block.left, scan = { name: "scan.pdf", bytes: savePdf(document) };
  const { files } = await ocrLayer([scan, { name: "found.json", bytes: new TextEncoder().encode(JSON.stringify({ 0: [{ text: "Bonjour,", x: left, y, angle: 0, width: 48, size: 13 }, { text: "voici", x: left + 52, y, angle: 0, width: 28, size: 13 }] })) }], {}, { progress: () => {} });
  const dark = (bytes: Uint8Array): number => { // how much ink of the first word is left in the picture
    let count = 0;
    openPdf(bytes).loadPage(0).run(new mupdf.Device({ fillImage: (image) => { const map = image.toPixmap(), pixels = map.getPixels(), step = map.getNumberOfComponents(); for (let row = Math.round(2 * (y - 10)); row < 2 * (y + 3); row++) for (let x = Math.round(2 * left + 4); x < 2 * (left + 40); x++) if (pixels[row * map.getStride() + x * step]! < 128) count++; } }), mupdf.Matrix.identity);
    return count;
  };
  expect(dark(scan.bytes)).toBeGreaterThan(100);
  for (const { bytes } of [files[0]!, scan]) {
    await page.goto("/redact-pdf");
    await page.getByTestId("file-input").setInputFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from(bytes) });
    await expect(page.locator(".sheet .layer")).toBeAttached();
    await page.getByRole("button", { name: "Text", exact: true }).last().click();
    await drag(page, page.locator(".sheet").first(), [left - 2, y - 4], [left + 47, y - 4]);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Save/ }).click()]), after = new Uint8Array(readFileSync(await download.path()));
    expect(dark(after)).toBe(0);
    expect(openPdf(after).loadPage(0).toStructuredText("").asText()).not.toContain("Bonjour");
  }

  // With the keyboard, the box goes over a line of the scan.
  await page.goto("/redact-pdf");
  await page.getByTestId("file-input").setInputFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from(files[0]!.bytes) });
  await expect(page.locator(".sheet .layer")).toBeAttached();
  await page.getByRole("button", { name: "Text", exact: true }).last().focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  const zone = (await page.locator(".zone").boundingBox())!, sheet = (await page.locator(".sheet").first().boundingBox())!, scale = sheet.width / 595;
  expect(Math.abs((zone.y + zone.height / 2 - sheet.y) / scale - (y - 4))).toBeLessThan(4);

  await page.goto("/redact-pdf");
  await page.getByTestId("file-input").setInputFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from(files[0]!.bytes) });
  await page.getByRole("button", { name: "Find words" }).click();
  await page.getByRole("textbox", { name: "Find", exact: true }).fill("voici");
  await expect(page.locator(".find-panel .recognized")).toHaveText("The words of page 1 come from text recognition, which can miss words or misread a letter or a digit: look at it yourself.");
});

const focused = (page: Page): Promise<string> => page.evaluate(() => { const element = document.activeElement!; return `${element.localName} ${element.className} ${element.getAttribute("aria-label") ?? element.textContent}`; });
/** Choose a tool with the keyboard, which leaves the focus on the pages. */
async function chooseByKeys(page: Page, name: string, choice = ""): Promise<void> {
  const direct = page.getByRole("navigation", { name: "Tools" }).getByRole("button", { name, exact: true });
  if (await direct.count()) { await direct.focus(); await page.keyboard.press("Enter"); }
  else {
    await page.getByRole("button", { name: "More", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toMatch(/Fill a form|Image/);
    while (!(await focused(page)).includes(name)) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
  }
  if (choice) { await page.getByRole(name === "Fill a form" ? "navigation" : "toolbar", { name: name === "Fill a form" ? "Tools" : undefined }).getByRole("button", { name: choice, exact: true }).focus(); await page.keyboard.press("Enter"); }
  await expect.poll(() => focused(page)).toContain("sheets");
}

test("without a pointer, every tool puts its object on the page, where the arrows move it and change its size", async ({ page }) => {
  await open(page, "/edit-pdf", sample("macos"));
  for (const [name, choice, kind] of [["Shapes", "", "shape"], ["Shapes", "Arrow", "shape"], ["Fill a form", "Check", "symbol"], ["Stamp", "", "stamp"], ["Whiteout", "", "cover"], ["Redact", "", "redact"], ["Links", "", "link"], ["Note", "", "note"], ["Form fields", "", "field"]] as const) {
    await chooseByKeys(page, name, choice);
    await expect(page.locator(".key-hint")).toContainText("Enter puts");
    await page.keyboard.press("Enter");
    await expect(page.locator("#said")).toContainText("The arrows move it");
    const frame = page.locator("[data-frame]"), size = async () => (await frame.boundingBox())!, before = await size();
    if (kind === "link" || kind === "note") { await expect.poll(() => focused(page)).toMatch(/^(input|textarea)/); await page.keyboard.press("Escape"); } // they ask for their words first
    for (const key of ["ArrowRight", "ArrowRight", "Shift+ArrowRight"]) await page.keyboard.press(key);
    const after = await size();
    expect(after.x, name).toBeGreaterThan(before.x);
    if (kind !== "note") expect(after.width, name).toBeGreaterThan(before.width + 1);
    await page.keyboard.press("Delete");
    await expect(frame).toHaveCount(0);
  }
  await chooseByKeys(page, "Text");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Typed");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowDown");
  await page.getByRole("button", { name: "Sign", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("tab", { name: "Type" }).press("Enter");
  await page.getByLabel("Your name").fill("Ada");
  await page.getByRole("button", { name: "Place it on the page" }).press("Enter");
  await expect.poll(() => focused(page)).toContain("sheets");
  await chooseByKeys(page, "Highlight");
  await page.keyboard.press("Tab");
  await expect.poll(() => focused(page)).toContain("Réunion");
  for (let index = 0; index < 6; index++) await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.type("no letter is written");
  await page.keyboard.press("Enter");
  await expect(page.locator(".object.mark")).toHaveCount(1);
  await page.screenshot({ path: `tmp/editor/keys-${test.info().project.name}.png` });
  await page.getByRole("button", { name: /^Save/ }).focus();
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Enter")]);
  await expect.poll(() => focused(page)).toMatch(/^h2 .*ready/);
  const after = pdfOf(readFileSync(await download.path())), title = starting(after, "Réunion"), [mark] = objects(after, "annotation");
  expect(words(after)).toContain("Typed");
  expect(words(after)).toContain("Ada");
  expect(mark!.box.w).toBeLessThan(0.8 * (lineRight(title, 0) - title.left));
});

test("a black box put with the keyboard says the words under it", async ({ page }) => {
  await open(page, "/edit-pdf", sample("libreoffice"));
  await chooseByKeys(page, "Redact", "Black box");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-frame]")).toBeVisible();
  const zone = page.locator(".stop[aria-label^='Black box']");
  await expect.poll(async () => { await page.keyboard.press("ArrowUp"); return zone.getAttribute("aria-label"); }, { intervals: [50] }).toMatch(/^Black box: .*\p{L}{3}/u); // up to the first text
});

test("Tab also goes to the objects of a page, where Enter selects them and Delete removes them", async ({ page }) => {
  await open(page, "/edit-pdf", sample("macos"));
  for (const [name, choice] of [["Shapes", "Ellipse"], ["Stamp", ""], ["Redact", "Black box"]] as const) {
    await chooseByKeys(page, name, choice);
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-frame]")).toBeVisible();
    await page.keyboard.press("Escape");
  }
  await chooseByKeys(page, "Highlight");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator(".object.mark")).toHaveCount(1);
  await chooseByKeys(page, "Edit");
  const seen: string[] = [], next = async (key = "Tab") => { await page.keyboard.press(key); return focused(page); };
  for (let index = 0; index < 6; index++) seen.push((await next()).replace(/^(div text-box( wraps)?|button stop) /, ""));
  expect(seen.map((name) => name.slice(0, 16))).toEqual(["Réunion d’équipe", "Highlight: Réuni", "Compte rendu de ", ...seen.slice(3).map((name) => name.slice(0, 16))]);
  expect(seen.slice(3).sort()).toEqual(["Black box", "Ellipse", "Stamp: APPROVED"]);
  while (!(await focused(page)).includes("Black box")) await next("Shift+Tab");
  await page.keyboard.press("Delete");
  await expect(page.locator(".object.redact")).toHaveCount(0);
  await page.locator(".sheets").focus();
  while (!(await focused(page)).includes("Stamp")) await next();
  await page.keyboard.press("Enter");
  const frame = page.locator("[data-frame]"), before = (await frame.boundingBox())!;
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  expect((await frame.boundingBox())!.x).toBeGreaterThan(before.x);
  expect(await focused(page)).toContain("Stamp");
  await page.keyboard.press("Escape");
  await expect(frame).toHaveCount(0);
  await page.locator(".sheets").focus();
  while (!(await focused(page)).includes("Highlight")) await next();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Delete");
  const made = await save(page);
  expect(objects(made, "annotation").map(({ type }) => type).sort()).toEqual(["Circle", "Stamp"]);
});

test("Tab goes through all the fields and the texts, even of pages that are not drawn yet", async ({ page }) => {
  const document = openPdf(new Uint8Array(sample("macos"))), blank = () => document.insertPage(-1, document.addPage([0, 0, 595, 842], 0, {}, ""));
  for (let index = 0; index < 5; index++) blank();
  document.graftPage(-1, openPdf(new Uint8Array(sample("macos"))), 0);
  const made = new EditDocument(savePdf(document)), field = (name: string, y: number): FieldObject => ({ kind: "field", type: "text", name, box: { x: 100, y, w: 200, h: 22 }, options: [], choice: "", required: false, readOnly: false, multiline: false, maxLength: 0, size: 0 });
  const { bytes } = await made.save({ pages: { 0: { a: field("First", 500), b: field("Second", 540) }, 6: { c: field("Third", 500) } }, values: {} }, {}, []);
  await open(page, "/fill-pdf", Buffer.from(bytes));
  await page.locator(".sheets").focus();
  for (const name of ["First", "Second", "Third"]) { await page.keyboard.press("Tab"); await expect.poll(() => focused(page)).toContain(name); }
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => focused(page)).toContain("Second");
  for (let index = 0; index < 4; index++) { await page.keyboard.press("Tab"); await page.waitForTimeout(300); } // and then out of the pages
  expect(await focused(page)).not.toMatch(/sheets|field-box/);
});

test("a screen reader is told each thing once, and Escape leaves the pages", async ({ page }) => {
  test.slow(); // each thing is waited for
  const listen = () => page.evaluate(() => { const all = ((window as unknown as { all: string[] }).all = []) as string[], region = document.getElementById("said")!; new MutationObserver(() => all.push(region.textContent!)).observe(region, { childList: true, characterData: true, subtree: true }); });
  const heard = async () => { await page.waitForTimeout(1300); return page.evaluate(() => (window as unknown as { all: string[] }).all.splice(0)); }, times = (all: string[], words: string) => all.join("\n").split(words).length - 1;
  const file = openPdf(new Uint8Array(sample("latex")));
  for (let number = 1; number < file.countObjects(); number++) { const object = file.newIndirect(number); if (object.isDictionary() && object.get("Widths").isArray()) object.put("BaseFont", file.newName("Zodiac")); } // not like any font of the site
  await open(page, "/edit-pdf", Buffer.from(savePdf(file)));
  await listen();
  for (let index = 0; index < 4; index++) { await page.keyboard.press("Tab"); await page.waitForTimeout(400); }
  const moving = await heard();
  expect([times(moving, "Escape stops writing"), times(moving, "The arrows move it")]).toEqual([1, 0]);
  for (const letter of "ŵŷŝ") { await page.keyboard.type(letter); await page.waitForTimeout(250); }
  const typing = await heard();
  expect([times(typing, "does not have all the letters"), times(typing, "1 change"), times(typing, "..")]).toEqual([1, 0, 0]);
  await page.keyboard.press("Escape");
  expect(await focused(page)).toContain("text-end");
  await page.keyboard.press("Escape");
  await expect.poll(() => focused(page)).toMatch(/tool-button.*Edit/);
  expect(times(await heard(), "The arrows move it")).toBe(0);

  await chooseByKeys(page, "Text");
  await page.keyboard.press("Enter");
  await expect.poll(() => focused(page)).toContain("New text");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+f");
  await heard();
  for (const query of ["Correspondenc", "Correspondence"]) { // the same count is told again
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(query, { delay: 30 });
    expect((await heard()).map((said) => said.trim()).filter((said) => said.includes("found")), query).toEqual(["1 found"]);
  }

  // What is done with the keys is told, and nothing over the result.
  await open(page, "/edit-pdf", sample("macos"));
  await listen();
  await chooseByKeys(page, "Highlight");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  expect(times(await heard(), "Highlighted: ")).toBe(1);
  await chooseByKeys(page, "Fill a form", "Check");
  await page.keyboard.press("Enter");
  for (let index = 0; index < 5; index++) await page.keyboard.press("ArrowDown");
  expect(times(await heard(), "Moved down")).toBe(1);
  await page.keyboard.press("Delete");
  expect(times(await heard(), "Check mark removed")).toBe(1);
  await page.getByRole("button", { name: "Sign", exact: true }).press("Enter");
  await page.getByRole("tab", { name: "Type" }).press("Enter");
  await page.getByLabel("Your name").fill("Ada");
  await page.getByRole("button", { name: "Place it on the page" }).press("Enter");
  await expect(page.locator("[data-frame]")).toBeVisible();
  await expect(page.locator(".key-hint")).not.toContainText("Enter to write");
  await page.keyboard.press("Delete");
  expect(times(await heard(), "Signature removed")).toBe(1);
  await page.getByRole("button", { name: /^Save/ }).press("Enter");
  await expect(page.locator(".result")).toBeVisible();
  const last = await heard();
  expect([times(last, "Done"), times(last, ", saved")]).toEqual([1, 0]);

  await open(page, "/edit-pdf", sample("macos"));
  await listen();
  await chooseByKeys(page, "Highlight");
  await page.keyboard.press("Tab");
  for (const [keys, words] of [["Enter", "Highlighted"], ["ControlOrMeta+z", "Undone"], ["ControlOrMeta+Shift+z", "Redone"]] as const) {
    await page.keyboard.press(keys);
    expect(times(await heard(), words), keys).toBe(1);
  }
  await chooseByKeys(page, "Edit");
  await heard();
  await page.keyboard.press("Tab");
  await page.keyboard.type("New ");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.locator(".result")).toBeVisible();
  expect(times(await heard(), "The arrows move it")).toBe(0);

  await open(page, "/redact-pdf", sample("macos"));
  await listen();
  await page.getByRole("button", { name: "Find words" }).press("Enter");
  await page.keyboard.type("budget");
  await page.getByRole("button", { name: /^Redact \d/ }).press("Enter");
  const covered = await heard();
  expect([times(covered, "covered in black"), times(covered, " change")]).toEqual([1, 0]);
});

test("the focus stays in the editor, and its menu follows the arrows", async ({ page }) => {
  await open(page, "/redact-pdf", sample("macos"));
  expect(await focused(page)).toContain("sheets");
  await page.keyboard.press("Tab");
  await page.getByRole("button", { name: "Find words" }).press("Enter");
  await page.keyboard.type("Compte");
  await page.getByRole("button", { name: "Redact 1" }).press("Enter");
  await expect.poll(() => focused(page)).toMatch(/^input .*Find/);
  const more = page.getByRole("button", { name: "More", exact: true });
  await more.press("Enter");
  await expect.poll(() => focused(page)).toContain("Fill a form");
  await page.keyboard.press("ArrowUp");
  expect(await focused(page)).toContain("Find and replace");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  expect(await focused(page)).toContain("More");
});

test("in a very small window the bars leave the room to the page", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 200 });
  const sheet = await open(page, "/edit-pdf", sample("macos")), room = () => page.locator(".sheets").evaluate((view) => { const { top, bottom } = view.getBoundingClientRect(); return Math.min(bottom, innerHeight) - Math.max(top, 0); });
  expect(await room()).toBeGreaterThan(100);
  await sheet.hover();
  await page.mouse.wheel(0, 150);
  await expect.poll(room).toBeGreaterThan(180);
  await page.screenshot({ path: `tmp/editor/small-${test.info().project.name}.png` });
  await page.mouse.wheel(0, -60);
  await expect(page.getByRole("button", { name: /^Save/ })).toBeInViewport();
  await page.getByRole("button", { name: "More", exact: true }).focus();
  await expect(page.getByRole("button", { name: "More", exact: true })).toBeInViewport();
});

test("a save waits for a font that is on its way", async ({ page, isMobile }) => {
  test.skip(isMobile); // the font is in a menu there, and the rest is the same
  await page.addInitScript(() => { // the engine gives the fonts late
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: { path?: string[] }, moved: StructuredSerializeOptions) { if (document.title === "late" && message.path?.at(-1) === "editFont") setTimeout(() => send.call(this, message, moved), 1500); else send.call(this, message, moved); } as typeof send;
  });
  const sheet = await open(page, "/edit-pdf", sample("macos"));
  await sheet.locator(".text-box").filter({ hasText: "Compte rendu" }).first().click();
  await expect(page.getByLabel("Font", { exact: true }).first()).toBeAttached();
  await page.evaluate(() => { document.title = "late"; });
  await page.getByLabel("Font", { exact: true }).first().selectOption({ label: "Courier" });
  expect(starting(await save(page), "Compte rendu").fragments[0]!.style.name).toContain("Mono");
});

/** The fonts of the site, as the network gives them: "ok", "404", "cut", or "silent", which never answers. */
async function network(page: Page): Promise<(mode: "ok" | "404" | "cut" | "silent") => void> {
  let mode = "ok";
  await page.context().route(/\/(editor-)?fonts\/[^/]+\.(ttf|otf)$/, async (route) => { if (mode === "ok") await route.continue(); else if (mode === "404") await route.fulfill({ status: 404, body: "no" }); else if (mode === "cut") await route.abort("internetdisconnected"); });
  return (next) => { mode = next; };
}

for (const mode of ["404", "cut", "silent"] as const) test(`a font that does not come never keeps from saving: ${mode}`, async ({ page, isMobile }) => {
  test.skip(isMobile); // the font is in a menu there, and the rest is the same
  const set = await network(page), sheet = await open(page, "/edit-pdf", sample("macos")), box = sheet.locator(".text-box").filter({ hasText: "Compte rendu" }).first(), fonts = page.getByLabel("Font", { exact: true }).first();
  await box.click();
  set(mode);
  await fonts.selectOption({ label: "Courier" });
  if (mode !== "silent") await expect(page.locator(".editor-message")).toContainText("The font Courier did not arrive.");
  await box.click();
  await page.keyboard.press(END);
  await page.keyboard.type(" Zoé");
  const after = await save(page);
  expect(starting(after, "Compte rendu").fragments[0]!.style.name).not.toContain("Mono");
  expect(words(after)).toContain("Zoé");
  await expect(page.locator(".result")).toContainText("The font Courier did not arrive, so a text of page 1 keeps the font it had.");
  await page.getByRole("button", { name: "Change something" }).click();
  set("ok");
  await page.waitForTimeout(500); // the fonts asked at once after a silence are not waited for
  await sheet.locator(".text-box").filter({ hasText: "Compte rendu" }).first().click();
  await fonts.selectOption({ label: "Courier" });
  expect(starting(await save(page), "Compte rendu").fragments[0]!.style.name).toContain("Mono");
  await expect(page.locator(".result")).not.toContainText("did not arrive");
});

for (const mode of ["404", "cut", "silent"] as const) test(`letters whose font does not come are told, and saved once it is there: ${mode}`, async ({ page }) => {
  const set = await network(page), sheet = await open(page, "/edit-pdf", sample("macos")), box = sheet.locator(".text-box").filter({ hasText: "Compte rendu" }).first(), message = page.locator(".editor-message");
  await box.click();
  await page.keyboard.press(END);
  set(mode);
  await page.keyboard.type(" 漢");
  if (mode !== "silent") await expect(message).toContainText("The font for “漢” did not arrive.");
  await page.getByRole("button", { name: /^Save/ }).click();
  await expect(message).toContainText("The PDF could not be saved: “漢” on page 1 cannot be written, because its font did not arrive.", { timeout: 25000 });
  await expect(box).toContainText("漢");
  await expect(message).toContainText("Check your connection, then save again, or take these letters out.");
  set("ok");
  await page.waitForTimeout(500);
  expect(words(await save(page))).toContain("漢");
  await page.getByRole("button", { name: "Change something" }).click();
  await expect(box).toContainText("漢");
  await expect(message).toHaveCount(0);
});

for (const [mode, way] of [["404", "a click"], ["cut", "the network"], ["silent", "a click"]] as const) test(`a page whose font did not come opens after ${way}, and says so until then: ${mode}`, async ({ page }) => {
  const set = await network(page), message = page.locator(".editor-message"), late = "did not arrive. Check your connection, then try again.";
  set(mode);
  await page.goto("/edit-pdf");
  await page.getByTestId("file-input").first().setInputFiles({ name: "plain.pdf", mimeType: "application/pdf", buffer: Buffer.from(makePdf(1)) });
  const sheet = page.locator(".sheet").first();
  if (mode === "silent") await expect(message).toContainText("The font of page 1 is on its way.");
  await expect(message).toContainText(late, { timeout: 15000 });
  await choose(page, "Text");
  await expect(message).toContainText(late); // it is still true
  await expect(sheet.locator(".text-box")).toHaveCount(0);
  set("ok");
  await page.waitForTimeout(500);
  if (way === "the network") {
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await expect(sheet.locator(".text-box").first()).toBeAttached();
  }
  await sheet.click({ position: { x: 90, y: 300 } });
  await expect(message).toHaveCount(0);
  await expect(sheet.locator(".text-box:focus")).toHaveCount(1); // the click that brings the font also does its work
  await page.keyboard.type("New words");
  const text = words(await save(page));
  for (const each of ["Page", "New words"]) expect(text).toContain(each);
});

test("letters whose font is late are no longer told once they are taken out, or once it comes", async ({ page }) => {
  const set = await network(page), sheet = await open(page, "/edit-pdf", sample("macos")), box = sheet.locator(".text-box").filter({ hasText: "Compte rendu" }).first(), message = page.locator(".editor-message");
  await box.click();
  await page.keyboard.press(END);
  set("404");
  await page.keyboard.type("漢");
  await expect(message).toContainText("The font for “漢” did not arrive.");
  await page.keyboard.press("Backspace");
  await expect(message).toHaveCount(0);
  await page.keyboard.type("字");
  await expect(message).toContainText("The font for “字” did not arrive.");
  set("ok");
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await expect(message).toHaveCount(0);
  expect(words(await save(page))).toContain("字");
});

test("a picture that cannot be read is told when it is added", async ({ page }) => {
  await open(page, "/edit-pdf", sample("macos"));
  await choose(page, "Image");
  for (const name of ["bad.png", "bad.webp"]) {
    await page.getByTestId("picture-input").first().setInputFiles({ name, mimeType: "image/png", buffer: Buffer.from(name.endsWith("png") ? "\x89PNG no" : "no", "latin1") });
    await expect(page.locator(".editor-message")).toContainText("This picture could not be read.");
    await page.getByRole("button", { name: "Close this message" }).click();
  }
});

test("the editor closes in silence while a font is on its way", async ({ page, isMobile }) => {
  test.skip(isMobile);
  const set = await network(page), sheet = await open(page, "/edit-pdf", sample("macos"));
  await sheet.locator(".text-box").filter({ hasText: "Compte rendu" }).first().click();
  set("silent");
  await page.getByLabel("Font", { exact: true }).first().selectOption({ label: "Courier" });
  await page.getByRole("button", { name: /^Save/ }).click();
  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Close the editor" }).click();
  await page.waitForTimeout(12000); // an error in the page fails the test
  await expect(page.locator(".sheet, .result")).toHaveCount(0);
});
