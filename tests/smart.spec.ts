import { expect, test } from "@playwright/test";
import * as mupdf from "mupdf";
import { readFileSync } from "node:fs";
import { wordsOf, type PlacedWord } from "../src/engine/text-layer";
import { makeScan } from "./scan";

const firstPage = (bytes: Uint8Array) => mupdf.Document.openDocument(bytes, "application/pdf").asPDF()!.loadPage(0) as mupdf.PDFPage;

/** Where words go when their page is turned around its center. */
function turnWords(words: PlacedWord[], degrees: number, [width, height]: number[]): PlacedWord[] {
  const angle = (degrees * Math.PI) / 180, [cosine, sine] = [Math.cos(angle), Math.sin(angle)];
  const [wide, high] = Math.round(degrees / 90) % 2 ? [height!, width!] : [width!, height!];
  return words.map((word) => {
    const [x, y] = [word.x - width! / 2, word.y - height! / 2];
    return { ...word, x: x * cosine - y * sine + wide / 2, y: x * sine + y * cosine + high / 2 };
  });
}

const scans: [name: string, language: string, damage: Parameters<typeof makeScan>[1], recovered: number][] = [
  ["chrome", "fra", { tilt: 1.5, shadow: true }, 0.93],
  ["latex", "eng", { tilt: -2 }, 0.95],
  ["report", "fra", { turn: 180, tilt: 1 }, 0.95],
  ["macos", "fra", { turn: 90 }, 0.93],
  ["invoice", "fra", { turn: 270, tilt: -1 }, 0.9],
];
for (const [name, language, damage, recovered] of scans) {
  test(`reads a scan of ${name}.pdf, and puts its words where they are`, async ({ page }) => {
    test.setTimeout(120_000);
    const original = readFileSync(`tests/fixtures/${name}.pdf`);
    await page.goto("/ocr-pdf");
    await page.getByTestId("file-input").setInputFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from(makeScan(original, damage)) });
    await page.getByLabel("Language of the document").selectOption(language);
    await page.getByRole("button", { name: "Recognize text" }).click();
    const download = page.waitForEvent("download", { timeout: 100_000 });
    await page.getByRole("button", { name: /^Download/ }).click({ timeout: 100_000 });
    const read = wordsOf(firstPage(readFileSync(await (await download).path())));

    const source = firstPage(original);
    const truth = turnWords(wordsOf(source).filter(({ text, angle }) => angle === 0 && /[\p{L}\d]{2}/u.test(text)), (damage.turn ?? 0) + (damage.tilt ?? 0), source.getBounds().slice(2));
    const plain = (text: string) => text.normalize("NFKC").replace(/[^\p{L}\d]/gu, "");
    const distances = truth.flatMap((word) => {
      const same = read.filter(({ text }) => plain(text) === plain(word.text)).map(({ x, y }) => Math.hypot(x - word.x, y - word.y) / word.size);
      return same.some((distance) => distance < 1) ? [Math.min(...same)] : [];
    }).toSorted((a, b) => a - b);
    const share = distances.length / truth.length;
    console.log(`${name}: ${Math.round(share * 1000) / 10}% of ${truth.length} words, off by ${distances[distances.length >> 1]!.toFixed(3)} of a line, 95% within ${distances[Math.floor(distances.length * 0.95)]!.toFixed(3)}`);
    expect(share).toBeGreaterThan(recovered);
    expect(distances[Math.floor(distances.length * 0.95)]!).toBeLessThan(0.3);
  });
}

