import { readFileSync } from "node:fs";
import { beforeAll, expect, test, vi } from "vitest";
import { EditDocument } from "../src/engine/edit-document";
import { countLines, extentOf, rotate, textOf, withLinks, type Changes, type EditorObject, type FieldObject, type Fragment, type PageChanges, type Style, type TextBlock } from "../src/engine/edit-types";
import { mupdf, openPdf, savePdf } from "../src/engine/pdf";

const SAMPLES = ["chrome", "latex", "libreoffice", "macos"];
const sample = (name: string): Uint8Array => new Uint8Array(readFileSync(`tests/fixtures/${name}.pdf`));

beforeAll(() => {
  vi.stubGlobal("fetch", async (path: string) => new Response(readFileSync(`public${path}`)));
});

const texts = (pdf: EditDocument, page = 0): [string, TextBlock][] => Object.entries(pdf.page(page).objects).filter((entry): entry is [string, TextBlock] => entry[1].kind === "text");
const find = (pdf: EditDocument, start: string, page = 0): [string, TextBlock] => {
  const found = texts(pdf, page).find(([, block]) => textOf(block).startsWith(start));
  if (!found) throw new Error(`No text starts with ${start} among ${texts(pdf, page).map(([, block]) => textOf(block).slice(0, 30)).join(" | ")}`);
  return found;
};
const save = async (pdf: EditDocument, objects: PageChanges, values: Changes["values"] = {}, images = {}): Promise<{ bytes: Uint8Array; notes: string[]; after: EditDocument }> => {
  const saved = await pdf.save({ pages: { 0: objects }, values }, images);
  return { ...saved, after: new EditDocument(saved.bytes) };
};
const plain = (text: string): string => text.replace(/\s/g, "");

/** The letters of a text one after the other, as the browser would place them. */
async function write(pdf: EditDocument, text: string, line: number, style: Style, left: number): Promise<Fragment> {
  const font = new mupdf.Font("Test", (await pdf.fonts.forBrowser(style.font, text)).bytes), xs: number[] = [];
  let x = left;
  for (const letter of text) { xs.push(x); x += font.advanceGlyph(font.encodeCharacter(letter)) * style.size; }
  return { text, xs, right: x, line, style };
}

/** A sample with other keys in its first page. */
function withKeys(name: string, keys: Record<string, number | number[]>): Uint8Array {
  const document = openPdf(sample(name));
  for (const [key, value] of Object.entries(keys)) document.findPage(0).put(key, value);
  return savePdf(document);
}

/** The pixels of a page, white where the text was or is. */
function pixels(pdf: EditDocument, blocks: TextBlock[]): Buffer {
  const pixmap = pdf.render(0, 2, { objects: [], lines: {} }), data = Buffer.from(pixmap.getPixels()), stride = pixmap.getStride();
  for (const block of blocks) {
    const { x, y, w, h } = extentOf(block), corners = [x - 3, x + w + 3].flatMap((across) => [y - 3, y + h + 3].map((down) => rotate(across, down, block.angle)));
    const xs = corners.map(([across]) => 2 * across), ys = corners.map(([, down]) => 2 * down);
    for (let row = Math.max(0, Math.floor(Math.min(...ys))); row < Math.min(pixmap.getHeight(), Math.max(...ys)); row++) data.fill(255, row * stride + 4 * Math.max(0, Math.floor(Math.min(...xs))), row * stride + 4 * Math.min(pixmap.getWidth(), Math.ceil(Math.max(...xs))));
  }
  return data;
}

