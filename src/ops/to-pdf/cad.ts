import wasmUrl from "@mlightcad/libredwg-web/wasm/libredwg-web.wasm?url";
import { UserError, type InputFile } from "../../types";
import { extension } from "../../ui/files";

/** The model of an AutoCAD drawing, in black on white like a print. */
export async function cadToSvg(file: InputFile): Promise<Uint8Array> {
  const { createModule, Dwg_File_Type, LibreDwg } = await import("@mlightcad/libredwg-web");
  const library = LibreDwg.createByWasmInstance(await createModule({ locateFile: () => (import.meta.env.SSR ? `.${wasmUrl}` : wasmUrl) }));
  const data = library.dwg_read_data(file.bytes.slice().buffer as ArrayBuffer, extension(file.name) === ".dxf" ? Dwg_File_Type.DXF : Dwg_File_Type.DWG);
  if (!data) throw new UserError(`${file.name} could not be read. It may be damaged, or made by a version that is not known here.`);
  return new TextEncoder().encode(library.dwg_to_svg(library.convert(data)));
}
