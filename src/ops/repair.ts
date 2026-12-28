import { mupdf, openPdf, pdfFile, rename, savePdf, unshared, type Pdf } from "../engine/pdf";
import { UserError, type Op } from "../types";
import { items, plural, rootOf, type Obj } from "./objects";
import { qpdf } from "./wasm";

/** The pages that can be reached, in order, when the list of pages goes in circles or lies about how many there are. Returns whether it did. */
function straightenPages(pdf: Pdf): boolean {
  const seen = new Set<number>();
  const found: Obj[] = [];
  let circles = false;
  const walk = (node: Obj): void => {
    if (!node.isDictionary() || !node.isIndirect()) return;
    if (!node.get("Kids").isArray()) {
      found.push(node);
      return;
    }
    if (seen.has(node.asIndirect())) {
      circles = true;
      return;
    }
    seen.add(node.asIndirect());
    for (const kid of items(node.get("Kids"))) walk(kid);
  };
  const pages = rootOf(pdf).get("Pages");
  walk(pages);
  if (!found.length || (!circles && found.length === pages.get("Count").asNumber())) return false;
  const straight = pdf.addObject({ Type: pdf.newName("Pages"), Count: found.length });
  for (const page of found) {
    const given = ["Resources", "MediaBox", "CropBox", "Rotate"].map((key) => [key, page.getInheritable(key)] as const);
    for (const [key, value] of given) if (!value.isNull()) page.put(key, unshared(pdf, value));
  }
  for (const page of found) page.put("Parent", straight);
  straight.put("Kids", found);
  rootOf(pdf).put("Pages", straight);
  return true;
}

/** Opens a damaged file, and says whether something had to be mended. */
function openDamaged(name: string, bytes: Uint8Array): { pdf: Pdf; damaged: boolean } {
  try {
    const pdf = mupdf.Document.openDocument(bytes, "application/pdf").asPDF()!;
    if (straightenPages(pdf)) return { pdf: openPdf(savePdf(pdf, "")), damaged: true };
    pdf.countPages();
    return { pdf, damaged: pdf.wasRepaired() };
  } catch (error) {
    throw new UserError(`${name} cannot be recovered: nothing that looks like a page is left in it.`, { cause: error });
  }
}

export const repair: Op = async (files, _options, { progress }) => {
  const made = [];
  const notes: string[] = [];
  for (const [index, file] of files.entries()) {
    const { pdf, damaged } = openDamaged(file.name, file.bytes);
    const count = pdf.countPages();
    if (!count) throw new UserError(`${file.name} cannot be recovered: nothing that looks like a page is left in it.`);
    const saved = savePdf(pdf, "garbage=3,compress=yes");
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