test.each([
  ["chrome", "Facture de prestation", "prestation", 1, "center", false],
  ["chrome", "Camille Durand", "Durand\n12 rue de la République\n75011 Paris", 3, "left", false],
  ["chrome", "Bonjour, voici le détail", "de votre société. Le paiement est attendu sous trente jours, par virement, à la réception de ce document. Tout retard donnera lieu à des pénalités calculées au taux légal en vigueur.", 3, "left", true],
  ["chrome", "Le présent document", "du contrat.", 3, "justify", true],
  ["chrome", "1 500,00 €", "€", 1, "right", false], // aligned with the amounts below it
  ["chrome", "Encadré", "vers les conditions générales en ligne.", 2, "left", true], // line height of 1.5
  ["chrome", "Premier point", "du format A4.", 2, "left", true],
  ["chrome", "Deuxième point", "point", 1, "left", false], // the item above ended before the margin
  ["libreoffice", "Premier point", "du format A4.", 2, "left", true],
  ["macos", "Réunion d’équipe", "équipe", 1, "left", false], // no more space below than between two lines
  ["macos", "Compte rendu", "la fin de la semaine.", 3, "left", true],
  ["latex", "Large language models", "publicly available.", 25, "justify", true],
  ["latex", "Psychometrics, the science", "terns.", 17, "justify", true], // first line indented
  ["latex", "arXiv:2512.09149v1", "9 Dec 2025", 1, "center", false], // written upwards in the margin
])("%s: finds the paragraph %s", (name, start, end, lines, align, wraps) => {
  const [, block] = find(new EditDocument(sample(name)), start);
  expect(textOf(block)).toSatisfy((text: string) => text.endsWith(end));
  expect([countLines(block), block.align, block.wraps, block.locked]).toEqual([lines, align, wraps, false]);
});

/** Two PDFs in one, with two different fonts of the same name, as happens when both come from the same program. */
function merged(): Uint8Array {
  const document = openPdf(sample("chrome")), other = openPdf(sample("macos"));
  const fonts = other.findPage(0).get("Resources", "Font");
  fonts.forEach((font) => { if (font.get("BaseFont").asName().endsWith("+HelveticaNeue")) font.put("BaseFont", other.newName("BAAAAA+ArialMT")); });
  document.graftPage(-1, other, 0);
  return savePdf(document);
}

test.each([...SAMPLES.map((name): [string, () => Uint8Array] => [name, () => sample(name)]), ["merged", merged] as [string, () => Uint8Array]])("%s: rebuilds the fonts with their letters and widths", async (_, bytes) => {
  const pdf = new EditDocument(bytes());
  for (let page = 0; page < pdf.sizes.length; page++) {
    for (const [, block] of texts(pdf, page)) for (const { text, xs, right, style } of block.fragments) {
      const { own, bytes: file } = await pdf.fonts.forBrowser(style.font, ""), font = new mupdf.Font("Test", file);
      const embedded = style.name !== "Times-Roman"; // the only font that these files do not bring
      if (text.length < 2 || !text.trim()) continue;
      expect([...text].filter((letter) => !/[fil\s]/.test(letter) && !own.includes(letter) && embedded)).toEqual([]);
      if (block.align === "justify" || page || style.spacing) continue;
      const wide = [...text].findIndex((letter, index) => index < text.length - 1 && letter.trim() && text[index + 1]!.trim());
      if (wide >= 0 && right && embedded && !/[fi]/.test(text[wide]!)) expect(Math.abs(font.advanceGlyph(font.encodeCharacter(text[wide]!)) * style.size - (xs[wide + 1]! - xs[wide]!))).toBeLessThan(0.15 * style.size);
    }
  }
});

