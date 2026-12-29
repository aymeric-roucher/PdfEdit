import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as mupdf from "mupdf";

/** A PDF of numbered pages, "Page 1" and so on, with a bookmark for each page, a form field on the first 20 unless `form` is false, and a link on page 1 to the last. */
export function makePdf(count: number, word = "Page", extra: (page: number) => string = () => "", form = true): Uint8Array {
  const document = new mupdf.PDFDocument();
  const font = document.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const fields = document.newArray();
  for (let page = 0; page < count; page++) {
    const lines = extra(page).split("\n").map((line, index) => `BT /F1 12 Tf 60 ${660 - index * 18} Td (${line}) Tj ET`).join("\n");
    const object = document.addPage([0, 0, 595, 842], 0, { Font: { F1: font } }, `BT /F1 40 Tf 60 740 Td (${word} ${page + 1}) Tj ET\n${lines}`);
    document.insertPage(-1, object);
    if (page >= 20 || !form) continue;
    const field = document.addObject({ Type: document.newName("Annot"), Subtype: document.newName("Widget"), FT: document.newName("Tx"), T: document.newString(`field${page + 1}`), V: document.newString(`value ${page + 1}`), Rect: [60, 560, 260, 584], F: 4, P: object });
    object.put("Annots", [field]);
    fields.push(field);
  }
  if (form) document.getTrailer().get("Root").put("AcroForm", { Fields: fields, DA: document.newString("/Helv 12 Tf 0 g"), NeedAppearances: true });
  document.loadPage(0).createLink([60, 60, 260, 80], `#page=${count}`);
  const outline = document.outlineIterator();
  for (let page = 0; page < count; page++) outline.insert({ title: `Chapter ${page + 1}`, uri: `#page=${page + 1}`, open: false });
  return document.saveToBuffer("compress=yes").asUint8Array().slice();
}

/** Writes a PDF from its objects as they are in the file: a text, or a dictionary with a stream. The first is the root. */
export function writePdf(objects: Record<number, string | [dictionary: string, stream: string | Uint8Array]>, trailer = ""): Uint8Array {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n")];
  const places = new Map<number, number>();
  let length = parts[0]!.length;
  const add = (part: string | Uint8Array) => { const bytes = typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part); parts.push(bytes); length += bytes.length; };
  for (const [number, object] of Object.entries(objects)) {
    places.set(Number(number), length);
    if (typeof object === "string") add(`${number} 0 obj\n${object}\nendobj\n`);
    else { add(`${number} 0 obj\n<<${object[0]}/Length ${object[1].length}>>\nstream\n`); add(object[1]); add("\nendstream\nendobj\n"); }
  }
  const size = Math.max(...places.keys()) + 1, start = length;
  add(`xref\n0 ${size}\n0000000000 65535 f \n`);
  for (let number = 1; number < size; number++) add(places.has(number) ? `${String(places.get(number)).padStart(10, "0")} 00000 n \n` : "0000000000 65535 f \n");
  add(`trailer\n<</Size ${size}/Root 1 0 R${trailer}>>\nstartxref\n${start}\n%%EOF\n`);
  return new Uint8Array(Buffer.concat(parts));
}

/** Three pages that take all they can from the lists of pages above them: fonts, a drawing, size, crop and turn. */
export function makeInherited(): Uint8Array {
  const given = "/Resources<</Font<</F1 5 0 R/F2 9 0 R/F3 10 0 R>>/XObject<</X 12 0 R>>/ExtGState<</G<</ca .5>>>>>>/MediaBox[0 0 400 600]/CropBox[10 10 390 590]/Rotate 90";
  const font = (name: string) => `<</Type/Font/Subtype/Type1/BaseFont/${name}/Encoding/WinAnsiEncoding>>`;
  const content = (word: string, name: string): [string, string] => ["", `BT /${name} 20 Tf 60 500 Td (${word}) Tj ET /X Do`];
  return writePdf({
    1: "<</Type/Catalog/Pages 2 0 R>>", 2: `<</Type/Pages/Kids[13 0 R 8 0 R]/Count 3${given}>>`, 13: `<</Type/Pages/Parent 2 0 R/Kids[3 0 R 6 0 R]/Count 2${given}>>`,
    3: "<</Type/Page/Parent 13 0 R/Contents 4 0 R>>", 6: "<</Type/Page/Parent 13 0 R/Contents 7 0 R>>", 8: "<</Type/Page/Parent 2 0 R/Contents 11 0 R>>",
    4: content("One", "F1"), 7: content("Two", "F2"), 11: content("Three", "F3"), 5: font("Helvetica"), 9: font("Courier"), 10: font("Times-Roman"),
    12: ["/Type/XObject/Subtype/Form/BBox[0 0 400 600]/Resources<</Font<</F1 5 0 R>>>>", "BT /F1 9 Tf 60 400 Td (Shared) Tj ET"],
  });
}

