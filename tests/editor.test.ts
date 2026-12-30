import { readFileSync } from "node:fs";
import { beforeAll, expect, test, vi } from "vitest";
import { EditDocument } from "../src/engine/edit-document";
import { coveredIn, editOf, withField, withText } from "../src/engine/edit-follow";
import { coveredBy } from "../src/engine/edit-shown";
import type { Rect } from "../src/engine/edit-content";
import { readFont, readMeanings, type FontFile } from "../src/engine/edit-outlines";
import { shrink } from "../src/engine/edit-shrink";
import { check, linesUnder, type Redaction } from "../src/engine/edit-redact";
import { COMMON, search, wordsOf } from "../src/engine/edit-traces";
import { pagesOf, countLines, type Box, extentOf, rotate, textOf, withLinks, type Changes, type EditorObject, type FieldObject, type InkObject, type Found, type Fragment, type PageChanges, type PictureObject, type RedactObject, type Style, type TextBlock, type Told } from "../src/engine/edit-types";
import { leftIn, touchedOn } from "../src/engine/edit-proof";
import { explainDamage, mupdf, openPdf, savePdf } from "../src/engine/pdf";
import { makePdf } from "./make-pdf";
import { ocrLayer } from "../src/ops/ocr-layer";
import { mayHold, selectText } from "../src/screens/editor/objects";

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
const save = async (pdf: EditDocument, objects: PageChanges, values: Changes["values"] = {}, images = {}): Promise<{ bytes: Uint8Array; after: EditDocument } & Told> => {
  const saved = await pdf.save({ pages: { 0: objects }, values }, images);
  return { ...saved, notes: [...saved.notes, ...saved.quiet], after: new EditDocument(saved.bytes) };
};
const IDENTICAL = "We looked for other copies of this picture, but not for the same photo at another size or quality, nor for words inside pictures. Look through the pages once more.";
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
  const { bytes, notes, after } = await save(pdf, { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [area], term: word } });
  expect(notes[0]).toBe(`Removed for good: “${word}”.`);
  expect(notes.join(" ")).toMatch(/found no other copy[^]*pictures[^]*not searched/);
  expect(textOf(find(after, "Camille")[1])).toContain("12 rue de la République");
  const open = openPdf(bytes);
  for (let number = 1; number < open.countObjects(); number++) {
    const object = open.newIndirect(number);
    expect(`${object} ${object.isStream() ? object.readStream().asString() : ""}`).not.toContain(word);
  }
  expect(texts(after).map(([, other]) => textOf(other)).join(" ")).not.toContain(word);
});

/** The text a little further along its line, as when one types before it. */
const further = (block: TextBlock, by: number): TextBlock => ({ ...block, left: block.left + by, right: block.right + by, fragments: block.fragments.map((fragment) => ({ ...fragment, xs: fragment.xs.map((x) => x + by), right: fragment.right + by })) });

test.each([[0, 0], [1, 0], [6, 0], [12, 0], [20, 0], [60, 0], [6, 90], [20, 90], [12, 30]].flatMap(([by, angle]) => [true, false].map((isDrawn) => [by!, angle!, isDrawn] as const)))("a word that moved by %i points from under its bar is never said to be gone, nor cut: at %i degrees, drawn by hand: %s", async (by, angle, isDrawn) => {
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)].map((value) => value.toFixed(5)), pdf = new EditDocument(written(`BT /F1 14 Tf ${cos} ${sin} -${sin} ${cos} 200 300 Tm (Ask Louis about it) Tj ET `));
  const { found } = pdf.find(0, "Louis"), [id, block] = find(pdf, "Ask Louis"), zone = { kind: "redact" as const, ...overAll(found), texts: [] };
  const { bytes, notes, warnings } = await save(pdf, { [id]: by ? further(block, by) : { ...block, background: "#ffffff" }, zone: isDrawn ? { ...zone, term: "", under: "Louis", pictures: [] } : { ...zone, term: "Louis", under: "", pictures: [] } });
  const left = openPdf(bytes).loadPage(0).toStructuredText("").asText(), told = warnings.join(" ");
  expect(left).toContain("it");
  if (by < 2) { expect(left).not.toMatch(/Louis/); expect(told).not.toContain("no longer"); expect(notes[0]).toContain("Removed for good"); return; }
  expect(left.replace(/\b(Ask|Louis|about|it|NEIGHBOR)\b/g, "").trim()).toBe("");
  expect(told).toContain("“Louis” is no longer all under the black on page 1");
  if (left.includes("Louis")) expect(told).toContain("Still there: the text of page 1"); else expect(told).not.toContain("Still there");
  expect(notes.join(" ")).not.toContain("Removed for good");
});

test.each([[20, 0], [20, 90], [12, 30]])("a bar follows its word by %i points at %i degrees, and a field that leaves its box is told", async (by, angle) => {
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)].map((value) => value.toFixed(5)), pdf = new EditDocument(written(`BT /F1 14 Tf ${cos} ${sin} -${sin} ${cos} 200 300 Tm (Ask Louis about it) Tj ET `));
  const { found } = pdf.find(0, "Louis"), [id, block] = find(pdf, "Ask Louis"), { areas, bars } = overAll(found), after = further(block, by);
  const zone: RedactObject = { kind: "redact", areas, bars, term: "Louis", texts: coveredIn(id, block, areas), under: "", pictures: [] };
  const { bytes, notes, warnings } = await save(pdf, { zone, [id]: after, ...withText({ ...pdf.page(0).objects, zone }, id, block, after, [], true) });
  expect(plain(openPdf(bytes).loadPage(0).toStructuredText("").asText())).toMatch(/Askaboutit/);
  expect(notes[0]).toBe("Removed for good: “Louis”.");
  expect(warnings.join(" ")).not.toContain("no longer");
  const field: FieldObject = { kind: "field", type: "text", name: "Name", box: { x: 100, y: 100, w: 120, h: 20 }, options: [], choice: "", required: false, readOnly: false, multiline: false, maxLength: 0, size: 0 }, { after: form } = await save(pdf, { field }), key = "field:0", old = form.page(0).objects[key] as FieldObject;
  const box: RedactObject = { kind: "redact", areas: [{ x: 95, y: 95, w: 130, h: 30 }], term: "", texts: [], under: "", pictures: [] }, away = { ...old, box: { ...old.box, y: 200 } };
  const left = await save(form, { box, [key]: away, ...withField({ ...form.page(0).objects, box }, old, "Zoé") }, { Name: "Zoé" }), kept = await save(form, { box, [key]: { ...old, box: { ...old.box, x: 102 } }, ...withField({ ...form.page(0).objects, box }, old, "Zoé") }, { Name: "Zoé" });
  expect(left.warnings.join(" ")).toContain("“Zoé” is no longer all under the black on page 1");
  expect(kept.warnings.join(" ")).not.toContain("no longer");
  expect(kept.after.page(0).values).not.toHaveProperty("Name");
});

test.each([
  ["as it was", {}, [], ""], ["moved out", { 0: { "picture:0": [300, 100, 100] } }, [1], "changed"], ["moved under the box with what it hid", { 0: { "picture:0": [97, 98, 100] } }, [], ""], ["enlarged", { 0: { "picture:0": [100, 100, 200] } }, [1], "changed"],
  ["deleted", { 0: { "picture:0": null } }, [], ""], ["on two other pages, by a copy that is gone", { 0: { "picture:0": null }, 1: { b: [100, 100, 100, "0 picture:0"] }, 2: { c: [50, 60, 30, "0 picture:0"] } }, [2, 3], "changed"],
  ["copied beside", { 0: { b: [300, 100, 100, "0 picture:0"] } }, [1], "also"], ["copied, then the box moved by a point", { 0: { b: [300, 100, 100, "0 picture:0"] }, by: 1 }, [1], "also"], ["uncovered by the box itself", { by: 80 }, [], ""],
  ["also on the next page, twice in the file", { twin: true }, [2], "also"], ["with another one that no box touches, on each page", { other: true }, [], ""], ["given again from its own file", { 2: { d: [10, 10, 50, "added"] } }, [3], "also"],
] as [string, { by?: number; twin?: boolean; other?: boolean } & Record<number, Record<string, [x: number, y: number, size: number, image?: string] | null>>, number[], string][])("a picture that was under a box: %s", async (_, { by = 0, twin, other, ...objects }, pages, how) => {
  const document = new mupdf.PDFDocument(), jpeg = (shade: number) => { const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 50, 50], false); pixmap.getPixels().forEach((_, index, all) => { all[index] = (shade * index) % 251; }); return pixmap.asJPEG(90, false).slice(); };
  const image = () => document.addImage(new mupdf.Image(jpeg(7))), logo = document.addImage(new mupdf.Image(jpeg(3))), first = image(), drawn = "q 100 0 0 100 100 600 cm /P Do Q ";
  for (const [index, content] of [drawn, twin ? drawn : "", ""].entries()) document.insertPage(-1, document.addPage([0, 0, 600, 800], 0, { XObject: { P: index ? image() : first, L: logo } }, `${content}${other ? "q 60 0 0 60 400 20 cm /L Do Q" : ""}`));
  const pdf = new EditDocument(savePdf(document)), laid = [{ x: 95, y: 95, w: 60, h: 60 }], zone: RedactObject = { kind: "redact", areas: by ? [{ ...laid[0]!, x: 95 - by }] : laid, term: "", texts: [], under: "", pictures: coveredBy(0, pdf.page(0).objects, laid) };
  const changes: Changes = { pages: Object.fromEntries(Object.entries(objects).map(([page, all]) => [page, Object.fromEntries(Object.entries(all).map(([id, one]) => [id, one && { kind: "picture", box: { x: one[0], y: one[1], w: one[2], h: one[2] }, image: one[3] ?? "" }]))])), values: {} };
  changes.pages[0] = { ...changes.pages[0], zone };
  const { warnings, notes } = await pdf.save(changes, { "0 picture:0": pdf.picture(0, "picture:0", 3), added: jpeg(7) }, []), told = warnings.filter((words) => words.includes("the black"));
  expect(told).toEqual(pages.length ? [expect.stringContaining(`Look at page${pages.length > 1 ? "s" : ""} ${pages.join(" and ")} before you share this file`)] : []);
  expect(told.join()).toContain(how);
  expect(notes.some((words) => words.startsWith("Removed for good"))).toBe(!pages.length);
});

test.each([
  ["one sees", "", "mild"], ["text recognition wrote", "3 Tr", "strong"], ["are behind the picture", "behind", "strong"], ["have no opacity", "/G gs", "strong"], ["are as white as the picture", "1 g", "strong"], ["one sees, beside others that one does not see", "both", "strong"], ["one sees, on a picture that was copied", "copied", "strong"], ["are far from the end of the box", "far", "strong"],
])("a box over words on a letterhead of each page, that %s", async (_, how, level) => {
  const document = new mupdf.PDFDocument(), pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 60, 80], false);
  pixmap.getPixels().fill(255);
  pixmap.getPixels().fill(120, 0, 2400);
  const resources = { XObject: { P: document.addImage(new mupdf.Image(pixmap)) }, Font: { F: document.addSimpleFont(new mupdf.Font("Helvetica")) }, ExtGState: { G: { Type: "ExtGState", ca: 0 } } }, picture = "q 600 0 0 800 0 0 cm /P Do Q ";
  const words = (state: string, x = 60) => `q BT ${state} /F 14 Tf ${x} 400 Td (Louis Marchetti) Tj ET Q `, state = /Tr|gs| g/.test(how) ? how : "";
  for (let page = 0; page < 30; page++) document.insertPage(-1, document.addPage([0, 0, 600, 800], 0, resources, page ? picture : how === "behind" ? words("") + picture : picture + words(state) + (how === "both" ? words("3 Tr", 160) : "")));
  const pdf = new EditDocument(savePdf(document)), zone: RedactObject = { kind: "redact", areas: [{ x: 50, y: 380, w: how === "far" ? 400 : how === "both" ? 220 : 120, h: 30 }], term: "", texts: [], under: "", pictures: [] };
  const { warnings, notes, quiet } = await pdf.save({ pages: { 0: { zone }, 1: how === "copied" ? { b: { kind: "picture", box: { x: 0, y: 0, w: 300, h: 400 }, image: "0 picture:0" } } : {} }, values: {} }, { "0 picture:0": pdf.picture(0, "picture:0", 1) }, []);
  expect(warnings.filter((text) => text.includes("picture")).join()).toMatch(level === "mild" ? /^$/ : /is also on pages 2 to 30\. Look at pages 2 to 30 before/);
  expect(quiet.includes("A picture under a zone is also on pages 2 to 30, where it stays whole.")).toBe(level === "mild");
  expect(quiet.filter((words) => words.startsWith("We looked for other copies of this picture, but"))).toHaveLength(1);
  expect(notes.some((text) => text.startsWith("Removed for good"))).toBe(level === "mild");
});

test("a copy of a picture is the same picture in the saved file, and loses what a box covers only where it is", async () => {
  const document = new mupdf.PDFDocument(), pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 80, 80], false), box = (x: number, y: number, size: number) => ({ x, y, w: size, h: size });
  pixmap.getPixels().forEach((_, index, all) => { all[index] = (index * index) % 251; });
  const picture = document.addImage(new mupdf.Image(pixmap));
  for (const [index, turn] of ([0, 90, 0] as const).entries()) document.insertPage(-1, document.addPage([0, 0, 600, 800], turn, index ? {} : { XObject: { P: picture } }, index ? "" : "q 100 0 0 100 100 600 cm /P Do Q"));
  const copy = (x: number, y: number, size: number): EditorObject => ({ kind: "picture", box: box(x, y, size), image: "0 picture:0" }), pdf = new EditDocument(savePdf(document)), image = pdf.picture(0, "picture:0", 3);
  const { bytes } = await pdf.save({ pages: { 1: { a: copy(300, 200, 100) }, 2: { b: copy(50, 60, 50) } }, values: {} }, { "0 picture:0": image }, []), again = new EditDocument(bytes);
  const imagesOf = (file: Uint8Array) => { const open = openPdf(file); return Array.from({ length: open.countObjects() - 1 }, (_, index) => open.newIndirect(index + 1)).filter((object) => object.isStream() && object.get("Subtype").toString() === "/Image").map((object) => open.loadImage(object).toPixmap().getPixels()); };
  const placeOf = (file: Uint8Array, page: number, x: number, y: number) => { const seen = openPdf(file).loadPage(page).toPixmap(mupdf.Matrix.scale(1, 1), mupdf.ColorSpace.DeviceRGB, false), all = seen.getPixels(), at = y * seen.getStride() + 3 * x; return [...Array(100)].flatMap((_, row) => [...all.slice(at + row * seen.getStride(), at + row * seen.getStride() + 300)]); };
  expect(imagesOf(bytes)).toHaveLength(1);
  expect(placeOf(bytes, 1, 300, 200)).toEqual(placeOf(bytes, 0, 100, 100));
  const zone = (x: number, y: number, size: number): RedactObject => ({ kind: "redact", areas: [box(x, y, size)], term: "", texts: [], under: "", pictures: [] });
  const told = (await again.save({ pages: { 0: { zone: zone(95, 95, 60) } }, values: {} }, {}, [])).warnings;
  expect(told.join()).toContain("The same picture as under the black on page 1 is also on pages 2 and 3.");
  const all = await pdf.save({ pages: { 0: { zone: zone(95, 95, 110) }, 1: { a: copy(300, 200, 100), zone: zone(295, 195, 110) } }, values: {} }, { "0 picture:0": image }, []);
  expect(all.warnings.join()).not.toContain("picture");
  for (const pixels of imagesOf(all.bytes)) expect(new Set(pixels).size).toBeLessThan(3);
});

test("pages in a row are told by the first and the last", () => {
  expect([[4], [1, 2], [2, 3, 4, 7], [1, 3, 4, 5, 8, 9]].map((pages) => pagesOf(pages))).toEqual(["page 4", "pages 1 and 2", "pages 2 to 4 and 7", "pages 1, 3 to 5, 8 and 9"]);
  expect(pagesOf([1, 3, 5, 6, 7], 2)).toBe("pages 1, 3 and 3 more");
});

test("a drawing, a stamp or a note under a box is told when it shows elsewhere", async () => {
  const pdf = new EditDocument(written("")), color = "#ff0000", box = { x: 60, y: 85, w: 40, h: 20 }, zone: RedactObject = { kind: "redact", areas: [ZONE], term: "", texts: [], under: "", pictures: [] };
  const ink = (y: number): EditorObject => ({ kind: "ink", strokes: [[[60, y], [80, y + 5], [100, y]]], color, width: 2, opacity: 1, content: true }), shape = (y: number): EditorObject => ({ kind: "shape", shape: "rectangle", points: [[60, y], [100, y + 20]], color, fill: color, width: 1, opacity: 1 });
  const note = (y: number): EditorObject => ({ kind: "note", box: { ...box, y }, text: "secret", color }), symbol = (y: number): EditorObject => ({ kind: "symbol", symbol: "check", box: { ...box, y }, color });
  for (const [make, name] of [[ink, "drawing"], [shape, "drawing"], [note, "note"], [symbol, ""]] as const) {
    const { warnings } = await pdf.save({ pages: { 0: { zone, one: make(85), two: make(300) } }, values: {} }, {}, []);
    expect(warnings.filter((words) => words.startsWith("The same"))).toEqual(name ? [expect.stringContaining(`The same ${name} as under the black on page 1 is also on page 1.`)] : []);
  }
});

