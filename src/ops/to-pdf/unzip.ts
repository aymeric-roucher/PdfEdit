import { unzipSync, type UnzipOptions } from "fflate";
import { UserError, type InputFile } from "../../types";

/** Names are read as Latin when the ZIP does not say that they are UTF-8. Those made on a Mac are, and do not say it. */
function nameOf(name: string): string {
  if (!/^[\x00-\xff]*[\x80-\xff][\x00-\xff]*$/.test(name)) return name;
  const text = new TextDecoder().decode(Uint8Array.from(name, (letter) => letter.charCodeAt(0)));
  return text.includes("\ufffd") ? name : text;
}

/** The files inside a ZIP, or inside a document that is one. */
export function unzip(file: InputFile, options: UnzipOptions = {}): Record<string, Uint8Array> {
  try {
    return Object.fromEntries(Object.entries(unzipSync(file.bytes, options)).map(([name, bytes]) => [nameOf(name), bytes]));
  } catch (error) {
    if (error instanceof Error && "code" in error) throw new UserError(`${file.name} is damaged: what it holds cannot be read. Get another copy of it, or open it in its program and save it again.`, { cause: error });
    throw error;
  }
}
