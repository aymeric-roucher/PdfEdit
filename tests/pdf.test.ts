import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import * as mupdf from "mupdf";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { OPS } from "../src/ops/index";
import { copier, destinations } from "../src/ops/objects";
import { toolById } from "../src/tools";
import type { InputFile, Options, Result } from "../src/types";
import { everythingIn, makeAsian, makeInherited, makePdf, makeTagged, TAGGED_WORDS, writePdf } from "./make-pdf";

const FOLDER = "tmp/pdfops/tests";
beforeAll(() => { mkdirSync(FOLDER, { recursive: true }); });

const fixture = (name: string): InputFile => ({ name: `${name}.pdf`, bytes: new Uint8Array(readFileSync(`tests/fixtures/${name}.pdf`)) });
const file = (bytes: Uint8Array, name = "sample.pdf"): InputFile => ({ name, bytes });

async function run(tool: string, files: InputFile[], options: Options = {}): Promise<Result> {
  const defaults = Object.fromEntries((toolById.get(tool)!.fields ?? []).map((field) => [field.id, field.default]));
  return (await OPS[tool]!())(files, { ...defaults, ...options }, { progress: () => {} });
}

const open = (bytes: Uint8Array) => new mupdf.PDFDocument(bytes);
const textOf = (bytes: Uint8Array, page: number) => open(bytes).loadPage(page).toStructuredText("preserve-whitespace").asText();
const texts = (bytes: Uint8Array) => Array.from({ length: open(bytes).countPages() }, (_, page) => textOf(bytes, page).trim().split("\n")[0]);

/** qpdf reads the result without a complaint. */
let written = 0;
function checked(bytes: Uint8Array, ...args: string[]): Uint8Array {
  const path = `${FOLDER}/${process.pid}-${written++}.pdf`;
  writeFileSync(path, bytes);
  const { status, stdout, stderr } = spawnSync("qpdf", [...args, "--check", path], { encoding: "utf8" });
  expect(status, `${stdout}${stderr}`).toBe(0);
  return bytes;
}
const only = (result: Result, ...args: string[]): Uint8Array => {
  expect(result.files).toHaveLength(1);
  return checked(result.files[0]!.bytes, ...args);
};

/** The color of a page, from its top left corner, at a place given in points. */
function look(bytes: Uint8Array, page = 0, scale = 1) {
  const pixmap = open(bytes).loadPage(page).toPixmap([scale, 0, 0, scale, 0, 0], mupdf.ColorSpace.DeviceRGB, false);
  const [data, width, height, stride] = [pixmap.getPixels().slice(), pixmap.getWidth(), pixmap.getHeight(), pixmap.getStride()];
  return { data, width, height, at: (x: number, y: number) => [...data.subarray(Math.round(y * scale) * stride + Math.round(x * scale) * 3).subarray(0, 3)] };
}
/** Drawn four times finer, then averaged: MuPDF moves letters and shrunk pictures by a part of a pixel, which is not a change of the page. */
function difference(one: Uint8Array, other: Uint8Array, page = 0): number {
  const [a, b] = [look(one, page, 4), look(other, page, 4)];
  expect([b.width, b.height]).toEqual([a.width, a.height]);
  const [columns, rows] = [Math.ceil(a.width / 4), Math.ceil(a.height / 4)];
  const sums = new Float64Array(columns * rows * 3);
  a.data.forEach((value, at) => {
    const pixel = Math.floor(at / 3);
    sums[(Math.floor(pixel / a.width / 4) * columns + Math.floor((pixel % a.width) / 4)) * 3 + (at % 3)]! += value - b.data[at]!;
  });
  return sums.reduce((sum, value) => sum + Math.abs(value), 0) / a.data.length;
}
const near = (value: number[], expected: number[], margin = 12) => value.forEach((part, index) => expect(Math.abs(part - expected[index]!), `${value} is not ${expected}`).toBeLessThanOrEqual(margin));

test("Chinese, Japanese and Korean letters are the same as with the whole MuPDF, whose font is kept apart", () => {
  const files: [Uint8Array, string][] = [[makeAsian(), "application/pdf"], [new TextEncoder().encode("<p>中文 日本語 한국어 ㄅ</p>"), "text/html"]];
  const draw = (engine: typeof mupdf, [bytes, type]: [Uint8Array, string]) => Buffer.from(engine.Document.openDocument(bytes, type).loadPage(0).toPixmap([1, 0, 0, 1, 0, 0], engine.ColorSpace.DeviceRGB, false).getPixels()).toString("base64");
  const whole = (given: [Uint8Array, string]) => execFileSync(process.execPath, ["--input-type=module", "-e", `import * as mupdf from "mupdf"; process.stdout.write((${draw})(mupdf, [Buffer.from("${Buffer.from(given[0]).toString("base64")}", "base64"), "${given[1]}"]));`], { encoding: "utf8", maxBuffer: 1e8, stdio: "pipe" });
  for (const given of files) expect(draw(mupdf, given) === whole(given), given[1]).toBe(true);
});

/** A page 400 x 600 as it is seen, with a red square at its top left and "Top left" beside it, however it is turned and cropped in the file. */
function turned(rotate: 0 | 90 | 180 | 270, [left, bottom]: [number, number] = [0, 0], count = 1): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const [w, h] = rotate % 180 ? [600, 400] : [400, 600];
  const matrix = { 0: [1, 0, 0, 1, left, bottom], 90: [0, 1, -1, 0, left + w, bottom], 180: [-1, 0, 0, -1, left + w, bottom + h], 270: [0, -1, 1, 0, left, bottom + h] }[rotate];
  for (let page = 0; page < count; page++) {
    const object = pdf.addPage([left - 100, bottom - 100, left + w + 100, bottom + h + 100], rotate, { Font: { F: font } }, `${matrix.join(" ")} cm 1 0 0 rg 0 580 20 20 re f 0 g BT /F 20 Tf 30 580 Td (Top left ${page + 1}) Tj ET BT /F 20 Tf 100 -50 Td (Cropped out) Tj ET`);
    object.put("CropBox", [left, bottom, left + w, bottom + h]);
    pdf.insertPage(-1, object);
    pdf.loadPage(page).createLink([30, 0, 130, 20], "https://example.com/");
  }
  return pdf.saveToBuffer("compress=yes").asUint8Array().slice();
}

/** Something like a photo: soft shapes with a little noise. */
function photo(width: number, height: number, colors: number): Uint8Array {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const data = new Uint8Array(width * height * colors);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let color = 0; color < colors; color++) {
    data[(y * width + x) * colors + color] = Math.max(0, Math.min(255, 120 + 70 * Math.sin(x / (90 + 40 * color)) * Math.cos(y / 130) + (color === 0 && (x - width / 2) ** 2 + (y - height / 2) ** 2 < (width / 5) ** 2 ? 60 : 0) + (random() - 0.5) * 12));
  }
  return data;
}

function pixmapOf(data: Uint8Array, width: number, height: number, colors: number): mupdf.Pixmap {
  const pixmap = new mupdf.Pixmap({ 1: mupdf.ColorSpace.DeviceGray, 3: mupdf.ColorSpace.DeviceRGB, 4: mupdf.ColorSpace.DeviceCMYK }[colors]!, [0, 0, width, height], false);
  pixmap.getPixels().set(data);
  return pixmap;
}

type Picture = "photo" | "cmyk" | "masked" | "black" | "stencil" | "screenshot" | "indexed";

/** One page with one picture of a kind, much finer than needed. */
function pictured(kind: Picture): Uint8Array {
  const pdf = new mupdf.PDFDocument();
  const [width, height] = [1600, 1200];
  const name = (value: string) => pdf.newName(value);
  const base = { Type: name("XObject"), Subtype: name("Image"), Width: width, Height: height, BitsPerComponent: 8 };
  let image: mupdf.PDFObject;
  if (kind === "photo" || kind === "masked") {
    image = pdf.addRawStream(pixmapOf(photo(width, height, 3), width, height, 3).asJPEG(95, false), { ...base, ColorSpace: name("DeviceRGB"), Filter: name("DCTDecode") });
    if (kind === "masked") image.put("SMask", pdf.addStream(Uint8Array.from({ length: width * height }, (_, at) => (at % width < width / 2 ? 0 : 255)), { ...base, ColorSpace: name("DeviceGray") }));
  } else if (kind === "cmyk") {
    image = pdf.addStream(photo(width, height, 4), { ...base, ColorSpace: name("DeviceCMYK") });
  } else if (kind === "screenshot" || kind === "indexed") {
    const picture = (at: number) => { const [x, y] = [at % width, Math.floor(at / width)]; return y < 120 ? 2 : x % 200 < 40 && y % 60 < 12 ? 1 : 0; };
    const palette = [[250, 250, 250], [20, 40, 90], [40, 120, 220]];
    const indexes = Uint8Array.from({ length: width * height }, (_, at) => picture(at));
    image = kind === "indexed"
      ? pdf.addStream(indexes, { ...base, ColorSpace: [name("Indexed"), name("DeviceRGB"), 2, pdf.newByteString(palette.flat())] })
      : pdf.addStream(Uint8Array.from([...indexes].flatMap((index) => palette[index]!)), { ...base, ColorSpace: name("DeviceRGB") });
  } else {
    const row = width / 8;
    const bits = new Uint8Array(row * height).fill(255);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if ((x - 800) ** 2 + (y - 600) ** 2 < 400 ** 2 && (x + y) % 90 < 60) bits[y * row + (x >> 3)]! &= ~(128 >> (x & 7));
    image = pdf.addStream(bits, kind === "black" ? { ...base, BitsPerComponent: 1, ColorSpace: name("DeviceGray") } : { ...base, BitsPerComponent: 1, ImageMask: true });
  }
  pdf.insertPage(-1, pdf.addPage([0, 0, 240, 200], 0, { XObject: { Im: image } }, "0.9 1 0.9 rg 0 0 240 200 re f 0.7 0 0 rg q 200 0 0 150 20 25 cm /Im Do Q"));
  return pdf.saveToBuffer("compress=yes").asUint8Array().slice();
}

