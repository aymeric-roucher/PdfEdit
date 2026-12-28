import { mupdf } from "./pdf";

const LARGEST = 12; // degrees

/**
 * How much the lines of a scan lean, in degrees clockwise. 0 when it cannot be told.
 * When the page is level, the ink of each line falls in few rows, and the rows between are empty: this looks for the angle where rows differ the most.
 */
export function skewOf(gray: Uint8Array | Uint8ClampedArray, width: number, height: number): number {
  let sum = 0;
  for (const value of gray) sum += value;
  const threshold = Math.min(160, (sum / gray.length) * 0.75);
  // Only the lower edges of the ink: they draw the baselines, and leave out the inside of pictures.
  const xs: number[] = [], ys: number[] = [];
  const marginX = width * 0.03, marginY = height * 0.03; // the dark borders of a scanner
  for (let y = Math.ceil(marginY); y < height - marginY; y++) {
    for (let x = Math.ceil(marginX); x < width - marginX; x++) {
      if (gray[y * width + x]! < threshold && gray[(y + 1) * width + x]! >= threshold) { xs.push(x - width / 2); ys.push(y); }
    }
  }
  if (xs.length < 200) return 0;
  const reach = Math.ceil(width * Math.sin((LARGEST * Math.PI) / 180)) + 2;
  const score = (degrees: number): number => {
    const slope = Math.tan((degrees * Math.PI) / 180);
    const rows = new Float64Array(height + 2 * reach);
    for (let index = 0; index < xs.length; index++) rows[Math.round(ys[index]! - xs[index]! * slope) + reach]!++;
    return rows.reduce((total, count) => total + count * count, 0);
  };
  const best = (from: number, to: number, step: number): number => {
    let found = 0, highest = -1;
    for (let angle = from; angle <= to + 1e-9; angle += step) {
      const value = score(angle);
      if (value > highest) { highest = value; found = angle; }
    }
    return found;
  };
  const rough = best(-LARGEST, LARGEST, 0.25);
  const angle = best(rough - 0.25, rough + 0.25, 0.05);
  const usual = (score(-LARGEST) + score(LARGEST)) / 2;
  return score(angle) > 1.15 * usual && score(angle) > 1.02 * score(0) ? angle : 0;
}

export function skewOfPage(page: mupdf.PDFPage): number {
  const [left, top, right, bottom] = page.getBounds();
  const scale = 1200 / Math.max(right - left, bottom - top);
  const pixmap = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceGray, false);
  const angle = skewOf(pixmap.getPixels(), pixmap.getWidth(), pixmap.getHeight());
  pixmap.destroy();
  return angle;
}