/** The words that `makeTagged` writes for each page, with the number of the page after them. */
export const TAGGED_WORDS = ["Body", "Drawn", "Inline", "Actual", "Alternate", "Heading", "Comment", "Author", "Chapter", "Place", "Field", "Article", "Mark", "Thumbnail", "Piece"];

/** A PDF of three pages made for screen readers, where each page is spoken of in every place a PDF has for it. */
export function makeTagged(): Uint8Array {
  const objects: Parameters<typeof writePdf>[0] = {}, pages = [1, 2, 3], each = (write: (page: number, base: number) => string): string => pages.map((page) => write(page, page * 100)).join(" ");
  objects[1] = `<</Type/Catalog/Pages 2 0 R/Lang(fr-FR)/MarkInfo<</Marked true>>/StructTreeRoot 3 0 R/Outlines 4 0 R/Names<</Dests 5 0 R>>/Threads[${each((_, at) => `${at + 10} 0 R`)} 6 0 R]/AcroForm<</Fields[${each((_, at) => `${at + 8} 0 R`)}]/DA(/F 12 Tf)/DR<</Font<</F 7 0 R>>>>>>/PageLabels<</Nums[0<</S/r>>1<</S/D/P(A-)/St 5>>]>>>>`;
  objects[2] = `<</Type/Pages/Count 3/Kids[${each((_, at) => `${at} 0 R`)}]>>`;
  objects[3] = `<</Type/StructTreeRoot/K 8 0 R/ParentTree<</Nums[${each((page, at) => `${page - 1}[${at + 2} 0 R ${at + 2} 0 R] ${page + 9} ${at + 3} 0 R`)}]>>/IDTree<</Names[${each((page, at) => `(Mark${page})${at + 2} 0 R`)}]>>>>`;
  objects[4] = `<</Type/Outlines/First 105 0 R/Last 305 0 R/Count 3>>`;
  objects[5] = `<</Kids[${each((_, at) => `${at + 6} 0 R`)}]>>`;
  objects[6] = `<</I<</Title(Everywhere)>>/F 112 0 R>>`;
  objects[7] = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>";
  objects[8] = `<</Type/StructElem/S/Document/P 3 0 R/K[${each((_, at) => `${at + 1} 0 R`)}]>>`;
  for (const page of pages) {
    const at = page * 100, own = (index: number) => `${at + index} 0 R`, before = page > 1 ? at - 100 : 300, after = page < 3 ? at + 100 : 100;
    objects[at] = `<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 600]/StructParents ${page - 1}/Resources<</Font<</F 7 0 R>>/XObject<</D ${own(13)}>>>>/Contents ${own(4)}/Annots[${own(7)} ${own(8)} ${own(9)} ${own(15)}]/Thumb ${own(14)}/PieceInfo<</App<</Private(Piece${page})>>>>/B[${own(11)} ${own(12)}]>>`;
    objects[at + 1] = `<</Type/StructElem/S/Sect/P 8 0 R/T(Heading${page})/K[${own(2)} ${own(3)}]>>`;
    objects[at + 2] = `<</Type/StructElem/S/P/P ${own(1)}/Pg ${at} 0 R/ID(Mark${page})/ActualText(Actual${page})/Alt(Alternate${page})/K[0 <</Type/MCR/MCID 1/Stm ${own(13)}>>]>>`;
    objects[at + 3] = `<</Type/StructElem/S/Annot/P ${own(1)}/Pg ${at} 0 R/K<</Type/OBJR/Obj ${own(7)}>>>>`;
    objects[at + 4] = ["", `/P <</MCID 0/ActualText(Inline${page})>> BDC BT /F 20 Tf 20 500 Td (Body${page}) Tj ET EMC /D Do`];
    objects[at + 5] = `<</Title(Chapter${page})/Parent 4 0 R/Dest(Place${page})${page > 1 ? `/Prev ${before + 5} 0 R` : ""}${page < 3 ? `/Next ${after + 5} 0 R` : ""}>>`;
    objects[at + 6] = `<</Limits[(Place${page})(Place${page})]/Names[(Place${page})[${at} 0 R/Fit]]>>`;
    objects[at + 7] = `<</Type/Annot/Subtype/Text/Rect[20 20 40 40]/Contents(Comment${page})/T(Author${page})/StructParent ${page + 9}/P ${at} 0 R/Popup ${own(15)}>>`;
    objects[at + 8] = `<</Type/Annot/Subtype/Widget/FT/Tx/T(Field${page})/V(Field${page})/Rect[20 60 200 80]/F 4/P ${at} 0 R>>`;
    objects[at + 9] = `<</Type/Annot/Subtype/Link/Rect[20 100 200 120]/A<</S/GoTo/D(Place${page < 3 ? page + 1 : 1})>>>>`;
    objects[at + 10] = `<</I<</Title(Article${page})>>/F ${own(11)}>>`;
    objects[at + 11] = `<</T ${own(10)}/P ${at} 0 R/N ${own(11)}/V ${own(11)}/R[0 0 9 9]>>`;
    objects[at + 12] = `<</T 6 0 R/P ${at} 0 R/N ${after + 12} 0 R/V ${before + 12} 0 R/R[0 0 9 9]>>`;
    objects[at + 13] = ["/Type/XObject/Subtype/Form/BBox[0 0 400 600]/Resources<</Font<</F 7 0 R>>>>", `/P <</MCID 1>> BDC BT /F 20 Tf 20 300 Td (Drawn${page}) Tj ET EMC`];
    objects[at + 14] = ["/Width 1/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray", `Thumbnail${page}`];
    objects[at + 15] = `<</Type/Annot/Subtype/Popup/Rect[60 20 90 40]/Parent ${own(7)}>>`;
  }
  return writePdf(objects);
}

