import * as mupdf from "mupdf";

interface Damage {
  tilt?: number; // degrees
  turn?: 0 | 90 | 180 | 270; // the page was put the wrong way in the scanner
  shadow?: boolean;
  dpi?: number;
}

/** What a scanner makes of a PDF: pictures of its pages, leaning, noisy, on gray paper, without any text. */
export function makeScan(bytes: Uint8Array, { tilt = 0, turn = 0, shadow = false, dpi = 200 }: Damage): Uint8Array {
  const source = mupdf.Document.openDocument(bytes, "application/pdf");
  const scan = new mupdf.PDFDocument();
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let index = 0; index < source.countPages(); index++) {
    const page = source.loadPage(index);
    const [, , right, bottom] = page.getBounds();
    const [width, height] = turn % 180 ? [bottom, right] : [right, bottom];
    const scale = dpi / 72;
    const matrix = [mupdf.Matrix.translate(-right / 2, -bottom / 2), mupdf.Matrix.rotate(turn + tilt), mupdf.Matrix.translate(width / 2, height / 2), mupdf.Matrix.scale(scale, scale)].reduce((one, two) => mupdf.Matrix.concat(one, two));
    const picture = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, Math.round(width * scale), Math.round(height * scale)], false);
    picture.clear(255);
    const device = new mupdf.DrawDevice(mupdf.Matrix.identity, picture);
    page.run(device, matrix);
    device.close();
    const pixels = picture.getPixels(), across = picture.getWidth(), row = picture.getStride();
    for (let place = 0; place < pixels.length; place++) {
      const x = (place % row) / 3 / across, y = place / pixels.length;
      const light = shadow ? 0.92 - 0.45 * x * y : 0.95;
      pixels[place] = Math.max(0, Math.min(255, (20 + pixels[place]! * 0.92) * light + (random() - 0.5) * 26));
    }
    const image = scan.addRawStream(picture.asJPEG(75, false), { Type: scan.newName("XObject"), Subtype: scan.newName("Image"), Width: across, Height: picture.getHeight(), ColorSpace: scan.newName("DeviceRGB"), BitsPerComponent: 8, Filter: scan.newName("DCTDecode") });
    scan.insertPage(-1, scan.addPage([0, 0, width, height], 0, { XObject: { Scan: image } }, `q ${width} 0 0 ${height} 0 0 cm /Scan Do Q`));
  }
  return scan.saveToBuffer("").asUint8Array().slice();
}
