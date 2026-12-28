import { openPdf, pdfFile, rename, savePdf, type Pdf } from "../engine/pdf";
import { UserError, type Op } from "../types";
import { plural } from "./objects";
import { qpdf } from "./wasm";

function openDamaged(name: string, bytes: Uint8Array): Pdf {
  try {
    return openPdf(bytes);
  } catch (error) {
    throw new UserError(`${name} cannot be recovered: nothing that looks like a page is left in it.`, { cause: error });
  }
}

export const repair: Op = async (files, _options, { progress }) => {
  const made = [];
  const notes: string[] = [];
  for (const [index, file] of files.entries()) {
    const pdf = openDamaged(file.name, file.bytes);
    const count = pdf.countPages();
    if (!count) throw new UserError(`${file.name} cannot be recovered: nothing that looks like a page is left in it.`);
    const saved = savePdf(pdf, "garbage=3,compress=yes");
    const damaged = pdf.wasRepaired();
    pdf.destroy();
    made.push(pdfFile(rename(file.name, "-repaired"), await qpdf(saved, [])));
    notes.push(damaged ? `${file.name}: ${plural(count, "page")} recovered. Look through them: what was cut off or overwritten cannot come back.` : `${file.name} was not damaged. It was written again cleanly.`);
    progress((index + 1) / files.length);
  }
  return { files: made, notes };
};

export const webOptimize: Op = async (files, _options, { progress }) => {
  const made = [];
  for (const [index, file] of files.entries()) {
    made.push(pdfFile(rename(file.name, "-web"), await qpdf(file.bytes, ["--linearize", "--object-streams=generate"])));
    progress((index + 1) / files.length);
  }
  return { files: made };
};
