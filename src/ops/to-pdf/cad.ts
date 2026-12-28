import wasmUrl from "../../../node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm?url";
import { UserError, type InputFile } from "../../types";
import { extension } from "../../ui/files";

/** The model of an AutoCAD drawing, in black on white like a print. */
export async function cadToSvg(file: InputFile): Promise<Uint8Array> {
  const { createModule, Dwg_File_Type, LibreDwg } = await import("@mlightcad/libredwg-web");
  const library = LibreDwg.createByWasmInstance(await createModule({ locateFile: () => (import.meta.env.SSR ? `.${wasmUrl}` : wasmUrl) }));
  const data = library.dwg_read_data(file.bytes.slice().buffer as ArrayBuffer, extension(file.name) === ".dxf" ? Dwg_File_Type.DXF : Dwg_File_Type.DWG);
  if (!data) throw new UserError(`${file.name} could not be read. It may be damaged, or made by a version that is not known here.`);
  const svg = library.dwg_to_svg(library.convert(data));
  const [width, height] = /viewBox="[-\d.e]+ [-\d.e]+ ([-\d.e]+) ([-\d.e]+)"/.exec(svg)!.slice(1).map(Number) as [number, number];
  // Lines are drawn white for a black screen, with a width that may not be seen, and texts are written as they are.
  return new TextEncoder().encode(svg.replaceAll("rgb(255,255,255)", "rgb(0,0,0)").replace(/stroke-width="[^"]*"/, `stroke-width="${Math.max(width, height) / 2400}"`)
    .replace(/(<text[^>]*>)([\s\S]*?)<\/text>/g, (_, start: string, text: string) => `${start.replace(" x=", ' stroke="none" x=')}${text.replace(/&(?!#?\w+;)/g, "&amp;").replace(/</g, "&lt;")}</text>`));
}