describe("organize", () => {
  const plan = (...pages: number[]) => ({ plan: JSON.stringify(pages.map((page) => ({ file: 0, page, turn: 0 }))), suffix: "-new" });
  const PAGE_2 = { bookmarks: ["Chapter2"], fields: ["Field2"], label: "A-5" };

  test.each<[string, Options]>([["split-pdf", { by: "ranges", ranges: "2" }], ["extract-pages", plan(1)], ["delete-pages", plan(1)], ["organize-pdf", { ...plan(1), each: true }]])("%s takes all of a page, and nothing of the others", async (tool, options) => {
    const bytes = checked((await run(tool, [file(makeTagged())], options)).files[0]!.bytes);
    const all = everythingIn(bytes);
    expect(TAGGED_WORDS.flatMap((word) => [`${word}1`, `${word}3`]).filter((word) => all.includes(word))).toEqual([]);
    expect(TAGGED_WORDS.map((word) => `${word}2`).filter((word) => !all.includes(word))).toEqual([]);
    const pdf = open(bytes), root = pdf.getTrailer().get("Root");
    expect([(pdf.loadOutline() ?? []).map(({ title }) => title), pdf.loadPage(0).getWidgets().map((field) => field.getName()), pdf.loadPage(0).getLabel()]).toEqual([PAGE_2.bookmarks, PAGE_2.fields, PAGE_2.label]);
    expect(root.get("Lang").asString()).toBe("fr-FR");
    expect(Array.from({ length: pdf.countObjects() - 1 }, (_, index) => pdf.newIndirect(index + 1)).filter((object) => object.isDictionary() && object.get("Type").toString() === "/Page")).toHaveLength(1);
    const paragraph = root.get("StructTreeRoot", "ParentTree", "Nums", 1, 0);
    expect([paragraph.get("ActualText").asString(), paragraph.get("Pg").asIndirect()]).toEqual(["Actual2", pdf.findPage(0).asIndirect()]);
  });

  test("a copy does not refer to what was already missing", async () => {
    // Ten links of this page lead to pages that were cut out of it.
    const source = open(fixture("latex").bytes), target = new mupdf.PDFDocument();
    destinations(source);
    const annotations = copier(target)(source.findPage(0).get("Annots"));
    const places = Array.from({ length: annotations.length }, (_, index) => annotations.get(index).get("A", "D", 0)).filter((place) => place.isIndirect());
    expect(places.filter((place) => place.resolve().isNull())).toEqual([]);
    const merged = open(only(await run("merge-pdf", [fixture("chrome"), fixture("latex")])));
    expect([0, 1].map((page) => merged.loadPage(page).getLinks().length)).toEqual([1, 12]);
  });

  const whole = (tool: string, options: Options = {}): [string, Options] => [tool, options];
  test.each<[string, Options]>([
    ...["split-pdf", "merge-pdf", "mix-pdf", "halve-pages", "pages-per-sheet", "booklet", "poster", "resize-pages", "compress-pdf", "remove-metadata", "remove-annotations", "flatten-pdf", "web-optimize", "unlock-pdf", "page-numbers", "watermark-pdf", "remove-blank-pages", "deskew-pdf"].map((tool) => whole(tool)),
    whole("organize-pdf", plan(2, 0, 1)), whole("delete-pages", plan(1, 2)), whole("extract-pages", { ...plan(0, 1, 2), each: true }), whole("crop-pdf", { frames: JSON.stringify([[5, 5, 570, 370], null, null]), remove: true }),
  ])("%s keeps what pages take from the list of pages", async (tool, options) => {
    const { files } = await run(tool, tool === "mix-pdf" || tool === "merge-pdf" ? [file(makeInherited()), file(makeInherited(), "b.pdf")] : [file(makeInherited())], options);
    const text = files.map(({ bytes }) => execFileSync("pdftotext", ["-", "-"], { input: checked(bytes), encoding: "utf8" })).join("\n");
    for (const word of tool === "delete-pages" ? ["Two", "Three", "Shared"] : ["One", "Two", "Three", "Shared"]) expect(text).toContain(word);
    if (["split-pdf", "extract-pages", "remove-metadata"].includes(tool)) expect(difference(makeInherited(), files[0]!.bytes)).toBe(0);
  });

  /** Page 1 says "Public", and page 2 is gone. What else can tell of page 2? */
  const FONT = "/Resources<</Font<</F 5 0 R>>>>", line = (text: string, y = 500) => `BT /F 20 Tf 20 ${y} Td (${text}) Tj ET\n`;
  type Objects = Parameters<typeof writePdf>[0];
  const two = (objects: Objects, { root = "", first = "", second = "", all = "", own = FONT } = {}) => writePdf({
    1: `<</Type/Catalog/Pages 2 0 R${root}>>`, 2: `<</Type/Pages/Kids[3 0 R 6 0 R]/Count 2${all}>>`, 3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 600]${own}/Contents 4 0 R${first}>>`, 4: ["", line("Public")],
    5: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>", 6: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 600]${own}/Contents 7 0 R${second}>>`, 7: ["", line("Secret")], ...objects,
  });
  const FIELD = "<</Type/Annot/Subtype/Widget/FT/Tx/T(b)/V(Secret)/Rect[0 0 100 20]>>", MARK = (more: string) => ({ 8: "<</First 9 0 R/Last 9 0 R/Count 1>>", 9: `<</Title(Secret)/Parent 8 0 R${more}>>` });
  test.each<[string, Uint8Array]>([
    ["a field that does not say its page", two({ 8: FIELD }, { second: "/Annots[8 0 R]", root: "/AcroForm<</Fields[8 0 R]>>" })],
    ["a field in two parts", two({ 8: "<</FT/Tx/T(b)/V(Secret)/Kids[9 0 R]>>", 9: "<</Type/Annot/Subtype/Widget/Parent 8 0 R/Rect[0 0 100 20]>>" }, { second: "/Annots[9 0 R]", root: "/AcroForm<</Fields[8 0 R]>>" })],
    ["the second copy of a form", two({ 8: FIELD, 9: ["", "<v>Secret</v>"] }, { second: "/Annots[8 0 R]", root: "/AcroForm<</Fields[8 0 R]/XFA 9 0 R>>" })],
    ["an entry that a program added", two({ 9: "<</Holder 7 0 R>>" }, { first: "/Extra 9 0 R", root: "/Company(Secret)" })],
    ["a bookmark that leads nowhere", two(MARK(""), { root: "/Outlines 8 0 R" })],
    ["a bookmark that runs a script", two(MARK("/A<</S/JavaScript/JS(this.pageNum=1)>>"), { root: "/Outlines 8 0 R" })],
    ["the name of a layer", two({ 8: "<</Type/OCG/Name(Secret)>>", 9: "<</Type/OCG/Name(Kept)>>", 4: ["", `/OC /A BDC ${line("Public")}EMC`] }, { own: "/Resources<</Font<</F 5 0 R>>/Properties<</A 9 0 R>>>>", second: "/Annots[<</Type/Annot/Subtype/Square/Rect[0 0 9 9]/OC 8 0 R>>]", root: "/OCProperties<</OCGs[8 0 R 9 0 R]/D<</ON[9 0 R]/Order[[(Secret)8 0 R]9 0 R]>>>>" })],
    ["the choice of a group of buttons", two({ 8: "<</FT/Btn/Ff 49152/T(b)/V/Secret/Kids[9 0 R 10 0 R]>>", 9: "<</Type/Annot/Subtype/Widget/Parent 8 0 R/Rect[0 0 10 10]/AS/Off>>", 10: "<</Type/Annot/Subtype/Widget/Parent 8 0 R/Rect[0 0 10 10]/AS/Secret>>" }, { first: "/Annots[9 0 R]", second: "/Annots[10 0 R]", root: "/AcroForm<</Fields[8 0 R]>>" })],
    ["the old list of named places", two({ 8: "<</D[6 0 R/Fit]/T(Secret)>>" }, { root: "/Dests<</Secret 8 0 R/Kept[3 0 R/Fit]>>" })],
    ["the parts of a print run", two({ 8: "<</Type/DPartRoot/DPartRootNode 9 0 R>>", 9: "<</Type/DPart/Parent 8 0 R/DParts[[10 0 R 11 0 R]]>>", 10: "<</Type/DPart/Parent 9 0 R/Start 3 0 R>>", 11: "<</Type/DPart/Parent 9 0 R/Start 6 0 R/DPM<</Name(Secret)>>>>" }, { first: "/DPart 10 0 R", second: "/DPart 11 0 R", root: "/DPartRoot 8 0 R" })],
    ["the summary of a table", two({ 11: "<</Type/StructTreeRoot/K 12 0 R>>", 12: "<</Type/StructElem/S/Table/P 11 0 R/K[13 0 R 14 0 R]/A[<</O/Table/Summary(Secret)>>0]>>", 13: "<</Type/StructElem/S/P/P 12 0 R/K<</Type/MCR/Pg 6 0 R/MCID 0>>>>", 14: "<</Type/StructElem/S/P/P 12 0 R/Pg 3 0 R/K 0>>" }, { root: "/StructTreeRoot 11 0 R" })],
    ["one drawing of which each page shows a part", two({ 4: ["", "/X Do"], 7: ["", "1 0 0 1 0 600 cm /X Do"], 8: [`/Type/XObject/Subtype/Form/BBox[0 -600 400 600]${FONT}`, line("Public") + line("Secret", -100)] }, { own: "/Resources<</XObject<</X 8 0 R>>>>" })],
    ["one content of which each page shows a part", writePdf({ 1: "<</Type/Catalog/Pages 2 0 R>>", 2: "<</Type/Pages/Kids[3 0 R 6 0 R]/Count 2>>", 3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 600]${FONT}/Contents 4 0 R>>`, 6: `<</Type/Page/Parent 2 0 R/MediaBox[200 0 400 600]${FONT}/Contents 4 0 R>>`, 4: ["", `${line("Public")}1 0 0 1 200 0 cm ${line("Secret")}`], 5: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>" })],
    ["resources that all pages share", two({ 4: ["", "/X1 Do"], 7: ["", "/X2 Do"], 8: ["/Type/XObject/Subtype/Form/BBox[0 0 400 600]", line("Public")], 9: ["/Type/XObject/Subtype/Form/BBox[0 0 400 600]", line("Secret")], 10: [`/Type/Pattern/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 99 40]/XStep 99/YStep 40${FONT}`, line("Secret", 10)] }, { own: "", all: "/Resources<</Font<</F 5 0 R>>/XObject<</X1 8 0 R/X2 9 0 R>>/Properties<</P<</ActualText(Secret)>>>>/Pattern<</P 10 0 R>>>>" })],
  ])("a page that goes leaves nothing in %s", async (_, bytes) => {
    expect(everythingIn(bytes)).toContain("Secret");
    for (const [tool, options] of [["split-pdf", {}], ["delete-pages", plan(0)]] as const) {
      const made = checked((await run(tool, [file(bytes)], options)).files[0]!.bytes);
      expect(everythingIn(made)).not.toContain("Secret");
      expect(textOf(made, 0).trim()).toBe("Public");
      expect(difference(bytes, made)).toBe(0);
    }
  });

  test("a script that can name a field of another page is announced", async () => {
    const bytes = two({ 8: "<</Type/Annot/Subtype/Widget/FT/Tx/T(total)/Rect[0 0 100 20]/AA<</C<</S/JavaScript/JS(getField\\('Secret'\\))>>>>>>" }, { first: "/Annots[8 0 R]", root: "/AcroForm<</Fields[8 0 R]>>" });
    for (const [tool, options] of [["split-pdf", {}], ["delete-pages", plan(0)]] as const) expect((await run(tool, [file(bytes)], options)).notes!.join()).toContain("The scripts of the fields that are kept can name fields of the other pages. Remove metadata takes them out.");
  });

  const cropped = (objects: Objects, content = "", page = "", root = "", resources = "") => writePdf({ 1: `<</Type/Catalog/Pages 2 0 R${root}>>`, 2: "<</Type/Pages/Kids[3 0 R]/Count 1>>", 3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 600]/Resources<</Font<</F 5 0 R>>${resources}>>/Contents 4 0 R${page}>>`, 4: ["", line("Public", 300) + content], 5: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>", ...objects });
  const PATTERN: [string, string] = [`/Type/Pattern/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 99 40]/XStep 99/YStep 40${FONT}`, line("Secret", 10)];
  test.each<[string, Uint8Array, RegExp | null]>([
    ["a field", cropped({ 8: FIELD.replace("[0 0 100 20]", "[50 550 150 570]/P 3 0 R") }, "", "/Annots[8 0 R]", "/AcroForm<</Fields[8 0 R]>>"), null],
    ["a repeated pattern", cropped({ 8: PATTERN }, "/Pattern cs /P scn 50 550 99 40 re f", "", "", "/Pattern<</P 8 0 R>>"), null],
    ["a pattern across the edge", cropped({ 8: PATTERN }, "/Pattern cs /P scn 50 100 99 400 re f", "", "", "/Pattern<</P 8 0 R>>"), /1 pattern/],
    ["a pattern that shows once", cropped({ 8: PATTERN }, "/Pattern cs /P scn 50 260 40 200 re f", "", "", "/Pattern<</P 8 0 R>>"), /1 pattern/],
    ["words in a mask", cropped({ 8: "<</Type/ExtGState/SMask<</S/Alpha/G 9 0 R>>>>", 9: [`/Type/XObject/Subtype/Form/BBox[0 0 400 600]/Group<</S/Transparency>>${FONT}`, line("Secret")] }, "/G gs 50 290 100 30 re f", "", "", "/ExtGState<</G 8 0 R>>"), /1 mask/],
    ["the bookmark of a part", cropped({ 8: "<</First 9 0 R/Last 9 0 R/Count 1>>", 9: "<</Title(Secret)/Parent 8 0 R/Dest[3 0 R/XYZ 0 520 0]>>" }, line("Other"), "", "/Outlines 8 0 R"), /1 bookmark leads to a part that was cut off/],
    ["a drawing across the edge", cropped({}, "100 300 m 110 310 l 177 555 l 33 566 l h f"), /1 drawing/],
  ])("cropping for good takes away %s, or says that it stays", async (_, bytes, stays) => {
    const { files, notes } = await run("crop-pdf", [file(bytes)], { frames: JSON.stringify([[0, 250, 400, 350]]), remove: true });
    if (stays) expect(notes!.join()).toMatch(stays);
    else expect([everythingIn(checked(files[0]!.bytes)).includes("Secret"), notes]).toEqual([false, []]);
    expect(textOf(files[0]!.bytes, 0)).toContain("Public");
  });

  test.each([["crop-pdf", { frames: JSON.stringify([[0, 0, 100, 100]]), remove: false }], ["halve-pages", { cut: "auto" }]])("%s says that the rest is only hidden", async (tool, options) => {
    const { notes } = await run(tool, [file(makePdf(1))], options);
    expect(notes!.join()).toMatch(/only hidden/);
  });

  test("merge keeps the page numbers and the language of each file", async () => {
    const bytes = only(await run("merge-pdf", [file(makePdf(2, "Plain", undefined, false)), file(makeTagged())]));
    const pdf = open(bytes);
    expect(Array.from({ length: 5 }, (_, page) => pdf.loadPage(page).getLabel())).toEqual(["1", "2", "i", "A-5", "A-6"]);
    expect(pdf.getTrailer().get("Root", "Lang").asString()).toBe("fr-FR");
  });

  test("keeps the order of tags, labels and links when pages change places", async () => {
    const pdf = open(only(await run("organize-pdf", [file(makeTagged())], plan(2, 0, 0, 1))));
    expect([0, 1, 2, 3].map((page) => pdf.loadPage(page).getLabel())).toEqual(["A-6", "i", "i", "A-5"]);
    expect([0, 1, 2, 3].map((page) => pdf.resolveLink(pdf.loadPage(page).getLinks()[0]!))).toEqual([1, 3, 3, 0]);
    expect(pdf.loadOutline()!.map(({ page }) => page)).toEqual([1, 3, 0]);
  });

  test("merge keeps links, fields, layers and bookmarks", async () => {
    const latex = fixture("latex");
    const { files, notes } = await run("merge-pdf", [file(makePdf(3, "First"), "one.pdf"), file(makePdf(300, "Second"), "two.pdf"), latex]);
    const bytes = checked(files[0]!.bytes);
    const pdf = open(bytes);
    expect(pdf.countPages()).toBe(304);
    expect([textOf(bytes, 0), textOf(bytes, 3), textOf(bytes, 302)].map((text) => text.split("\n")[0])).toEqual(["First 1", "Second 1", "Second 300"]);
    expect(textOf(bytes, 303)).toBe(textOf(latex.bytes, 0));
    const outline = pdf.loadOutline()!;
    expect(outline.map(({ title, page, down }) => [title, page, down?.length ?? 0])).toEqual([["one", 0, 3], ["two", 3, 300], ["latex", 303, (open(latex.bytes).loadOutline() ?? []).length]]);
    expect(outline[1]!.down![299]!.page).toBe(302);
    expect(pdf.resolveLink(pdf.loadPage(3).getLinks()[0]!)).toBe(302);
    const names = Array.from({ length: 4 }, (_, page) => pdf.loadPage(page).getWidgets()[0]!.getName());
    expect(names).toEqual(["field1", "field2", "field3", "field1_2"]);
    expect(notes!.join()).toContain("3 form fields of two.pdf");
  });

  test.each([
    ["ranges", { by: "ranges", ranges: "1-3, 5, 7-6" }, [["Page 1", "Page 2", "Page 3"], ["Page 5"], ["Page 7", "Page 6"]]],
    ["each page", { by: "ranges" }, Array.from({ length: 7 }, (_, page) => [`Page ${page + 1}`])],
    ["every 3", { by: "every", every: 3 }, [["Page 1", "Page 2", "Page 3"], ["Page 4", "Page 5", "Page 6"], ["Page 7"]]],
    ["text", { by: "text", text: "page 4" }, [["Page 1", "Page 2", "Page 3"], ["Page 4", "Page 5", "Page 6", "Page 7"]]],
    ["bookmarks", { by: "bookmarks" }, Array.from({ length: 7 }, (_, page) => [`Page ${page + 1}`])],
  ])("split by %s", async (_, options, expected) => {
    const { files } = await run("split-pdf", [file(makePdf(7))], options);
    expect(files.map(({ bytes }) => texts(checked(bytes)))).toEqual(expected);
    expect(new Set(files.map(({ name }) => name)).size).toBe(files.length);
  });

  test("split by size stays under the size, and leaves out what other pages use", async () => {
    const pdf = new mupdf.PDFDocument();
    const images = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`Im${index}`, pdf.addImage(new mupdf.Image(pixmapOf(photo(500 + index, 400, 3), 500 + index, 400, 3).asJPEG(95, false)))]));
    const shared = pdf.addObject({ XObject: images });
    for (let page = 0; page < 6; page++) pdf.insertPage(-1, pdf.addPage([0, 0, 300, 300], 0, shared, `200 0 0 200 0 0 cm /Im${page} Do`));
    const bytes = pdf.saveToBuffer("compress=yes").asUint8Array().slice();
    const limit = (bytes.length / 6) * 2.5;
    const { files } = await run("split-pdf", [file(bytes)], { by: "size", megabytes: limit / 1e6 });
    expect(files.map((part) => open(checked(part.bytes)).countPages())).toEqual([2, 2, 2]);
    for (const part of files) expect(part.bytes.length).toBeLessThanOrEqual(limit);
  });

  test("mix takes pages in turn", async () => {
    const files = [file(makePdf(3, "Odd"), "a.pdf"), file(makePdf(3, "Even"), "b.pdf")];
    expect(texts(only(await run("mix-pdf", files, { reverse: true })))).toEqual(["Odd 1", "Even 3", "Odd 2", "Even 2", "Odd 3", "Even 1"]);
  });

  test.each([0, 90, 180, 270] as const)("halve a page turned by %i", async (rotate) => {
    const pdf = open(only(await run("halve-pages", [file(turned(rotate, [50, 70]))])));
    expect(pdf.countPages()).toBe(2);
    const bytes = pdf.saveToBuffer("").asUint8Array().slice();
    const top = look(bytes, 0);
    expect([top.width, top.height]).toEqual([400, 300]);
    near(top.at(10, 10), [255, 0, 0]);
    expect(textOf(bytes, 0)).toContain("Top left");
    expect(textOf(bytes, 1)).not.toContain("Top left");
    expect([pdf.loadPage(0).getLinks().length, pdf.loadPage(1).getLinks().length]).toEqual([1, 0]);
  });

  test.each([["2", 5], ["4", 3], ["6", 2], ["9", 1], ["16", 1]])("%s pages on each sheet", async (count, sheets) => {
    const bytes = only(await run("pages-per-sheet", [file(makePdf(9))], { count, border: true }));
    const pdf = open(bytes);
    expect(pdf.countPages()).toBe(sheets);
    expect(Array.from({ length: sheets }, (_, page) => textOf(bytes, page)).join().match(/Page \d/g)).toEqual(Array.from({ length: 9 }, (_, page) => `Page ${page + 1}`));
    expect(pdf.loadOutline()![8]!.page).toBe(sheets - 1);
    expect(pdf.resolveLink(pdf.loadPage(0).getLinks()[0]!)).toBe(sheets - 1);
  });

  // MuPDF numbers the objects anew when it saves, and does it twice for a list of fonts that two pages share.
  test.each(["booklet", "pages-per-sheet", "poster", "halve-pages", "remove-watermark"])("%s keeps the fonts of every page", async (tool) => {
    const pdf = new mupdf.PDFDocument();
    for (let index = 0; index < 40; index++) pdf.addObject({ Unused: index });
    const fonts = ["Helvetica", "Times-Roman", "Courier"].map((name) => pdf.addSimpleFont(new mupdf.Font(name), "Latin"));
    for (const [index, font] of fonts.entries()) {
      const page = pdf.addPage([0, 0, 400, 600], 0, {}, `BT /F 20 Tf 20 400 Td (Words ${index}) Tj ET BT /F 50 Tf 20 200 Td (DRAFT) Tj ET`);
      page.put("Resources", { Font: { F: font } });
      pdf.insertPage(-1, page);
    }
    // As the descriptions of tagged files do, this keeps the first pages in the file after they became drawings.
    for (const [index, font] of fonts.entries()) font.put("Described", { Pg: pdf.findPage(index) });
    const bytes = only(await run(tool, [file(pdf.saveToBuffer("").asUint8Array().slice())], tool === "remove-watermark" ? { text: "draft" } : {}));
    const { stdout, stderr } = spawnSync("pdftotext", ["-", "-"], { input: bytes, encoding: "utf8" });
    expect(stderr).toBe("");
    for (const index of fonts.keys()) expect(stdout).toContain(`Words ${index}`);
  });

  test("booklet folds in the right order", async () => {
    const bytes = only(await run("booklet", [file(makePdf(6))]));
    expect(Array.from({ length: 4 }, (_, page) => textOf(bytes, page).match(/Page \d/g))).toEqual([["Page 1"], ["Page 2"], ["Page 6", "Page 3"], ["Page 4", "Page 5"]]);
    const sheet = open(bytes).loadPage(0);
    expect((sheet.search("Page 1", {})[0]![0]!)[0]).toBeGreaterThan(841 / 2);
  });

  test("poster shows each part once, with the overlap", async () => {
    const bytes = only(await run("poster", [file(turned(90, [30, 40]))], { columns: 2, rows: 2 }));
    expect(open(bytes).countPages()).toBe(4);
    const first = look(bytes, 0);
    const red = first.data.reduce((sum, _, at) => sum + (at % 3 === 0 && first.data[at]! > 200 && first.data[at + 1]! < 50 ? 1 : 0), 0);
    expect(red).toBeGreaterThan(40 * 40);
    expect(textOf(bytes, 0)).toContain("Top left");
  });

  test.each([["over", [0, 0, 255]], ["under", [255, 0, 0]]])("overlay %s", async (place, color) => {
    const letterhead = new mupdf.PDFDocument();
    letterhead.insertPage(-1, letterhead.addPage([0, 0, 200, 300], 0, {}, "0 0 1 rg 0 290 100 10 re f"));
    const other = file(letterhead.saveToBuffer("").asUint8Array().slice(), "letterhead.pdf");
    const bytes = only(await run("overlay-pdf", [file(turned(270, [20, 10], 2))], { overlay: other, place }));
    for (const page of [0, 1]) {
      near(look(bytes, page).at(5, 5), color as number[]);
      near(look(bytes, page).at(190, 5), [0, 0, 255]);
    }
  });

  test.each([0, 90, 180, 270] as const)("resize a page turned by %i", async (rotate) => {
    const bytes = only(await run("resize-pages", [file(turned(rotate, [-50, 70]))], { paper: "a4", margin: 50 }));
    const page = look(bytes);
    expect([page.width, page.height]).toEqual([596, 842]);
    const scale = Math.min(495.28 / 400, 741.89 / 600);
    const [left, top] = [(595.28 - 400 * scale) / 2, (841.89 - 600 * scale) / 2];
    near(page.at(left + 8, top + 8), [255, 0, 0]);
    near(page.at(left - 4, top + 8), [255, 255, 255]);
    expect(textOf(bytes, 0)).not.toContain("Cropped");
    near(open(bytes).loadPage(0).getLinks()[0]!.getBounds(), [left + 30 * scale, top, left + 130 * scale, top + 20 * scale], 2);
  });

  test.each([["heading", {}, "Sales report 2024"], ["title", {}, "The/title"], ["first", {}, "ACME Ltd"], ["after", { word: "invoice number" }, "INV-0042"]])("rename by %s", async (by, options, expected) => {
    const pdf = new mupdf.PDFDocument();
    const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
    pdf.insertPage(-1, pdf.addPage([0, 0, 400, 400], 0, { Font: { F: font } }, "BT /F 10 Tf 20 380 Td (ACME Ltd) Tj ET BT /F 30 Tf 20 300 Td (Sales report) Tj 0 -34 Td (2024) Tj ET BT /F 10 Tf 20 200 Td (Invoice number: INV-0042) Tj ET"));
    pdf.setMetaData("info:Title", "The/title");
    const sample = file(pdf.saveToBuffer("").asUint8Array().slice());
    const { files } = await run("rename-pdf", [sample, sample], { by, ...options });
    expect(files.map(({ name }) => name)).toEqual([`${expected.replace("/", " ")}.pdf`, `${expected.replace("/", " ")} (2).pdf`]);
  });
});