test("says how much the text recognition downloads, the first time only, and stops without an error", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [], asked: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("request", (request) => asked.push(request.url()));
  await page.goto("/ocr-pdf");
  await page.getByTestId("file-input").setInputFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from(makeScan(readFileSync("tests/fixtures/macos.pdf"), {})) });
  await page.getByLabel("Language of the document").selectOption("fra");
  const button = page.getByRole("button", { name: "Recognize text" }), told = page.locator(".progress span");
  await expect(button).toBeEnabled();
  const network = await page.context().newCDPSession(page);
  const speed = (bytes: number) => network.send("Network.emulateNetworkConditions", { offline: false, latency: 20, downloadThroughput: bytes, uploadThroughput: bytes });
  await speed(1e6);
  await button.click();
  await expect(told).toHaveText(/^Downloading the language, only once: \d\.\d of 2\.\d MB$/);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(button).toBeEnabled();
  await page.waitForTimeout(1500);

  await page.evaluate(() => {
    const seen: [number, string][] = [];
    Object.assign(window, { seen });
    new MutationObserver(() => { const bar = document.querySelector("progress"); if (bar) seen.push([bar.value, bar.nextElementSibling!.textContent!]); }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await button.click();
  await expect(page.getByRole("button", { name: /^Download/ })).toBeVisible({ timeout: 60_000 });
  const seen = await page.evaluate(() => (window as unknown as { seen: [number, string][] }).seen);
  expect(new Set(seen.filter(([, text]) => text.startsWith("Downloading")).map(([value]) => value)).size).toBeGreaterThan(5);
  expect(seen.map(([value]) => value)).toEqual(seen.map(([value]) => value).toSorted((a, b) => a - b));
  expect(errors).toEqual([]);
  expect(asked.filter((url) => url.includes("osd"))).toEqual([]);
});

const SENTENCES: Record<string, string> = {
  rus: "Сегодня утром мы получили новые документы. Договор вступает в силу первого января, и обе стороны подписали его вчера.",
  ukr: "Сьогодні вранці ми отримали нові документи. Договір набирає чинності першого січня, і обидві сторони підписали його вчора.",
  pol: "Dziś rano otrzymaliśmy nowe dokumenty. Umowa wchodzi w życie pierwszego stycznia, a obie strony podpisały ją wczoraj późnym wieczorem.",
  tur: "Bu sabah yeni belgeleri aldık. Sözleşme ocak ayının birinde yürürlüğe giriyor ve iki taraf da dün akşam imzaladı.",
  ara: "تلقينا هذا الصباح وثائق جديدة من المكتب. يبدأ العمل بالعقد في أول يناير وقد وقع عليه الطرفان أمس في المدينة.",
  hin: "आज सुबह हमें नए दस्तावेज़ मिले हैं। यह समझौता पहली जनवरी से लागू होगा और दोनों पक्षों ने कल इस पर हस्ताक्षर किए।",
  jpn: "今朝、新しい書類を受け取りました。契約は一月一日に始まり、両方の会社が昨日署名しました。詳しい説明は次のページにあります。",
  kor: "오늘 아침에 새로운 서류를 받았습니다. 계약은 일월 일일에 시작되며 양측이 어제 서명했습니다. 자세한 설명은 다음 쪽에 있습니다.",
  chi_sim: "今天早上我们收到了新的文件。合同从一月一日开始生效，双方昨天已经签字。详细的说明请看下一页的内容。",
  chi_tra: "今天早上我們收到了新的文件。合約從一月一日開始生效，雙方昨天已經簽字。詳細的說明請看下一頁的內容。",
};
for (const [language, sentence] of Object.entries(SENTENCES)) {
  test(`reads a scan in ${language}, which can then be searched`, async ({ page, browser }) => {
    test.setTimeout(120_000);
    const printer = await browser.newPage();
    await printer.setContent(`<p style="font: 20px/1.8 sans-serif; margin: 40px" dir="auto">${`${sentence} `.repeat(3)}</p>`);
    const scan = makeScan(await printer.pdf({ format: "A4" }), { tilt: 1 });
    await page.goto("/ocr-pdf");
    await page.getByTestId("file-input").setInputFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from(scan) });
    await page.getByLabel("Language of the document").selectOption(language);
    await page.getByRole("button", { name: "Recognize text" }).click();
    const download = page.waitForEvent("download", { timeout: 100_000 });
    await page.getByRole("button", { name: /^Download/ }).click({ timeout: 100_000 });
    const path = await (await download).path();
    const result = firstPage(readFileSync(path));
    const words = /jpn|chi/.test(language) ? sentence.match(/\p{L}{3}/gu)! : sentence.match(/[\p{L}\p{M}]{3,}/gu)!;
    const found = words.filter((word) => result.search(word, "").length);
    console.log(`${language}: ${found.length} of ${words.length} words found. Missing: ${words.filter((word) => !found.includes(word)).join(" ")}`);
    expect(found.length / words.length).toBeGreaterThan(0.75);
  });
}