test.each([["Ann", "Annabelle"], ["750", "1750"], ["5", "5"]])("“%s” leaves a box where “%s” stays", async (first, second) => {
  const pdf = new EditDocument(written(`BT /F1 12 Tf 60 500 Td (${first}) Tj ET BT /F1 12 Tf 200 500 Td (${second}) Tj ET `)), y = pdf.find(0, second).found.at(-1)!.areas[0]!.y;
  const texts = Object.entries(pdf.page(0).objects).filter((entry): entry is [string, TextBlock] => entry[1].kind === "text"), [id, block] = texts.find(([, text]) => text.left < 100 && textOf(text).trim() === first)!;
  const zone: RedactObject = { kind: "redact", areas: [{ x: 50, y: y - 5, w: 230, h: 24 }], term: "", texts: [], under: "", pictures: [] }, after = { ...block, baseline: block.baseline + 80 };
  const { warnings, notes } = await save(pdf, { zone, [id]: after, ...withText({ ...pdf.page(0).objects, zone }, id, block, after, [], true) });
  expect(warnings[0]).toContain("no longer all under the black on page 1");
  expect(notes.join(" ")).not.toContain("Removed for good");
});

test.each([[0, 0], [3, 0], [40, 0], [0, 30], [3, 45], [0, 90], [3, 180]])("a text that goes over others with its bar, %i points beside their line, loses only the word under it: at %i degrees", async (beside, angle) => {
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)].map((value) => Number(value.toFixed(5))) as [number, number], at = (text: string, along: number, up: number) => `BT /F1 20 Tf ${cos} ${sin} ${-sin} ${cos} ${300 + along * cos - up * sin} ${400 + along * sin + up * cos} Tm (${text}) Tj ET\n`;
  const pdf = new EditDocument(written(at("wide old words that were here before", -160, -60) + at("Ask Louis about it", -153, 40))), { found } = pdf.find(0, "Louis"), [id, block] = find(pdf, "Ask Louis"), zone: RedactObject = { kind: "redact", ...overAll(found), term: "Louis", texts: coveredIn(id, block, overAll(found).areas), under: "", pictures: [] };
  const after = { ...block, baseline: block.baseline + 100 - beside }, { bytes, warnings, notes } = await save(pdf, { zone, [id]: after, ...withText({ ...pdf.page(0).objects, zone }, id, block, after, [], true) });
  const left: string[] = [];
  openPdf(bytes).loadPage(0).toStructuredText("").walk({ onChar: (letter) => { left.push(letter); } });
  expect(left.join("").replaceAll(" ", "")).toContain("Askaboutit");
  const searched = [...notes.find((note) => note.startsWith("We searched"))!.matchAll(/“(.+?)”/g)].map(([, words]) => words!);
  expect(searched.filter((words) => !"Louis wide old words that were here before".includes(words))).toEqual([]);
  expect(warnings.join(" ")).not.toContain("no longer");
  expect(notes[0]).toBe("Removed for good: “Louis”.");
});

test.each([[60, "Mr Louis B", true], [0, "Mr Louis B", false], [60, "Mr Peter B", true]])("a bar that stays tells that its word went %i points away, even when “%s” comes under it", async (away, other, isTold) => {
  const pdf = new EditDocument(written(line("Ask Louis about it", 700, 57) + line(other, 560, 300))), [id, block] = find(pdf, "Ask Louis"), [comes, second] = find(pdf, "Mr"), zone: RedactObject = { kind: "redact", areas: overAll(pdf.find(0, "Louis").found.slice(0, 1)).areas, term: "", texts: [], under: "Louis", pictures: [] };
  const over = away ? { ...further(second, block.fragments[0]!.xs[4]! - second.fragments[0]!.xs[3]!), baseline: block.baseline } : further(second, 5), { warnings } = await save(pdf, { zone, [id]: { ...block, baseline: block.baseline + away, background: "#ffffff" }, [comes]: over });
  expect(warnings.join(" ").includes("“Louis” is no longer all under the black on page 1")).toBe(isTold);
});

test("a word with a raised number is still under its bar when another text moves", async () => {
  const pdf = new EditDocument(new Uint8Array(readFileSync("tests/fixtures/latex.pdf"))), { found } = pdf.find(0, "Razzhigaev1,"), [id, block] = find(pdf, "Psychometrics, the science");
  const { warnings } = await save(pdf, { zone: { kind: "redact", ...overAll(found), term: "Razzhigaev1,", texts: [], under: "", pictures: [] }, [id]: further(block, 3) });
  expect(warnings.join(" ")).not.toContain("no longer all under");
});

test.each([
  ["before, with the same first letter", "Ask Louis now", "Ask LLouis now", 5, "Louis"], ["in it", "Ask Louis now", "Ask Loxuis now", 7, "Loxuis"], ["right after it", "Ask Louis now", "Ask Louise now", 10, "Louise"], ["after a space", "Ask Louis now", "Ask Louis e now", 11, "Louis"],
  ["over it", "Ask Louis now", "Ask L now", 5, "L"], ["over more than it", "Ask Louis now", "A", 1, ""], ["over its start", "Ask Louis now", "Ask Zuis now", 5, "Zuis"], ["the word is deleted", "Ask Louis now", "Ask  now", 4, ""], ["letters before it are deleted", "Ask Louis now", "Louis now", 0, "Louis"],
])("what is typed around a covered word: %s", (_, before, after, cursor, covered) => {
  const block = (text: string): TextBlock => ({ kind: "text", left: 0, right: 500, baseline: 50, leading: 14, indent: 0, angle: 0, align: "left", wraps: false, endings: [""], spans: null, background: "", locked: false, fragments: [{ text, xs: [...text].map((_, index) => 10 * index), right: 10 * text.length, line: 0, style: { font: "", name: "", size: 12, color: "", opacity: 1, rise: 0, spacing: 0, stroke: 0, underline: null, link: "" } }] });
  const zone: RedactObject = { kind: "redact", areas: [], term: "Louis", texts: [{ id: "a", start: 3, end: 8 }], under: "", pictures: [] }, { zone: now } = withText({ a: block(before), zone }, "a", block(before), block(after), [editOf(before, after, [cursor, cursor])], true);
  expect(now).toMatchObject({ term: "Louis", under: covered, areas: covered ? [{ x: 10 * after.indexOf(covered), w: 10 * covered.length }] : [] });
});

const HELVETICA = "<</Font<</F1 5 0 R>>>>", SECRET = "Xavier-742", ZONE = { x: 45, y: 80, w: 200, h: 30 };
const line = (text: string, y = 700, x = 50): string => `BT /F1 20 Tf 1 0 0 1 ${x} ${y} Tm (${text}) Tj ET\n`;
type Part = string | [keys: string, stream: string];