describe("stamps", () => {
  const TURNS = ([0, 90, 180, 270] as const).flatMap((rotate) => [[rotate, [0, 0]], [rotate, [-30, 45]]] as [0 | 90 | 180 | 270, [number, number]][]);

  test.each(TURNS)("page numbers are upright on a page turned by %i and cropped at %j", async (rotate, origin) => {
    const bytes = only(await run("page-numbers", [file(turned(rotate, origin, 3))], { format: "Page {n} of {total}", position: "bottom-right", size: 12, margin: 20 }));
    const page = open(bytes).loadPage(1);
    const [quad] = page.search("Page 2 of 3", {})[0]!;
    const [left, top, right, , , bottom] = quad!;
    expect(right).toBeGreaterThan(left); // written from left to right
    expect(bottom).toBeGreaterThan(top);
    near([right!, bottom!], [380, 580], 4);
  });

  test.each([
    ["accents", "Café Łódź ğüş ñ €"], ["Cyrillic", "Черновик їжак"], ["Greek", "Αντίγραφο Ώρα"], ["Chinese", "草稿 機密"], ["Japanese and Korean", "ひらがな 한국어"],
  ])("header with %s", async (_, header) => {
    const bytes = only(await run("header-footer", [file(turned(0))], { header, footer: "{file} {n}/{total}" }));
    expect(textOf(bytes, 0).normalize("NFC")).toContain(header);
    expect(textOf(bytes, 0)).toContain("sample 1/1");
    expect(bytes.length).toBeLessThan(60_000); // only the letters used
  });

  test("letters that cannot be written are refused", async () => {
    await expect(run("header-footer", [file(turned(0))], { header: "سري" })).rejects.toThrow(/cannot be written/);
  });

  test("Bates numbers go on across files", async () => {
    const { files, notes } = await run("bates-numbering", [file(makePdf(2), "a.pdf"), file(makePdf(2), "b.pdf")], { prefix: "ABC-", start: 9 });
    expect(files.flatMap(({ bytes }) => [0, 1].map((page) => /ABC-\d+/.exec(textOf(checked(bytes), page))?.[0]))).toEqual(["ABC-000009", "ABC-000010", "ABC-000011", "ABC-000012"]);
    expect(notes).toContain("b.pdf: ABC-000011 to ABC-000012");
  });

  test.each([["over", {}], ["under", { place: "under" }], ["tiled", { tile: true }], ["huge", { size: 200 }]])("watermark %s, then removed", async (_, options) => {
    for (const rotate of [0, 90] as const) {
      const before = turned(rotate, [10, 20], 3);
      const marked = only(await run("watermark-pdf", [file(before)], { text: "SECRET", ...options }));
      expect(textOf(marked, 1)).toMatch(/SECRET/);
      expect(difference(before, marked, 1)).toBeGreaterThan(0.2);
      const clean = only(await run("remove-watermark", [file(marked)]));
      expect(difference(before, clean, 1)).toBe(0);
      expect(textOf(clean, 1)).toBe(textOf(before, 1));
    }
  });

  test("watermark with a picture", async () => {
    const image: InputFile = { name: "logo.png", bytes: pixmapOf(new Uint8Array(100 * 50 * 3).fill(0).map((_, at) => (at % 3 === 2 ? 255 : 0)), 100, 50, 3).asPNG().slice() };
    const bytes = only(await run("watermark-pdf", [file(turned(180, [5, 5]))], { source: "image", image, scale: 50, angle: 0, opacity: 100 }));
    near(look(bytes).at(200, 300), [0, 0, 255]);
    near(look(bytes).at(110, 260), [0, 0, 255]);
    near(look(bytes).at(110, 240), [255, 255, 255]);
  });

  test.each([
    ["repeated and slanted", (font: string) => `q /Gs gs 0.7 0.7 -0.7 0.7 100 100 cm BT /${font} 50 Tf (DRAFT) Tj ET Q`, ""],
    ["by its text", (font: string) => `BT /${font} 50 Tf 100 100 Td (DRAFT) Tj ET`, "Draft"],
    ["inside other text", (font: string) => `BT /${font} 20 Tf 100 100 Td (Kept line) Tj 0 40 Td (DRAFT) Tj 0 40 Td (Also kept) Tj ET`, "draft"],
  ])("remove a watermark %s", async (_, mark, text) => {
    const pdf = new mupdf.PDFDocument();
    const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
    for (let page = 0; page < 3; page++) pdf.insertPage(-1, pdf.addPage([0, 0, 400, 400], 0, { Font: { F: font }, ExtGState: { Gs: { ca: 0.4 } } }, `BT /F 12 Tf 20 380 Td (Company header) Tj ET BT /F 12 Tf 20 350 Td (A draft of page ${page + 1}) Tj ET ${mark("F")}`));
    const bytes = only(await run("remove-watermark", [file(pdf.saveToBuffer("").asUint8Array().slice())], { text }));
    for (const page of [0, 1, 2]) {
      expect(textOf(bytes, page)).toContain("Company header");
      expect(textOf(bytes, page)).toContain(`A draft of page ${page + 1}`);
      expect(textOf(bytes, page)).not.toContain("DRAFT");
      if (mark("F").includes("Kept")) expect(textOf(bytes, page)).toMatch(/Kept line[^]*Also kept|Also kept[^]*Kept line/);
    }
  });

  test("nothing to remove is said, also when an empty drawing covers the pages", async () => {
    const pdf = new mupdf.PDFDocument();
    const empty = pdf.addStream(" ", { Type: pdf.newName("XObject"), Subtype: pdf.newName("Form"), BBox: [0, 0, 400, 400] });
    for (let page = 0; page < 3; page++) pdf.insertPage(-1, pdf.addPage([0, 0, 400, 400], 0, { XObject: { Fm: empty } }, "q /Fm Do Q"));
    for (const sample of [fixture("latex"), file(pdf.saveToBuffer("").asUint8Array().slice())]) await expect(run("remove-watermark", [sample])).rejects.toThrow(/No watermark/);
  });

  test.each([["horizontal", 390, 10], ["vertical", 10, 590]])("flip %s", async (direction, x, y) => {
    for (const rotate of [0, 90, 180, 270] as const) near(look(only(await run("flip-pdf", [file(turned(rotate, [12, 34]))], { direction }))).at(x, y), [255, 0, 0]);
  });

  test("opening view", async () => {
    const root = open(only(await run("viewer-preferences", [file(makePdf(2))], { layout: "TwoPageRight", mode: "UseOutlines" }))).getTrailer().get("Root");
    expect([root.get("PageLayout"), root.get("PageMode"), root.get("ViewerPreferences", "DisplayDocTitle")].map(String)).toEqual(["/TwoPageRight", "/UseOutlines", "true"]);
  });
});

