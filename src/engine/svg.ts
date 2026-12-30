import { UserError } from "../types";
import { openPdf, savePdf } from "./pdf";
import { fontsFor, loadFont } from "./fonts";
import wasmUrl from "./svg2pdf.wasm?url";

interface Svg2Pdf {
  memory: WebAssembly.Memory;
  allocate(length: number): number;
  add_font(pointer: number, length: number): void;
  convert(pointer: number, length: number): number;
  result(): number;
}

const FAMILIES: [RegExp, string[]][] = [
  [/./, ["LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSans-Italic.ttf", "LiberationSans-BoldItalic.ttf"]],
  [/serif|times|georgia/i, ["LiberationSerif-Regular.ttf", "LiberationSerif-Bold.ttf", "LiberationSerif-Italic.ttf", "LiberationSerif-BoldItalic.ttf"]],
  [/mono|courier|consolas|menlo/i, ["LiberationMono-Regular.ttf", "LiberationMono-Bold.ttf"]],
  [/calibri/i, ["Carlito-Regular.ttf", "Carlito-Bold.ttf", "Carlito-Italic.ttf", "Carlito-BoldItalic.ttf"]],
  [/cambria/i, ["Caladea-Regular.ttf", "Caladea-Bold.ttf", "Caladea-Italic.ttf", "Caladea-BoldItalic.ttf"]],
];

let program: Promise<WebAssembly.Module> | undefined;

/** Draw an SVG in a PDF of its size, where shapes stay shapes and text stays text. When it cannot be read, says why. */
export async function drawSvg(bytes: Uint8Array): Promise<Uint8Array | string> {
  const instance = await WebAssembly.instantiate(await (program ??= WebAssembly.compileStreaming(fetch(wasmUrl))));
  const svg = instance.exports as unknown as Svg2Pdf;
  const give = (data: Uint8Array): number => {
    const pointer = svg.allocate(data.length);
    new Uint8Array(svg.memory.buffer).set(data, pointer);
    return pointer;
  };
  const text = new TextDecoder().decode(bytes);
  if (/<text|data:image\/svg/.test(text)) {
    const files = [...FAMILIES.filter(([name]) => name.test(text)).flatMap(([, files]) => files), ...fontsFor(text).map(({ file }) => file)];
    for (const font of await Promise.all(files.map(loadFont))) svg.add_font(give(font), font.length);
  }
  const pointer = give(bytes);
  let length: number;
  try {
    length = svg.convert(pointer, bytes.length);
  } catch (error) {
    if (!(error instanceof WebAssembly.RuntimeError)) throw error;
    return "it is made of too many parts inside one another"; // the program stopped, and is not used again
  }
  const result = new Uint8Array(svg.memory.buffer).slice(svg.result(), svg.result() + Math.abs(length));
  return length < 0 ? new TextDecoder().decode(result) : result;
}

/** The same for a file that is only this drawing: it is refused when it cannot be read. */
export async function svgToPdf(bytes: Uint8Array): Promise<Uint8Array> {
  const drawn = await drawSvg(bytes);
  if (typeof drawn === "string") throw new UserError(`This SVG cannot be read: ${drawn}.`);
  // No program shows a page thinner than a point: the drawing stays in the middle of one that is.
  const document = openPdf(drawn);
  const page = document.findPage(0);
  const [, , width, height] = page.get("MediaBox").asJS() as [number, number, number, number];
  if (width >= 1 && height >= 1) return drawn;
  const [across, down] = [Math.max(0, 1 - width) / 2, Math.max(0, 1 - height) / 2];
  page.put("MediaBox", [-across, -down, width + across, height + down]);
  return savePdf(document);
}