/** A page that cannot hold these words without a mistake. */
async function printed(page: import("@playwright/test").Page, html: string): Promise<Buffer> {
  const printer = await page.context().newPage();
  await printer.setContent(`<body style="font: 15px/1.6 Georgia">${html}`);
  const bytes = await printer.pdf({ format: "A4" });
  await printer.close();
  return bytes;
}

test("corrects the spelling on the page", async ({ page }) => {
  const buffer = await printed(page, "<p>Nous avons discutté du <b>calandrier</b> avec l'éqipe. Le calandrier sera envoyé demain à Mme Kowalczyk.</p>");
  await page.goto("/spellcheck-pdf");
  await page.getByTestId("file-input").setInputFiles({ name: "note.pdf", mimeType: "application/pdf", buffer });
  await expect(page.getByText("3 words to check")).toBeVisible({ timeout: 20_000 });
  const correction = (good: string) => page.getByRole("button", { name: good, exact: true });
  // A second press during a correction would read the paragraph before it is written, and undo it.
  const isHeld = await correction("discuté").evaluate(async (button: HTMLButtonElement, other) => { button.click(); await Promise.resolve(); return (other as HTMLButtonElement).disabled; }, await correction("calendrier").elementHandle());
  expect(isHeld).toBe(true);
  for (const good of ["calendrier", "équipe"]) await correction(good).click();
  await expect(page.getByText("No spelling mistake found")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save PDF" }).click();
  const text = firstPage(readFileSync(await (await download).path())).toStructuredText("").asText().replace(/\s+/g, " ");
  expect(text).toContain("Nous avons discuté du calendrier avec l'équipe. Le calendrier sera envoyé demain à Mme Kowalczyk.");
});

test("reads aloud one sentence after the other, and shows it on the page", async ({ page }) => {
  await page.addInitScript(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    speechSynthesis.getVoices = () => [{ name: "Cloud", lang: "en-GB", voiceURI: "cloud", localService: false, default: true }, { name: "Local", lang: "en-GB", voiceURI: "local", localService: true, default: false }];
    window.SpeechSynthesisUtterance = class { constructor(readonly text: string) {} } as never;
    speechSynthesis.speak = (words) => { said.push(`${words.voice!.name}: ${words.text}`); Object.assign(window, { finish: () => words.onend?.(new Event("end") as SpeechSynthesisEvent) }); };
    speechSynthesis.cancel = () => {};
  });
  const buffer = await printed(page, "<p>The first sentence is here. The second one is not far.</p>");
  await page.goto("/pdf-to-speech");
  await page.getByTestId("file-input").setInputFiles({ name: "note.pdf", mimeType: "application/pdf", buffer });
  await page.getByRole("button", { name: "Listen" }).click();
  const finish = () => page.evaluate(() => (window as unknown as { finish: () => void }).finish());
  await expect(page.locator("[aria-current]", { hasText: "The first sentence" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await finish();
  await expect(page.locator("[aria-current]", { hasText: "The second one" })).toBeVisible();
  await page.evaluate(() => speechSynthesis.dispatchEvent(new Event("voiceschanged"))); // the same voices, listed again: the sentence goes on
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await finish();
  await expect(page.getByRole("button", { name: "Listen" })).toBeVisible();
  // A voice of the cloud would send the text away.
  expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual(["Local: The first sentence is here.", "Local: The second one is not far."]);
});

test("answers with the document's own words, without any download", async ({ page }) => {
  await page.context().route(/huggingface\.co/, (route) => { throw new Error(`Asked for ${route.request().url()}`); });
  const facts = ["The Suez Canal opened on 17 November 1869 after ten years of work by many people.", "In 2021, the Suez Canal was blocked for six days by the ship Ever Given, from Panama.", "Ferdinand de Lesseps obtained the right to dig the Suez Canal from Said Pasha in 1854."];
  const buffer = await printed(page, `<h1>The Suez Canal</h1><h2>Opening</h2><p>${facts[0]}</p><h2>Incidents</h2><p>${facts[1]}</p><h2 style="break-before: page">Origins</h2><p>${facts[2]}</p>`);
  await page.goto("/chat-pdf");
  await page.getByTestId("file-input").setInputFiles({ name: "canal.pdf", mimeType: "application/pdf", buffer });
  await page.getByLabel("Your question").fill("When did the canal open?");
  await page.getByRole("button", { name: "Send" }).click();
  const best = page.getByRole("tabpanel", { name: "Ask" }).locator("blockquote").first();
  await expect(best.locator("mark")).toHaveText(facts[0]!);
  await best.getByRole("button", { name: "page 1" }).click();
  await expect(page.locator(".side-page .found").first()).toBeVisible();
  if (page.viewportSize()!.width < 860) await page.getByRole("button", { name: "Close the page" }).click();

  await page.getByRole("tab", { name: "Summary" }).click();
  await expect(page.getByRole("tabpanel", { name: "Summary" }).getByRole("listitem")).toHaveText(facts.map((fact) => new RegExp(fact)));
  await page.getByRole("tab", { name: "Quiz" }).click();
  await page.getByRole("button", { name: "Create the quiz" }).click();
  await expect(page.locator(".questions legend").first()).toContainText("_____");
  await page.getByRole("tab", { name: "Mind map" }).click();
  for (const title of ["The Suez Canal", "Opening", "Incidents", "Origins"]) await expect(page.locator(".map-view").getByRole("button", { name: title, exact: true })).toBeVisible();
});

test.describe("before a model is there", () => {
  const cases: [address: string, name: string, mimeType: string][] = [["translate-pdf", "note.pdf", "application/pdf"], ["speech-to-text", "note.wav", "audio/wav"]];
  for (const [address, name, mimeType] of cases) test(`${address} says how large it is, and asks`, async ({ page }) => {
    const asked: string[] = [];
    await page.context().route(/huggingface\.co/, (route) => { asked.push(route.request().url()); return route.abort(); });
    await page.goto(`/${address}`);
    await page.getByTestId("file-input").setInputFiles({ name, mimeType, buffer: name.endsWith("pdf") ? readFileSync("tests/fixtures/latex.pdf") : Buffer.from("RIFF") });
    if (address === "translate-pdf") await page.getByRole("button", { name: "Translate", exact: true }).click();
    await expect(page.getByRole("button", { name: /^Download \([\d.]+ [MG]B\)$/ })).toBeVisible({ timeout: 20_000 });
    expect(asked).toEqual([]);
  });
});

test("the editor recognizes the text of a scan, and keeps what was changed before", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/edit-pdf");
  await page.getByTestId("file-input").setInputFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from(makeScan(readFileSync("tests/fixtures/chrome.pdf"), {})) });
  const sheet = page.locator(".sheet").first(), bar = page.locator(".option-bar"), tools = page.getByRole("navigation", { name: "Tools" });
  await expect(bar).toContainText("This page is a picture. Recognize its text?");
  await page.keyboard.press("Tab");
  await expect(page.locator("#said")).toContainText("This page is a picture");
  await expect(page.locator("#said")).not.toContainText("Tab goes to");
  await sheet.click({ position: { x: 100, y: 100 } });
  await expect(page.locator("[data-frame]")).toHaveCount(0);
  await tools.getByRole("button", { name: "Text", exact: true }).click();
  await sheet.click({ position: { x: 60, y: 300 } });
  await page.keyboard.type("Kept");
  await tools.getByRole("button", { name: "Edit", exact: true }).click();
  await bar.getByLabel("Language of the document").selectOption("fra");
  const said = page.locator("#said"), read = bar.getByRole("button", { name: "Recognize text" }), stop = bar.getByRole("button", { name: "Stop" });
  await read.press("Enter");
  await expect(stop).toBeFocused();
  await expect(said).toContainText("Recognizing the text");
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await expect(said).toContainText("Stopped");
  await expect(read).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".editor-message")).toContainText("words recognized", { timeout: 100_000 });
  await expect(bar).toContainText("The words of this picture can be found");
  for (const [name, words] of [["Highlight", "Highlighted: "], ["Strike out", "Struck out: "]] as const) { // line by line, with the keyboard
    await page.getByRole("button", { name, exact: true }).focus();
    await page.keyboard.press("Enter");
    if (name === "Highlight") await expect(said).toContainText("Tab to a line, then press Enter");
    await page.locator(".sheets").focus();
    while (!(await page.evaluate(() => document.activeElement!.getAttribute("aria-label") ?? "")).startsWith("Bonjour")) await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(said).toContainText(`${words}Bonjour`);
  }
  await expect(page.locator(".document-name")).toContainText("3 changes");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: /^Save/ }).click();
  const saved = firstPage(readFileSync(await (await download).path())), text = saved.toStructuredText("").asText();
  expect(text).toContain("Kept");
  expect(text).toContain("Bonjour");
  expect(saved.getAnnotations().map((mark) => mark.getType()).sort()).toEqual(["Highlight", "StrikeOut"]);
});

