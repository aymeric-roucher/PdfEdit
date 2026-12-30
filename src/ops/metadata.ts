import { finishPdf, openPdf, pdfFile, rename } from "../engine/pdf";
import { PROPERTIES } from "../engine/views";
import type { Op } from "../types";

/** Each option is a property, dates are written as in a PDF, and `xmp` is the same information as the packet that goes in the file. */
export const editMetadata: Op = async ([file], options) => {
  const document = openPdf(file!.bytes);
  const trailer = document.getTrailer();
  if (!trailer.get("Info").isDictionary()) trailer.put("Info", document.addObject({}));
  const info = trailer.get("Info");
  for (const [key, name] of Object.entries({ ...PROPERTIES, created: "CreationDate", modified: "ModDate" })) {
    const value = options[key] as string;
    if (value) info.put(name, document.newString(value));
    else info.delete(name);
  }
  const root = trailer.get("Root");
  if (options.language) root.put("Lang", document.newString(options.language as string));
  else root.delete("Lang");
  root.put("Metadata", document.addRawStream(options.xmp as string, { Type: document.newName("Metadata"), Subtype: document.newName("XML") }));
  return { files: [pdfFile(rename(file!.name, "-metadata"), finishPdf(document))] };
};
