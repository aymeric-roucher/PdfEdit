import { insertBookmarks } from "../engine/append";
import { mupdf, openPdf, savePdf, type Pdf } from "../engine/pdf";
import type { Bookmark } from "../engine/views";
import { numbers, pageDrawing } from "./objects";

/** Where to put a page of this size: on a sheet, `scale` times larger, at `x` and `y` from its top left corner. */
export type Place = (width: number, height: number) => { sheet: [width: number, height: number]; scale: number; x: number; y: number };
export const scaled = (scale: number): Place => (width, height) => ({ sheet: [width * scale, height * scale], scale, x: 0, y: 0 });

/** Print the pages of anything that MuPDF reads into a PDF, with its links and its table of contents. */
export function printDocument(source: mupdf.Document, place: Place = scaled(1)): Uint8Array {
  const buffer = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buffer, "pdf", "compress=yes");
  const count = source.countPages();
  const links: { page: number; box: mupdf.Rect; uri: string }[] = [];
  const target = (uri: string): string => (/^\w+:/.test(uri) ? uri : `#page=${source.resolveLinkDestination(uri).page + 1}`);
  for (let index = 0; index < count; index++) {
    const page = source.loadPage(index);
    const [left, top, right, bottom] = page.getBounds();
    const { sheet, scale, x, y } = place(right - left, bottom - top);
    const matrix: mupdf.Matrix = [scale, 0, 0, scale, x - left * scale, y - top * scale];
    const device = writer.beginPage([0, 0, ...sheet]);
    page.run(device, matrix);
    writer.endPage();
    for (const link of page.getLinks()) links.push({ page: index, box: mupdf.Rect.transform(link.getBounds(), matrix), uri: target(link.getURI()) });
    page.destroy();
  }
  writer.close();
  const outline = source.loadOutline();
  if (!links.length && !outline) return buffer.asUint8Array().slice();
  const document = openPdf(buffer.asUint8Array().slice());
  for (const { page, box, uri } of links) document.loadPage(page).createLink(box, uri);
  const bookmarks = (items: NonNullable<typeof outline>): Bookmark[] => items.map(({ title, uri, down }) => ({ title: title ?? "", uri: uri ? target(uri) : "", page: -1, children: bookmarks(down ?? []) }));
  insertBookmarks(document.outlineIterator()!, bookmarks(outline ?? []));
  return savePdf(document);
}

/** Put each page of a PDF on a new sheet, as it is, with its transparency. */
export function placePages(pdf: Pdf, place: Place): void {
  const count = pdf.countPages();
  for (let index = 0; index < count; index++) {
    const page = pdf.loadPage(index);
    const [left, top, right, bottom] = page.getBounds();
    const [width, height] = [right - left, bottom - top];
    const { sheet, scale, x, y } = place(width, height);
    pdf.insertPage(-1, pdf.addPage([0, 0, ...sheet], 0, { XObject: { Page: pageDrawing(pdf, page) } }, `q ${numbers([scale, 0, 0, scale, x, sheet[1] - y - height * scale])} cm /Page Do Q`));
  }
  for (let index = 0; index < count; index++) pdf.deletePage(0);
}
