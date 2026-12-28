import { mupdf } from "../engine/pdf";
import { addTextLayer, invisibleFont, wordsOf } from "../engine/text-layer";
import { encodeFax } from "./fax";
import { eachPdf } from "./objects";
import { forgetStructure, readPixels, replaceByPicture, shownSizes, type Pixels } from "./pictures";

const POINTS = 72;

/** The color of the paper around each pixel, from the light ones near it: a shadow makes both the paper and the ink darker. */
function paperOf({ data, width, height, colors }: Pixels, block: number): (color: number) => Float32Array {
  const across = Math.ceil(width / block), down = Math.ceil(height / block);
  return (color) => {
    let map = new Float32Array(across * down);
    const counts = new Uint32Array(256);
    for (let row = 0; row < down; row++) {
      for (let column = 0; column < across; column++) {
        counts.fill(0);
        let total = 0;
        for (let y = row * block; y < Math.min(height, (row + 1) * block); y += 2) {
          for (let x = column * block; x < Math.min(width, (column + 1) * block); x += 2) { counts[data[(y * width + x) * colors + color]!]!++; total++; }
        }
        let value = 255;
        for (let left = total * 0.15; value > 0 && (left -= counts[value]!) > 0; value--);
        map[row * across + column] = value;
      }
    }
    const pass = (merge: (values: number[]) => number) => {
      map = map.map((_, place) => {
        const row = Math.floor(place / across), column = place % across, near: number[] = [];
        for (let y = Math.max(0, row - 1); y <= Math.min(down - 1, row + 1); y++) for (let x = Math.max(0, column - 1); x <= Math.min(across - 1, column + 1); x++) near.push(map[y * across + x]!);
        return merge(near);
      });
    };
    // Blocks full of ink or of a dark picture take the paper around them, then the whole is made smooth.
    pass((near) => Math.max(...near));
    pass((near) => Math.max(...near));
    for (let round = 0; round < 3; round++) pass((near) => near.reduce((sum, value) => sum + value, 0) / near.length);
    return map;
  };
}

function clean(pixels: Pixels): Pixels {
  const { data, width, height, colors } = pixels;
  const block = Math.max(8, Math.round(width / 60));
  const across = Math.ceil(width / block), down = Math.ceil(height / block);
  const paper = Array.from({ length: colors }, (_, color) => paperOf(pixels, block)(color));
  const made = new Uint8Array(data.length);
  // Nearly white becomes white, nearly black becomes black.
  const levels = Uint8Array.from({ length: 1024 }, (_, share) => Math.max(0, Math.min(255, Math.round(((share / 1023 - 0.18) / (0.88 - 0.18)) * 255))));
  for (let y = 0; y < height; y++) {
    const v = Math.max(0, Math.min(down - 1, y / block - 0.5)), top = Math.floor(v), bottom = Math.min(down - 1, top + 1);
    for (let x = 0; x < width; x++) {
      const u = Math.max(0, Math.min(across - 1, x / block - 0.5)), left = Math.floor(u), right = Math.min(across - 1, left + 1);
      for (let color = 0; color < colors; color++) {
        const map = paper[color]!;
        const above = map[top * across + left]! * (1 - u + left) + map[top * across + right]! * (u - left);
        const below = map[bottom * across + left]! * (1 - u + left) + map[bottom * across + right]! * (u - left);
        const light = Math.max(40, above * (1 - v + top) + below * (v - top));
        const place = (y * width + x) * colors + color;
        made[place] = levels[Math.min(1023, Math.round((data[place]! / light) * 1023))]!;
      }
    }
  }
  return { data: made, width, height, colors };
}

export const cleanScan = eachPdf("-clean", (document, { look }, _file, progress) => {
  const count = document.countPages();
  const shown = shownSizes(document);
  // The pages keep the sharpness of their pictures.
  const sharpest = Math.max(0, ...[...shown].map(([number, [width]]) => (document.newIndirect(number).get("Width").asNumber() / width) * POINTS));
  const scale = Math.max(150, Math.min(300, sharpest)) / POINTS;
  const font = invisibleFont(document);
  const space = look === "color" ? mupdf.ColorSpace.DeviceRGB : mupdf.ColorSpace.DeviceGray;
  for (let index = 0; index < count; index++) {
    const page = document.loadPage(index);
    const words = wordsOf(page);
    const pixmap = page.toPixmap(mupdf.Matrix.scale(scale, scale), space, false);
    const pixels = clean(readPixels(pixmap));
    pixmap.destroy();
    replaceByPicture(document, page, pixels, 80);
    if (look === "black") {
      const { width, height, data } = pixels;
      const picture = document.addRawStream(encodeFax(data.map((value) => Number(value < 190)), width, height), {
        Type: document.newName("XObject"), Subtype: document.newName("Image"), ColorSpace: document.newName("DeviceGray"), Width: width, Height: height, BitsPerComponent: 1,
        Filter: document.newName("CCITTFaxDecode"), DecodeParms: { K: -1, Columns: width, Rows: height },
      });
      page.getObject().get("Resources", "XObject").put("Page", picture);
    }
    // The text can still be selected.
    addTextLayer(document, document.loadPage(index), words, font);
    progress((index + 1) / count);
  }
  forgetStructure(document);
});
