import { mupdf, savePdf, type Pdf } from "../engine/pdf";
import { readLabels, writeLabels } from "../engine/labels";
import { concat, copier, destinations, entries, invert, items, rootOf, transformRect, type Matrix, type Obj } from "./objects";

/** From the space a page is written in to the same place on a page of another file that looks the same. */
const between = (from: mupdf.PDFPage, to: mupdf.PDFPage): Matrix => {
  const [left, top] = from.getBounds(), [toLeft, toTop] = to.getBounds();
  return concat(concat(from.getTransform(), [1, 0, 0, 1, toLeft - left, toTop - top]), invert(to.getTransform()));
};

/** Ghostscript loses a title written in the longer of the two ways that a PDF has. */
export function shortenTitles(pdf: Pdf): void {
  const info = pdf.getTrailer().get("Info");
  for (const [key, value] of entries(info)) if (value.isString() && /^[ -~]*$/.test(value.asString())) info.put(key, pdf.newString(value.asString()));
}

/** Ghostscript leaves out most links, the page numbers and the language. This puts them in what it made, page by page. */
export function carryOver(source: Pdf, result: Pdf): Uint8Array {
  destinations(source);
  const copy = copier(result);
  const count = Math.min(source.countPages(), result.countPages());
  const places = new Map(Array.from({ length: count }, (_, index) => [source.findPage(index).asIndirect(), index]));
  const matrices = Array.from({ length: count }, (_, index) => between(source.loadPage(index), result.loadPage(index)));
  /** A place in the source, as a place in the result. */
  const placeOf = (place: Obj): Obj | null => {
    // Readers go to the first page when a place has lost its own.
    const page = place.get(0).isIndirect() ? places.get(place.get(0).asIndirect()) : place.get(0).isNumber() ? place.get(0).asNumber() : 0;
    if (page === undefined || page >= count) return null;
    const matrix = matrices[page]!, made = result.newArray();
    made.push(result.findPage(page));
    const isMoved = matrix.some((value, index) => Math.abs(value - [1, 0, 0, 1, 0, 0][index]!) > 0.001);
    if (place.get(1).toString() === "/XYZ" && place.get(2).isNumber() && place.get(3).isNumber()) {
      const [x, y] = transformRect([place.get(2).asNumber(), place.get(3).asNumber(), place.get(2).asNumber(), place.get(3).asNumber()], matrix);
      for (const value of [result.newName("XYZ"), x, y, 0]) made.push(value);
    } else if (isMoved || place.length < 2) made.push(result.newName("Fit"));
    else for (const value of items(place).slice(1)) made.push(copy(value));
    return made;
  };
  for (let index = 0; index < count; index++) {
    const page = result.findPage(index);
    const kept = items(page.get("Annots")).filter((annotation) => annotation.get("Subtype").toString() !== "/Link");
    for (const link of items(source.findPage(index).get("Annots"))) {
      if (link.get("Subtype").toString() !== "/Link" || !link.get("Rect").isArray()) continue;
      const action = link.get("A"), kind = action.get("S").toString();
      const place = link.get("Dest").isArray() ? link.get("Dest") : kind === "/GoTo" ? action.get("D") : null;
      const target = place && placeOf(place);
      if (!target && kind !== "/URI") continue;
      const made = result.addObject({ Type: result.newName("Annot"), Subtype: result.newName("Link"), F: 4, Rect: transformRect(items(link.get("Rect")).map((value) => value.asNumber()), matrices[index]!) });
      if (target) made.put("Dest", target);
      else made.put("A", { S: result.newName("URI"), URI: copy(action.get("URI")) });
      for (const [key, value] of entries(link)) if (["Border", "BS", "C", "H", "Contents"].includes(key)) made.put(key, copy(value));
      kept.push(made);
    }
    if (kept.length) page.put("Annots", kept);
    else page.delete("Annots");
  }
  const labels = readLabels(source);
  if (labels && source.countPages() === result.countPages()) writeLabels(result, labels);
  const language = rootOf(source).get("Lang");
  if (language.isString()) rootOf(result).put("Lang", copy(language));
  return savePdf(result);
}

export const TAGS_LOST = "The tags for screen readers were left out.";
export const isTagged = (pdf: Pdf): boolean => rootOf(pdf).get("StructTreeRoot").isDictionary();