describe("colors", () => {
  /** A red band, a gray band, a blue picture and black text. */
  function colored(): Uint8Array {
    const pdf = new mupdf.PDFDocument();
    const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
    const image = pdf.addImage(new mupdf.Image(pixmapOf(Uint8Array.from({ length: 30000 }, (_, at) => [30, 60, 200][at % 3]!), 100, 100, 3)));
    pdf.insertPage(-1, pdf.addPage([0, 0, 300, 300], 0, { Font: { F: font }, XObject: { Im: image } }, "1 0 0 rg 0 200 300 100 re f 0.6 g 0 150 300 50 re f q 100 0 0 100 0 0 cm /Im Do Q 0 0 0 rg BT /F 40 Tf 120 50 Td (Words) Tj ET 200 100 60 30 re f"));
    return pdf.saveToBuffer("compress=yes").asUint8Array().slice();
  }
  const places = { red: [150, 50], gray: [150, 125], blue: [50, 250], white: [290, 290], black: [230, 185] } as const;

  test.each([
    ["grayscale-pdf", {}, { red: [129, 129, 129], gray: [153, 153, 153], blue: [85, 85, 85], white: [255, 255, 255], black: [0, 0, 0] }, 25],
    ["invert-pdf", {}, { red: [0, 255, 255], gray: [102, 102, 102], blue: [225, 195, 55], white: [0, 0, 0], black: [255, 255, 255] }, 3],
    ["adjust-colors", { contrast: 50 }, { red: [255, 0, 0], gray: [178, 178, 178], blue: [0, 0, 255], white: [255, 255, 255], black: [0, 0, 0] }, 6],
    ["adjust-colors", { contrast: -50 }, { red: [204, 51, 51], gray: [143, 143, 143], white: [204, 204, 204], black: [51, 51, 51] }, 3],
    ["adjust-colors", { brightness: 50 }, { red: [255, 0, 0], gray: [204, 204, 204], white: [255, 255, 255], black: [0, 0, 0] }, 3],
    ["adjust-colors", { brightness: -50 }, { gray: [96, 96, 96], white: [159, 159, 159] }, 3],
    ["adjust-colors", { saturation: -100 }, { red: [77, 77, 77], gray: [153, 153, 153], white: [255, 255, 255] }, 3],
    ["pdf-to-cmyk", {}, { red: [237, 28, 36], gray: [153, 153, 153], white: [255, 255, 255], black: [30, 30, 30] }, 35],
  ])("%s %j", async (tool, options, expected, margin) => {
    const bytes = only(await run(tool, [file(colored())], options));
    const page = look(bytes);
    for (const [name, color] of Object.entries(expected)) near(page.at(...(places[name as keyof typeof places] as unknown as [number, number])), color, margin);
    expect(textOf(bytes, 0)).toContain("Words");
  });

  test("print-ready pages have no other color than CMYK, and black text uses only black ink", async () => {
    const pdf = open(only(await run("pdf-to-cmyk", [file(colored())])));
    const content = pdf.findPage(0).get("Contents").readStream().asString();
    expect(content).not.toMatch(/\brg\b|\bRG\b/);
    expect(content).toMatch(/(^|\s)0 g\b|0 0 0 1 k\b/);
    const image = pdf.findPage(0).getInheritable("Resources").get("XObject").asJS() as object;
    expect(JSON.stringify(image)).not.toContain("DeviceRGB");
  });

  test.each([["rasterize-pdf", 3], ["scanned-look", 40]])("%s leaves pictures only", async (tool, margin) => {
    for (const sample of [file(turned(90, [20, 30], 2)), fixture("chrome")]) {
      const bytes = only(await run(tool, [sample]));
      expect(texts(bytes).join("")).toBe("");
      expect(difference(sample.bytes, bytes)).toBeLessThan(margin);
    }
  });

  test.each(["pdf-to-pdfa", "grayscale-pdf", "text-to-outlines"])("%s keeps links, page numbers and language", async (tool) => {
    const [latex, tagged] = [fixture("latex"), file(makeTagged())];
    const links = (bytes: Uint8Array) => open(bytes).loadPage(0).getLinks().map((link) => [link.isExternal() ? link.getURI() : open(bytes).resolveLink(link), ...link.getBounds().map(Math.round)]);
    expect(links(latex.bytes)).toHaveLength(12);
    expect(links((await run(tool, [latex])).files[0]!.bytes)).toEqual(links(latex.bytes));
    const { files, notes } = await run(tool, [tagged]);
    const made = checked(files[0]!.bytes), root = open(made).getTrailer().get("Root");
    expect(links(made)).toEqual(links(tagged.bytes));
    expect(root.get("Lang").asString()).toBe("fr-FR");
    expect([0, 1, 2].map((page) => open(made).loadPage(page).getLabel())).toEqual(["i", "A-5", "A-6"]);
    expect(notes!.join()).toContain("tags for screen readers were left out");
  });

  test("outlines say when they make a file much larger", async () => {
    const { files, notes } = await run("text-to-outlines", [fixture("columns")]);
    const grew = files[0]!.bytes.length > 3 * fixture("columns").bytes.length && files[0]!.bytes.length > 1e6;
    expect(grew).toBe(true);
    expect(notes!.join()).toMatch(/grew from 90 kB to \d/);
  });

  test("outlines keep the look without fonts", async () => {
    const sample = fixture("latex");
    const bytes = only(await run("text-to-outlines", [sample]));
    expect(textOf(bytes, 0).trim()).toBe("");
    expect(execFileSync("pdffonts", ["-"], { input: bytes, encoding: "utf8" }).trim().split("\n")).toHaveLength(2);
    expect(difference(sample.bytes, bytes)).toBeLessThan(2);
  });

  test.each([["all", 0, 0], ["fields", 0, 1], ["annotations", 1, 0]])("flatten %s", async (what, fields, annotations) => {
    const pdf = open(makePdf(1));
    pdf.loadPage(0).createAnnotation("Square").setRect([100, 300, 200, 400]);
    const bytes = only(await run("flatten-pdf", [file(pdf.saveToBuffer("").asUint8Array().slice())], { what }));
    const page = open(bytes).loadPage(0);
    expect([page.getWidgets().length, page.getAnnotations().length, page.getLinks().length]).toEqual([fields, annotations, 1]);
    if (!fields) expect(textOf(bytes, 0)).toContain("value 1");
  });
});

