import { unzipSync, type UnzipOptions } from "fflate";
import { UserError, type InputFile } from "../../types";

/** The files inside a ZIP, or inside a document that is one. */
export function unzip(file: InputFile, options: UnzipOptions = {}): Record<string, Uint8Array> {
  try {
    return unzipSync(file.bytes, options);
  } catch (error) {
    if (error instanceof Error && "code" in error) throw new UserError(`${file.name} is damaged: what it holds cannot be read. Get another copy of it, or open it in its program and save it again.`, { cause: error });
    throw error;
  }
}
