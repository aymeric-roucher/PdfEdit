import { mupdf } from "../engine/pdf";
import { skewOf } from "../engine/skew";
import { wrapContent } from "./content";
import { concat, eachPdf, numbers, plural, sizeOf, uprightMatrix } from "./objects";

function skewOfPage(page: mupdf.PDFPage): number {
  const [left, top, right, bottom] = page.getBounds();
  const scale = 1200 / Math.max(right - left, bottom - top);
  const pixmap = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceGray, false);
  const angle = skewOf(pixmap.getPixels(), pixmap.getWidth(), pixmap.getHeight());
  pixmap.destroy();
  return angle;
}

const LEAST = 0.1; // degrees, below which nobody sees it

/** Turns what is drawn on each leaning page, without touching the pictures or the text themselves. */
export const deskew = eachPdf("-straight", (document, _options, _file, progress) => {
  const count = document.countPages();
  let straightened = 0;
  for (let index = 0; index < count; index++) {
    const page = document.loadPage(index);
    const angle = skewOfPage(page);
    if (Math.abs(angle) >= LEAST) {
      const [width, height] = sizeOf(page);
      const upright = uprightMatrix(page);
      const turn = [mupdf.Matrix.invert(upright), mupdf.Matrix.translate(-width / 2, -height / 2), mupdf.Matrix.rotate(angle), mupdf.Matrix.translate(width / 2, height / 2), upright].reduce(concat);
      wrapContent(document, page.getObject(), `${numbers(turn)} cm`, "");
      straightened++;
    }
    progress((index + 1) / count);
  }
  return straightened ? `${plural(straightened, "page")} straightened.` : "The pages were already straight.";
});
