import { finishPdf, openPdf, pdfFile } from "../engine/pdf";
import { addTextLayer, invisibleFont, wordsOf, type PlacedWord } from "../engine/text-layer";
import type { Op } from "../types";

const KEEP_IMAGES = 0, KEEP_DRAWINGS = 0, REMOVE_INVISIBLE_TEXT = 2;

/** The end of the text recognition: writes the words found, given as JSON by page, over the pages of a PDF. */
export const ocrLayer: Op = async ([pdf, found]) => {
  const document = openPdf(pdf!.bytes);
  const pages = JSON.parse(new TextDecoder().decode(found!.bytes)) as Record<string, PlacedWord[]>;
  const font = invisibleFont(document);
  for (const [index, words] of Object.entries(pages)) {
    let page = document.loadPage(Number(index));
    // The words of an earlier recognition give way to the new ones.
    if (wordsOf(page).length) {
      page.createAnnotation("Redact").setRect(page.getBounds());
      page.applyRedactions(false, KEEP_IMAGES, KEEP_DRAWINGS, REMOVE_INVISIBLE_TEXT);
      page = document.loadPage(Number(index));
    }
    // Words that are real text of the page are already selectable.
    const real = wordsOf(page);
    const isNew = ({ x, y, width, size }: PlacedWord) => !real.some((word) => Math.abs(word.y - y) < 0.6 * size && word.x < x + 0.7 * width && x + 0.3 * width < word.x + word.width);
    addTextLayer(document, page, words.filter(isNew), font);
  }
  return { files: [pdfFile(pdf!.name, finishPdf(document))] };
};