/** A page with a line at the bottom that must stay, and other objects from the number 6 on. */
function written(content: string, parts: Record<number, Part> = {}, { page = "", root = "", resources = "", info = "" } = {}): Uint8Array {
  const all: Record<number, Part> = {
    1: `<</Type/Catalog/Pages 2 0 R ${root}>>`, 2: "<</Type/Pages/Kids[3 0 R]/Count 1>>", 3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 5 0 R>>${resources}>>/Contents 4 0 R ${page}>>`,
    4: ["", content + line("NEIGHBOR", 300)], 5: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>", ...parts,
  };
  const body = Object.entries(all).map(([number, part]) => `${number} 0 obj\n${typeof part === "string" ? part : `<<${part[0]}/Length ${part[1].length}>>\nstream\n${part[1]}\nendstream`}\nendobj\n`).join("");
  return Uint8Array.from(`%PDF-1.7\n${body}trailer\n<</Root 1 0 R${info && `/Info<<${info}>>`}>>\n%%EOF`, (letter) => letter.charCodeAt(0));
}

/** All that can be read in a file: its bytes, its streams, and its texts in every writing. */
function everything(bytes: Uint8Array): string {
  const document = openPdf(bytes), found = [Buffer.from(bytes).toString("latin1")];
  const read = (value: mupdf.PDFObject): void => {
    if (value.isString()) found.push(value.asString(), Buffer.from(value.asByteString()).toString("latin1"));
    else if (value.isArray() || value.isDictionary()) value.forEach((inner, key) => { found.push(String(key)); if (!inner.isIndirect()) read(inner); });
  };
  for (let number = 1; number < document.countObjects(); number++) {
    const object = document.newIndirect(number);
    if (object.isStream()) { const text = object.readStream().asString(); found.push(text, ...[...text.matchAll(/<([0-9a-f\s]+)>/gi)].map(([, digits]) => Buffer.from(digits!.replace(/\s/g, ""), "hex").toString("latin1"))); }
    read(object.resolve());
  }
  return found.flatMap((text) => [text, text.replaceAll("\0", "")]).join("\n");
}

const TREE = "/StructTreeRoot 6 0 R/MarkInfo<</Marked true>>", element = (keys: string): Record<number, Part> => ({ 6: "<</Type/StructTreeRoot/K 7 0 R/ParentTree<</Nums[0[7 0 R]]>>>>", 7: `<</Type/StructElem/P 6 0 R/Pg 3 0 R ${keys}>>` });
const look: Part = [`/Type/XObject/Subtype/Form/BBox[0 0 200 20]/Resources ${HELVETICA}`, `BT /F1 12 Tf (${SECRET}) Tj ET`], tile: Part = [`/Type/Pattern/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 200 40]/XStep 200/YStep 40/Resources ${HELVETICA}`, `BT /F1 20 Tf 10 10 Td (${SECRET}) Tj ET`];
const drawing = "0 0 1 rg 50 700 400 15 re f ", covered = "/Rect[50 695 250 715]";
const REDACTED: [string, Uint8Array, string?, Box[]?][] = [
  ["words said by a mark", written(`/Span <</ActualText(Mr ${SECRET})/Alt(${SECRET})/E(${SECRET})>> BDC ${line(SECRET)}EMC `)],
  ["words said by a mark of a drawing that is partly covered", written(`/Figure <</Alt(${SECRET})>> BDC ${drawing}EMC `)],
  ["words said by listed properties", written(`/Span /M0 BDC ${line(SECRET)}EMC `, { 6: `<</ActualText(${SECRET})>>` }, { resources: "/Properties<</M0 6 0 R>>" })],
  ["words said in a drawing that is placed", written("/X1 Do ", { 6: [`/Type/XObject/Subtype/Form/BBox[0 0 600 800]/Resources ${HELVETICA}`, `/Span <</ActualText(${SECRET})>> BDC ${line(SECRET)}EMC`] }, { resources: "/XObject<</X1 6 0 R>>" })],
  ["the description of a picture", written("/Figure <</MCID 0>> BDC q 150 0 0 20 50 698 cm /I1 Do Q EMC ", { ...element(`/S/Figure/K 0/Alt(Portrait of ${SECRET})/T(${SECRET})`), 8: ["/Type/XObject/Subtype/Image/Width 4/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray", "PIXL"] }, { root: TREE, resources: "/XObject<</I1 8 0 R>>" })],
  ["the description of a part of a drawing", written(`/Figure <</MCID 0>> BDC ${drawing}EMC `, element(`/S/Figure/K 0/Alt(${SECRET})`), { root: TREE })],
  ["a drawing kept by the structure", written("/X1 Do ", { ...element("/S/P/K<</Type/MCR/MCID 0/Stm 8 0 R>>"), 8: [`/Type/XObject/Subtype/Form/BBox[0 0 600 800]/Resources ${HELVETICA}`, `/P <</MCID 0>> BDC ${line(SECRET)}EMC`] }, { root: TREE, resources: "/XObject<</X1 8 0 R>>" })],
  ["a link kept by the structure", written(line("Contact"), { ...element("/S/Link/K<</Type/OBJR/Obj 8 0 R>>"), 8: `<</Type/Annot/Subtype/Link${covered}/A<</S/URI/URI(mailto:${SECRET}@x.org)>>>>` }, { page: "/Annots[8 0 R]", root: TREE })],
  ["an attached file under the zone", written("", { ...element("/S/Annot/K<</Type/OBJR/Obj 8 0 R>>"), 8: `<</Type/Annot/Subtype/FileAttachment${covered}/FS 9 0 R>>`, 9: "<</Type/Filespec/F(a)/EF<</F 10 0 R>>>>", 10: ["/Type/EmbeddedFile", SECRET] }, { page: "/Annots[8 0 R]", root: `${TREE}/Names<</EmbeddedFiles<</Names[(a)9 0 R]>>>>` })],
  ["a field under the zone", written("", { 8: `<</Type/Annot/Subtype/Widget/FT/Ch/T(${SECRET})/TU(${SECRET})/V(${SECRET})/DV(${SECRET})/Opt[(${SECRET})]/MK<</CA(${SECRET})>>${covered}/AP<</N 9 0 R>>>>`, 9: look }, { page: "/Annots[8 0 R]", root: "/AcroForm<</Fields[8 0 R]/CO[8 0 R]>>" })],
  ["a note and its window", written("", { 8: `<</Type/Annot/Subtype/Text/Contents(${SECRET})/T(${SECRET} author)/Subj(${SECRET})/Rect[50 695 70 715]/Popup 9 0 R>>`, 9: "<</Type/Annot/Subtype/Popup/Parent 8 0 R/Rect[400 100 500 200]>>" }, { page: "/Annots[8 0 R 9 0 R]" })],
  ["another field with the same value", written(line(SECRET), { 7: `<</Title(About ${SECRET})/Parent 6 0 R/Dest[3 0 R/Fit]>>`, 6: "<</Type/Outlines/First 7 0 R/Last 7 0 R/Count 1>>", 8: `<</Type/Annot/Subtype/Widget/FT/Tx/T(f)/DA(/F1 12 Tf 0 g)/V(${SECRET})/Rect[50 500 250 520]/AP<</N 9 0 R>>>>`, 9: look }, { page: "/Annots[8 0 R]", root: "/Outlines 6 0 R/AcroForm<</Fields[8 0 R]/DR<</Font<</F1 5 0 R>>>>>>" })],
  ["the title of a text written letter by letter", written([..."Kowalczyk"].map((letter, index) => line(letter, 700, 50 + 16 * index)).join(""), {}, { info: "/Title(About Kowalczyk)" }), "Kowalczyk"],
  ["a short name", written(`/P <</MCID 0>> BDC ${line("Kim")}EMC `, element("/S/P/K 0/ActualText(Kim)"), { root: TREE, info: "/Author(Kim)" }), "Kim"],
  ["information written with codes", written(line("R&D O'Hara Dupr\\351"), { 6: ["/Type/Metadata/Subtype/XML", "<x>R&amp;D O&apos;Hara Dupr&#233;</x>"] }, { root: "/Metadata 6 0 R" }), "Hara"],
  ["a pattern under the zone", written("/Pattern cs /P1 scn 50 695 180 20 re f ", { 6: tile }, { resources: "/Pattern<</P1 6 0 R>>" })],
  ["a pattern that crosses the zone", written("/Pattern cs /P1 scn 50 695 400 20 re f ", { 6: tile }, { resources: "/Pattern<</P1 6 0 R>>" })],
  ["the title of a word cut by a hyphen", written(line("Xav-") + line("Ier742", 676), {}, { info: "/Title(About XavIer742)" }), "XavIer742", [ZONE, { ...ZONE, y: 105 }]],
  ["the title of a text drawn from its last letter", written([..."Kowalczyk"].map((letter, index) => line(letter, 700, 50 + 16 * index)).reverse().join(""), {}, { info: "/Title(About Kowalczyk)" }), "Kowalczyk"],
  ["a number written with other separators", written(line("Tel 06 12 34 56 78"), {}, { info: "/Title(0612345678)/Subject(06.12.34.56.78)/Keywords(06-12-34-56-78)" }), "0?6[ .-]?12[ .-]?34[ .-]?56[ .-]?78"],
  ["a bank number written in one piece", written(line("FR76 3000 6000 01"), {}, { info: "/Title(IBAN FR7630006000 01)" }), "FR76 ?3000"],
  ["the choices of a list and the tooltip of its group", written("", { 8: `<</Type/Annot/Subtype/Widget/FT/Ch/Ff 2097152/T(f)/V[(k1)(b)]/Opt[[(k1)(${SECRET})](b)]${covered}/Parent 9 0 R>>`, 9: `<</Kids[8 0 R 10 0 R]/T(g)/TU(${SECRET} tip)>>`, 10: "<</Type/Annot/Subtype/Widget/FT/Tx/T(h)/V(ok)/DA(/F1 12 Tf 0 g)/Parent 9 0 R/Rect[50 500 250 520]>>" }, { page: "/Annots[8 0 R 10 0 R]", root: "/AcroForm<</Fields[9 0 R]/DR<</Font<</F1 5 0 R>>>>>>", info: `/Title(${SECRET})` })],
  ["the words of a stamp under the zone", written("", { 8: `<</Type/Annot/Subtype/Stamp${covered}/AP<</N 9 0 R>>>>`, 9: look }, { page: "/Annots[8 0 R]", info: `/Title(${SECRET})` })],
  ["the properties of a marked text", written(`/Rec /P1 BDC ${line("Mr X")}EMC /Artifact <</Contents(${SECRET})/Title(${SECRET})>> BDC ${line("and Y", 700, 120)}EMC `, { 6: `<</Patient(${SECRET})>>` }, { resources: "/Properties<</P1 6 0 R>>" })],
  ["the title of a text written twice, to make it bold", written(line("Kowalczyk") + line("Kowalczyk", 700, 50.4), {}, { info: "/Title(About Kowalczyk)" }), "Kowalczyk"],
  ["an amount written with other separators", written(line("Salary 90 000 EUR"), {}, { info: "/Title(Offer 90000)/Subject(90,000)/Keywords(EUR90.000,00)" }), "90[ ,.]?000"],
  ["an amount with its sign", written(line("\xa390,000"), {}, { info: "/Title(Offer 90 000)" }), "90 ?,?000"],
  ["the limits of a list of places", written(line(SECRET), { 6: `<</Kids[7 0 R]>>`, 7: `<</Limits[(${SECRET})(${SECRET})]/Names[(other)[3 0 R/Fit]]>>` }, { root: "/Names<</Dests 6 0 R>>" })],
  ["the second copy of a form", written(line(SECRET), { 6: ["", `<v>${SECRET}</v>`] }, { root: "/AcroForm<</Fields[]/XFA 6 0 R>>" })],
];

test.each(REDACTED)("redacts %s", async (_, bytes, secret = SECRET, areas = [ZONE]) => {
  expect(everything(bytes)).toMatch(new RegExp(secret === "Kowalczyk" ? `About ${secret}` : secret));
  const { bytes: saved, warnings, after } = await save(new EditDocument(bytes), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas, term: "" } });
  expect(everything(saved)).not.toMatch(new RegExp(secret));
  expect(warnings.join(" ")).not.toContain("Still there");
  expect(texts(after).map(([, block]) => textOf(block))).toContain("NEIGHBOR");
});

test("the same words elsewhere are only taken out where the person agrees", async () => {
  const bytes = written(line("invoice"), {
    6: ["/Type/EmbeddedFile", "the invoice"], 7: "<</Type/Filespec/F(a.txt)/EF<</F 6 0 R>>>>", 8: ["", "var a = 'invoice'"], 9: "<</Type/Annot/Subtype/Link/Rect[50 290 200 330]/A<</S/URI/URI(https://example.com/invoice/123)>>>>",
    10: "<</Type/Annot/Subtype/Widget/FT/Tx/T(invoice_number)/DA(/F1 12 Tf 0 g)/V(my invoices)/Rect[50 500 250 520]>>", 11: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 5 0 R>>>>/Contents 12 0 R>>", 12: ["", line("Another invoice")], 2: "<</Type/Pages/Kids[3 0 R 11 0 R]/Count 2>>",
  }, { info: "/Title(One invoice)", page: "/Annots[9 0 R 10 0 R]", root: "/Names<</EmbeddedFiles<</Names[(a)7 0 R]>>>>/OpenAction<</S/JavaScript/JS 8 0 R>>/AcroForm<</Fields[10 0 R]/DR<</Font<</F1 5 0 R>>>>>>" });
  const pdf = new EditDocument(bytes), changes: Changes = { pages: { 0: { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [ZONE], term: "" } } }, values: {} };
  const traces = await pdf.traces(changes, {});
  expect(traces.filter(({ usual }) => usual).map(({ where }) => where)).toEqual(["The title of the document"]);
  expect(traces.filter(({ usual }) => !usual).map(({ where }) => where).sort()).toEqual(["A script", "An attached file", "The address of a link", "A form field", "The name of a form field", "The text of page 2"].sort());
  expect(traces.find(({ where }) => where === "A form field")).toMatchObject({ text: "my invoices", effect: expect.stringContaining("“invoices” contains “invoice”") });

  const few = await pdf.save(changes, {}), left = everything(few.bytes);
  for (const kept of ["https://example.com/invoice/123", "invoice_number", "my invoices", "the invoice", "Another invoice"]) expect(left).toContain(kept);
  expect(left).not.toContain("One invoice");
  for (const place of ["a script", "a form field", "an attached file", "the address of a link", "the name of a form field", "the text of page 2"]) expect(few.warnings.join("\n")).toContain(`Still there: ${place}`);
  expect(few.warnings.join(" ")).toContain("a.txt");

  const all = await pdf.save(changes, {}, traces.map(({ id }) => id)), clean = everything(all.bytes);
  expect(clean).not.toContain("invoice");
  expect(all.quiet.join(" ")).toContain("found no other copy");
});

const second = (content: string): Record<number, Part> => ({ 2: "<</Type/Pages/Kids[3 0 R 11 0 R]/Count 2>>", 11: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 5 0 R>>>>/Contents 12 0 R>>", 12: ["", content] });
test.each<[string, Uint8Array, RegExp]>([
  ["a very common word with a capital, on another page", written(line("The"), second(line("The end"))), /only ordinary words/],
  ["a very common word that starts a line", written(line("The Kowalczyk"), second(line("The end")), { info: "/Title(Kowalczyks)" }), /“Kowalczyk”[^]*Not searched[^]*ordinary words/],
  ["a short word on another page", written(line("of"), second(line("One of them"))), /only ordinary words/],
  ["a word that starts the zone on another page", written(line("Kim wrote"), second(line("Ask Kim"))), /“Kim” \(page 2\)/],
  ["words in a mask, when the same ones are read twice on a page", written(`/G0 gs ${line(SECRET)}`, { ...second(line(SECRET) + line(`Again ${SECRET}`, 500)), 6: [`/Type/XObject/Subtype/Form/BBox[0 0 600 800]/Group<</S/Transparency/CS/DeviceGray>>/Resources ${HELVETICA}`, line(SECRET, 100)] }, { resources: "/ExtGState<</G0<</SMask<</S/Luminosity/G 6 0 R>>>>>>" }), /Still there: words drawn outside the text of the pages/],
  ["a stamp on another place", written(line(SECRET), { 8: "<</Type/Annot/Subtype/Stamp/Rect[50 500 250 520]/AP<</N 9 0 R>>>>", 9: look }, { page: "/Annots[8 0 R]" }), /Still there: words drawn outside the text of the pages/],
  ["a longer word on another page", written(line("Zorgblatt"), second(line("Two Zorgblatts"))), /Still there: the text of page 2 \(Two Zorgblatts\)/],
  ["a longer word made from a name that starts the zone", written(line("DUPONT Marie"), {}, { info: "/Keywords(dupont-marie, mdupont)" }), /Still there: the keywords of the document \(.*mdupont\)/],
  ["a word that is in many longer ones", written(line("Total"), second(Array.from({ length: 30 }, (_, index) => line(`Totals${index}x`, 780 - 20 * index)).join(""))), /“Total” is also inside longer words in 30 places/],
  ["the address of a link with coded letters", written(line("Zo\xe9 Dupr\xe9"), { 8: "<</Type/Annot/Subtype/Link/Rect[50 290 200 330]/A<</S/URI/URI(https://x.org/people/Dupr%C3%A9)>>>>" }, { page: "/Annots[8 0 R]" }), /Still there: the address of a link/],
  ["the address of a link with spaces and no accents", written(line("Zo\xe9 Dupr\xe9"), { 8: "<</Type/Annot/Subtype/Link/Rect[50 290 200 330]/A<</S/URI/URI(https://x.org/?n=zoe+dupre)>>>>" }, { page: "/Annots[8 0 R]" }), /Still there: the address of a link/],
  ["an amount on another page", written(line("90 000 \x80"), second(line("was 90,000 last year"))), /Still there: the text of page 2 \(was 90,000 last year\)/],
  ["a name in small letters", written(line("sent to kowalczyk"), second(line("kowalczyk agrees")), { info: "/Title(kowalczyk file)" }), /Still there: the title of the document \(kowalczyk file\)[^]*“kowalczyk” \(page 2\)/],
  ["a name without its accents", written(line("Zo\xe9 Dupr\xe9"), {}, { info: "/Title(CV zoe-dupre)" }), /Still there: the title of the document \(CV zoe-dupre\)/],
  ["a name with the other apostrophe", written(line("James O'Brien"), second(line("Mr. O\x92BRIEN accepts"))), /Still there: the text of page 2 \(Mr\. O’BRIEN accepts\)/],
  ["the name of an email address", written(line("zed.kay@x.fr"), {}, { info: "/Title(Files of zed_kay)" }), /Still there: the title of the document \(Files of zed_kay\)/],
  ["a name whose apostrophe is left out", written(line("O'Brien"), {}, { info: "/Title(CV obrien)" }), /Still there: the title of the document \(CV obrien\)/],
  ["a plate without its hyphens", written(line("AB-123-CD"), {}, { info: "/Title(Car AB123CD)" }), /Still there: the title of the document \(Car AB123CD\)/],
  ["the first word of the second line, when the zone cuts both", written(line("Notes and many more words here", 712) + line("Duval and many more words here", 694), {}, { info: "/Title(About Duval)" }), /Still there: the title of the document \(About Duval\)/],
  ["an ordinary word in small letters", written(line("a report on sales"), second(["one report", "two report", "the report", "sales report"].map((text, index) => line(text, 700 - 30 * index)).join(""))), /“sales” \(page 2\)[^]*Not searched[^]*ordinary words/],
  ["single letters", written(line("A")), /only single letters/i],
  ["a simple shape across the zone", written("50 700 400 15 re f "), /1 simple shape .* stays whole/],
])("never says that nothing is left with %s", async (_, bytes, told) => {
  const { notes, warnings, details } = await save(new EditDocument(bytes), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [ZONE], term: "" } });
  expect([...warnings, ...notes, ...details].join("\n")).toMatch(told);
  expect(notes.join("\n")).not.toContain("found no other copy");
});

// Two ways to write the same thing. One is under the zone, the other is the title of the document, then the other way around.
const ALIKE: [string, string][] = [
  ["Zoé", "Zoe"], ["Noé", "NOE"], ["Weiß", "Weiss"], ["Strauß", "STRAUSS"], ["Müller", "Mueller"], ["Lebœuf", "Leboeuf"], ["Sørensen", "Soerensen"], ["Sørensen", "Sorensen"], ["Håkansson", "Haakansson"], ["Kjær", "Kjaer"], ["Wałęsa", "Walesa"], ["Yıldız", "YILDIZ"], ["DEMİR", "Demir"],
  ...["‐", "‑", "–", "\u2014", "−", " - ", " – ", " ", ""].map((dash): [string, string] => ["Dupré-Martin", `Dupré${dash}Martin`]), ...["’", "´", "ʻ", "ʼ", "`", " "].map((mark): [string, string] => ["O'Neil", `O${mark}Neil`]),
  ["McDonald", "Mc Donald"], ["El-Amrani", "Elamrani"], ["06 12 34 56 78", "06·12·34·56·78"], ["0612345678", "٠٦١٢٣٤٥٦٧٨"], ["Schwarzkopf", "Schwarz\u2060kopf"], ["Pascal", "P\u0430sc\u0430l"], ["Novak", "\u039dovak"], ["Moulin", "ᴍᴏᴜʟɪɴ"], ["Pascal Moulin", "P a s c a l M o u l i n"],
];
test.each(ALIKE.flatMap(([one, other]) => [[one, other], [other, one]]))("“%s” under the zone finds “%s”", async (term, other) => {
  const bytes = written(line("X"), {}, { info: `/Title<FEFF${[...`File ${other} end`].map((letter) => letter.charCodeAt(0).toString(16).padStart(4, "0")).join("")}>` });
  const pdf = new EditDocument(bytes), traces = await pdf.traces({ pages: { 0: { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [ZONE], term } } }, values: {} }, {});
  expect(traces.map(({ where }) => where)).toEqual(["The title of the document"]);
});
test.each([["Together", "sent to get here"], ["Zorg", "Zo rg"], ["Сара", "Capa"], ["The", "The end"]])("“%s” under the zone does not find “%s”", async (term, other) => {
  const { sure, maybe } = wordsOf([term], [], () => false);
  const document = openPdf(written(line("X"), {}, { info: `/Title(${other})` }));
  expect([...search(document, { sure, maybe, hasOrdinary: false }, () => false).traces]).toEqual([]);
});

/** Where some words are drawn, whatever the order of their letters: a zone on each line. */
function placesOf(page: mupdf.PDFPage, words: string): Box[] {
  const key = (text: string) => [...text.normalize("NFKD").replace(/[^\p{L}]/gu, "")].sort().join(""), zones: Rect[] = [];
  for (const options of ["preserve-whitespace,ignore-actualtext", "preserve-whitespace"]) {
    const letters: [string, Rect][] = [];
    page.toStructuredText(options).walk({ onChar(letter, _origin, _font, _size, [x0, y0, x1, y1, x2, y2, x3, y3]) { if (/\p{L}|\p{M}|\s/u.test(letter)) letters.push([letter, [Math.min(x0, x1, x2, x3), Math.min(y0, y1, y2, y3), Math.max(x0, x1, x2, x3), Math.max(y0, y1, y2, y3)]]); } });
    for (let from = 0; from < letters.length && !zones.length; from++) for (let to = from + 1; to <= Math.min(letters.length, from + words.length + 6) && !zones.length; to++) {
      if (letters[from - 1]?.[0].trim() || letters[to]?.[0].trim() || key(letters.slice(from, to).map(([letter]) => letter).join("")) !== key(words)) continue;
      for (const [letter, [x0, y0, x1, y1]] of letters.slice(from, to)) {
        if (!letter.trim()) continue;
        const line = zones.find((zone) => y0 < zone[3] - 2 && zone[1] < y1 - 2);
        if (line) line.splice(0, 4, Math.min(line[0], x0), Math.min(line[1], y0), Math.max(line[2], x1), Math.max(line[3], y1)); else zones.push([x0, y0, x1, y1]);
      }
    }
  }
  if (!zones.length) throw new Error(`${words} is not on the page`);
  return zones.map(([x0, y0, x1, y1]) => ({ x: x0 + 0.2, y: y0 + 0.15 * (y1 - y0), w: x1 - x0 - 0.4, h: 0.7 * (y1 - y0) }));
}

const SCRIPTS: [string, string][] = [["hebrew", "משה כהן"], ["hebrewpoints", "שָׂרָה לֵוִי"], ["arabicjust", "عبد الرحمن"], ["arabic", "محمد الخطيب"], ["hindi", "प्रिया शर्मा"], ["urdu", "احمد علی"], ["thai", "สมชาย ใจดี"]];
test.each(SCRIPTS)("%s: a name under a zone is read, and found on the other page and in the title", async (name, words) => {
  const bytes = sample(`scripts/${name}`), areas = placesOf(openPdf(bytes).loadPage(0), words);
  const { bytes: saved, warnings } = await save(new EditDocument(bytes), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas, term: "" } });
  expect(openPdf(bytes).getMetaData("info:Title")).toContain(words);
  expect(openPdf(saved).getMetaData("info:Title")).not.toContain(words);
  expect(warnings.join("\n")).toMatch(/Still there: the text of page 2/);
  expect(warnings.join("\n")).not.toContain("could not be read for certain");
  // The same words, typed by the person.
  const found = (file: Uint8Array) => { const pdf = new EditDocument(file); return pdf.sizes.flatMap((_, page) => pdf.find(page, words).found.map(({ areas: own }) => ({ page, areas: own }))); }, typed = found(bytes);
  expect(new Set(typed.map(({ page }) => page))).toEqual(new Set([0, 1]));
  const again = await new EditDocument(bytes).save({ pages: Object.fromEntries(typed.map(({ page, areas: own }, index) => [page, { [`zone${index}`]: { kind: "redact" as const, texts: [], under: "", pictures: [], areas: own, term: words } }])), values: {} }, {});
  expect(found(again.bytes)).toEqual([]);
  const pages = search(openPdf(bytes), wordsOf([], [words], () => false), () => false).traces.map(({ where }) => where);
  expect(pages).toEqual(expect.arrayContaining(["The title of the document", "The text of page 1", "The text of page 2"]));
});