describe("compress", () => {
  test.each<[Picture, number]>([["photo", 0.12], ["cmyk", 0.05], ["masked", 0.12], ["black", 0.9], ["stencil", 0.9], ["screenshot", 1], ["indexed", 1]])("a %s gets smaller and looks the same", async (kind, share) => {
    const before = pictured(kind);
    const bytes = only(await run("compress-pdf", [file(before)]));
    expect(bytes.length).toBeLessThan(before.length * share);
    expect(difference(before, bytes)).toBeLessThan(1);
  });

  test.each(["chrome", "latex", "libreoffice", "macos"])("%s looks the same, and is never larger", async (name) => {
    const sample = fixture(name);
    const bytes = only(await run("compress-pdf", [sample], { level: "light" }));
    expect(bytes.length).toBeLessThanOrEqual(sample.bytes.length);
    expect(textOf(bytes, 0)).toBe(textOf(sample.bytes, 0));
    expect(difference(sample.bytes, bytes)).toBeLessThan(0.5);
    const again = await run("compress-pdf", [file(bytes)], { level: "light" });
    expect(again.files[0]!.bytes.length).toBeLessThanOrEqual(bytes.length);
  });

  test("reaches a size, or says how close it came", async () => {
    const before = pictured("photo");
    const reached = await run("compress-pdf", [file(before)], { level: "target", megabytes: 0.05 });
    expect(only(reached).length).toBeLessThanOrEqual(50_000);
    expect(only(reached).length).toBeGreaterThan(10_000);
    const impossible = await run("compress-pdf", [file(before)], { level: "target", megabytes: 0.0005 });
    expect(impossible.notes!.join()).toMatch(/cannot go down/);
  });
});

/** A PDF with a part written wrongly. */
const spoiled = (part: RegExp, by: string): Uint8Array => new Uint8Array(Buffer.from(Buffer.from(makePdf(2)).toString("latin1").replace(part, by), "latin1"));

