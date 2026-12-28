import QRCode from "qrcode";
import { mupdf, pdfFile, savePdf } from "../engine/pdf";
import { UserError, type Op, type OutputFile } from "../types";

const QUIET = 4; // the empty border that readers need, in squares

export const qrCode: Op = async (_files, options) => {
  const text = (options.text as string).trim();
  if (!text) throw new UserError("Write an address or a text.");
  if (new TextEncoder().encode(text).length > 2300) throw new UserError("This text is too long for a QR code. Shorten it, or put it on a page and use its address.");
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "M" });
  const color = options.color as string;
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)) as [number, number, number];
  const side = modules.size + 2 * QUIET;
  // Dark squares that touch are drawn as one, so that no thin line shows between them.
  const runs: [x: number, y: number, length: number][] = [];
  for (let y = 0; y < modules.size; y++) {
    for (let x = 0; x < modules.size; x++) {
      if (!modules.get(y, x)) continue;
      const start = x;
      while (x + 1 < modules.size && modules.get(y, x + 1)) x++;
      runs.push([start + QUIET, y + QUIET, x + 1 - start]);
    }
  }
  let file: OutputFile;
  if (options.format === "svg") {
    const path = runs.map(([x, y, length]) => `M${x} ${y}h${length}v1h-${length}z`).join("");
    file = { name: "qr-code.svg", type: "image/svg+xml", bytes: new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" width="600" height="600" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${side}v${side}H0z"/><path fill="${color}" d="${path}"/></svg>`) };
  } else if (options.format === "pdf") {
    const pdf = new mupdf.PDFDocument();
    const scale = 300 / side;
    const squares = runs.map(([x, y, length]) => `${x} ${side - y - 1} ${length} 1 re`).join("\n");
    pdf.insertPage(-1, pdf.addPage([0, 0, 300, 300], 0, {}, `1 1 1 rg 0 0 300 300 re f ${[red, green, blue].map((value) => (value / 255).toFixed(3)).join(" ")} rg ${scale.toFixed(5)} 0 0 ${scale.toFixed(5)} 0 0 cm ${squares} f`));
    file = pdfFile("qr-code.pdf", savePdf(pdf));
  } else {
    const scale = Math.max(1, Math.round(1200 / side));
    const width = side * scale;
    const data = new Uint8Array(width * width * 3).fill(255);
    for (const [x, y, length] of runs) for (let row = y * scale; row < (y + 1) * scale; row++) for (let column = x * scale; column < (x + length) * scale; column++) data.set([red, green, blue], (row * width + column) * 3);
    const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, width, width], false);
    pixmap.getPixels().set(data);
    file = { name: "qr-code.png", type: "image/png", bytes: pixmap.asPNG().slice() };
  }
  const light = (red * 299 + green * 587 + blue * 114) / 1000 > 140;
  return { files: [file], notes: light ? ["This color is light, and some phones may not read the code. Try it, or choose a darker one."] : [] };
};
