import { mupdf } from "./pdf";
import type { Box, Picture } from "./layout";

/** A part of a page as a picture, at the resolution of the images in it. Without `text`, only what is behind the text is drawn. With a size, only the texts of this size. */
export function renderRegion(page: mupdf.PDFPage, box: Box, { text }: { text: boolean | number }): Pick<Picture, "bytes" | "type"> {
  const [width, height] = [box[2] - box[0], box[3] - box[1]];
  const bounds = page.getBounds();
  const isPage = (path: mupdf.Path, matrix: mupdf.Matrix): boolean => {
    const [x0, y0, x1, y1] = path.getBounds(null as unknown as mupdf.StrokeState, matrix);
    return x0 <= bounds[0] + 1 && y0 <= bounds[1] + 1 && x1 >= bounds[2] - 1 && y1 >= bounds[3] - 1;
  };
  let sharp = 0;
  const measure = new mupdf.Device({
    fillImage(image, [a, b, , , e, f]) {
      const wide = Math.hypot(a, b);
      if (e < box[2] && f < box[3] && wide > 1) sharp = Math.max(sharp, image.getWidth() / wide);
    },
  });
  page.runPageContents(measure, mupdf.Matrix.identity);
  measure.close();
  const scale = Math.min(sharp ? Math.min(Math.max(sharp, 1), 300 / 72) : 3, 4000 / Math.max(width, height));
  const area: Box = [Math.floor(box[0] * scale), Math.floor(box[1] * scale), Math.ceil(box[2] * scale), Math.ceil(box[3] * scale)];
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, area, true);
  pixmap.clear();
  const draw = new mupdf.DrawDevice(mupdf.Matrix.scale(scale, scale), pixmap);
  const sized = (own: mupdf.Text, matrix: mupdf.Matrix): boolean => {
    let found = false;
    own.walk({ showGlyph: (_font, place) => { const [a, b, c, d] = mupdf.Matrix.concat(place, matrix); found ||= Math.abs(Math.sqrt(Math.abs(a * d - b * c)) - Number(text)) < 1; } });
    return found;
  };
  const shows = (own: mupdf.Text, matrix: mupdf.Matrix): boolean => (typeof text === "number" ? sized(own, matrix) : text);
  const color = (parts: number[]) => parts as mupdf.Color;
  const kept = new mupdf.Device({
    fillPath: (path, evenOdd, matrix, space, paint, alpha) => { if (typeof text !== "number" && !isPage(path, matrix)) draw.fillPath(path, evenOdd, matrix, space, color(paint), alpha); },
    strokePath: (path, stroke, matrix, space, paint, alpha) => { if (typeof text !== "number") draw.strokePath(path, stroke, matrix, space, color(paint), alpha); },
    clipPath: (...all) => draw.clipPath(...all),
    clipStrokePath: (...all) => draw.clipStrokePath(...all),
    fillText: (own, matrix, space, paint, alpha) => { if (shows(own, matrix)) draw.fillText(own, matrix, space, color(paint), alpha); },
    strokeText: (own, stroke, matrix, space, paint, alpha) => { if (shows(own, matrix)) draw.strokeText(own, stroke, matrix, space, color(paint), alpha); },
    clipText: (...all) => draw.clipText(...all),
    clipStrokeText: (...all) => draw.clipStrokeText(...all),
    fillShade: (...all) => draw.fillShade(...all),
    fillImage: (...all) => draw.fillImage(...all),
    fillImageMask: (image, matrix, space, paint, alpha) => draw.fillImageMask(image, matrix, space, color(paint), alpha),
    clipImageMask: (...all) => draw.clipImageMask(...all),
    popClip: () => draw.popClip(),
    beginMask: (place, luminosity, space, paint) => draw.beginMask(place, luminosity, space, color(paint)),
    endMask: () => draw.endMask(),
    beginGroup: (...all) => draw.beginGroup(...all),
    endGroup: () => draw.endGroup(),
    beginTile: (...all) => draw.beginTile(...all),
    endTile: () => draw.endTile(),
  });
  page.runPageContents(kept, mupdf.Matrix.identity);
  kept.close();
  draw.close();
  if (!isOpaque(pixmap)) return finish(pixmap, "image/png");
  const flat = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, area, false);
  const [from, to, stride] = [pixmap.getPixels(), flat.getPixels(), flat.getStride()];
  const [across, down] = [flat.getWidth(), flat.getHeight()];
  // The pixels are already multiplied by their opacity: white shows through the rest.
  for (let y = 0; y < down; y++) for (let x = 0; x < across; x++) {
    const source = 4 * (y * across + x), target = y * stride + 3 * x, white = 255 - from[source + 3]!;
    for (let part = 0; part < 3; part++) to[target + part] = from[source + part]! + white;
  }
  pixmap.destroy();
  const png = flat.asPNG(), jpeg = flat.asJPEG(88, false);
  const type = jpeg.length < 0.6 * png.length ? "image/jpeg" : "image/png";
  const bytes = (type === "image/jpeg" ? jpeg : png).slice();
  flat.destroy();
  return { bytes, type };
}

function finish(pixmap: mupdf.Pixmap, type: "image/png"): Pick<Picture, "bytes" | "type"> {
  const bytes = pixmap.asPNG().slice();
  pixmap.destroy();
  return { bytes, type };
}

/** Whether nothing shows through, except on the edge, that a picture may cover only in part. */
function isOpaque(pixmap: mupdf.Pixmap): boolean {
  const [width, height, pixels] = [pixmap.getWidth(), pixmap.getHeight(), pixmap.getPixels()];
  for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) if (pixels[4 * (y * width + x) + 3]! < 255) return false;
  return true;
}
