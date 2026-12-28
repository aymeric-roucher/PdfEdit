import { mupdf, type Pdf } from "../engine/pdf";
import { keepPages } from "../engine/append";
import { UserError } from "../types";
import { eachPdf, items, plural } from "./objects";

/** The part of the page, without its edges where scanners leave shadows, that is clearly darker or lighter than the paper. */
function inked(pdf: Pdf, index: number): number {
  const pixmap = pdf.loadPage(index).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false);
  const [pixels, width, height, stride] = [pixmap.getPixels().slice(), pixmap.getWidth(), pixmap.getHeight(), pixmap.getStride()];
  pixmap.destroy();
  const counts = new Uint32Array(256);
  const [side, top] = [Math.round(width * 0.03), Math.round(height * 0.03)];
  for (let y = top; y < height - top; y++) for (let x = side; x < width - side; x++) counts[pixels[y * stride + x]!]!++;
  const paper = counts.indexOf(Math.max(...counts));
  const total = counts.reduce((sum, count) => sum + count, 0);
  return counts.reduce((sum, count, gray) => sum + (Math.abs(gray - paper) > 50 ? count : 0), 0) / total;
}

/** With "clean", every pixel of the page has the same color. With "scan", 1 in 10,000 may differ: less than a word. */
function isBlank(pdf: Pdf, index: number, scan: boolean): boolean {
  const page = pdf.loadPage(index);
  if (items(page.getObject().get("Annots")).length || page.toStructuredText("preserve-whitespace").asText().trim()) return false;
  if (scan) return inked(pdf, index) < 0.0001;
  const pixmap = page.toPixmap([2, 0, 0, 2, 0, 0], mupdf.ColorSpace.DeviceRGB, false);
  const pixels = pixmap.getPixels();
  const same = pixels.every((value, at) => value === pixels[at % 3]);
  pixmap.destroy();
  return same;
}

export const removeBlankPages = eachPdf("-no-blanks", (pdf, options, _file, progress) => {
  const count = pdf.countPages();
  const kept: number[] = [];
  const blank: number[] = [];
  for (let index = 0; index < count; index++) {
    (isBlank(pdf, index, options.blank === "scan") ? blank : kept).push(index);
    progress((index + 1) / count);
  }
  if (!kept.length) throw new UserError("All the pages are blank.");
  if (!blank.length) return "No blank page was found.";
  keepPages(pdf, kept);
  return `${plural(blank.length, "blank page")} removed: ${blank.map((index) => index + 1).join(", ")}.`;
});