/** A line in letters whose codes say something else, or nothing. */
const coded = (codes: string, info: string): Uint8Array => written(`BT /F2 20 Tf 1 0 0 1 50 700 Tm (ABCDE) Tj ET\n`, {
  7: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/ToUnicode 8 0 R/FirstChar 65/LastChar 69/Widths[600 600 600 600 600]>>",
  8: ["", `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def 1 begincodespacerange <00> <FF> endcodespacerange 5 beginbfchar ${codes.split(" ").map((code, index) => `<${(65 + index).toString(16)}> <${code}>`).join(" ")} endbfchar endcmap end end`],
  3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 5 0 R/F2 7 0 R>>>>/Contents 4 0 R>>`,
}, { info });
test.each([["without a code", "FFFD FFFD FFFD FFFD FFFD"], ["with a private code", "E001 E002 E003 E004 E005"], ["in a script that joins, without what they stand for", "092A 094D 0930 093F 092F"]])("letters %s are never said to be nowhere else", async (_, codes) => {
  const { warnings, notes } = await save(new EditDocument(coded(codes, "/Title(Kowalczyk)")), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [ZONE], term: "" } });
  expect(warnings.join("\n")).toMatch(/could not be read for certain[^]*may have been missed[^]*Find words[^]*title[^]*Remove metadata/);
  expect(notes.join("\n")).not.toMatch(/no other copy|only single letters/);
});

test.each([["Rose", "Ros\xe9 wine and rose garden of Rose", "Ros\xe9 wine and rose garden of"], ["Marin", "Mar-in and Marin", "Mar-in and"], ["Kowalczyk", "KOWALCZYK, kowalczyk", ", kowalczyk"]])("only the exact copies of “%s” go without a question", async (words, title, left) => {
  const bytes = written(line(words), {}, { info: `/Title(${title})` }), { bytes: saved, warnings } = await save(new EditDocument(bytes), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [ZONE], term: "" } });
  expect(openPdf(saved).getMetaData("info:Title")!.trim()).toBe(left);
  expect(warnings.join("\n")).toContain("Still there: the title of the document");
});

test.each(["vertical", "rotated", "slanted"])("%s: a part of a turned line can be redacted, and the rest does not move", async (name) => {
  const bytes = sample(`scripts/${name}`), pdf = new EditDocument(bytes), page = openPdf(bytes).loadPage(0), letters: [string, number, number][] = [];
  page.toStructuredText("").walk({ onChar(letter, [x, y]) { letters.push([letter, x, y]); } });
  const line = letters.slice(0, 32), [x0, y0, x1, y1] = [Math.min(...line.map(([, x]) => x)), Math.min(...line.map(([, , y]) => y)), Math.max(...line.map(([, x]) => x)), Math.max(...line.map(([, , y]) => y))];
  for (let from = 0.1; from < 0.8; from += 0.07) {
    const { bytes: saved } = await save(pdf, { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [{ x: x0 - 12, y: y0 + from * (y1 - y0), w: x1 - x0 + 24, h: 0.23 * (y1 - y0) }], term: "" } });
    openPdf(saved).loadPage(0).toStructuredText("").walk({ onChar(letter, [x, y]) { if (letter.trim()) expect(letters.some(([other, left, top]) => other === letter && Math.hypot(left - x, top - y) < 0.3), `${letter} at ${x} ${y}`).toBe(true); } });
  }
});

const FIXTURES = ["chrome", "columns", "invoice", "latex", "libreoffice", "macos", "report", "slides"];
/** The lines of a page as MuPDF reads them, with their zones. */
function linesOf(page: mupdf.PDFPage): { text: string; box: Box }[] {
  const lines: { text: string; box: Box }[] = [];
  let text = "", x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  page.toStructuredText("").walk({
    beginLine() { text = ""; [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]; },
    onChar(letter, _origin, _font, _size, quad) { text += letter; if (letter.trim()) [x0, y0, x1, y1] = [Math.min(x0, quad[0], quad[4]), Math.min(y0, quad[1], quad[3]), Math.max(x1, quad[2], quad[6]), Math.max(y1, quad[5], quad[7])]; },
    endLine() { if (text.trim()) lines.push({ text, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } }); },
  });
  return lines;
}
const split = (text: string): string[] => text.normalize("NFKC").match(/\p{L}+|\d{2,}/gu) ?? []; // without the marks of notes, which are above their line

test.each(FIXTURES)("%s: the words under a zone are read as they are written", (name) => {
  const page = openPdf(sample(name)).loadPage(0), wrong: string[] = [];
  for (const { text, box: { x, y, w, h } } of linesOf(page)) {
    if (w < h) continue; // turned
    const middle = y + h / 2, read = linesUnder(page, [[x - 0.5, middle - 0.2 * h, x + w + 0.5, middle + 0.2 * h]]).flatMap(split);
    for (const word of split(text)) if (!read.includes(word)) wrong.push(`${word} in ${read.join(" ")}`);
  }
  expect(wrong).toEqual([]);
});

test.each(FIXTURES)("%s: each word under a zone is removed elsewhere, or announced", async (name) => {
  const bytes = sample(name), document = openPdf(bytes), lines = linesOf(document.loadPage(0)), others = Array.from({ length: document.countPages() - 1 }, (_, index) => ({ place: new RegExp(`page ${index + 2}\\b|pages [\\d, and]*\\b${index + 2}\\b|other places|longer words`), text: document.loadPage(index + 1).toStructuredText("").asText() }));
  const names = split(document.getMetaData("info:Author") ?? "").map((word) => word.replace(/\W/g, "")), wrong: string[] = [];
  const isIn = (text: string, word: string) => split(text).map((other) => other.replace(/^\P{L}+|\P{L}+$/gu, "")).includes(word);
  for (const { text, box } of lines.filter((one, index) => names.some((part) => part && one.text.includes(part)) || index % Math.ceil(lines.length / 6) === 0)) {
    const { bytes: saved, warnings } = await save(new EditDocument(bytes), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [box], term: "" } }), after = openPdf(saved), told = warnings.join("\n");
    for (const word of split(text).map((part) => part.replace(/^\P{L}+|\P{L}+$/gu, "")).filter((part) => /^\p{Lu}\p{L}{2,}$/u.test(part) && !COMMON.has(part.toLowerCase()))) {
      for (const key of ["Title", "Author", "Subject", "Keywords"]) if (isIn(after.getMetaData(`info:${key}`) ?? "", word) && !/of the document|other places/.test(told)) wrong.push(`${word} in ${key}`);
      for (const { place, text: other } of others) if (isIn(other, word) && !place.test(told)) wrong.push(`${word} on ${place.source}`);
    }
  }
  expect(wrong).toEqual([]);
});

test.each(["chrome", "latex", "libreoffice"])("%s: what is left of a line does not move", async (name) => {
  const pdf = new EditDocument(sample(name)), { width, height } = pdf.sizes[0]!, zone = { x: Math.round(0.3 * width), y: Math.round(0.2 * height), w: 150, h: 60 };
  const { bytes } = await save(pdf, { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [zone], term: "" } });
  const places = (file: Uint8Array): Set<string> => { const found = new Set<string>(); openPdf(file).loadPage(0).toStructuredText("").walk({ onChar: (letter, [x, y]) => { if (letter.trim()) found.add(`${letter} ${x.toFixed(0)} ${y.toFixed(0)}`); } }); return found; };
  const before = places(sample(name)), after = places(bytes);
  expect(before.size - after.size).toBeGreaterThan(10);
  expect([...after].filter((place) => !before.has(place))).toEqual([]);
});

test("a page that shares its fonts and drawings with another one leaves it whole", async () => {
  const shared = "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources 6 0 R/Contents 4 0 R>>", form: Part = [`/Type/XObject/Subtype/Form/BBox[0 0 600 800]/Resources 6 0 R`, line("Secret one")];
  const bytes = written("/X1 Do ", { 2: "<</Type/Pages/Kids[3 0 R 7 0 R]/Count 2>>", 3: shared, 6: "<</Font<</F1 5 0 R>>/XObject<</X1 8 0 R>>/ExtGState<</G<</Font[5 0 R 12]>>>>>>", 7: shared, 8: form });
  const { after } = await save(new EditDocument(bytes), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [ZONE], term: "" } });
  expect([0, 1].map((page) => texts(after, page).map(([, block]) => textOf(block)).sort())).toEqual([["NEIGHBOR"], ["NEIGHBOR", "Secret one"]]);
});

test("says when a drawing stays whole under the black", async () => {
  const curve = `50 700 m ${Array.from({ length: 20 }, (_, index) => `${60 + 20 * index} ${700 + 10 * (index % 2)} l`).join(" ")} S `;
  const { notes, warnings } = await save(new EditDocument(written(curve)), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [ZONE], term: "" } });
  expect(warnings.join(" ")).toContain("A drawing crosses the edge of a zone");
  expect(notes.join(" ")).toContain("nothing else was searched");
});

test("says on which other pages a picture under a zone stays whole", async () => {
  const drawn = "q 600 0 0 800 0 0 cm /X1 Do Q ", next = (number: number) => `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</XObject<</X1 6 0 R>>>>/Contents ${number} 0 R>>`;
  const bytes = written(drawn, { 2: "<</Type/Pages/Kids[3 0 R 7 0 R 9 0 R]/Count 3>>", 6: ["/Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8", "w"], 7: next(8), 8: ["", drawn], 9: next(10), 10: ["", "0 0 5 5 re f"] }, { resources: "/XObject<</X1 6 0 R>>" });
  const { notes, warnings } = await save(new EditDocument(bytes), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [ZONE], term: "" } });
  expect(notes.join(" ")).not.toContain("Removed for good");
  expect(warnings.join(" ")).toContain("The same picture as under the black on page 1 is also on page 2.");
});

const PIXELS = "SECRETPIXELS", IMAGE: Part = ["/Type/XObject/Subtype/Image/Width 12/Height 10/ColorSpace/DeviceGray/BitsPerComponent 8", PIXELS.repeat(10)], IMAGE_ZONE = { x: 45, y: 95, w: 65, h: 110 }, PLACED = "q 120 0 0 100 50 600 cm /X1 Do Q ";
const LISTED = "/Resources 13 0 R", FORM = (keys: string, content: string): Part => [`/Type/XObject/Subtype/Form/BBox[0 0 600 800]${keys}`, content];
/** Two pages, with the picture on the first one. The list of the resources is the object 13. */
const listing = (parts: Record<number, Part>, first = PLACED): Uint8Array => written(first, {
  2: "<</Type/Pages/Kids[3 0 R 11 0 R]/Count 2>>", 3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]${LISTED}/Contents 4 0 R>>`, 6: IMAGE, 11: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<<>>/Contents 12 0 R>>", 12: ["", "0 0 5 5 re f"], 13: "<</Font<</F1 5 0 R>>/XObject<</X1 6 0 R/X2 7 0 R>>/Pattern<</P1 8 0 R>>/ExtGState<</G1 9 0 R>>>>",
  7: FORM("", "0 0 9 9 re f"), 8: "null", 9: "null", ...parts,
});
const LISTINGS: [string, Uint8Array][] = [
  ["the list is shared by the pages", listing({ 11: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]${LISTED}/Contents 12 0 R>>` })],
  ["the list is above the pages", listing({ 2: `<</Type/Pages/Kids[3 0 R 11 0 R]/Count 2${LISTED}>>`, 3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 4 0 R>>", 11: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 12 0 R>>" })],
  ["a drawing of the next page has the list", listing({ 11: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</XObject<</Y 14 0 R>>>>/Contents 12 0 R>>", 12: ["", "/Y Do"], 14: FORM(LISTED, "0 0 5 5 re f") })],
  ["a pattern of the next page has the list", listing({ 11: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Pattern<</Y 14 0 R>>>>/Contents 12 0 R>>", 12: ["", "/Pattern cs /Y scn 0 0 99 99 re f"], 14: [`/Type/Pattern/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 9 9]/XStep 9/YStep 9${LISTED}`, "0 0 5 5 re f"] })],
  ["a stamp of the next page has the list", listing({ 11: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<<>>/Contents 12 0 R/Annots[15 0 R]>>", 14: FORM(LISTED, "0 0 5 5 re f"), 15: "<</Type/Annot/Subtype/Stamp/Rect[300 300 400 400]/AP<</N 14 0 R>>>>" })],
  ["a stamp has a drawing that names itself and the list", listing({ 7: FORM(LISTED, "0 0 9 9 re f"), 11: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]${LISTED}/Contents 12 0 R/Annots[15 0 R]>>`, 13: "<</Font<</F1 5 0 R>>/XObject<</X2 7 0 R/X1 6 0 R>>>>", 14: FORM("/Resources<</XObject<</X2 7 0 R>>>>", "/X2 Do"), 15: "<</Type/Annot/Subtype/Stamp/Rect[300 300 400 400]/AP<</N 14 0 R>>>>" })],
  ...["P", "Parent"].map((name): [string, Uint8Array] => [`the pages share it and call the picture ${name}`, listing({ 11: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]${LISTED}/Contents 12 0 R>>`, 13: `<</Font<</F1 5 0 R>>/XObject<</${name} 6 0 R>>>>` }, PLACED.replace("X1", name))]),
  ["the picture is in a drawing that both pages list", listing({ 7: FORM("/Resources<</XObject<</X1 6 0 R>>>>", PLACED), 13: "<</Font<</F1 5 0 R>>/XObject<</X2 7 0 R>>>>", 11: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]${LISTED}/Contents 12 0 R>>` }, "/X2 Do ")],
];
test.each([...LISTINGS, ["the page has its own list", listing({})] as const])("a picture deleted without a box leaves the file when %s", async (_, bytes) => {
  const editor = new EditDocument(bytes), [id] = Object.entries(editor.page(0).objects).find(([, object]) => object.kind === "picture")!;
  const { bytes: saved, after } = await save(editor, { [id]: null });
  expect(everything(saved)).not.toContain("PIXELS");
  expect(after.page(0).objects).toMatchObject({ "text:0": { kind: "text" } });
});

const BOXED: RedactObject = { kind: "redact", texts: [], under: "", pictures: [], areas: [IMAGE_ZONE], term: "" };
test.each<[string, (picture: PictureObject) => PictureObject | null, PageChanges]>([
  ["deleted under a box", () => null, { zone: BOXED }], ["replaced", (picture) => ({ ...picture, image: "new" }), {}], ["replaced under a box", (picture) => ({ ...picture, image: "new" }), { zone: BOXED }],
])("a picture of a list that pages share leaves the file when it is %s", async (_, change, more) => {
  const editor = new EditDocument(LISTINGS[0]![1]), [id, picture] = Object.entries(editor.page(0).objects).find((entry): entry is [string, PictureObject] => entry[1].kind === "picture")!;
  const other = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 4, 4], false);
  other.clear(200);
  const { bytes } = await save(editor, { [id]: change(picture), ...more }, {}, { new: other.asPNG().slice() });
  expect(everything(bytes)).not.toContain("PIXELS");
});

test("the invisible words of a scan leave with it, and only them", async () => {
  const editor = new EditDocument(listing({}, `${PLACED}BT /F1 12 Tf 3 Tr 60 650 Td (${SECRET}) Tj 0 -400 Td (FARAWAY) Tj 0 Tr 0 400 Td (SEEN) Tj ET `));
  const { bytes } = await save(editor, { "picture:0": null }), other = await save(editor, { "text:0": null });
  expect(everything(bytes)).not.toContain(SECRET);
  for (const word of ["FARAWAY", "SEEN", "NEIGHBOR"]) expect(everything(bytes)).toContain(word);
  expect(everything(other.bytes)).toContain(SECRET);
});

test("words deleted from a drawing leave the file when pages share its list", async () => {
  const editor = new EditDocument(listing({ 7: FORM("", line(SECRET)), 11: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]${LISTED}/Contents 12 0 R>>` }, "/X2 Do ")), [id] = Object.entries(editor.page(0).objects).find(([, object]) => object.kind === "text" && object.fragments.some(({ text }) => text.includes(SECRET)))!;
  expect(everything((await save(editor, { [id]: null })).bytes)).not.toContain(SECRET);
});

const CROPPED = "q 400 600 60 100 re W n 120 0 0 100 340 600 cm /X1 Do Q ";
test.each([
  ["on another page", listing({ 11: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]${LISTED}/Contents 12 0 R>>`, 12: ["", CROPPED] }), 2], ["on the same page", listing({}, PLACED + CROPPED), 1],
  ["on another page, from another object with the same bytes", listing({ 11: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</XObject<</X1 14 0 R>>>>/Contents 12 0 R>>", 12: ["", CROPPED], 14: IMAGE }), 2],
] as [string, Uint8Array, number][])("the same picture cropped %s is told, since the covered part is still in the file", async (_, bytes, page) => {
  const { bytes: saved, notes, warnings } = await save(new EditDocument(bytes), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [IMAGE_ZONE], term: "" } });
  expect(everything(saved)).toContain(PIXELS);
  expect(warnings.join()).toContain(`The same picture as under the black on page 1 is also cropped on page ${page}.`);
  expect(notes.join(" ")).not.toContain("Removed for good");
});