describe("files", () => {
  test("repair a file cut in the middle and one without its index", async () => {
    const whole = makePdf(5);
    const noIndex = new Uint8Array(Buffer.from(Buffer.from(whole).toString("latin1").replace(/startxref\s+\d+/, "startxref\n999999"), "latin1"));
    expect(texts(only(await run("repair-pdf", [file(noIndex)])))).toEqual(["Page 1", "Page 2", "Page 3", "Page 4", "Page 5"]);
    const cut = await run("repair-pdf", [file(whole.slice(0, whole.length * 0.97))]);
    expect(open(only(cut)).countPages()).toBeGreaterThan(0);
    await expect(run("repair-pdf", [file(new TextEncoder().encode("%PDF-1.4 nothing here"))])).rejects.toThrow(/cannot be recovered/);
  });

  test.each<[string, Uint8Array, RegExp]>([
    ["a list of pages that goes in circles", writePdf({ 1: "<</Type/Catalog/Pages 2 0 R>>", 2: "<</Type/Pages/Kids[3 0 R 2 0 R]/Count 5>>", 3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 600]>>" }), /damaged.*Repair PDF/],
    ["nothing after the first line", new TextEncoder().encode("%PDF-1.4 nothing here"), /damaged.*Repair PDF/],
    ["a file whose pages are not found", spoiled(/\/Root \d+ 0 R/g, "/Root 9999 0 R"), /damaged and could not be read/],
    ["what the engine calls 'array not closed'", spoiled(/\/Kids\s*\[[^\]]*\][^]*/, "/Kids[3 0 R"), /damaged and could not be read/],
    ["a file without its first part", spoiled(/\/Root/g, "/Zzzz"), /damaged and could not be read/],
    ["a drawing inside too many others", writePdf({ 1: "<</Type/Catalog/Pages 2 0 R>>", 2: "<</Type/Pages/Kids[3 0 R]/Count 1>>", 3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 600]/Contents 4 0 R>>", 4: ["", "[".repeat(100000)] }), /too many parts/],
    ["another kind of file", new TextEncoder().encode("hello"), /not a PDF/],
    ["an empty file", new Uint8Array(), /empty/],
  ])("%s is refused in words that help", async (_, bytes, words) => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {}), problem = await run("compress-pdf", [file(bytes)]).catch((error: unknown) => error);
    expect(problem).toMatchObject({ name: "UserError", message: expect.stringMatching(words) });
    if (/could not/.test(words.source)) expect(said).toHaveBeenCalledWith(expect.objectContaining({ message: expect.not.stringContaining("damaged") })); // for us, in the console
    if (/circles/.test(_)) expect(open(only(await run("repair-pdf", [file(bytes)]))).countPages()).toBe(1);
  });

  test.each(["photo-collage", "merge-pdf"])("%s does not call a picture a PDF when it cannot be read", async (tool) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = ["a.jpg", "b.png"].map((name, index) => file(new Uint8Array([...(index ? [0x89, 0x50, 0x4e, 0x47] : [0xff, 0xd8, 0xff]), 1, 2, 3, 4, 5]), name));
    for (const files of [bad, bad.toReversed()]) await expect(run(tool, files)).rejects.toMatchObject({ name: "UserError", message: "This file is damaged and could not be read." });
  });

  test("optimize for web", async () => {
    const bytes = only(await run("web-optimize", [file(makePdf(20))]));
    writeFileSync(`${FOLDER}/web.pdf`, bytes);
    expect(execFileSync("qpdf", ["--check-linearization", `${FOLDER}/web.pdf`], { encoding: "utf8" })).toContain("no linearization errors");
  });

  test.each(["1", "2", "3"])("PDF/A-%s", async (level) => {
    for (const sample of [fixture("latex"), fixture("chrome"), file(makePdf(2))]) {
      const { files, notes } = await run("pdf-to-pdfa", [sample], { level });
      const bytes = checked(files[0]!.bytes);
      expect(notes!.join()).toContain("has none");
      const pdf = open(bytes);
      const root = pdf.getTrailer().get("Root");
      expect(root.get("Metadata").readStream().asString()).toMatch(new RegExp(`pdfaid:part(>|=['"])${level}`));
      expect(root.get("OutputIntents", 0, "S").toString()).toBe("/GTS_PDFA1");
      expect(root.get("OutputIntents", 0, "DestOutputProfile").readStream().getLength()).toBeGreaterThan(1000);
      const fonts = execFileSync("pdffonts", ["-"], { input: bytes, encoding: "utf8" }).trim().split("\n").slice(2);
      expect(fonts.length).toBeGreaterThan(0);
      for (const font of fonts) expect(font).toMatch(/ yes (yes|no ) (yes|no )\s+\d+\s+\d+$/);
      expect(textOf(bytes, 0).replace(/\s/g, "")).toContain(textOf(sample.bytes, 0).replace(/\s/g, ""));
      const { report } = await run("check-pdfa", [file(bytes)]);
      expect(report![0]!.rows[0]![1]).toContain(`PDF/A-${level}b, and no common problem`);
    }
  });

  test("check-pdfa finds the problems", async () => {
    const pdf = open(makePdf(1));
    pdf.getTrailer().get("Root").put("OpenAction", { S: pdf.newName("JavaScript"), JS: pdf.newString("app.alert(1)") });
    const { report, notes } = await run("check-pdfa", [file(pdf.saveToBuffer("").asUint8Array().slice())]);
    const rows = Object.fromEntries(report![0]!.rows);
    expect(rows).toMatchObject({ Result: "Not PDF/A", Metadata: "Missing", "No scripts or forbidden actions": "JavaScript", Form: "Relies on the reader to draw its fields" });
    expect(notes!.join()).toContain("not a full validation");
  });

  test("check-pdfa looks at what is written inside other parts, and into the color profile", async () => {
    const bytes = writePdf({
      1: "<</Type/Catalog/Pages 2 0 R/Metadata 6 0 R/OutputIntents[<</Type/OutputIntent/S/GTS_PDFA1/DestOutputProfile 7 0 R>>]>>",
      2: "<</Type/Pages/Kids[3 0 R]/Count 1>>",
      3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 600]/Contents 4 0 R/Resources<</Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>>>/Annots[<</Type/Annot/Subtype/Movie/Rect[0 0 50 50]/A<</S/JavaScript/JS(x)>>>>]>>",
      4: ["", "BT /F 20 Tf 50 500 Td (Hello) Tj ET"],
      6: ["/Type/Metadata/Subtype/XML", '<x pdfaid:part="2" pdfaid:conformance="B"/>'],
      7: ["/N 3", "not a color profile"],
    });
    const rows = Object.fromEntries((await run("check-pdfa", [file(bytes)])).report![0]!.rows);
    expect(rows).toMatchObject({ Result: "Says it is PDF/A-2b, but has problems", "Color profile": expect.stringContaining("is not one"), "Fonts inside the file": "Missing: Helvetica", "No scripts or forbidden actions": "JavaScript", Annotations: expect.stringContaining("Movie") });
  });

  test("extract images as they were, with their transparency", async () => {
    const [jpeg, png] = await Promise.all((["photo", "masked"] as const).map((kind) => run("extract-images", [file(pictured(kind))])));
    expect(jpeg!.files.map(({ name }) => name)).toEqual(["sample-page-1.jpg"]);
    expect(jpeg!.files[0]!.bytes).toEqual(pixmapOf(photo(1600, 1200, 3), 1600, 1200, 3).asJPEG(95, false).slice());
    const pixmap = new mupdf.Image(png!.files[0]!.bytes);
    expect([pixmap.getWidth(), pixmap.getHeight()]).toEqual([1600, 1200]);
    const page = new mupdf.PDFDocument();
    page.insertPage(-1, page.addPage([0, 0, 160, 120], 0, { XObject: { Im: page.addImage(pixmap) } }, "0 1 0 rg 0 0 160 120 re f 160 0 0 120 0 0 cm /Im Do"));
    const seen = look(page.saveToBuffer("").asUint8Array().slice());
    near(seen.at(20, 60), [0, 255, 0]);
    expect(seen.at(120, 60)[1]).toBeLessThan(220);
    await expect(run("extract-images", [file(makePdf(1))])).rejects.toThrow(/no pictures/);
  });

  test("extract attachments", async () => {
    const pdf = open(makePdf(1));
    const now = new Date();
    pdf.insertEmbeddedFile("données.csv", pdf.addEmbeddedFile("données.csv", "text/csv", "a,b", now, now));
    pdf.insertEmbeddedFile("up", pdf.addEmbeddedFile("..", "text/csv", "c", now, now));
    const holder = file(pdf.saveToBuffer("").asUint8Array().slice());
    const { files } = await run("extract-attachments", [holder]);
    expect(files.map(({ name, type, bytes }) => [name, type, new TextDecoder().decode(bytes)])).toEqual([["données.csv", "text/csv", "a,b"], ["attachment", "text/csv", "c"]]);
    expect((await run("split-pdf", [holder])).notes!.join()).toContain("attached files of the document stay");
    await expect(run("extract-attachments", [file(makePdf(1))])).rejects.toThrow(/No file/);
  });

  test.each([["clean", [1, 3, 4, 5]], ["scan", [1, 4, 5]]])("blank pages leave: %s", async (blank, kept) => {
    // 2 is empty, 3 has a speck, 4 only a page number, 5 a field.
    const marks = ["BT /F1 20 Tf 60 700 Td (One) Tj ET", "1 g 0 0 595 842 re f", "0.3 g 200 200 3 3 re f", "BT /F1 9 Tf 300 30 Td (4) Tj ET", ""];
    const pdf = new mupdf.PDFDocument();
    const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
    for (const mark of marks) pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F1: font } }, mark));
    pdf.findPage(4).put("Annots", [pdf.addObject({ Type: pdf.newName("Annot"), Subtype: pdf.newName("Widget"), FT: pdf.newName("Tx"), T: pdf.newString("name"), Rect: [60, 560, 260, 584], F: 4 })]);
    const { files, notes } = await run("remove-blank-pages", [file(pdf.saveToBuffer("").asUint8Array().slice())], { blank });
    expect(open(files[0]!.bytes).countPages()).toBe(kept.length);
    expect(notes!.join()).toContain([1, 2, 3, 4, 5].filter((page) => !kept.includes(page)).join(", "));
  });

  test("files are attached to the first PDF, and can be taken out again", async () => {
    const parts = [{ name: "données.csv", bytes: new TextEncoder().encode("a,b") }, file(makePdf(2), "b.pdf"), file(makePdf(1), "c.pdf")];
    const bytes = only(await run("attach-files", parts));
    expect(open(bytes).countPages()).toBe(2);
    expect((await run("extract-attachments", [file(bytes)])).files.map(({ name, bytes: { length } }) => [name, length])).toEqual([["c.pdf", parts[2]!.bytes.length], ["données.csv", 3]]);
    await expect(run("attach-files", [parts[0]!, parts[0]!])).rejects.toThrow(/PDF/);
  });

  test.each(["utf-8", "latin1", "utf16le"] as const)("a form is filled from a list in %s, and its answers gathered", async (encoding) => {
    const list = { name: "people.csv", bytes: new Uint8Array(Buffer.from(`${encoding === "utf16le" ? "\ufeff" : ""}field1;field2\nZoé;"a ""b""; c"\n=1+1;-5\n`, encoding)) };
    const { files } = await run("fill-from-list", [file(makePdf(2), "form.pdf")], { list });
    expect(files.map(({ name }) => name)).toEqual(["form-1 Zoé.pdf", "form-2 =1+1.pdf"]);
    expect(difference(checked(files[0]!.bytes), makePdf(2))).toBeGreaterThan(0.01); // the answer is drawn
    const table = new TextDecoder().decode((await run("form-to-csv", files)).files[0]!.bytes);
    expect(table.trim().split("\r\n")).toEqual(["File,field1,field2", 'form-1 Zoé.pdf,Zoé,"a ""b""; c"', "form-2 =1+1.pdf,'=1+1,-5"]);
    await expect(run("fill-from-list", [file(makePdf(1))], { list: { name: "x.csv", bytes: new TextEncoder().encode("city\nParis\n") } })).rejects.toThrow(/field1/);
    await expect(run("form-to-csv", [file(makePdf(1, "Page", undefined, false))])).rejects.toThrow(/no fields/);
  });

  test("a list ticks boxes, by a word that means yes or by the name of the choice", async () => {
    const pdf = open(makePdf(1));
    const mark = (content: string) => pdf.addStream(content, { Type: pdf.newName("XObject"), Subtype: pdf.newName("Form"), BBox: [0, 0, 20, 20] });
    const box = pdf.addObject({ Type: pdf.newName("Annot"), Subtype: pdf.newName("Widget"), FT: pdf.newName("Btn"), T: pdf.newString("member"), V: pdf.newName("Off"), AS: pdf.newName("Off"), Rect: [60, 500, 80, 520], F: 4, AP: { N: { Oui: mark("0 0 20 20 re f"), Off: mark("") } }, P: pdf.findPage(0) });
    pdf.findPage(0).get("Annots").push(box);
    pdf.getTrailer().get("Root", "AcroForm", "Fields").push(box);
    const list = { name: "l.csv", bytes: new TextEncoder().encode("field1,member\nA,yes\nB,Oui\nC,no\nD,\n") };
    const { files } = await run("fill-from-list", [file(pdf.saveToBuffer("").asUint8Array().slice())], { list });
    expect(files.map(({ bytes }) => open(bytes).loadPage(0).getWidgets().find((widget) => widget.getName() === "member")!.getObject().get("AS").asName())).toEqual(["Oui", "Oui", "Off", "Off"]);
  });

  test("comments and highlighted passages are listed", async () => {
    const pdf = open(makePdf(2));
    const page = pdf.loadPage(1);
    const mark = page.createAnnotation("Highlight");
    mark.setQuadPoints(page.search("Page", "")[0]!);
    mark.setContents("Why?");
    mark.setAuthor("Ana");
    const rows = new TextDecoder().decode((await run("comments-to-csv", [file(pdf.saveToBuffer("").asUint8Array().slice())])).files[0]!.bytes).trim().split("\r\n");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatch(/^sample.pdf,2,Highlight,Ana,.*,Page,Why\?$/);
    await expect(run("comments-to-csv", [file(makePdf(1))])).rejects.toThrow(/no comments/);
  });

  test("search ignores accents, capitals and line ends", async () => {
    const { report } = await run("search-pdfs", [file(makePdf(3)), fixture("latex")], { text: "PÂGE 2" });
    expect(report).toHaveLength(1);
    expect(report![0]!.rows).toHaveLength(1);
    expect(report![0]!.rows[0]).toEqual(["Page 2", expect.stringContaining("Page 2")]);
  });

  test("information", async () => {
    const rows = Object.fromEntries((await run("pdf-info", [file(makePdf(3))])).report![0]!.rows);
    expect(rows).toMatchObject({ Pages: "3", "Page size": "210 × 297 mm (A4)", Bookmarks: "3", Links: "1", "Form fields": "3", Security: "None. Anyone can open, print and change it" });
  });

  test.each(["png", "svg", "pdf"])("QR code as %s", async (format) => {
    const { files } = await run("qr-code", [], { text: "https://example.com/é", format, color: "#103050" });
    writeFileSync(`${FOLDER}/qr.${format}`, files[0]!.bytes);
    expect(files[0]!.name).toBe(`qr-code.${format}`);
    if (format === "svg") {
      // The first row of the corner is seven dark squares, after four of border.
      expect(new TextDecoder().decode(files[0]!.bytes)).toMatch(/fill="#103050" d="M4 4h7v1h-7z/);
      return;
    }
    const document = mupdf.Document.openDocument(files[0]!.bytes, files[0]!.type);
    const [left, top, right] = document.loadPage(0).getBounds();
    const side = 300;
    const scale = side / (right - left);
    const pixmap = document.loadPage(0).toPixmap([scale, 0, 0, scale, -left * scale, -top * scale], mupdf.ColorSpace.DeviceRGB, false);
    const at = (x: number, y: number) => [...pixmap.getPixels().subarray(y * pixmap.getStride() + x * 3, y * pixmap.getStride() + x * 3 + 3)];
    near(at(2, 2), [255, 255, 255], 2);
    // The corner of a code is a dark square, after four squares of border, in 25 + 8 or 29 + 8 squares.
    near(at(Math.round((4.5 / 33) * side), Math.round((4.5 / 33) * side)), [16, 48, 80], 2);
  });
});