test.each<[string, string, string, string, Record<string, number | number[]>]>([
  ["chrome", "Facture de prestation", "Devis détaillé", "Georgia-Bold", {}], // white letters on blue below it
  ["chrome", "Montant", "Zone Ω", "Arial-BoldMT", {}], // letters that this PDF does not embed
  ["libreoffice", "Bonjour, voici", "Kévin Świątek œuvre", "ArialMT", {}],
  ["macos", "Compte rendu", "Reçu 42 €", "HelveticaNeue", {}],
  ["latex", "Large language models", "Different flying words", "NimbusRomNo9L-Regu", {}], // "fi" is one glyph
  ["latex", "arXiv:2512.09149v1", "Draft", "Times-Roman", {}], // rotated, and its font is not embedded
  ["chrome", "Montant", "Total", "Arial-BoldMT", { CropBox: [30, 142, 560, 802], Rotate: 90 }],
  ["libreoffice", "Description", "Total", "Arial-BoldMT", { Rotate: 270 }],
  ["latex", "arXiv:2512.09149v1", "Draft", "Times-Roman", { MediaBox: [-40, -60, 700, 900], CropBox: [10, 20, 600, 780] }],
  ["chrome", "Montant", "Total", "Arial-BoldMT", { UserUnit: 2 }],
])("%s: %s becomes %s, and nothing else moves", async (name, start, replacement, font, keys) => {
  const pdf = new EditDocument(withKeys(name, keys)), [id, block] = find(pdf, start), first = block.fragments[0]!;
  const edited: TextBlock = { ...block, fragments: [await write(pdf, replacement, 0, first.style, first.xs[0]!)] };
  const { after } = await save(pdf, { [id]: edited });

  const kept = texts(pdf).filter(([other]) => other !== id).map(([, other]) => plain(textOf(other)));
  expect(texts(after).map(([, other]) => plain(textOf(other))).sort()).toEqual([...kept, plain(replacement)].sort());
  const [, found] = find(after, replacement.split(" ")[0]!), style = found.fragments[0]!.style;
  expect([found.angle, found.baseline, found.fragments[0]!.xs[0]!].map((value, index) => Math.abs(value - [block.angle, block.baseline, first.xs[0]!][index]!)).every((gap) => gap < 0.1)).toBe(true);
  expect([style.name, style.color]).toEqual([font, first.style.color]);
  const { own } = await after.fonts.forBrowser(style.font, ""); // the text can be edited again later
  expect([...new Set(plain(textOf(block)))].filter((letter) => !own.includes(letter) && !/[fil]/.test(letter))).toEqual([]); // some are only drawn as "fi"
  expect(after.sizes).toEqual(pdf.sizes);
  expect(pixels(after, [block, found]).equals(pixels(pdf, [block, found]))).toBe(true);
});

test.each(SAMPLES)("%s: every letter is found and erased", async (name) => {
  const pdf = new EditDocument(sample(name));
  const { bytes } = await save(pdf, Object.fromEntries(texts(pdf).map(([id]) => [id, null])));
  expect(openPdf(bytes).loadPage(0).toStructuredText("preserve-whitespace").asText().trim()).toBe("");
});

test.each([["chrome", 0], ["libreoffice", 0], ["chrome", 90]])("%s turned by %i: an underlined link follows its text", async (name, Rotate) => {
  const pdf = new EditDocument(withKeys(name, { Rotate })), [id, block] = find(pdf, "Encadré"), fragments: Fragment[] = [];
  for (const fragment of block.fragments) {
    const before = fragments.at(-1);
    fragments.push(await write(pdf, fragment.text.replace("les conditions", "toutes nos conditions"), fragment.line, fragment.style, before?.line === fragment.line ? before.right : fragment.xs[0]!));
  }
  const edited = { ...block, fragments }, { after } = await save(pdf, { [id]: edited, ...withLinks(pdf.page(0).objects, block, edited) });
  const [, found] = find(after, "Encadré"), linked = found.fragments.filter(({ style }) => style.link);
  expect(linked.map(({ text }) => text)).toEqual(["toutes nos conditions générales"]);
  expect(found.fragments.filter(({ style }) => style.underline)).toEqual(linked);
  const link = after.page(0).objects[linked[0]!.style.link]!;
  expect(link).toMatchObject({ kind: "link", url: "https://example.com/cgv" });
});

test("only the changed lines are drawn again", async () => {
  const pdf = new EditDocument(sample("chrome")), [id, block] = find(pdf, "Camille Durand"), { style } = block.fragments[0]!;
  const lines = ["Camille Durand", "12 rue de la République", "75012 Paris"];
  const { after } = await save(pdf, { [id]: { ...block, fragments: await Promise.all(lines.map((text, line) => write(pdf, text, line, style, block.left))) } });

  const [, found] = find(after, "Camille Durand"), names = found.fragments.map(({ line, style: { font } }) => [line, font === found.fragments[0]!.style.font]);
  expect(names).toEqual([[0, true], [1, true], [2, false]]);
});