for (const mode of ["404", "cut"] as const) test(`spelling: a dictionary or a save that fails is told, and can be tried again: ${mode}`, async ({ page }) => {
  const buffer = await printed(page, "<p>Nous avons discutté du calendrier avec toute la maison, et nous sommes partis ensuite.</p>");
  let isBack = false;
  for (const pattern of [/\.dic/, /fonts\/[^/?]+\.(ttf|otf)$/]) await page.context().route(pattern, (route) => (isBack ? route.continue() : mode === "cut" ? route.abort() : route.fulfill({ status: 404 })));
  await page.goto("/spellcheck-pdf");
  await page.getByTestId("file-input").setInputFiles({ name: "note.pdf", mimeType: "application/pdf", buffer });
  const problem = page.getByRole("group", { name: "Problem" }), save = page.getByRole("button", { name: "Save PDF" });
  await expect(problem).toContainText("The dictionary could not be loaded");
  isBack = true;
  await problem.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("1 word to check")).toBeVisible();
  await expect(problem).toHaveCount(0);
  isBack = false;
  await page.getByLabel("Write discutté otherwise").fill("漢字");
  await page.getByLabel("Write discutté otherwise").press("Enter");
  await save.click();
  await expect(problem).toContainText("The PDF could not be saved: “漢");
  await expect(problem).toHaveCount(1);
  isBack = true;
  const download = page.waitForEvent("download");
  await save.click();
  expect(firstPage(readFileSync(await (await download).path())).toStructuredText("").asText()).toContain("漢字");
});

