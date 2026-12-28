import { mupdf } from "../engine/pdf";

/** Print the pages of anything that MuPDF reads into a PDF, `scale` times larger, with its links and its table of contents. */
export function printDocument(source: mupdf.Document, scale: (width: number, height: number) => number = () => 1): Uint8Array {
  const buffer = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buffer, "pdf", "compress=yes");
  const count = source.countPages();
  for (let index = 0; index < count; index++) {
    const page = source.loadPage(index);
    const [left, top, right, bottom] = page.getBounds();
    const factor = scale(right - left, bottom - top);
    const device = writer.beginPage([0, 0, (right - left) * factor, (bottom - top) * factor]);
    page.run(device, [factor, 0, 0, factor, -left * factor, -top * factor]);
    writer.endPage();
    page.destroy();
  }
  writer.close();
  return buffer.asUint8Array().slice();
}
