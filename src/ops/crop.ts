import { crossing, cutOutside, dropUnused } from "../engine/leftovers";
import { mupdf, openPdf, pdfFile, rename, savePdf } from "../engine/pdf";
import { prune, remember } from "../engine/structure";
import type { Box } from "../engine/views";
import type { Op } from "../types";
import { items, plural, toNumbers, transformRect } from "./objects";

/** `frames` is in JSON: for each page, what to keep in points from the top left corner of the page as it is seen, or null to leave it. With `remove`, what is outside is deleted. */
export const crop: Op = async ([file], options, { progress }) => {
  const document = openPdf(file!.bytes);
  const frames = JSON.parse(options.frames as string) as (Box | null)[];
  const cropped = frames.flatMap((frame, index) => (frame ? [document.findPage(index)] : []));
  const before = options.remove ? remember(cropped) : undefined;
  const left = { drawings: 0, patterns: 0, comments: 0 };
  for (const [index, frame] of frames.entries()) {
    progress(index / frames.length);
    if (!frame) continue;
    const page = document.loadPage(index);
    const [x, y] = page.getBounds();
    const matrix = page.getTransform();
    const kept: Box = [x + frame[0], y + frame[1], x + frame[2], y + frame[3]];
    const object = page.getObject();
    page.destroy();
    if (options.remove) {
      const list = object.get("Annots");
      for (let at = items(list).length - 1; at >= 0; at--) {
        // The window of a note goes with its note.
        if (!list.get(at).get("Rect").isArray() || list.get(at).get("Subtype").toString() === "/Popup") continue;
        const [x0, y0, x1, y1] = transformRect(toNumbers(list.get(at).get("Rect")), matrix);
        if (x1 <= kept[0] || x0 >= kept[2] || y1 <= kept[1] || y0 >= kept[3]) list.delete(at);
        else if (list.get(at).get("Subtype").toString() !== "/Link" && (x0 < kept[0] - 1 || x1 > kept[2] + 1 || y0 < kept[1] - 1 || y1 > kept[3] + 1)) left.comments++;
      }
      cutOutside(document, index, kept);
      dropUnused(document, object);
      const { drawings, patterns } = crossing(document, index, kept);
      left.drawings += drawings;
      left.patterns += patterns;
    }
    // The boxes are given in the space of the page itself, which may be turned.
    const box = transformRect(kept, mupdf.Matrix.invert(matrix));
    for (const key of ["TrimBox", "BleedBox", "ArtBox"]) object.delete(key);
    object.put("CropBox", box);
    if (options.remove) object.put("MediaBox", box);
  }
  if (before) {
    for (const page of cropped) for (const key of ["Thumb", "PieceInfo"]) page.delete(key);
    prune(document, undefined, before);
  }
  const whole = [left.drawings && plural(left.drawings, "drawing"), left.patterns && plural(left.patterns, "repeated pattern"), left.comments && plural(left.comments, "comment or field", "comments and fields")].filter(Boolean);
  const notes = whole.length ? [`Still whole in the file, since the edge goes through: ${whole.join(", ")}. The part outside is hidden, but someone could bring it back. To remove it too, turn the pages into pictures with Rasterize PDF.`] : [];
  return { files: [pdfFile(rename(file!.name, "-cropped"), savePdf(document))], notes };
};