/** In the place of the model: it says each text again after a sign, and fails for one of them. */
const withModel = (page: import("@playwright/test").Page, sign: string, failsAt: number, wait = 0) => page.addInitScript(({ sign, failsAt, wait }) => {
  let count = 0;
  const RealWorker = Worker;
  class Model extends EventTarget {
    constructor() { super(); setTimeout(() => this.answer("ready")); }
    answer(data: unknown): void { this.dispatchEvent(new MessageEvent("message", { data })); }
    terminate(): void {}
    postMessage({ id, path, argumentList }: { id: string; path?: string[]; argumentList?: { value: string }[] }): void {
      const asked = path?.at(-1), isText = asked === "translate", isWrong = (isText || asked === "hear") && ++count === failsAt;
      const value = isText ? `${sign} ${argumentList![0]!.value}` : asked === "hearLanguage" ? "en" : asked === "hear" ? [{ from: 0, to: 2, text: "Heard words." }] : undefined;
      setTimeout(() => this.answer(isWrong ? { id, type: "HANDLER", name: "throw", value: { isError: true, value: { name: "Error", message: "device lost", stack: "" } } } : { id, type: "RAW", value }), isText ? wait : 0);
    }
  }
  window.Worker = new Proxy(RealWorker, { construct: (real, [url, options]) => (Object.assign(window).isModel ? new Model() : new real(url, options)) });
}, { sign, failsAt, wait });