describe("security", () => {
  test.each<[string, Options, string[], string[]]>([
    ["a password", { password: "a,b é" }, ["--password=a,b é"], []],
    ["restrictions only", { print: false, copy: false }, [], ["print low resolution: not allowed", "extract for any purpose: not allowed", "modify anything: allowed"]],
    ["no changes", { password: "x", owner: "y", modify: false }, ["--password=x"], ["modify anything: not allowed", "print high resolution: allowed"]],
  ])("protect with %s, then unlock", async (_, options, args, rights) => {
    const { files, notes } = await run("protect-pdf", [file(makePdf(2))], options);
    writeFileSync(`${FOLDER}/protected.pdf`, files[0]!.bytes);
    const facts = execFileSync("qpdf", ["--show-encryption", ...args, `${FOLDER}/protected.pdf`], { encoding: "utf8" });
    for (const right of ["file encryption method: AESv3", ...rights]) expect(facts).toContain(right);
    const locked = open(files[0]!.bytes);
    expect(locked.needsPassword()).toBe(Boolean(options.password));
    if (options.password) {
      expect(notes!.join()).toContain("Open it once with your password before you delete the original.");
      await expect(run("unlock-pdf", files)).rejects.toThrow(/password/);
      return;
    }
    expect(notes![0]).toMatch(/Keep it: \S{24}$/);
    const free = only(await run("unlock-pdf", files));
    expect(open(free).getTrailer().get("Encrypt").isNull()).toBe(true);
  });

  test("remove metadata", async () => {
    const pdf = open(makePdf(1));
    pdf.setMetaData("info:Author", "Jane Secret");
    const root = pdf.getTrailer().get("Root");
    root.put("Metadata", pdf.addStream("<x>Jane Secret</x>", { Type: pdf.newName("Metadata"), Subtype: pdf.newName("XML") }));
    root.put("OpenAction", { S: pdf.newName("JavaScript"), JS: pdf.newString("Secret()") });
    const now = new Date();
    pdf.insertEmbeddedFile("Secret.txt", pdf.addEmbeddedFile("Secret.txt", "text/plain", "Secret", now, now));
    const jpeg = pixmapOf(photo(64, 64, 3), 64, 64, 3).asJPEG(90, false).slice();
    const exif = new TextEncoder().encode("Exif\0\0Secret place");
    const tagged = Uint8Array.from([...jpeg.subarray(0, 2), 0xff, 0xe1, 0, exif.length + 2, ...exif, ...jpeg.subarray(2)]);
    const image = pdf.addRawStream(tagged, { Type: pdf.newName("XObject"), Subtype: pdf.newName("Image"), Width: 64, Height: 64, BitsPerComponent: 8, ColorSpace: pdf.newName("DeviceRGB"), Filter: pdf.newName("DCTDecode") });
    pdf.findPage(0).get("Resources").put("XObject", { Im: image });
    const before = pdf.saveToBuffer("").asUint8Array().slice();
    expect(Buffer.from(before).toString("latin1")).toContain("Secret");
    // A file ready for the web says everything twice.
    for (const sample of [before, only(await run("web-optimize", [file(before)]))]) {
      const result = await run("remove-metadata", [file(sample)]);
      const bytes = only(result);
      execFileSync("mutool", ["clean", "-d", `${FOLDER}/${process.pid}-${written - 1}.pdf`, `${FOLDER}/plain.pdf`]);
      const plain = readFileSync(`${FOLDER}/plain.pdf`, "latin1");
      expect(plain).toContain("(Page 1) Tj");
      expect(plain.match(/.*(Secret|CreationDate|Producer).*/g)).toBeNull();
      expect(textOf(bytes, 0)).toContain("Page 1");
      expect(result.notes!.join()).toContain("1 script or action, 1 attached file, hidden data in 1 picture");
    }
  });

  test.each<[string, number, RegExp]>([["merge-pdf", 1, /^This PDF needs more memory.*Split it/], ["merge-pdf", 2, /^Together these files are too large\. Merge fewer at a time\.$/], ["mix-pdf", 2, /^Together these files are too large\. Choose fewer at a time\.$/]])("%s of %i files says what to do when the memory is full", async (tool, count, said) => {
    const full = async () => (await OPS[tool]!())(Array.from({ length: count }, () => file(makePdf(1))), {}, { progress: () => { throw new Error("malloc of 99 bytes failed"); } });
    await expect(full()).rejects.toThrow(said);
  });

  test.each(["extract-images", "compress-pdf", "merge-pdf", "pdf-to-jpg"])("the memory of %s is given back after each file", async (tool) => {
    const side = 2000, given = file(writePdf({ 1: "<</Type/Catalog/Pages 2 0 R>>", 2: "<</Type/Pages/Kids[3 0 R]/Count 1>>", 3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]/Resources<</XObject<</X 5 0 R>>>>/Contents 4 0 R>>", 4: ["", "q 100 0 0 100 0 0 cm /X Do Q"], 5: [`/Type/XObject/Subtype/Image/Width ${side}/Height ${side}/ColorSpace/DeviceGray/BitsPerComponent 8`, new Uint8Array(side * side).map((_, index) => (index * 7) % 251)] }));
    const used = async (times: number) => { for (let index = 0; index < times; index++) await run(tool, tool === "merge-pdf" ? [given, given] : [given]); return new mupdf.Buffer("").asUint8Array().buffer.byteLength; };
    const first = await used(2);
    expect(await used(20)).toBeLessThan(first + 20 * side * side); // the engine takes memory in large steps
  });
  test.each<[string, Options]>([["compress-pdf", {}], ["compress-pdf", { level: "target", megabytes: 0.05 }], ["split-pdf", { by: "size", megabytes: 0.06 }], ["merge-pdf", {}], ["pdf-to-word", {}], ["pdf-to-tiff", {}]])("the bar of %s never goes back: %o", async (tool, options) => {
    const seen: number[] = [];
    const defaults = Object.fromEntries((toolById.get(tool)!.fields ?? []).map((field) => [field.id, field.default]));
    await (await OPS[tool]!())([fixture("report"), fixture("slides")], { ...defaults, ...options }, { progress: (fraction) => seen.push(fraction) });
    expect(seen.length).toBeGreaterThan(1);
    expect(seen).toEqual(seen.toSorted((a, b) => a - b));
  });

  test("a password that readers would cut is refused", async () => {
    for (const [field, password] of [["password", "a".repeat(128)], ["owner", "é".repeat(64)]] as const) await expect(run("protect-pdf", [file(makePdf(1))], { [field]: password })).rejects.toThrow(/too long/);
    await run("protect-pdf", [file(makePdf(1))], { password: "a".repeat(127) });
  });

  test("remove metadata from the places that are easy to forget", async () => {
    const jpeg = pixmapOf(photo(64, 64, 3), 64, 64, 3).asJPEG(90, false).slice();
    const part = (marker: number, text: string) => [0xff, marker, 0, text.length + 2, ...new TextEncoder().encode(text)];
    const picture = Uint8Array.from([...jpeg.subarray(0, 2), ...part(0xe1, "Exif Secret"), ...part(0xe2, "MPF Secret"), ...part(0xec, "Ducky Secret"), ...part(0xfe, "Secret"), ...jpeg.subarray(2), ...new TextEncoder().encode("Secret preview")]);
    const image = "/Type/XObject/Subtype/Image/Width 64/Height 64/BitsPerComponent 8/ColorSpace/DeviceRGB";
    const script = "<</S/JavaScript/JS(Secret)>>";
    const bytes = writePdf({
      1: `<</Type/Catalog/Pages 2 0 R/Company(Secret)/SpiderInfo<</C[<</AU(Secret)>>]>>/OutputIntents[<</S/GTS_PDFX/OutputConditionIdentifier(x)/Info(Secret)>>]/Threads[<</I<</Author(Secret)>>/F 9 0 R>>]/OCProperties<</OCGs[8 0 R]/D<</Creator(Secret)/ON[8 0 R]>>>>/AcroForm<</SigFlags 3/Fields[10 0 R]>>>>`,
      2: "<</Type/Pages/Kids[3 0 R]/Count 1>>",
      3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 600]/Author(Secret)/Contents 4 0 R/Resources<</XObject<</One 5 0 R/Two 6 0 R>>/Properties<</Layer 8 0 R/Words<</Metadata 7 0 R>>>>>>/Annots[10 0 R<</Type/Annot/Subtype/Link/Rect[0 0 9 9]/A<</S/URI/URI(https://example.com/)/Next[${script}<</S/GoTo/D[3 0 R/Fit]/Next ${script}>>]>>>>]>>`,
      4: ["", Buffer.concat([Buffer.from("/One Do % Secret\n/Two Do q 40 0 0 40 50 50 cm BI /W 64 /H 64 /BPC 8 /CS /RGB /F /DCT ID "), picture, Buffer.from("\nEI Q (100% kept) pop")])],
      5: [`${image}/Filter[/DCTDecode]`, picture],
      6: [`${image}/Filter[/FlateDecode/DCTDecode]`, deflateSync(picture)],
      7: ["/Type/Metadata/Subtype/XML", "<x>Secret</x>"],
      8: "<</Type/OCG/Name(Plan)/Usage<</CreatorInfo<</Creator(Secret)/Subtype/Artwork>>/User<</Type/Ind/Name(Secret)>>>>>>",
      9: "<</T 1 0 R/N 9 0 R/V 9 0 R/P 3 0 R/R[0 0 9 9]>>",
      10: "<</Type/Annot/Subtype/Widget/FT/Sig/T(Signature)/Rect[0 0 0 0]/F 4/V<</Type/Sig/Name(Secret)/Location(Secret)/Contents<00>/ByteRange[0 0 0 0]>>>>",
    });
    const { files, notes } = await run("remove-metadata", [file(bytes)]);
    expect(everythingIn(files[0]!.bytes).match(/.*Secret.*/g)).toBeNull();
    for (const part of ["2 scripts and actions", "1 digital signature", "hidden data in 3 pictures", "comments in the code", "Not looked at"]) expect(notes![0]).toContain(part);
    expect(difference(bytes, checked(files[0]!.bytes))).toBe(0);
    expect(open(files[0]!.bytes).loadPage(0).getLinks()).toHaveLength(1);
    expect(everythingIn(files[0]!.bytes)).toContain("(100% kept)");
  });

  const LINK = "/Type/Annot/Subtype/Link/Rect[0 0 9 9]";
  test.each<[string, string, string, string, string]>([
    ["included figures", "", "", "/PTEX.FileName(Secret.pdf)/PTEX.InfoDict<</Author(Secret)>>/OPI<</2.0<</F(Secret)>>>>/Ref<</F(Secret)>>/Author(Secret)", ""],
    ["comments and links", "", `/Annots[<</Type/Annot/Subtype/Square/Rect[0 0 9 9]/NM(Secret)/Company(Secret)>><<${LINK}/A<</S/URI/URI(https://example.com/)/By(Secret)>>/PA<</S/URI/URI(https://Secret)>>>>]`, "", ""],
    ["marks in the page", "", "", "", "/PlacedGraphic<</Author(Secret)/MCID 0/ActualText(\\200\u20ac)>>BDC EMC /Listed/M BDC EMC"],
    ["the structure", "/StructTreeRoot<</Type/StructTreeRoot/K<</Type/StructElem/S/P/P 1 0 R/Pg 3 0 R/K 0/T(Secret)/A<</O/UserProperties/P[<</N(Author)/V(Secret)>>]>>>>>>", "", "", ""],
    ["the parts of a print run", "/DPartRoot 9 0 R", "/DPart 9 0 R", "", ""],
    ["settings of the document", "/Legal<</Attestation(Secret)>>/URI<</Base(https://Secret)>>/ViewerPreferences<</DisplayDocTitle true/Company(Secret)>>/Collection<</Schema<</A<</N(Secret)>>>>>>/OCProperties<</OCGs[]/D<</Name(Secret)>>>>/AcroForm<</Fields[]/Maker(Secret)>>", "", "", ""],
  ])("remove metadata from %s", async (_, root, page, drawing, content) => {
    const bytes = writePdf({
      1: `<</Type/Catalog/Pages 2 0 R${root}>>`, 2: "<</Type/Pages/Kids[3 0 R]/Count 1>>",
      3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 600]/Contents 4 0 R/Resources<</XObject<</X 5 0 R/I 6 0 R>>/Properties<</M<</Lang(fr)${content && "/Author(Secret)"}>>>>>>${page}>>`,
      4: ["", Buffer.from(`${content} /X Do q 50 0 0 50 9 9 cm /I Do Q`.replace("\u20ac", "\x80"), "latin1")],
      5: [`/Type/XObject/Subtype/Form/BBox[0 0 400 600]${drawing}`, "1 0 0 rg 90 90 50 50 re f"], 6: [`/Type/XObject/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray${drawing}`, "a"],
      9: "<</Type/DPart/Start 3 0 R/DPM<</Name(Secret)>>>>",
    });
    expect(everythingIn(bytes)).toContain("Secret");
    const { files, notes } = await run("remove-metadata", [file(bytes)]);
    const all = everythingIn(checked(files[0]!.bytes));
    expect(all.match(/.*Secret.*/g)).toBeNull();
    expect(notes![0]).toContain("Removed: notes that programs left in the file.");
    expect(difference(bytes, files[0]!.bytes)).toBe(0);
    if (content) {
      for (const word of ["/MCID 0", "Lang"]) expect(all).toContain(word);
      expect(Buffer.from(open(files[0]!.bytes).findPage(0).get("Contents").readStream().asUint8Array()).toString("latin1")).toContain("/ActualText (\\200\x80)");
    }
    if (page.includes("Link")) expect(open(files[0]!.bytes).loadPage(0).getLinks()[0]!.getURI()).toBe("https://example.com/");
  });

  test.each<[string, Options, string]>([
    ["remove-annotations", {}, "3 annotations removed."],
    ["flatten-pdf", {}, "3 fields and 3 annotations became part of the page. The words of 3 comments only showed in a window of the reader, so they are not on the page and were removed."],
  ])("%s leaves nothing of the comments of a tagged file", async (tool, options, note) => {
    const { files, notes } = await run(tool, [file(makeTagged())], options);
    expect(everythingIn(checked(files[0]!.bytes)).match(/(Comment|Author)[123]/g)).toBeNull();
    expect(textOf(files[0]!.bytes, 0)).toContain("Drawn1");
    expect(notes).toEqual([note]);
  });

  test("what is cut off for good leaves the whole file", async () => {
    // Page 1 keeps its lower half, where "Drawn1" is. "Body1" is above.
    const frames = JSON.stringify([[0, 200, 400, 600], null, null]);
    const result = await (await OPS["crop-pdf"]!())([file(makeTagged())], { frames, remove: true }, { progress: () => {} });
    const all = everythingIn(only(result));
    expect(all.match(/(Body|Inline|Actual|Alternate|Thumbnail|Piece)1/g)).toBeNull();
    for (const word of ["Drawn1", "Body2", "Actual2", "Piece2"]) expect(all).toContain(word);
  });

  test.each([[false, 1], [true, 0]])("remove annotations, links too: %s", async (links, left) => {
    const pdf = open(makePdf(1));
    pdf.loadPage(0).createAnnotation("Highlight").setQuadPoints([[60, 60, 200, 60, 60, 100, 200, 100]]);
    const page = open(only(await run("remove-annotations", [file(pdf.saveToBuffer("").asUint8Array().slice())], { links }))).loadPage(0);
    expect([page.getAnnotations().length, page.getLinks().length, page.getWidgets().length]).toEqual([0, left, 1]);
  });

  /** A certificate file as OpenSSL makes it. */
  function certificate(name: string): InputFile {
    const path = `${FOLDER}/${name}`;
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", `${path}.key`, "-out", `${path}.crt`, "-days", "30", "-subj", `/CN=${name}/O=Acme`], { stdio: "pipe" });
    execFileSync("openssl", ["pkcs12", "-export", "-inkey", `${path}.key`, "-in", `${path}.crt`, "-out", `${path}.p12`, "-passout", "pass:open"], { stdio: "pipe" });
    return { name: `${name}.p12`, bytes: new Uint8Array(readFileSync(`${path}.p12`)) };
  }

  test("sign twice, check, and notice a change", async () => {
    const [jane, joe] = [certificate("Jane"), certificate("Joe")];
    const once = only(await run("certify-pdf", [file(makePdf(2))], { certificate: jane, password: "open", reason: "I agree", place: "Orléans" }));
    writeFileSync(`${FOLDER}/signed.pdf`, once);
    expect(execFileSync("pdfsig", ["-nocert", `${FOLDER}/signed.pdf`], { encoding: "utf8" })).toMatch(/Signature Validation: Signature is Valid\.[^]*|Total document signed/);
    const first = Object.fromEntries((await run("verify-signatures", [file(once)])).report![0]!.rows);
    expect(first).toMatchObject({ Result: "Valid. The part that was signed has not changed.", "Signed by": "Jane, Acme", Reason: "I agree", Place: "Orléans", "Added since": "Nothing", Certificate: expect.stringContaining("Self-signed") });

    const twice = only(await run("certify-pdf", [file(once)], { certificate: joe, password: "open" }));
    const both = (await run("verify-signatures", [file(twice)])).report!.map(({ title, rows }) => [title, rows[0]![1].slice(0, 5), rows.find(([name]) => name === "Added since")![1].slice(0, 9)]);
    expect(both).toEqual([["Signature 1, Jane, Acme: changed after signing, then signed again", "The P", "Something"], ["Signature 2, Joe, Acme: valid", "Valid", "Nothing"]]);

    const more = open(once);
    more.loadPage(0).createAnnotation("Square").setRect([100, 300, 200, 400]);
    const later = (await run("verify-signatures", [file(more.saveToBuffer("incremental").asUint8Array().slice())])).report![0]!;
    expect([later.title, later.rows[0]![1]]).toEqual(["Signature 1, Jane, Acme: CHANGED AFTER SIGNING", expect.stringMatching(/^The PDF was changed after signing/)]);

    const changed = once.slice();
    const at = Buffer.from(once).indexOf("(value 1)");
    expect(at).toBeGreaterThan(0);
    changed[at + 1] = 86;
    expect((await run("verify-signatures", [file(changed)])).report![0]!.rows[0]![1]).toMatch(/^NOT VALID. The document was changed/);
    await expect(run("certify-pdf", [file(once)], { certificate: jane, password: "wrong" })).rejects.toThrow(/not the password/);
  });
});