/** Web pages draw a formula after the sentence around it, in a gap. A link can be stored in the page itself. A comment is not a text of the page. */
test("what is around a line is kept", async () => {
  const document = new mupdf.PDFDocument(), font = document.addSimpleFont(new mupdf.Font("Helvetica"));
  const contents = [[72, "assigned to some "], [168, " increase"], [162, "x"]].map(([x, text]) => `BT /F 11 Tf ${x} 700 Td (${text}) Tj ET`).join("\n");
  document.insertPage(-1, document.addPage([0, 0, 595, 842], 0, { Font: { F: font } }, contents));
  const link = { Type: "Annot", Subtype: "Link", Rect: [72, 200, 200, 220], A: { S: "URI", URI: document.newString("https://example.com") } };
  document.findPage(0).put("Annots", [link]);
  const note = document.loadPage(0).createAnnotation("FreeText");
  note.setRect([72, 300, 200, 320]);
  note.setContents("A comment");
  note.update();
  const pdf = new EditDocument(savePdf(document)), [id] = find(pdf, "assigned to some  increase"), { after } = await save(pdf, { [id]: null });
  expect(texts(after).map(([, block]) => textOf(block))).toEqual(["x"]);
  const links = (from: EditDocument) => Object.values(from.page(0).objects).filter(({ kind }) => kind === "link" || kind === "annotation");
  expect(links(after)).toEqual(links(pdf));
});

const PIXEL = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (character) => character.charCodeAt(0));
const BOX = { x: 100, y: 120, w: 80, h: 40 };

/** Each object, where its color must be, and what the file must hold. */
test.each<[string, EditorObject, [number, number], string]>([
  ["picture", { kind: "picture", box: BOX, image: "a" }, [140, 140], ""],
  ["whiteout", { kind: "cover", box: BOX, color: "#ff0000" }, [140, 140], ""],
  ["rectangle", { kind: "shape", shape: "rectangle", points: [[100, 120], [180, 160]], color: "#ff0000", fill: "", width: 4, opacity: 1 }, [100, 140], "Square"],
  ["ellipse", { kind: "shape", shape: "ellipse", points: [[100, 120], [180, 160]], color: "#0000ff", fill: "#ff0000", width: 2, opacity: 1 }, [140, 140], "Circle"],
  ["arrow", { kind: "shape", shape: "arrow", points: [[100, 140], [180, 140]], color: "#ff0000", fill: "", width: 4, opacity: 1 }, [140, 140], "Line"],
  ["drawing", { kind: "ink", strokes: [[[100, 140], [140, 140], [180, 140]]], color: "#ff0000", width: 4, opacity: 1, content: false }, [140, 140], "Ink"],
  ["signature", { kind: "ink", strokes: [[[100, 140], [140, 140], [180, 140]]], color: "#ff0000", width: 4, opacity: 1, content: true }, [140, 140], ""],
  ["highlight", { kind: "mark", mark: "highlight", areas: [BOX], color: "#ff0000" }, [140, 140], "Highlight"],
  ["check", { kind: "symbol", symbol: "dot", box: BOX, color: "#ff0000" }, [140, 140], ""],
  ["stamp", { kind: "stamp", box: BOX, text: "I", xs: [0], color: "#ff0000" }, [140, 122.8], "Stamp"],
  ["note", { kind: "note", box: { x: 100, y: 120, w: 20, h: 20 }, text: "Bonjour", color: "#ff0000" }, [0, 0], "Text"],
])("adds a %s where it was placed, on a straight page and on a turned one", async (_, object, [x, y], type) => {
  for (const Rotate of [0, 90]) {
    const document = new mupdf.PDFDocument();
    document.insertPage(-1, document.addPage([20, 30, 420, 530], Rotate as 0 | 90, {}, "q"));
    const { after, bytes } = await save(new EditDocument(savePdf(document)), { new: object }, {}, { a: PIXEL });
    if (x) {
      const pixmap = after.render(0, 1, { objects: [], lines: {} }), at = Math.floor(y) * pixmap.getStride() + 4 * Math.floor(x);
      const [red, green, blue] = pixmap.getPixels().slice(at, at + 3) as unknown as [number, number, number];
      expect([red > 180, green < 120, blue < 120], `${red} ${green} ${blue} at ${Rotate}`).toEqual([true, true, true]);
    }
    const annotation = openPdf(bytes).findPage(0).get("Annots", 0, "Subtype");
    expect(annotation.isName() ? annotation.asName() : "").toBe(type);
  }
});