const MASK = "/Group<</S/Transparency/CS/DeviceGray>>", OWN = "/Resources<</XObject<</X1 6 0 R>>>>", MASKED = "q /G1 gs 0 0 600 800 re f Q ", G1 = "/ExtGState<</G1<</SMask<</S/Luminosity/G 14 0 R>>>>>>";
/** Two pages: the first one draws through a mask. */
const masked = (parts: Record<number, Part>, first = MASKED) => listing({ 13: `<</Font<</F1 5 0 R>>/XObject<</X2 7 0 R/X1 6 0 R>>${G1}>>`, 14: FORM(`${MASK}${OWN}`, PLACED), ...parts }, first);
test.each<[string, Uint8Array]>([
  ["in the mask", masked({})],
  ["in a drawing of the mask", masked({ 14: FORM(`${MASK}/Resources<</XObject<</X1 16 0 R>>>>`, "/X1 Do"), 16: FORM(OWN, PLACED) })],
  ["in the mask of a mask", masked({ 14: FORM(`${MASK}/Resources<<${G1.replaceAll("14", "16")}>>`, MASKED), 16: FORM(`${MASK}${OWN}`, PLACED) })],
  ["in the mask that a drawing chooses", masked({ 7: FORM(`/Resources<<${G1}>>`, MASKED) }, "/X2 Do ")],
  ["in a mask that is chosen at two places", masked({}, `${MASKED}q 1 0 0 1 0 -300 cm /G1 gs 0 0 600 800 re f Q `)],
  ["seen through a mask", masked({ 14: FORM(MASK, "1 g 0 0 600 800 re f") }, PLACED.replace("q ", "q /G1 gs "))],
  ["in a mask, with the words of it", masked({ 14: FORM(`${MASK}/Resources<</Font<</F1 5 0 R>>/XObject<</X1 6 0 R>>>>`, `${PLACED}BT /F1 12 Tf 60 650 Td (SECRETPIXELS) Tj ET`) })],
])("a covered picture goes away %s", async (_, bytes) => {
  const { bytes: saved, notes, warnings } = await save(new EditDocument(bytes), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [IMAGE_ZONE], term: "" } });
  expect(everything(saved)).not.toContain(PIXELS);
  expect(everything(saved)).toContain("PIXELS");
  expect([warnings, notes[0]]).toEqual([[], expect.stringContaining("Removed for good")]);
});

test("a mask cut on a page stays whole on the next one, and around the box", async () => {
  const bytes = masked({ 7: FORM(`/Resources<<${G1}>>`, MASKED), 11: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]${LISTED}/Contents 12 0 R>>`, 12: ["", "/X2 Do"] }, "/X2 Do ");
  const { bytes: saved } = await save(new EditDocument(bytes), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [IMAGE_ZONE], term: "" } });
  const look = (file: Uint8Array, page: number) => { const pixmap = openPdf(file).loadPage(page).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray), all = pixmap.getPixels(); return (x: number, y: number) => all[y * pixmap.getStride() + x]!; };
  const [before, after, next, same] = [look(bytes, 0), look(saved, 0), look(bytes, 1), look(saved, 1)], points = Array.from({ length: 20 }, (_, index) => [52 + 6 * index, 105 + 4 * index] as const);
  expect(points.map(([x, y]) => same(x, y))).toEqual(points.map(([x, y]) => next(x, y)));
  const outside = points.filter(([x]) => x > 125);
  expect(outside.length).toBeGreaterThan(3);
  expect(outside.map(([x, y]) => after(x, y))).toEqual(outside.map(([x, y]) => before(x, y)));
  expect(new Set(points.map(([x, y]) => next(x, y))).size).toBeGreaterThan(3);
});

test.each<[string, PageChanges]>([["a picture is deleted", { "picture:0": null }], ["a box is drawn", { zone: BOXED }]])("a drawing whose own list lacks its picture keeps it on the next page when %s", async (_, changes) => {
  const bytes = listing({ 7: FORM("/Resources<</Font<</F1 5 0 R>>>>", PLACED), 11: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]${LISTED}/Contents 12 0 R>>`, 12: ["", "/X2 Do"] }), look = (file: Uint8Array) => Buffer.from(openPdf(file).loadPage(1).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray).getPixels());
  expect(look((await save(new EditDocument(bytes), changes)).bytes).equals(look(bytes))).toBe(true);
  expect(new Set(look(bytes)).size).toBeGreaterThan(5);
});

