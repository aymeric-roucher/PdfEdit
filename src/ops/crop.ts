import { mupdf, openPdf, pdfFile, rename, savePdf } from "../engine/pdf";
import { prune, remember } from "../engine/structure";
import type { Box } from "../engine/views";
import type { Op } from "../types";

/** `frames` is in JSON: for each page, what to keep in points from the top left corner of the page as it is seen, or null to leave it. With `remove`, what is outside is deleted. */
export const crop: Op = async ([file], options, { progress }) => {
  const document = openPdf(file!.bytes);
  const frames = JSON.parse(options.frames as string) as (Box | null)[];
  const cropped = frames.flatMap((frame, index) => (frame ? [document.findPage(index)] : []));
  const before = options.remove ? remember(cropped) : undefined;
  for (const [index, frame] of frames.entries()) {
    progress(index / frames.length);
    if (!frame) continue;
    const page = document.loadPage(index);
    const [left, top, right, bottom] = page.getBounds();
    const kept: Box = [left + frame[0], top + frame[1], left + frame[2], top + frame[3]];
    if (options.remove) {
      // Far enough to reach what an earlier crop has hidden.
      const [x0, y0, x1, y1] = [left - 20000, top - 20000, right + 20000, bottom + 20000];
      const outside: Box[] = [[x0, y0, x1, kept[1]], [x0, kept[3], x1, y1], [x0, kept[1], kept[0], kept[3]], [kept[2], kept[1], x1, kept[3]]];
      for (const annotation of page.getAnnotations()) {
        const [ax0, ay0, ax1, ay1] = annotation.getBounds();
        if (ax1 <= kept[0] || ax0 >= kept[2] || ay1 <= kept[1] || ay0 >= kept[3]) page.deleteAnnotation(annotation);
      }
      for (const box of outside) page.createAnnotation("Redact").setRect(box);
      page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_REMOVE);
    }
    // The boxes are given in the space of the page itself, which may be turned.
    const [a, b, c, d] = mupdf.Rect.transform(kept, mupdf.Matrix.invert(page.getTransform()));
    const box = [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
    const object = page.getObject();
    for (const key of ["TrimBox", "BleedBox", "ArtBox"]) object.delete(key);
    object.put("CropBox", box);
    if (options.remove) object.put("MediaBox", box);
  }
  if (before) {
    for (const page of cropped) for (const key of ["Thumb", "PieceInfo"]) page.delete(key);
    prune(document, undefined, before);
  }
  return { files: [pdfFile(rename(file!.name, "-cropped"), savePdf(document))] };
};