/** All that is in a PDF, packed and unpacked, in every way that a text can be written. */
export function everythingIn(bytes: Uint8Array): string {
  const folder = mkdtempSync(join(tmpdir(), "pdf-")), path = join(folder, "all.pdf");
  writeFileSync(path, bytes);
  const { stdout } = spawnSync("qpdf", ["--qdf", "--object-streams=disable", "--stream-data=uncompress", "--decode-level=all", path, "-"], { maxBuffer: 1e9 });
  rmSync(folder, { recursive: true });
  if (!stdout.length) throw new Error("qpdf could not read the PDF.");
  const all = `${Buffer.from(bytes).toString("latin1")}\n${stdout.toString("latin1")}`;
  const written = `${all}\n${[...all.matchAll(/<((?:[\da-fA-F]\s*){4,})>/g)].map(([, digits]) => Buffer.from(digits!.replace(/\s/g, ""), "hex").toString("latin1")).join("\n")}`;
  return `${written}\n${written.replaceAll("\0", "")}`;
}

/** A page in Japanese that brings no font: in its text, in a comment and in a field that nobody has drawn yet. */
export function makeAsian(): Uint8Array {
  const words = "FEFF65E5672C8A9E0041"; // 日本語A
  return writePdf({
    1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</NeedAppearances true/DA(/Helv 20 Tf 0 g)/Fields[7 0 R]>>>>", 2: "<</Type/Pages/Count 1/Kids[3 0 R]>>",
    3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 240]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>/Annots[6 0 R 7 0 R]>>",
    4: ["", "BT /F 30 Tf 10 180 Td <65E5672C8A9E> Tj ET"],
    5: "<</Type/Font/Subtype/Type0/BaseFont/Gothic/Encoding/UniJIS-UTF16-H/DescendantFonts[8 0 R]>>",
    6: `<</Type/Annot/Subtype/FreeText/Rect[10 100 290 150]/DA(/Helv 20 Tf 0 g)/Contents<${words}>>>`,
    7: `<</Type/Annot/Subtype/Widget/FT/Tx/T(Name)/V<${words}>/DA(/Helv 20 Tf 0 g)/Rect[10 20 290 70]/F 4>>`,
    8: "<</Type/Font/Subtype/CIDFontType0/BaseFont/Gothic/CIDSystemInfo<</Registry(Adobe)/Ordering(Japan1)/Supplement 6>>/DW 1000/FontDescriptor 9 0 R>>",
    9: "<</Type/FontDescriptor/FontName/Gothic/Flags 4/FontBBox[0 0 1000 1000]/ItalicAngle 0/Ascent 800/Descent -200/CapHeight 700/StemV 80>>",
  });
}
