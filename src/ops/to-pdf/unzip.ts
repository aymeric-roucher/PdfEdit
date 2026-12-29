import { unzipSync, type UnzipOptions } from "fflate";
import { encodingOf } from "../../engine/decode";
import { UserError, type InputFile } from "../../types";

/** Names are read as Latin when the ZIP does not say that they are UTF-8. Those made on a Mac are, and do not say it. Others are in the encoding of a country. */
function namesOf(names: string[]): Map<string, string> {
  const unsure = names.filter((name) => /^[\x00-\xff]*[\x80-\xff][\x00-\xff]*$/.test(name));
  const bytesOf = (text: string): Uint8Array => Uint8Array.from(text, (letter) => letter.charCodeAt(0));
  const { charset } = encodingOf(bytesOf(unsure.join("\n")));
  return new Map(charset === "windows-1252" ? [] : unsure.map((name) => [name, new TextDecoder(charset).decode(bytesOf(name))]));
}

/** The files inside a ZIP, or inside a document that is one. */
export function unzip(file: InputFile, options: UnzipOptions = {}): Record<string, Uint8Array> {
  try {
    const parts = unzipSync(file.bytes, options);
    const names = namesOf(Object.keys(parts));
    return Object.fromEntries(Object.entries(parts).map(([name, bytes]) => [names.get(name) ?? name, bytes]));
  } catch (error) {
    if (error instanceof Error && "code" in error) throw new UserError(`${file.name} is damaged: what it holds cannot be read. Get another copy of it, or open it in its program and save it again.`, { cause: error });
    throw error;
  }
}
