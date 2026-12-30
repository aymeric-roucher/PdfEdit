import { finishPdf, mupdf, pdfFile } from "../engine/pdf";
import type { Op } from "../types";

const PAPERS: Record<string, [number, number]> = { a4: [595.28, 841.89], letter: [612, 792] };
const DENSITY = 200; // pixels per inch, for a page of the size of its picture

/** One page for each picture, on `paper`, or of the size of the picture with "fit". */
export const scan: Op = async (files, options, { progress }) => {
  const document = new mupdf.PDFDocument();
  for (const [index, file] of files.entries()) {
    const image = new mupdf.Image(file.bytes);
    const [w, h] = [image.getWidth(), image.getHeight()];
    let [width, height] = PAPERS[options.paper as string] ?? [(w / DENSITY) * 72, (h / DENSITY) * 72];
    if (w > h !== width > height) [width, height] = [height, width];
    const scale = Math.min(width / w, height / h);
    const [x, y] = [(width - w * scale) / 2, (height - h * scale) / 2];
    document.insertPage(-1, document.addPage([0, 0, width, height], 0, { XObject: { Scan: document.addImage(image) } }, `q ${w * scale} 0 0 ${h * scale} ${x} ${y} cm /Scan Do Q`));
    image.destroy();
    progress((index + 1) / files.length);
  }
  return { files: [pdfFile("scan.pdf", finishPdf(document))] };
};
