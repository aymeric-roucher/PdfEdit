import { zipSync, type Zippable } from "fflate";
import type { InputFile } from "../types";

/** Already compressed: doing it again takes time and gains nothing. */
const TIGHT = /\.(pdf|jpe?g|png|webp|gif|avif|heic|docx|xlsx|pptx|odt|ods|odp|epub|zip)$/i;

/** The files in a ZIP. Those with the same name get a number. */
export function pack(files: InputFile[]): Uint8Array {
  const entries: Zippable = {};
  for (const { name, bytes } of files) {
    let unique = name;
    for (let copy = 2; unique in entries; copy++) unique = name.replace(/(\.[^.]+)?$/, ` (${copy})$1`);
    entries[unique] = [bytes, { level: TIGHT.test(name) ? 0 : 1 }];
  }
  return zipSync(entries);
}
