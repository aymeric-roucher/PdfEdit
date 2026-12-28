import * as mupdf from "mupdf";

/** A PDF of numbered pages, "Page 1" and so on, with a bookmark for each page, a form field on the first 20, and a link on page 1 to the last. */
export function makePdf(count: number, word = "Page", extra: (page: number) => string = () => ""): Uint8Array {
  const document = new mupdf.PDFDocument();
  const font = document.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const fields = document.newArray();
  for (let page = 0; page < count; page++) {
    const lines = extra(page).split("\n").map((line, index) => `BT /F1 12 Tf 60 ${660 - index * 18} Td (${line}) Tj ET`).join("\n");
    const object = document.addPage([0, 0, 595, 842], 0, { Font: { F1: font } }, `BT /F1 40 Tf 60 740 Td (${word} ${page + 1}) Tj ET\n${lines}`);
    document.insertPage(-1, object);
    if (page >= 20) continue;
    const field = document.addObject({ Type: document.newName("Annot"), Subtype: document.newName("Widget"), FT: document.newName("Tx"), T: document.newString(`field${page + 1}`), V: document.newString(`value ${page + 1}`), Rect: [60, 560, 260, 584], F: 4, P: object });
    object.put("Annots", [field]);
    fields.push(field);
  }
  document.getTrailer().get("Root").put("AcroForm", { Fields: fields, DA: document.newString("/Helv 12 Tf 0 g"), NeedAppearances: true });
  document.loadPage(0).createLink([60, 60, 260, 80], `#page=${count}`);
  const outline = document.outlineIterator();
  for (let page = 0; page < count; page++) outline.insert({ title: `Chapter ${page + 1}`, uri: `#page=${page + 1}`, open: false });
  return document.saveToBuffer("compress=yes").asUint8Array().slice();
}