const STAMPED = (look: Part, more: Record<number, Part> = {}, kind = "/Subtype/Stamp") => listing({ 11: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<<>>/Contents 12 0 R/Annots[15 0 R]>>", 14: look, 15: `<</Type/Annot${kind}/Rect[300 300 400 400]/AP<</N 14 0 R>>>>`, ...more });
const INLINE = `q 120 0 0 100 50 600 cm BI /W 12 /H 10 /CS /G /BPC 8 /F /AHx ID ${Buffer.from(PIXELS.repeat(10)).toString("hex")}> EI Q `, SECOND = (keys: string) => `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<<${keys}>>/Contents 12 0 R>>`, WITH = "/XObject<</X1 6 0 R>>", GRAY = (keys: string): Part => [`${IMAGE[0]}${keys}`, "w".repeat(120)];
const savedUnder = (bytes: Uint8Array) => save(new EditDocument(bytes), { zone: BOXED });
test.each<[where: string, bytes: Uint8Array]>([
  ["in a stamp or comment on page 2", STAMPED(FORM(OWN, PLACED))], ["in a stamp or comment on page 2", STAMPED(FORM("/Resources<</XObject<</X1 16 0 R>>>>", PLACED), { 16: IMAGE })], ["in a stamp or comment on page 2", STAMPED(FORM(OWN, PLACED), {}, "/Subtype/Stamp/F 2")],
  ["in a form field on page 2", STAMPED(FORM(OWN, PLACED), {}, "/Subtype/Widget/FT/Btn/Ff 65536/T(photo)")], ["in a form field on page 2", STAMPED(FORM("", "0 0 5 5 re f"), { 16: FORM(OWN, PLACED) }, "/Subtype/Widget/FT/Btn/Ff 65536/T(photo)/MK<</I 16 0 R>>")],
  ["in a pattern on page 2", listing({ 11: SECOND("/Pattern<</Y 14 0 R>>"), 12: ["", "/Pattern cs /Y scn 0 0 600 800 re f"], 14: [`/Type/Pattern/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 600 800]/XStep 600/YStep 800${OWN}`, PLACED] })],
  ["on page 2", listing({ 11: SECOND(""), 12: ["", INLINE] })], ["on page 2", listing({ 11: SECOND(WITH), 12: ["", PLACED] }, INLINE)],
  ["as the mask of a picture on page 2", listing({ 11: SECOND("/XObject<</X1 14 0 R>>"), 12: ["", PLACED], 14: GRAY("/SMask 6 0 R") })],
  ["as another version of a picture on page 2", listing({ 11: SECOND("/XObject<</X1 14 0 R>>"), 12: ["", PLACED], 14: GRAY("/Alternates[<</Image 6 0 R>>]") })],
  ["in a soft mask on page 2", masked({ 11: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]${LISTED}/Contents 12 0 R>>`, 12: ["", MASKED] })],
  ["on page 2", listing({ 6: GRAY("/SMask 14 0 R"), 11: SECOND("/XObject<</X1 14 0 R>>"), 12: ["", PLACED], 14: IMAGE })],
])("a covered picture that is still %s is told", async (where, bytes) => {
  const { notes, warnings } = await savedUnder(bytes);
  expect(warnings).toEqual([where === "on page 2" ? "The same picture as under the black on page 1 is also on page 2. Look at page 2 before you share this file: what you still see there was not removed." : expect.stringContaining(`The picture under the black on page 1 is still in the file with what you covered: ${where}. You may not see it`)]);
  expect(notes.join(" ")).not.toContain("Removed for good");
});

const VARIED: Part = [IMAGE[0]!, "Aq7Lw!pZ2m#".repeat(11).slice(0, 120)], NEXT = { 11: SECOND("/XObject<</X1 16 0 R>>"), 12: ["", PLACED] as Part };
test.each<[string, Uint8Array, string[]]>([
  ["photos with the same mask", listing({ ...NEXT, 6: [`${IMAGE[0]}/SMask 14 0 R`, IMAGE[1]!], 14: VARIED, 16: GRAY("/SMask 14 0 R") }), []],
  ["photos with the same mask, in two objects", listing({ ...NEXT, 6: [`${IMAGE[0]}/SMask 14 0 R`, IMAGE[1]!], 14: VARIED, 16: GRAY("/SMask 17 0 R"), 17: VARIED }), []],
  ["plain colors with the same mask", listing({ ...NEXT, 6: GRAY("/SMask 14 0 R"), 14: VARIED, 16: [`${IMAGE[0]}/SMask 14 0 R`, "0".repeat(120)] }), ["as the mask of a picture on page 2"]],
  ...([["black where the box is, and red beside it", ("\0".repeat(6) + "P".repeat(6)).repeat(10), "as the mask of a picture on page 2"], ["black above and red below", "\0".repeat(60) + "P".repeat(60), "in a stamp or comment on page 2"]] as const).map(([name, layer, told]): [string, Uint8Array, string[]] => {
    const colors = (mask: number): Part => [`${IMAGE[0]}/SMask ${mask} 0 R`, layer];
    return [`a scan in layers whose words are in its mask, ${name}`, STAMPED(FORM("/Resources<</XObject<</X1 16 0 R>>>>", PLACED), { 6: colors(17), 16: colors(18), 17: VARIED, 18: VARIED }), [told]];
  }),
  ["a photo whose mask is a picture of the next page", listing({ ...NEXT, 6: [`${IMAGE[0]}/SMask 16 0 R`, IMAGE[1]!], 16: VARIED }), ["The same picture as under the black on page 1 is also on page 2"]],
])("a mask that is also on the next page, with %s", async (_, bytes, told) => {
  expect((await savedUnder(bytes)).warnings).toEqual(told.map((words) => expect.stringContaining(words)));
});

const BITS = Array.from({ length: 20 }, (_, index) => (index * 73 + 41) % 256), bits = (keys: string, flip: number): Part => [`/Type/XObject/Subtype/Image/Width 16/Height 10/BitsPerComponent 1${keys}`, String.fromCharCode(...BITS.map((byte) => byte ^ flip))], JPEG = (() => { const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, 48, 40], false); pixmap.getPixels().forEach((_, index, all) => { all[index] = 40 + ((index * 31) % 97); }); return pixmap.asJPEG(70, false).slice(); })();
const SIZED = "/Type/XObject/Subtype/Image/Width 48/Height 40/ColorSpace/DeviceGray/BitsPerComponent 8", unpacked = (by: number): Part => { const all = new mupdf.Image(JPEG).toPixmap().getPixels(); return [SIZED, String.fromCharCode(...all.map((tone, index) => Math.min(255, tone + (index % 2 ? by : -by))))]; };
test.each<[string, Part, Part, number]>([
  ["a stencil with the other sign", bits("/ColorSpace/DeviceGray", 0), bits("/ImageMask true", 0), 1], ["one bit for each dot, turned to its negative", bits("/ColorSpace/DeviceGray", 0), bits("/ColorSpace/DeviceGray", 255), 1], ["other dots of one bit", bits("/ColorSpace/DeviceGray", 0), bits("/ColorSpace/DeviceGray", 85), 0],
  ["the points of the photo, a few tones away", [`${SIZED}/Filter/DCTDecode`, String.fromCharCode(...JPEG)], unpacked(5), 1], ["points that are further away", [`${SIZED}/Filter/DCTDecode`, String.fromCharCode(...JPEG)], unpacked(20), 0], ["the same packing, a few tones away", unpacked(0), unpacked(5), 0],
])("a covered picture, when a stamp has %s", async (_, own, other, count) => {
  const { warnings } = await savedUnder(STAMPED(FORM("/Resources<</XObject<</X1 16 0 R>>>>", PLACED), { 6: own, 16: other }));
  expect(warnings).toHaveLength(count);
});

const DOT = { x: 62, y: 112, w: 15, h: 15 }; // the picture has dots of 10 points
test.each<[string, Uint8Array, number]>([
  ["the same", STAMPED(FORM(OWN, PLACED)), 1], ["the same, packed in another way", STAMPED(FORM("/Resources<</XObject<</X1 16 0 R>>>>", PLACED), { 16: [`${IMAGE[0]}/Filter/ASCIIHexDecode`, `${Buffer.from(IMAGE[1]!).toString("hex")}>`] }), 1],
  ["another", STAMPED(FORM("/Resources<</XObject<</X1 16 0 R>>>>", PLACED), { 16: GRAY("") }), 0], ["another with the same plain mask", STAMPED(FORM("/Resources<</XObject<</X1 16 0 R>>>>", PLACED), { 6: [`${IMAGE[0]}/SMask 17 0 R`, IMAGE[1]!], 16: GRAY("/SMask 17 0 R"), 17: [IMAGE[0]!, "\xff".repeat(120)] }), 0],
])("a box smaller than two dots of a picture, when a stamp has %s", async (_, bytes, count) => {
  const { warnings } = await save(new EditDocument(bytes), { zone: { ...BOXED, areas: [DOT] } });
  expect(warnings).toHaveLength(count);
});

test.each<[string, Uint8Array]>([
  ["a key of the catalog", listing({ 1: "<</Type/Catalog/Pages 2 0 R/Unusual<</Here[6 0 R]>>>>" })], ["the same bytes under a key of the catalog", listing({ 1: "<</Type/Catalog/Pages 2 0 R/Unusual 16 0 R>>", 16: IMAGE })],
  ["the private data of another page", listing({ 11: SECOND("").replace(">>/C", ">>/PieceInfo<</X<</Private 6 0 R>>>>/C") })], ["the thumbnail of another page", listing({ 11: SECOND("").replace(">>/C", ">>/Thumb 16 0 R/C"), 16: IMAGE })],
  ["a model page", listing({ 1: "<</Type/Catalog/Pages 2 0 R/Names<</Templates<</Names[(t) 16 0 R]>>>>>>", 16: `<</Type/Template/MediaBox[0 0 600 800]/Resources<<${WITH}>>/Contents 17 0 R>>`, 17: ["", PLACED] })],
  ["a model page, written in it", listing({ 1: "<</Type/Catalog/Pages 2 0 R/Names<</Templates<</Names[(t) 16 0 R]>>>>>>", 16: "<</Type/Template/MediaBox[0 0 600 800]/Contents 17 0 R>>", 17: ["", INLINE] })],
  ["its other version", listing({ 6: [`${IMAGE[0]}/Alternates[<</Image 16 0 R>>]`, IMAGE[1]!], 16: IMAGE, 1: "<</Type/Catalog/Pages 2 0 R/Unusual 16 0 R>>" })],
])("a covered picture leaves the file when nothing draws it and it is in %s", async (_, bytes) => {
  const { bytes: saved, notes, warnings } = await savedUnder(bytes);
  expect(everything(saved)).not.toContain(PIXELS);
  expect(everything(saved)).not.toContain(Buffer.from(PIXELS).toString("hex"));
  expect([warnings, notes[0]]).toEqual([[], expect.stringContaining("Removed for good")]);
});

test("the memory of a save is given back, with its pictures and its file", async () => {
  const large = 3000, bytes = savePdf(openPdf(listing({ 6: [`/Type/XObject/Subtype/Image/Width ${large}/Height ${large}/ColorSpace/DeviceGray/BitsPerComponent 8`, PIXELS.repeat((large * large) / PIXELS.length)] }))), editor = new EditDocument(bytes);
  const used = async (saves: number) => { for (let index = 0; index < saves; index++) await editor.save({ pages: { 0: { zone: BOXED } }, values: {} }, {}); return new mupdf.Buffer("").asUint8Array().buffer.byteLength; };
  const first = await used(3);
  expect(await used(20)).toBeLessThan(first + 20 * large * large); // the engine takes memory in large steps
});

test("a covered picture that cannot be read is never said to be gone", async () => {
  const { notes, warnings } = await savedUnder(listing({ 6: [`${IMAGE[0]}/Filter/JPXDecode`, "broken"] }));
  expect(warnings.join()).toContain("could not be read, so we could not check that it is gone");
  expect(notes.join(" ")).not.toContain("Removed for good");
});

test("a picture that saving made is still found with only some of what was covered", () => {
  const wide = Array.from({ length: 120 }, (_, index) => String.fromCharCode(33 + ((index * 37) % 90))).join(""), of = (data: string) => openPdf(listing({ 6: [IMAGE[0]!, data] })), touched = touchedOn(of(wide), 0, 0, [BOXED]), blank = (from: number, to: number) => [...wide].map((letter, index) => (index % 12 < 6 && index >= from && index < to ? "~" : letter)).join("");
  expect([wide, blank(0, 96), blank(0, 120), "~".repeat(120)].map((data) => leftIn(of(data), touched, { before: new Set(), clear: new Set() }).length)).toEqual([1, 1, 0, 0]);
});

test("a flat drawing that was under a box and moved is told as one that is seen", async () => {
  const under: InkObject = { kind: "ink", strokes: [[[50, 150], [100, 150]]], color: "#ff0000", width: 20, opacity: 1, content: false }, ink = { ...under, strokes: [[[50, 400], [100, 400]]] as InkObject["strokes"] };
  const { warnings } = await save(new EditDocument(written("")), { ink, zone: { ...BOXED, pictures: [{ page: 0, id: "ink", object: under, areas: BOXED.areas }] } });
  expect(warnings.join()).toContain("The drawing under the black on page 1 changed after you covered it. Look at page 1");
  expect(warnings.join()).not.toContain("cropped");
});

const WORDS_ON = `${PLACED}BT /F1 10 Tf 3 Tr 52 620 Td (${SECRET}) Tj ET `, GONE = "Removed for good: what was under the black box.", SEARCHED = `We searched the saved file for “${SECRET}” and found no other copy written this way.`, BAR = "The length of a black bar still shows how long the words were.";
test.each<[string, Uint8Array, Box, number, string[], string[]]>([
  ["a logo", listing({}), IMAGE_ZONE, 0, [GONE], [IDENTICAL]],
  ["a scan with recognized words", listing({}, WORDS_ON), IMAGE_ZONE, 0, [GONE], [SEARCHED, BAR, IDENTICAL.replace("inside pictures.", "inside pictures, initials or other spellings.")]],
  ["a picture with only an ordinary word", listing({}, WORDS_ON.replace(SECRET, "the")), IMAGE_ZONE, 0, [GONE], ["There were only ordinary words under the zone, so they were not looked for elsewhere in the file. Use “Find words” to look for them.", BAR, IDENTICAL]],
  ["a logo that is also on the next page", listing({ 11: SECOND(WITH), 12: ["", PLACED] }), IMAGE_ZONE, 1, [], [IDENTICAL]],
  ["two pictures", listing({ 13: "<</Font<</F1 5 0 R>>/XObject<</X1 6 0 R/X2 14 0 R>>>>", 14: GRAY("") }, `${PLACED}${PLACED.replace("X1", "X2")}`), IMAGE_ZONE, 0, [GONE], [IDENTICAL.replace("this picture", "these pictures")]],
  ["only words, beside a picture", listing({}, `${PLACED}${line(SECRET, 200)}`), { x: 45, y: 580, w: 400, h: 40 }, 0, [GONE], [SEARCHED, BAR, "Words inside pictures, initials and other spellings were not searched: look at the pages once more."]],
  ["nothing", listing({}), { x: 300, y: 600, w: 40, h: 40 }, 0, [GONE], ["No text could be read under the zone, so nothing else was searched in the file. Words drawn as shapes cannot be read."]],
])("a box over %s gives one line that stands out and one quiet text", async (_, bytes, area, warned, notes, quiet) => {
  const told = await new EditDocument(bytes).save({ pages: { 0: { zone: { ...BOXED, areas: [area] } } }, values: {} }, {});
  expect([told.warnings.length, told.notes, told.quiet]).toEqual([warned, notes, quiet]);
});

test.each(LISTINGS)("nothing of a covered picture stays in the file when %s", async (_, bytes) => {
  expect(everything(bytes)).toContain(PIXELS);
  const { bytes: saved, notes, after } = await save(new EditDocument(bytes), { zone: { kind: "redact", texts: [], under: "", pictures: [], areas: [IMAGE_ZONE], term: "" } });
  expect(everything(saved)).not.toContain(PIXELS);
  expect(everything(saved)).toContain("PIXELS"); // what was not covered
  expect(notes[0]).toContain("Removed for good");
  expect(after.page(0).objects).toMatchObject({ "text:0": { kind: "text" } });
});

test.each(["chrome", "columns", "latex", "libreoffice", "macos", "report", "scripts/arabic", "scripts/hebrew", "scripts/chinese", "scripts/vertical"])("a search leaves out no page that has the words: %s", (name) => {
  const pdf = new EditDocument(sample(name));
  pdf.sizes.forEach((_, page) => {
    const plain = pdf.plain(page)!, all = texts(pdf, page).map(([, block]) => textOf(block));
    expect(mayHold(plain, "Zorgblatt")).toBe(false);
    for (const text of all) for (let start = 0; start < text.length; start += 7) { // also the words cut at the end of a line
      const words = text.slice(start, start + 12).trim();
      if (words) expect(mayHold(plain, words), words).toBe(true);
    }
  });
});

const ACCOUNT = "FR76 3000 6000 0112 3456 7890 189", PHONE = "06 12 34 56 78", CARD = "4539 1488 0343 6467", MAIL = "anna.martin@northwind-studio.example";
const lines = (all: string[], x = 50, y = 700): string => all.map((text, index) => line(text, y - 24 * index, x)).join("");
/** The cells of a row, in columns, or with little more than a space between them. */
const cells = (all: string[], y: number): string => all.map((text, index) => line(text, y, [30, 120, 370, 440, 530][index]!)).join("");
const tight = (all: string[], y: number): string => { let x = 30; return all.map((text) => { const placed = line(text, y, x); x += 22 + [...text].reduce((sum, letter) => sum + 20 * (/[ ./]/.test(letter) ? 0.278 : /\d/.test(letter) ? 0.556 : 0.6), 0); return placed; }).join(""); };
const spread = (text: string, by: number): string => `${by} Tc ${line(text)}0 Tc `;
const boxes = (text: string, by = 20): string => [...text.replaceAll(" ", "")].map((letter, index) => line(letter, 700, 20 + by * index)).join("");
/** A page with only a picture, with the words that text recognition finds in it. */
async function recognized(all: string[]): Promise<Uint8Array> {
  const picture: Part = ["/Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8", "w"], pdf = { name: "scan.pdf", bytes: written("q 600 0 0 800 0 0 cm /X1 Do Q ", { 6: picture }, { resources: "/XObject<</X1 6 0 R>>" }) };
  const words = all.flatMap((text, index) => { let x = 50; return text.split(" ").map((word) => { const placed = { text: word, x, y: 100 + 24 * index, angle: 0, width: 10 * word.length, size: 20 }; x += 10 * word.length + 6; return placed; }); });
  const { files } = await ocrLayer([pdf, { name: "found.json", bytes: new TextEncoder().encode(JSON.stringify({ 0: words })) }], {}, { progress: () => {} });
  return files[0]!.bytes;
}
test.each<[string, string | string[], string[]]>([
  ["one line", lines([`IBAN ${ACCOUNT}`, `Tel. ${PHONE}`, `Card ${CARD}`, MAIL]), [ACCOUNT, PHONE, CARD, MAIL]],
  ["side column", lines(["Dear customer, here is", "the invoice of the month", "that you asked for", "Kind regards", "Anna"]) + lines(["Bank account:", "FR76 3000 6000 0112", "3456 7890 189", "Call 06 12 34 56", "78 in the morning"], 360), [ACCOUNT, PHONE]],
  ["columns drawn line by line", ["The invoice of the month", "that you asked for is", "here, with our regards"].map((text, index) => line(text, 700 - 24 * index) + line(["FR76 3000 6000 0112", "3456 7890 189 or", "4539 1488 0343 6467"][index]!, 700 - 24 * index, 360)).join(""), [ACCOUNT, CARD]],
  ["narrow cell", lines(["IBAN FR76", "3000 6000", "0112 3456", "7890 189"]) + lines(["Tel. 06 12", "34 56 78"], 220) + lines(["4539 1488", "0343 6467"], 380), [ACCOUNT, PHONE, CARD]],
  ["typed break", lines(["IBAN FR76 3000 6000 0112", "3456 7890 189", "", "Write to anna.martin@northwind-", "studio.example soon"]), [ACCOUNT, MAIL]],
  ["list item", lines(["- Transfer to FR76 3000 6000", "  0112 3456 7890 189", "- Phone on 06 12 34", "  56 78 or 07 12 34 56 78"]), [ACCOUNT, PHONE, "07 12 34 56 78"]],
  ["letters far apart", spread(PHONE, 5), [PHONE]],
  ["account in letters far apart", spread(ACCOUNT, 3), [ACCOUNT]],
  ["a box for each digit", boxes(ACCOUNT), [ACCOUNT]],
  ["a wide box for each digit", boxes(PHONE, 55), [PHONE]],
  ["text recognition", [`IBAN ${ACCOUNT}`, "Call 06 12 34", "56 78 please", `Card ${CARD}`, MAIL], [ACCOUNT, PHONE, CARD, MAIL]],
  ["the end of a long number", lines(["Ring 0171 234 567 89 or", "+49 171 234 567 89 now", "0049 151 23456712", "Fax.0612345678 Fax_0712345678"]), ["0171 234 567 89", "+49 171 234 567 89", "0049 151 23456712", "0612345678", "0712345678"]],
  ["with an extension", lines(["020 7946 0958 ext. 204"]), ["020 7946 0958 ext. 204"]],
  ["other ways to write a phone", lines(["0475/12.34.56", "030/12345678", "1-800-555-0199", "612 345 678", "06/12/34/56/78", "write or call 07", "12 34 56 79 soon"]), ["0475/12.34.56", "030/12345678", "1-800-555-0199", "612 345 678", "06/12/34/56/78", "07 12 34 56 79"]],
  ["dates and amounts are not phones", lines(["01.02.2024 03.04.2024", "05/06/2024 1 250,00", "from 01-02-2024 to 07-08-2025", "0.20 1500.00 2400.00", "01.10.26 02.10", "01/12 02/12 03", "code 0001234 13"]), []],
  ["the next cells of a table", cells(["Marc", PHONE, "38", "1250.00"], 700) + cells(["Louis", "07700 900123", "38", "1250.00"], 660) + cells(["Anna", "desk", "12", "85.00"], 640) + cells(["12", "612 345 678", "38", "1250.00"], 600) + cells(["7", "+49 171 234 567 89", "38", "2.00"], 560), [PHONE, "07700 900123", "612 345 678", "+49 171 234 567 89"]],
  ["the next cells of a tight table", tight(["Marc", PHONE, "38", "1250.00"], 700) + tight(["Louis", "07700 900123", "38", "1250.00"], 660) + tight(["Anna", "desk", "12", "85.00"], 640) + tight(["12", "612 345 678", "38", "1250.00"], 600), [PHONE, "07700 900123", "612 345 678"]],
  ["a close cell after a phone", PHONE.split(" ").map((pair, index) => line(pair, 700, 30 + 28 * index)).join("") + line("38", 700, 30 + 28 * 4 + 22.2 + 12) + line("06 12 34 56 79", 640, 30) + line("06 12  34 56  80", 600, 30), [PHONE, "06 12 34 56 79", "06 12 34 56 80"]],
  ["rows of dates, and the number of a company", line("SIRET 812 345 678 00012", 440) + lines(["01/12 02/12 03/12", "01.10.26 02.10.26 03.10.26 04.10.26"]) + cells(["01/12", "02/12", "03/12", "1250.00"], 560) + tight(["01/12", "02/12", "03/12", "04/12", "05/12"], 500), []],
  ["an address cut after a dot", lines(["Write to", "anna.", "martin@north.com"]), ["anna.martin@north.com"]],
  ["neighbours stay apart", lines([PHONE, "01 44 55 66 77"]) + lines(["07 98 76 54 32", "02 11 22 33 44"], 220) + lines(["thank you for the invoice.", "anna@north.com", "bob@south.org", "We remain"], 50, 600) + lines(["1 250,00", "2 400,00"], 400, 600), [PHONE, "01 44 55 66 77", "07 98 76 54 32", "02 11 22 33 44", "anna@north.com", "bob@south.org"]],
])("numbers and addresses to hide: %s", async (_, page, values) => {
  const { found, isRecognized, isPicture } = new EditDocument(typeof page === "string" ? written(page) : await recognized(page)).find(0, "", ["email", "phone", "card", "iban"]);
  expect(found.map(({ word }) => plain(word)).sort()).toEqual(values.map(plain).sort());
  expect(found.every(({ areas, isKind }) => isKind && areas.length > 0)).toBe(true);
  expect(isRecognized).toBe(typeof page !== "string");
  expect(isPicture).toBe(false);
});

interface Scan { tilt?: number; slope?: number; off?: [number, number]; isVisible?: boolean; isMask?: boolean; isOutlined?: boolean }
/** A noisy scan of some lines, with what text recognition writes over it: words that are a little off. */
async function scanned(all: string[], { tilt = 0, slope = tilt, off = [0, 0], isVisible, isMask, isOutlined }: Scan): Promise<{ bytes: Uint8Array; letters: { letter: string; line: number; box: Rect }[] }> {
  const source = openPdf(written(lines(all))).loadPage(0), turn = mupdf.Matrix.rotate(tilt), letters: { letter: string; line: number; box: Rect }[] = [], words: { text: string; x: number; y: number; angle: number; width: number; size: number }[] = [];
  let word: { text: string; from: number; y: number; to: number } | null = null, line = -1;
  const end = () => { if (word) { const [x, y] = mupdf.Matrix.concat([1, 0, 0, 1, word.from, word.y], turn).slice(4) as [number, number]; words.push({ text: word.text, x: x + off[0], y: y + off[1], angle: slope, width: word.to - word.from, size: 20 }); } word = null; };
  source.toStructuredText("preserve-whitespace").walk({ beginLine() { line++; }, endLine: end, onChar(letter, [x, y], _font, _size, quad) {
    if (!letter.trim()) return end();
    word = { text: (word?.text ?? "") + letter, from: word?.from ?? x, y, to: quad[2] };
    letters.push({ letter, line, box: mupdf.Rect.transform([x, y - 15, quad[2], y + 4], turn) as Rect });
  } });
  const pixmap = source.toPixmap(mupdf.Matrix.concat(turn, mupdf.Matrix.scale(2, 2)), mupdf.ColorSpace.DeviceGray, false), sheet = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, 1200, 1600], false), [px, py] = pixmap.getBounds() as Rect;
  sheet.clear(255);
  const from = pixmap.getPixels(), to = sheet.getPixels(), wide = pixmap.getWidth();
  for (let y = 0; y < 1600; y++) for (let x = 0; x < 1200; x++) if (x >= px && x - px < wide && y >= py && y - py < pixmap.getHeight()) to[y * 1200 + x] = Math.max(0, from[(y - py) * wide + x - px]! - ((x * 7919 + y * 104729) % 40)); // the noise of the paper
  const document = openPdf(written("q 600 0 0 800 0 0 cm /X1 Do Q "));
  const page = document.findPage(0), bits = new Uint8Array(150 * 1600);
  if (isMask) for (let at = 0; at < to.length; at++) if (to[at]! > 128) bits[at >> 3]! |= 128 >> (at & 7);
  const picture = isMask ? document.addStream(bits, { Type: "XObject", Subtype: "Image", Width: 1200, Height: 1600, ImageMask: true, BitsPerComponent: 1 }) : document.addImage(new mupdf.Image(sheet));
  page.get("Resources").put("XObject", { X1: picture });
  const shapes = letters.map(({ box: [x0, y0, x1, y1] }) => `${x0 + 1} ${800 - y1 + 4} m ${x1 - 1} ${800 - y1 + 4} l ${x1 - 1} ${800 - y0} l ${(x0 + x1) / 2} ${800 - y0 - 3} l ${x0 + 1} ${800 - y0} l h f `).join("");
  page.put("Contents", document.addStream(isOutlined ? shapes : `q 600 0 0 800 0 0 cm /X1 Do Q ${isVisible ? lines(all) : ""}`, {}));
  if (isVisible) return { bytes: savePdf(document), letters };
  const { files } = await ocrLayer([{ name: "scan.pdf", bytes: savePdf(document) }, { name: "found.json", bytes: new TextEncoder().encode(JSON.stringify({ 0: words })) }], {}, { progress: () => {} });
  return { bytes: files[0]!.bytes, letters };
}
/** How many dark points the pictures and drawings of a page have in a zone, without the black of the boxes. */
function inkIn(bytes: Uint8Array): (box: Rect) => number {
  const page = openPdf(bytes).loadPage(0), sheet = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, 1200, 1600], false), draw = new mupdf.DrawDevice(mupdf.Matrix.scale(2, 2), sheet);
  sheet.clear(255);
  
  page.run(new mupdf.Device({
    fillImage: (image, matrix) => draw.fillImage(image, matrix, 1),
    fillImageMask: (image, matrix) => draw.fillImageMask(image, matrix, mupdf.ColorSpace.DeviceGray, [0], 1),
    fillPath: (path, isEvenOdd, matrix) => { let points = 0; path.walk({ lineTo: () => { points++; } }); if (points > 3) draw.fillPath(path, isEvenOdd, matrix, mupdf.ColorSpace.DeviceGray, [0], 1); },
  }), mupdf.Matrix.identity);
  draw.close();
  const pixels = sheet.getPixels().slice();
  return ([x0, y0, x1, y1]) => { let dark = 0; for (let y = Math.floor(2 * y0); y < 2 * y1; y++) for (let x = Math.floor(2 * x0); x < 2 * x1; x++) if (pixels[y * 1200 + x]! < 150) dark++; return dark; };
}
test.each<[string, Scan, "find" | "box"]>([
  ["found, on a straight scan", {}, "find"], ["found, with words that are off", { off: [-3, 3] }, "find"], ["found, on a tilted scan", { tilt: 1.5, off: [2, -2] }, "find"], ["found, on a very tilted scan", { tilt: -4 }, "find"], ["found, with words that are not tilted", { tilt: 1, slope: 0 }, "find"],
  ["found, in a mask", { isMask: true }, "find"], ["found, under words that are shown", { isVisible: true }, "find"], ["found, in drawn letters", { isOutlined: true }, "find"], ["a thin box", { off: [-3, 3] }, "box"], ["a thin box on a tilted scan", { tilt: 1.5 }, "box"], ["a thin box over drawn letters", { isOutlined: true }, "box"],
])("nothing of the words is left in the picture: %s", async (_, scan, way) => {
  const { bytes, letters } = await scanned(["Dear customer, thank you", `Pay to:${ACCOUNT} soon`, "We remain at your service"], scan), pdf = new EditDocument(bytes), before = inkIn(bytes);
  const [first, last] = [letters.findIndex(({ letter, line }) => line === 1 && letter === ":") + 1, letters.findLastIndex(({ letter, line }) => line === 1 && letter === "9")], gone = letters.slice(first, last + 1), [a, b] = [gone[0]!.box, gone.at(-1)!.box];
  expect(gone.map(({ letter }) => letter).join("")).toBe(plain(ACCOUNT));
  const slope = Math.abs(b[1] - a[1]), middle = { x: a[0] - 2, y: Math.min(a[1], b[1]) + 6, w: b[2] - a[0] + 4, h: slope + 8 }; // a box through the middle of the letters
  const areas = way === "box" ? [middle] : pdf.find(0, "", ["iban"]).found.flatMap((hit) => hit.areas);
  const { bytes: saved } = await save(pdf, { zone: { kind: "redact", texts: [], under: "", pictures: [], areas, term: "" } }), after = inkIn(saved);
  for (const { letter, box } of gone) { expect(before(box), letter).toBeGreaterThan(20); expect(after(box), letter).toBe(0); }
  const others = letters.filter(({ line }) => line !== 1), sum = (ink: (box: Rect) => number) => others.reduce((total, { box }) => total + ink(box), 0);
  expect(sum(after)).toBeGreaterThan(0.75 * sum(before));
  const text = plain(openPdf(saved).loadPage(0).toStructuredText("").asText());
  expect(text).not.toMatch(/FR76|3000|189/);
  expect(text).toContain("soon");
});

test.each([[0, 0], [2, 0], [2, 1], [-2, 1]])("a drag that starts and ends inside words that were read by text recognition takes them whole: at %i degrees, %i letters late", async (tilt, late) => {
  const { bytes, letters } = await scanned(["Dear customer, thank you", "Call Margaret on Monday", "We remain at your service"], { tilt }), pdf = new EditDocument(bytes), before = inkIn(bytes), gone = letters.filter(({ line }) => line === 1).slice(0, 12);
  const middle = ([x0, y0, x1, y1]: Rect): [number, number] => [(x0 + x1) / 2, (y0 + y1) / 2], { zones, text } = selectText(pdf.page(0).hidden, middle(gone[late]!.box), middle(gone.at(-1 - late)!.box), true);
  expect(text).toBe("Call Margaret");
  const { bytes: saved } = await save(pdf, { zone: { kind: "redact", texts: [], under: "", pictures: [], ...zones, term: text } }), after = inkIn(saved);
  for (const { letter, box } of gone) { expect(before(box), letter).toBeGreaterThan(20); expect(after(box), letter).toBe(0); }
});

test.each<[string, number, boolean]>([["over a picture", 22, true], ["over a picture, very close", 19, true], ["close", 20, false], ["very close", 18, false]])("the lines above and below the words stay whole: %s", async (_, leading, hasPicture) => {
  const all = ["Lettres et les gypsy group", `Harriet ${PHONE} lives at`, "hydrogen and project jpqy"], content = all.map((text, index) => line(text, 700 - leading * index)).join("");
  const bytes = hasPicture ? written(`q 600 0 0 800 0 0 cm /X1 Do Q ${content}`, { 6: ["/Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8", "w"] }, { resources: "/XObject<</X1 6 0 R>>" }) : written(content);
  for (const [words, kinds] of [["", ["phone"]], [PHONE, []]] as [string, "phone"[]][]) {
    const pdf = new EditDocument(bytes), { bytes: saved } = await save(pdf, { zone: { kind: "redact", texts: [], under: "", pictures: [], ...overAll(pdf.find(0, words, kinds).found), term: PHONE } });
    expect(plain(openPdf(saved).loadPage(0).toStructuredText("").asText())).toBe(plain(`${all.join("").replace(PHONE, "")}NEIGHBOR`));
    const shown = openPdf(saved).loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false);
    const row = (y: number) => shown.getPixels().slice(Math.round(y) * shown.getStride(), Math.round(y + 1) * shown.getStride());
    for (const y of [-14, -6, 1]) expect(Math.max(...row(100 + leading + y).slice(116, 246)), `one solid bar at ${y}`).toBeLessThan(20);
  }
});

const overAll = (found: Found["found"]) => ({ areas: found.flatMap(({ areas }) => areas), bars: found.flatMap(({ bars }) => bars) });

const WIDTHS: Record<string, number> = { M: 833, m: 833, n: 556, t: 278, " ": 278, r: 333, i: 222, v: 500, e: 556, s: 500 };
/** The ways in which programs write a line: whole, letter by letter with moves, with a place, in blocks, or with settings and marks for each. */
const WAYS: Record<string, (text: string, matrix: string) => string> = {
  whole: (text, matrix) => `BT /F1 14 Tf ${matrix} Tm (${text}) Tj ET `,
  kerned: (text, matrix) => `BT /F1 14 Tf ${matrix} Tm [${[...text].map((letter) => `(${letter})-0`).join("")}] TJ 0 -20 Td (Next) Tj ET `,
  moved: (text, matrix) => `BT /F1 14 Tf ${matrix} Tm ${[...text].map((letter) => `(${letter}) Tj ${0.014 * WIDTHS[letter]!} 0 Td`).join(" ")} 5 0 Td (Next) Tj ET `,
  set: (text, matrix) => `BT 30 TL ${matrix} Tm ${[...text].map((letter) => `/Span <</Lang (en)>> BDC /F1 14 Tf 0 g (${letter}) Tj EMC`).join(" ")} T* (Next) Tj ET `,
  blocks: (text, matrix) => { let x = 0; return `q 1 0 0 1 0 0 cm ${[...text].map((letter) => { const one = `q ${matrix} 0 0 cm BT /F1 14 Tf 1 0 0 1 ${x} 0 Tm (${letter}) Tj ET Q`.replace(" 0 0 cm", " cm"); x += 0.014 * WIDTHS[letter]!; return one; }).join("\n")} Q `; },
};
test.each(Object.keys(WAYS).flatMap((way) => [0, 7, 45, 90, 270].flatMap((angle) => [0, 90].map((turn) => [way, angle, turn] as const))))("a redacted name only tells how long it is: %s, at %i degrees, on a page turned by %i", async (way, angle, turn) => {
  const [cosine, sine] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)].map((value) => +value.toFixed(6)) as [number, number], matrix = `${cosine} ${sine} ${-sine} ${cosine} 300 400`;
  // Two names as long as each other, with other letters inside, and not as many.
  const [one, other] = await Promise.all(["Mttttnm", "Mnnnm"].map(async (name) => {
    const pdf = new EditDocument(written(WAYS[way]!(`Mr ${name} vive`, matrix), {}, { page: `/Rotate ${turn}` })), { found } = pdf.find(0, name);
    expect([found.length, found[0]!.bars.length]).toEqual([1, 1]);
    const { bytes } = await save(pdf, { zone: { kind: "redact", texts: [], under: "", pictures: [], ...overAll(found), term: name } }), page = openPdf(bytes).loadPage(0), text = page.toStructuredText("").asText().replace(/\s/g, "");
    expect(text).toContain("Mr");
    expect(text).toContain("vive");
    expect(text).not.toMatch(/[mnt]{2}/);
    const contents = page.getObject().get("Contents"), before = openPdf(written(WAYS[way]!(`Mr ${name} vive`, matrix), {}, { page: `/Rotate ${turn}` })).loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false).getPixels().slice(), after = page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false).getPixels().slice();
    expect(before.every((value, index) => after[index]! < value + 40), "what stays is where it was").toBe(true);
    return (contents.isArray() ? Array.from({ length: contents.length }, (_, index) => contents.get(index)) : [contents]).map((stream) => stream.readStream().asString()).join("\n").replace(/\d+\.\d+/g, (value) => Number(value).toFixed(2));
  }));
  expect(one).toBe(other);
});

// As they are written in 20 countries, with their code or without it.
test.each(["+352 621 123 456", "+49 171 234 567 89", "0171 234 567 89", "+33 6 12 34 56 78", "06 12 34 56 78", "+32 475 12 34 56", "0475/12.34.56", "+44 7911 123456", "020 7946 0958", "+39 347 123 4567", "+34 612 345 678", "+351 912 345 678", "+31 6 12345678", "+41 79 123 45 67", "+43 664 123 45 678", "+45 20 12 34 56", "+46 70 123 45 67", "+47 412 34 567", "+48 512 345 678", "+420 601 123 456", "+30 691 234 5678", "+353 85 123 4567", "+1 212 555 0199", "+90 532 123 45 67", "+212 612 345 678", "0049 151 23456712", "089 123 45 67 - 12"])("no digit is left at the end of a phone number, wherever the line ends: %s", (phone) => {
  const digits = (text: string): string => text.replace(/\D/g, "");
  for (let cut = phone.startsWith("+") ? 2 : 1; cut <= phone.length; cut++) {
    const parts = [phone.slice(0, cut).trimEnd(), phone.slice(cut).trimStart()];
    if (!/\d$/.test(parts[0]!) || !/^(\d|$)/.test(parts[1]!)) continue;
    const found = new EditDocument(written(lines([`Call Anna on ${parts[0]}`, `${parts[1]} in the morning`]))).find(0, "", ["phone"]).found;
    expect(found.map(({ word }) => digits(word)), parts.join(" / ")).toEqual([digits(phone)]);
  }
});

/** What each embedded font of a file lists, and what the pages write with it. Fonts are told apart by the letters before their name. */
function fontsOf(bytes: Uint8Array): { name: string; kind: string; meanings: string; file: FontFile | null; drawn: Map<number, string> }[] {
  const document = openPdf(bytes), drawn = new Map<string, Map<number, string>>(), fonts: ReturnType<typeof fontsOf> = [];
  const see = (text: mupdf.Text) => text.walk({ showGlyph: (font, _matrix, glyph, letter) => { const name = font.getName().replace(/ /g, ""); drawn.set(name, (drawn.get(name) ?? new Map<number, string>()).set(glyph, String.fromCodePoint(Math.max(letter, 0)))); } });
  const device = new mupdf.Device({ fillText: see, strokeText: see, clipText: see, ignoreText: see });
  for (let index = 0; index < document.countPages(); index++) document.loadPage(index).run(device, mupdf.Matrix.identity);
  for (let number = 1; number < document.countObjects(); number++) {
    const font = document.newIndirect(number);
    if (!font.isDictionary() || font.get("Type").toString() !== "/Font" || font.get("Subtype").toString().startsWith("/CIDFont")) continue;
    const inner = font.get("DescendantFonts", 0), descriptor = (inner.isDictionary() ? inner : font).get("FontDescriptor"), key = ["FontFile", "FontFile2", "FontFile3"].find((one) => descriptor.get(one).isStream()), meanings = font.get("ToUnicode");
    const name = font.get("BaseFont").isName() ? font.get("BaseFont").asName() : "", file = key ? readFont(descriptor.get(key).readStream().asUint8Array().slice()) : null;
    fonts.push({ name, kind: `${font.get("Subtype")} ${key}`, meanings: meanings.isStream() ? [...readMeanings(meanings.readStream().asUint8Array().slice()).values()].join("") : "", file, drawn: drawn.get(name) ?? new Map() });
  }
  return fonts;
}

const FORGOTTEN: [name: string, words: string[]][] = [
  ["chrome", ["Facture", "Conseil"]], ["report", ["Rapport", "interruption"]], ["libreoffice", ["Facture", "Conseil"]], ["macos", ["Réunion", "synthèse"]], ["latex", ["MindShift", "Psychological"]],
  ["scripts/compact", ["MindShift", "Psychological"]], ["scripts/compactasian", ["中文", "契約書"]], ["scripts/japanese", ["田中"]], ["scripts/hindi", ["signed", "today"]], ["scripts/arabicjust", ["السيد"]], ["scripts/hebrew", ["כהן"]],
];
test.each(FORGOTTEN)("the fonts of %s forget the letters that nothing writes any more", async (name, words) => {
  const bytes = sample(name), pdf = new EditDocument(bytes), before = new Set(fontsOf(bytes).map((font) => font.name));
  const zones = words.flatMap((term) => pdf.find(0, term).found.map((found) => ({ kind: "redact" as const, texts: [], under: "", pictures: [], areas: found.areas, bars: found.bars, term })));
  expect(zones.length).toBeGreaterThan(0);
  const saved = await save(pdf, Object.fromEntries(zones.map((zone, index) => [`zone${index}`, zone])));
  expect(saved.warnings.filter((warning) => warning.includes("may still let"))).toEqual([]);

  const fonts = fontsOf(saved.bytes), changed = fonts.filter((font) => font.file && !before.has(font.name)), page = openPdf(saved.bytes).loadPage(0).toStructuredText("").asText().normalize("NFKC");
  expect(changed.length).toBeGreaterThan(0);
  for (const font of changed) {
    if (!font.drawn.size) continue; // its name is too long for MuPDF
    const written = [...font.drawn.values()].join("").normalize("NFKC") + page.replace(/[^\u0600-\u06ff\u0900-\u097f]/g, "");
    expect([...font.meanings.normalize("NFKC")].filter((letter) => !written.includes(letter) && letter.trim()), `${font.name} lists`).toEqual([]);
    // Accented letters are made of others, that have to stay.
    const shape = (glyph: number) => font.file!.outline(glyph).map((contour) => JSON.stringify(contour.map(({ x, y, on }) => [x - contour[0]!.x, y - contour[0]!.y, on])));
    const wanted = [...font.drawn.keys()].filter((glyph) => glyph >= 0).map((glyph) => (font.kind.startsWith("/Type0") ? font.file!.cid(glyph) : glyph)), shapes = new Set(wanted.flatMap(shape));
    const kept = Array.from({ length: Math.max(...wanted) + 600 }, (_, glyph) => glyph).filter((glyph) => glyph && !wanted.includes(glyph) && font.file!.outline(glyph).length);
    expect(kept.filter((glyph) => !shape(glyph).every((contour) => shapes.has(contour))), `${font.name} still draws`).toEqual([]);
  }
  const [old, now] = [bytes, saved.bytes].map((one) => openPdf(one).loadPage(0).toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceGray, false)) as [mupdf.Pixmap, mupdf.Pixmap], width = old.getWidth(), after = now.getPixels().slice();
  const isCovered = (x: number, y: number) => zones.some(({ bars }) => bars.some((corners) => [x, y].every((place, axis) => { const sides = corners.map((point) => 2 * point[axis]!); return place > Math.min(...sides) - 4 && place < Math.max(...sides) + 4; })));
  expect(old.getPixels().slice().reduce((sum, value, index) => sum + (Math.abs(value - after[index]!) > 8 && !isCovered(index % width, Math.floor(index / width)) ? 1 : 0), 0), "what stays is the same").toBe(0);
});

const MEANINGS = "1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfrange <20> <7E> <0020> endbfrange";
test.each([
  ["the name alone in its font", "BT /F1 14 Tf 60 700 Td (Hello) Tj /F2 14 Tf 60 0 Td (Margaret) Tj ET", "", 0, null],
  ["the name in the font of the text", "BT /F2 14 Tf 60 700 Td (Hello ) Tj (Margaret) Tj ET", "", 0, "Helo"],
  ["a font that is not known", "BT /F2 14 Tf 60 700 Td (Hello ) Tj (Margaret) Tj ET", "/Broken", 1, null],
] as const)("after a redaction, a font lists only what is written: %s", async (_, content, kind, warned, left) => {
  const damaged = kind ? "/FontDescriptor<</Type/FontDescriptor/FontName/Helvetica/Flags 32/FontFile3 8 0 R>>" : "";
  const pdf = new EditDocument(written(content, {
    3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 5 0 R/F2 6 0 R>>>>/Contents 4 0 R>>",
    6: `<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding/ToUnicode 7 0 R${damaged}>>`, 7: ["", MEANINGS], 8: ["/Subtype/Type1C", "no font"],
  }));
  const { found } = pdf.find(0, "Margaret"), { bytes, warnings } = await save(pdf, { zone: { kind: "redact", texts: [], under: "", pictures: [], ...overAll(found), term: "Margaret" } });
  expect(found).toHaveLength(1);
  expect(warnings.filter((warning) => warning.includes("may still let"))).toHaveLength(warned);
  const document = openPdf(bytes), fonts = document.loadPage(0).getObject().getInheritable("Resources").get("Font", "F2");
  if (kind) return; // it stays as it was
  expect(fonts.isNull() ? null : [...new Set([...readMeanings(fonts.get("ToUnicode").readStream().asUint8Array().slice()).values()].join("").trim())].sort().join("")).toBe(left && [...left].sort().join(""));
});

test("a drawing or a mark for each letter goes away with its letter", async () => {
  const letters = [..."Margaret"], parts = Object.fromEntries(letters.map((letter, index): [number, Part] => [20 + index, [`/Type/XObject/Subtype/Form/BBox[0 0 600 800]/Resources<</Font<</F1 5 0 R>>>>`, `BT /F1 14 Tf ${60 + 12 * index} 700 Td (${letter}) Tj ET`]]));
  const pdf = new EditDocument(written(letters.map((_, index) => `/Span <</MCID ${index}>> BDC q /L${index} Do Q EMC `).join(""), parts, { resources: `/XObject<<${letters.map((_, index) => `/L${index} ${20 + index} 0 R`).join("")}>>` })), { found } = pdf.find(0, "Margaret");
  expect(found).toHaveLength(1);
  const { bytes } = await save(pdf, { zone: { kind: "redact", texts: [], under: "", pictures: [], ...overAll(found), term: "Margaret" } });
  expect(everything(bytes)).not.toMatch(/\/L\d Do|MCID|\bL\d\b/);
  expect(openPdf(bytes).loadPage(0).toStructuredText("").asText()).toContain("NEIGHBOR");
});

// How programs number the letters of a font. In all of them but the last, the numbers follow the text: the letters that stay would spell the name.
const NUMBERED: Record<string, (used: string, glyph: (letter: string) => number, file: Uint8Array) => { font: string; code: (letter: string) => string; parts: Record<number, Part> }> = {
  "LibreOffice, one byte": (used, glyph, file) => ({
    font: `/Subtype/TrueType/FirstChar 1/LastChar ${used.length}/Widths[${[...used].map(() => 600).join(" ")}]`, code: (letter) => byteOf(used.indexOf(letter) + 1),
    parts: { 8: ["", shrunk(file, [...used].map(glyph), new Map([...used].map((_, index) => [index + 1, index + 1])))], 9: ["", listed(used, (index) => index + 1, 1)] },
  }),
  "LibreOffice, two bytes": (used, glyph, file) => composite((letter) => used.indexOf(letter) + 1, shrunk(file, [...used].map(glyph)), listed(used, (index) => index + 1, 2)),
  Cairo: (used, glyph, file) => ({
    font: `/Subtype/TrueType/Encoding/WinAnsiEncoding/FirstChar 32/LastChar 122/Widths[${Array.from({ length: 91 }, () => 600).join(" ")}]`, code: (letter) => byteOf(letter.charCodeAt(0)),
    parts: { 8: ["", shrunk(file, [...used].map(glyph), new Map([...used].map((letter, index) => [letter.charCodeAt(0), index + 1])))], 9: ["", listed(used, (index) => used.charCodeAt(index), 1)] },
  }),
  "letters that are drawings": (used) => ({
    font: `/Subtype/Type3/FontMatrix[.001 0 0 .001 0 0]/FontBBox[0 0 ${100 + used.charCodeAt(1)} 700]/FirstChar 1/LastChar ${used.length}/Widths[${[...used].map(() => 600).join(" ")}]/Resources<<>>/Encoding<</Type/Encoding/Differences[1 ${[...used].map((_, index) => `/g${index}`).join("")}]>>/CharProcs<<${[...used].map((_, index) => `/g${index} ${20 + index} 0 R`).join("")}>>`,
    code: (letter) => byteOf(used.indexOf(letter) + 1), parts: { 9: ["", listed(used, (index) => index + 1, 1)], ...Object.fromEntries([...used].map((letter, index): [number, Part] => [20 + index, ["", `600 0 0 0 500 700 d1 0 100 ${3 * letter.charCodeAt(0)} 400 re f`]])) },
  }),
  Chrome: (used, glyph, file) => {
    const sorted = [...used].sort((a, b) => glyph(a) - glyph(b)), all = Array.from({ length: glyph(sorted.at(-1)!) }, (_, index) => (sorted.some((letter) => glyph(letter) === index + 1) ? index + 1 : -1));
    return composite(glyph, shrunk(file, all), listed(sorted.join(""), (index) => glyph(sorted[index]!), 2));
  },
};
const byteOf = (value: number, size = 1): string => value.toString(16).padStart(2 * size, "0"), latinOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString("latin1");
const shrunk = (file: Uint8Array, glyphs: number[], codes: Map<number, number> | null = null): string => latinOf(shrink(file, { glyphs: [0, ...glyphs], codes, rename: (name) => name }).bytes);
const listed = (used: string, code: (index: number) => number, size: number): string => `1 begincodespacerange <${"00".repeat(size)}> <${"FF".repeat(size)}> endcodespacerange ${used.length} beginbfchar ${[...used].map((letter, index) => `<${byteOf(code(index), size)}> <${byteOf(letter.charCodeAt(0), 2)}>`).join(" ")} endbfchar`;
const composite = (number: (letter: string) => number, file: string, meanings: string) => ({
  font: "/Subtype/Type0/Encoding/Identity-H/DescendantFonts[<</Type/Font/Subtype/CIDFontType2/BaseFont/ABCDEG+Some/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/DW 600/FontDescriptor 7 0 R>>]", code: (letter: string) => byteOf(number(letter), 2),
  parts: { 8: ["", file], 9: ["", meanings] } as Record<number, Part>,
});

test.each(Object.keys(NUMBERED))("two files that differ only by the removed name are the same afterwards: %s", async (way) => {
  const file = new Uint8Array(readFileSync("public/editor-fonts/Gelasio-Regular.ttf")), glyph = (letter: string) => readFont(file).names.get(letter)!, rest = " will meet Nora and Milo at noon in Rome";
  const [one, other] = await Promise.all(["Marion", "Romain"].map(async (name) => {
    const used = [...new Set(`Dear ${name}${rest}`)].join(""), { font, code, parts } = NUMBERED[way]!(used, glyph, file), text = (words: string) => `<${[...words].map(code).join("")}>`;
    const bytes = written(`BT /F2 14 Tf 16 TL 60 700 Td ${text("Dear ")} Tj ${text(name)} Tj ${text(rest.slice(0, 10))} Tj [${text(rest.slice(10, 20))} -50 ${text(rest.slice(20, 25))}] TJ ${text(rest.slice(25))} ' ET /X1 Do `, {
      3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 5 0 R/F2 6 0 R>>/XObject<</X1 10 0 R>>>>/Contents 4 0 R>>",
      6: `<</Type/Font/BaseFont/ABCDEG+Some/ToUnicode 9 0 R/FontDescriptor 7 0 R${font}>>`, 7: "<</Type/FontDescriptor/FontName/ABCDEG+Some/Flags 4/FontBBox[0 0 1000 1000]/ItalicAngle 0/Ascent 800/Descent -200/CapHeight 700/StemV 80/FontFile2 8 0 R>>",
      ...parts, 10: ["/Type/XObject/Subtype/Form/BBox[0 0 600 800]/Resources<</Font<</F2 6 0 R>>>>", `BT /F2 14 Tf 60 600 Td (${Buffer.from([..."Milo"].map(code).join(""), "hex").toString("latin1").replace(/[\\()\r]/g, (sign) => `\\${sign.charCodeAt(0).toString(8).padStart(3, "0")}`)}) Tj ET`],
    }), pdf = new EditDocument(bytes), { found } = pdf.find(0, name);
    expect(found).toHaveLength(1);
    const saved = await save(pdf, { zone: { kind: "redact", texts: [], under: "", pictures: [], ...overAll(found), term: name } }), read = openPdf(saved.bytes).loadPage(0).toStructuredText("").asText();
    expect(saved.warnings).toEqual([]);
    for (const words of [rest.slice(1, 24), rest.slice(26), "Milo"]) expect(read).toContain(words);
    const [before, after] = [bytes, saved.bytes].map((file) => openPdf(file).loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false).getPixels().slice()) as [Uint8ClampedArray, Uint8ClampedArray];
    expect(before.every((value, index) => after[index]! < value + 40), "what stays is where it was").toBe(true);
    return Buffer.from(saved.bytes).toString("latin1");
  }));
  expect(one === other).toBe(true);
});