const field = (type: FieldObject["type"], name: string, y: number, more: Partial<FieldObject> = {}): FieldObject => ({
  kind: "field", type, name, box: { x: 100, y, w: type === "check" || type === "radio" ? 16 : 150, h: 18 }, options: [], choice: "", required: false, readOnly: false, multiline: false, maxLength: 0, size: 11, ...more,
});

test("creates fields, fills them, changes them and removes them", async () => {
  const empty = new mupdf.PDFDocument();
  empty.insertPage(-1, empty.addPage([0, 0, 595, 842], 0, {}, ""));
  const made: PageChanges = {
    a: field("text", "name", 100, { required: true }), b: field("check", "agree", 130, { choice: "Yes" }), c: field("radio", "size", 160, { choice: "Small" }), d: field("radio", "size", 190, { choice: "Large" }),
    e: field("combo", "country", 220, { options: ["France", "Spain"] }), f: field("date", "day", 250), g: field("signature", "signed", 280),
  };
  const { after: form } = await save(new EditDocument(savePdf(empty)), made);
  const { objects, values } = form.page(0);
  expect(Object.values(objects).map((object) => object.kind === "field" && [object.type, object.name, object.required, object.choice])).toEqual([
    ["text", "name", true, ""], ["check", "agree", false, "Yes"], ["radio", "size", false, "Small"], ["radio", "size", false, "Large"], ["combo", "country", false, ""], ["text", "day", false, ""], ["signature", "signed", false, ""],
  ]);
  expect(values).toMatchObject({ name: "", agree: "", size: "" });
  const filled = { name: "Zoé Dupont", agree: "Yes", size: "Large", country: "Spain" };
  const { after } = await save(form, { "field:5": null, "field:0": { ...(objects["field:0"] as FieldObject), required: false, box: { x: 100, y: 60, w: 150, h: 18 } } }, filled);
  expect(after.page(0).values).toMatchObject(filled);
  expect(after.page(0).values).not.toHaveProperty("day");
  expect(after.page(0).objects["field:0"]).toMatchObject({ required: false, box: { y: 60 } });
});

test.each([["a word", "Durand"], ["a turned page", "Durand"]])("removes %s from the whole file", async (kind, word) => {
  const document = openPdf(withKeys("chrome", kind === "a turned page" ? { Rotate: 90 } : {}));
  document.setMetaData("info:Title", "Facture de Camille Durand");
  const note = document.loadPage(0).createAnnotation("Text");
  note.setRect([500, 700, 520, 720]);
  note.setContents("À revoir avec Camille Durand");
  const pdf = new EditDocument(savePdf(document)), [, block] = find(pdf, "Camille Durand"), { x, y, w } = extentOf({ ...block, fragments: block.fragments.filter(({ line }) => !line) });
  const start = block.fragments[0]!.xs["Camille ".length]!, corners = [rotate(start - 0.5, y + 2, block.angle), rotate(x + w, y + block.leading - 3, block.angle)];
  const area = { x: Math.min(corners[0]![0], corners[1]![0]), y: Math.min(corners[0]![1], corners[1]![1]), w: Math.abs(corners[1]![0] - corners[0]![0]), h: Math.abs(corners[1]![1] - corners[0]![1]) };
  const { bytes, notes, after } = await save(pdf, { zone: { kind: "redact", areas: [area], term: word } });
  expect(notes[0]).toContain("Checked");
  expect(textOf(find(after, "Camille")[1])).toContain("12 rue de la République");
  const open = openPdf(bytes);
  for (let number = 1; number < open.countObjects(); number++) {
    const object = open.newIndirect(number);
    expect(`${object} ${object.isStream() ? object.readStream().asString() : ""}`).not.toContain(word);
  }
  expect(texts(after).map(([, other]) => textOf(other)).join(" ")).not.toContain(word);
});
