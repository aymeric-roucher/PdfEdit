import type { RedactObject } from "./edit-types";
import { mupdf, type Pdf } from "./pdf";
import { transformRect, type Rect } from "./edit-content";
import { toRect } from "./edit-draw";

interface Zone {
  page: number;
  object: RedactObject;
}

const plain = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
const overlap = (a: Rect, b: Rect): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** The letters whose middle is in one of these zones. */
function lettersUnder(page: mupdf.PDFPage, areas: Rect[]): string[] {
  const found = areas.map(() => "");
  page.toStructuredText("preserve-whitespace,ignore-actualtext").walk({
    onChar(letter, _origin, _font, _size, quad) {
      const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
      areas.forEach(([x0, y0, x1, y1], index) => { if (x > x0 && x < x1 && y > y0 && y < y1) found[index] += letter; });
    },
    endLine() { found.forEach((text, index) => { if (text && !text.endsWith("\n")) found[index] += "\n"; }); },
  });
  return found;
}

/** Really remove the zones from the file: letters, pixels, drawings, and the same words where a PDF hides copies of them. */
export function redact(document: Pdf, zones: Zone[]): string[] {
  if (!zones.length) return [];
  const terms = new Set<string>();
  for (const [number, group] of Map.groupBy(zones, ({ page }) => page)) {
    const areas = group.flatMap(({ object }) => object.areas.map(toRect)), page = document.loadPage(number), dictionary = page.getObject(), transform = page.getTransform();
    for (const { object } of group) if (object.term) terms.add(plain(object.term));
    for (const line of lettersUnder(page, areas).flatMap((text) => text.split("\n"))) if (plain(line).length > 3) terms.add(plain(line));
    page.destroy();
    removeCovered(document, dictionary, areas, transform);
    const cleaned = document.loadPage(number);
    for (const area of areas) cleaned.createAnnotation("Redact").setRect(area);
    cleaned.applyRedactions(true, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_REMOVE);
    cleaned.update();
    cleaned.destroy();
    for (const key of ["Thumb", "PieceInfo"]) dictionary.delete(key);
    const after = document.loadPage(number), left = lettersUnder(after, areas).join("").trim();
    after.destroy();
    if (left) throw new Error(`Some text is still under a zone of page ${number + 1}: ${left}`);
  }
  const hidden = scrub(document, [...terms]), count = zones.reduce((sum, { object }) => sum + object.areas.length, 0);
  return [
    `Checked: nothing is left in the file under the ${count === 1 ? "zone" : `${count} zones`} you removed.`,
    ...(hidden ? [`The same words were also removed from ${hidden} hidden place${hidden > 1 ? "s" : ""}, like comments, form values or the title.`] : []),
  ];
}

/** Delete the comments, links and fields that a zone touches, with their values. */
function removeCovered(document: Pdf, page: mupdf.PDFObject, areas: Rect[], transform: mupdf.Matrix): void {
  const list = page.get("Annots");
  if (!list.isArray()) return;
  const kept = document.newArray();
  list.forEach((annotation) => {
    const rect = transformRect(transform, [0, 1, 2, 3].map((index) => annotation.get("Rect", index).asNumber()) as Rect);
    const covered = areas.some((area) => overlap(area, rect));
    if (!covered) { kept.push(annotation); return; }
    for (let object = annotation; object.isDictionary(); object = object.get("Parent")) for (const key of ["V", "DV", "RV", "Contents", "RC", "AP"]) object.delete(key);
  });
  page.put("Annots", kept);
}

/** Remove words from all the texts of the file that are not drawn on a page. Gives the number of texts changed. */
function scrub(document: Pdf, terms: string[]): number {
  if (!terms.length) return 0;
  const pattern = new RegExp(terms.sort((a, b) => b.length - a.length).map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll(" ", "\\s+")).join("|"), "giu");
  let changed = 0;
  const clean = (value: mupdf.PDFObject, put: (text: mupdf.PDFObject) => void): void => {
    if (value.isIndirect()) return;
    if (value.isString()) {
      const text = value.asString(), after = text.replace(pattern, "");
      if (after !== text) { put(document.newString(after)); changed++; }
    } else if (value.isArray() || value.isDictionary()) value.forEach((inner, key) => clean(inner, (text) => value.put(key, text)));
  };
  for (let number = 1; number < document.countObjects(); number++) {
    const object = document.newIndirect(number);
    if (object.isStream() && object.get("Type").isName() && object.get("Type").asName() === "Metadata") {
      const text = object.readStream().asString(), after = text.replace(pattern, "");
      if (after !== text) { object.writeStream(after); changed++; }
    }
    if (object.isString()) clean(object, (text) => document.newIndirect(number).writeObject(text));
    else if (object.isArray() || object.isDictionary()) object.forEach((inner, key) => clean(inner, (text) => object.put(key, text)));
  }
  return changed;
}