test.each([["", "/F2 14 Tf /X1 Do"], ["/F2 14 Tf ", "/X1 Do"], ["", "q /F2 14 Tf Q /F2 14 Tf q 1 0 0 1 0 0 cm /X1 Do Q"], ["/F2 14 Tf ", "4 Tc 80 Tz 3 Ts /X1 Do"]])("a drawing that writes with the font of its page stays: %s %s", async (own, call) => {
  const before = written(`BT /F2 14 Tf 60 700 Td (Dear Margaret, hello) Tj ET ${call} `, {
    3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 5 0 R/F2 6 0 R>>/XObject<</X1 7 0 R>>>>/Contents 4 0 R>>",
    6: "<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>", 7: ["/Type/XObject/Subtype/Form/BBox[0 0 600 800]", `BT ${own}60 600 Td (Quick zebra) Tj ET`],
  }), pdf = new EditDocument(before), { found } = pdf.find(0, "Margaret");
  const { bytes } = await save(pdf, { zone: { kind: "redact", texts: [], under: "", pictures: [], ...overAll(found), term: "Margaret" } }), text = plain(openPdf(bytes).loadPage(0).toStructuredText("").asText());
  expect(text).toContain("Quickzebra");
  expect(text).not.toContain("Margaret");
  const look = (file: Uint8Array) => openPdf(file).loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false).getPixels().slice(150 * 600);
  expect(look(bytes)).toEqual(look(before));
});