for (const [name, sign, failsAt] of [["the model", "Voici", 2], ["the save", "漢", 0]] as const) test(`translation: when ${name} fails it is told, and goes on from there`, async ({ page }) => {
  const buffer = await printed(page, "<p>The first paragraph is about the house and the garden.</p><p>The second paragraph is about the river and the bridge.</p>");
  let isBack = false;
  await withModel(page, sign, failsAt);
  await page.context().route(/fonts\/[^/?]+\.(ttf|otf)$/, (route) => (isBack || name === "the model" ? route.continue() : route.fulfill({ status: 404 })));
  await page.goto("/translate-pdf");
  await page.getByTestId("file-input").setInputFiles({ name: "note.pdf", mimeType: "application/pdf", buffer });
  await page.getByRole("combobox", { name: /^To/ }).selectOption("fr");
  await page.evaluate(() => Object.assign(window, { isModel: true }));
  await page.getByRole("button", { name: "Translate", exact: true }).click();
  await page.getByRole("button", { name: /^Download \(/ }).click();
  const problem = page.getByRole("group", { name: "Problem" });
  await expect(problem).toContainText(name === "the model" ? "The translation stopped at page 1: device lost" : "The PDF could not be saved: “漢");
  await expect(problem).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Save what is translated" })).toHaveCount(0); // nothing is yet, or all of it
  isBack = true;
  const download = page.waitForEvent("download");
  await problem.getByRole("button", { name: "Try again" }).click();
  if (name === "the model") await page.getByRole("button", { name: /^Download \(/ }).click(); // the test keeps no model
  const text = firstPage(readFileSync(await (await download).path())).toStructuredText("").asText().replace(/\s+/g, " ");
  expect(text.split(`${sign} The`).length - 1).toBe(2);
});

for (const [who, failsAt, stops] of [["the model fails", 2, 2], ["the person stops", 0, 2], ["the person stops at once", 0, 1]] as const) test(`translation: the result says that it is not whole when ${who}`, async ({ page }) => {
  const buffer = await printed(page, "<p>The first page is about the house and the garden.</p><p style='break-before: page'>The second page is about the river and the bridge.</p>");
  await withModel(page, "Voici", failsAt, 500);
  await page.goto("/translate-pdf");
  await page.getByTestId("file-input").setInputFiles({ name: "note.pdf", mimeType: "application/pdf", buffer });
  await page.getByRole("combobox", { name: /^To/ }).selectOption("fr");
  await page.evaluate(() => Object.assign(window, { isModel: true }));
  await page.getByRole("button", { name: "Translate", exact: true }).click();
  await page.getByRole("button", { name: /^Download \(/ }).click();
  const result = page.locator(".result"), yours = "You stopped the translation at page 2.", failed = "The translation stopped at page 2. That page may still be in the original language.";
  if (failsAt) await page.getByRole("button", { name: "Save what is translated" }).click();
  else { await expect(page.getByText(`Translating page ${stops} of 2`)).toBeVisible(); await page.getByRole("button", { name: "Stop here" }).click(); }
  if (stops === 1) { // nothing is translated: there is nothing to give
    await expect(page.getByRole("button", { name: "Translate", exact: true })).toBeVisible();
    return expect(result).toHaveCount(0);
  }
  await expect(result).toContainText(failsAt ? failed : yours);
  await expect(result).not.toContainText(failsAt ? "You stopped" : "The translation stopped");
  await expect(result.locator(".warning")).toHaveCount(failsAt ? 1 : 0);
});

for (const failsAt of [1, 2]) test(`transcription: when the model fails at part ${failsAt}, only what was heard can be saved`, async ({ page }) => {
  const seconds = 60, rate = 16000, sound = Buffer.alloc(44 + 2 * seconds * rate);
  sound.write("RIFF", 0); sound.writeUInt32LE(sound.length - 8, 4); sound.write("WAVEfmt ", 8); sound.writeUInt32LE(16, 16); sound.writeUInt16LE(1, 20); sound.writeUInt16LE(1, 22);
  sound.writeUInt32LE(rate, 24); sound.writeUInt32LE(2 * rate, 28); sound.writeUInt16LE(2, 32); sound.writeUInt16LE(16, 34); sound.write("data", 36); sound.writeUInt32LE(sound.length - 44, 40);
  for (let at = 0; at < seconds * rate; at++) sound.writeInt16LE(Math.round(12000 * Math.sin(at / 8)), 44 + 2 * at);
  await withModel(page, "", failsAt);
  await page.goto("/speech-to-text");
  await page.evaluate(() => Object.assign(window, { isModel: true }));
  await page.getByTestId("file-input").setInputFiles({ name: "note.wav", mimeType: "audio/wav", buffer: sound });
  await page.getByRole("button", { name: /^Download \(/ }).click();
  const problem = page.getByRole("group", { name: "Problem" }), text = page.getByRole("button", { name: "Text", exact: true });
  await expect(problem).toContainText(failsAt === 1 ? "The transcription stopped: device lost" : /The transcription stopped at \d\d:\d\d: device lost\. What comes after is missing below\./);
  await expect(text).toHaveCount(failsAt === 1 ? 0 : 1);
  await expect(page.getByText("No words were heard")).toHaveCount(0);
  await problem.getByRole("button", { name: "Try again" }).click();
  await expect(problem).toHaveCount(0);
  await expect(text).toBeVisible();
});
