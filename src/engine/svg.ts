import { UserError } from "../types";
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

/** Draw an SVG in a PDF of its size, where shapes stay shapes and text stays text. */
export async function svgToPdf(bytes: Uint8Array): Promise<Uint8Array> {
  const { instance } = await WebAssembly.instantiateStreaming(fetch(wasmUrl));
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
  const length = svg.convert(give(bytes), bytes.length);
  const result = new Uint8Array(svg.memory.buffer).slice(svg.result(), svg.result() + Math.abs(length));
  if (length < 0) throw new UserError(`This SVG cannot be read: ${new TextDecoder().decode(result)}.`);
  return result;
}