const FORM_LETTERS = "24/breve/caron/circumflex/dotaccent/hungarumlaut/ogonek/ring/tilde 39/quotesingle 96/grave 128/bullet/dagger/daggerdbl/ellipsis/emdash/endash/florin/fraction/guilsinglleft/guilsinglright/minus/perthousand/quotedblbase/quotedblleft/quotedblright/quoteleft/quoteright/quotesinglbase/trademark/fi/fl/Lslash/OE/Scaron/Ydieresis/Zcaron/dotlessi/lslash/oe/scaron/zcaron 160/Euro 164/currency 166/brokenbar 168/dieresis/copyright/ordfeminine 172/logicalnot/.notdef/registered/macron/degree/plusminus/twosuperior/threesuperior/acute/mu 183/periodcentered/cedilla/onesuperior/ordmasculine 188/onequarter/onehalf/threequarters 192/Agrave/Aacute/Acircumflex/Atilde/Adieresis/Aring/AE/Ccedilla/Egrave/Eacute/Ecircumflex/Edieresis/Igrave/Iacute/Icircumflex/Idieresis/Eth/Ntilde/Ograve/Oacute/Ocircumflex/Otilde/Odieresis/multiply/Oslash/Ugrave/Uacute/Ucircumflex/Udieresis/Yacute/Thorn/germandbls/agrave/aacute/acircumflex/atilde/adieresis/aring/ae/ccedilla/egrave/eacute/ecircumflex/edieresis/igrave/iacute/icircumflex/idieresis/eth/ntilde/ograve/oacute/ocircumflex/otilde/odieresis/divide/oslash/ugrave/uacute/ucircumflex/udieresis/yacute/thorn/ydieresis";
const CYRILLIC = `192${Array.from({ length: 64 }, (_, index) => `/uni0${(0x410 + index).toString(16).toUpperCase()}`).join("")}`;
test.each<[string, number]>([
  ...["65/B 66/A", "68/D 77/M 97/a 101/e 103/g 114/r 116/t", "7/uni0410 8/uni043D", "192/afii10017 193/afii10031", CYRILLIC, "7/alpha"].map((list): [string, number] => [`/Encoding<</Type/Encoding/Differences[${list}]>>`, 1]),
  ...["68/D 97/a 101/e 114/r", FORM_LETTERS].map((list): [string, number] => [`/Encoding<</Type/Encoding/Differences[${list}]>>`, 0]), ["/Encoding/WinAnsiEncoding", 0],
])("a font that fields are typed with says when its codes can tell something: %s", async (encoding, warned) => {
  const pdf = new EditDocument(written("BT /F2 14 Tf 60 700 Td (Dear Margaret) Tj ET ", {
    3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 5 0 R/F2 6 0 R>>>>/Contents 4 0 R/Annots[7 0 R]>>", 6: `<</Type/Font/Subtype/Type1/BaseFont/Courier/FirstChar 32/LastChar 122/Widths[${Array.from({ length: 91 }, () => 600).join(" ")}]${encoding}>>`,
    7: "<</Type/Annot/Subtype/Widget/FT/Tx/T(a)/DA(/F2 10 Tf 0 g)/Rect[20 20 200 40]/P 3 0 R>>",
  }, { root: "/AcroForm<</Fields[7 0 R]/DR<</Font<</F2 6 0 R>>>>/DA(/F2 10 Tf)>>" })), { found } = pdf.find(0, "Margaret");
  const { warnings } = await save(pdf, { zone: { kind: "redact", texts: [], under: "", pictures: [], ...overAll(found), term: "Margaret" } });
  expect(warnings.filter((warning) => warning.includes("could not be cleaned"))).toHaveLength(warned);
});

test.each([["the same words", "Margaret", true], ["other words", "NEIGHBOR", false]])("saving after the question looks again on the pages only when something changed: %s", async (_, word, isKept) => {
  const bytes = written("BT /F1 14 Tf 60 700 Td (Dear Margaret, hello Margaret) Tj ET "), changesOf = (pdf: EditDocument, words: string) => ({ pages: { 0: { zone: { kind: "redact" as const, texts: [], under: "", pictures: [], ...overAll(pdf.find(0, words).found.slice(0, 1)), term: words } } }, values: {} });
  const fresh = new EditDocument(bytes), asked = new EditDocument(bytes), changes = changesOf(asked, word), reads = vi.spyOn(mupdf.PDFPage.prototype, "toStructuredText");
  const traces = (await fresh.traces(changes, {})).map(({ id }) => id), alone = await new EditDocument(bytes).save(changes, {}, traces);
  await asked.traces(changesOf(asked, "Margaret"), {});
  reads.mockClear();
  const saved = await asked.save(changes, {}, traces), count = reads.mock.calls.length;
  const other = new EditDocument(bytes);
  other.page(0); // as the one that was asked
  reads.mockClear();
  await other.save(changes, {}, traces);
  expect(count < reads.mock.calls.length).toBe(isKept);
  reads.mockRestore();
  const textOf = (file: Uint8Array) => openPdf(file).loadPage(0).toStructuredText("").asText();
  expect([textOf(saved.bytes), saved.warnings, saved.notes]).toEqual([textOf(alone.bytes), alone.warnings, alone.notes]);
  expect(textOf(saved.bytes)).not.toContain(word);
});

test.each(["corrupt", "trailer"])("a refused save keeps its reason when the text left under a zone is '%s'", (word) => {
  const zones = [{ page: 0, areas: [[0, 0, 2000, 2000]] }], refused = () => check(makePdf(1, word), { zones } as unknown as Redaction, [], []);
  let said: unknown;
  try { refused(); } catch (error) { said = explainDamage(error); }
  expect(said).toMatchObject({ name: "UserError", message: expect.stringMatching(new RegExp(`^Some text is still under a zone of page 1: .*${word}`)) });
});
