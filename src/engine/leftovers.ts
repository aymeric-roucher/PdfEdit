import { pageContent, parseContent, type Operation } from "../ops/content";
import { concat, entries, items, transformRect, type Matrix, type Obj } from "../ops/objects";
import { mupdf, unshared, type Pdf } from "./pdf";
import type { Box } from "./views";

/** What a page holds without showing it: drawings, patterns and fonts that it only names, and what lies outside its edges. */

const isKind = (value: Obj, key: string, name: string): boolean => value.get(key).toString() === `/${name}`;
const numberOf = (value: Obj): number => (value.isIndirect() ? value.asIndirect() : 0);
const written = (name: string): string => name.slice(1).replace(/#([\da-f]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));

/** Which list of the resources an instruction takes from. */
const LISTS: Record<string, string> = { Do: "XObject", Tf: "Font", gs: "ExtGState", cs: "ColorSpace", CS: "ColorSpace", scn: "Pattern", SCN: "Pattern", sh: "Shading", BDC: "Properties", DP: "Properties", BI: "ColorSpace" };

function* namesIn(operations: Operation[]): Generator<[list: string, name: string]> {
  for (const { name, operands } of operations) {
    const list = LISTS[name];
    if (list) for (const operand of operands) if (operand.startsWith("/")) yield [list, written(operand)];
  }
}

const PAINTS = /^(f|F|f\*|S|s|B|B\*|b|b\*|Tj|TJ|'|"|Do|BI)$/;

/** The patterns that something is painted with. The others are only named, as after a crop. */
function paintedWith(operations: Operation[]): Set<string> {
  const found = new Set<string>();
  let now: Record<string, string> = {};
  const outer: Record<string, string>[] = [];
  for (const { name, operands } of operations) {
    if (name === "q") outer.push({ ...now });
    else if (name === "Q") now = outer.pop() ?? now;
    else if (/^(cs|sc|scn|g|rg|k)$/i.test(name)) now[name === name.toLowerCase() ? "fill" : "stroke"] = operands.at(-1)?.startsWith("/") && /^scn$/i.test(name) ? written(operands.at(-1)!) : "";
    else if (PAINTS.test(name)) for (const pattern of Object.values(now)) if (pattern) found.add(pattern);
  }
  return found;
}

/** Takes from a page, and from the drawings that it places, the resources that nothing in them uses. Other pages may share them, so each gets lists of its own. */
export const dropUnused = (pdf: Pdf, page: Obj): void => dropUnusedBy(pdf, page, page.getInheritable("Resources"), pageContent(page));

function dropUnusedBy(pdf: Pdf, drawing: Obj, own: Obj, drawn: Uint8Array): void {
  type Named = [list: string, name: string];
  const seen = new Set<number>(), missing = new Map<number, Named[]>();
  /** Reads what is drawn with the resources of a holder, and what that draws in turn. Gives the names that its resources lack: some files have them only in the ones above. */
  const settle = (holder: Obj, resources: Obj, contents: Uint8Array[]): Named[] => {
    if (!resources.isDictionary()) return [];
    const used = new Map<string, Set<string>>(), above: Named[] = [];
    const painted = new Set<string>();
    const waiting = contents;
    /** Something with resources of its own is settled apart. Without them, it draws with these. */
    const follow = (part: Obj, streams: Obj[]) => {
      if (seen.has(numberOf(part)) && numberOf(part)) { lend(missing.get(numberOf(part)) ?? []); return; }
      seen.add(numberOf(part));
      const read = streams.filter((stream) => stream.isStream()).map((stream) => stream.readStream().asUint8Array().slice());
      if (part.get("Resources").isDictionary()) { const lacking = settle(part, part.get("Resources"), read); missing.set(numberOf(part), lacking); lend(lacking); }
      else waiting.push(...read);
    };
    const lend = (names: Named[]) => { for (const [list, name] of names) if (list === "Pattern") painted.add(name); use(names); };
    const use = (names: Iterable<Named>) => {
      for (const [list, name] of names) {
        if (!used.has(list)) used.set(list, new Set());
        if (used.get(list)!.has(name)) continue;
        used.get(list)!.add(name);
        const value = resources.get(list, name);
        if (value.isNull()) above.push([list, name]);
        if (isKind(value, "Subtype", "Form") || (list === "Pattern" && value.isStream())) follow(value, [value]);
        else if (isKind(value, "Subtype", "Type3")) follow(value, entries(value.get("CharProcs")).map(([, letter]) => letter));
        else if (value.get("SMask", "G").isStream()) follow(value.get("SMask", "G"), [value.get("SMask", "G")]);
      }
    };
    for (let content = waiting.pop(); content; content = waiting.pop()) {
      const operations = parseContent(content);
      for (const name of paintedWith(operations)) painted.add(name);
      use(namesIn(operations));
    }
    const kept = pdf.newDictionary();
    let dropped = false;
    for (const [key, list] of entries(resources)) {
      if (!Object.values(LISTS).includes(key) || !list.isDictionary()) {
        kept.put(key, unshared(pdf, list));
        continue;
      }
      const own = pdf.newDictionary();
      for (const [name, value] of entries(list)) {
        // The usual colors can be given another meaning without being named.
        if (key === "Pattern" && used.get(key)?.has(name) && !painted.has(name) && value.isStream()) {
          // It is still named, so an empty one takes its place.
          own.put(name, pdf.addStream(" ", { Type: pdf.newName("Pattern"), PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 1, 1], XStep: 1, YStep: 1, Resources: {} }));
          dropped = true;
        } else if (used.get(key)?.has(name) || (key === "ColorSpace" && name.startsWith("Default"))) own.put(name, unshared(pdf, value));
        else dropped = true;
      }
      if (entries(own).length) kept.put(key, own);
    }
    if (dropped) holder.put("Resources", kept);
    return above;
  };
  settle(drawing, own, [drawn]);
}

/** Takes some pictures, drawings and patterns, given by their numbers, out of all the lists of the pages, of their stamps and of what these draw, wherever they are named without being drawn: with one list for several pages, what was taken off a page could still be read. */
export function dropUnlisted(pdf: Pdf, gone: Set<number>): void {
  if (!gone.size) return;
  const free = new Set<number>(); // what does not lead to them
  const leads = (value: Obj, seen: Set<number>): boolean => {
    const number = numberOf(value);
    if (gone.has(number)) return true;
    if (free.has(number) || seen.has(number)) return false;
    if (number) seen.add(number);
    return entries(value).some(([key, inner]) => (key !== "Parent" || inner.isStream()) && leads(inner, seen)) || items(value).some((inner) => leads(inner, seen));
  };
  /** Drawings can name each other in a circle: what was seen is known to be free only once all of it was read. */
  const reaches = (value: Obj): boolean => {
    const seen = new Set<number>(), found = leads(value, seen);
    if (!found) for (const number of seen) free.add(number);
    return found;
  };
  const pages = Array.from({ length: pdf.countPages() }, (_, index) => pdf.findPage(index)), held = pages.filter((page) => reaches(page.getInheritable("Resources")));
  const looks = (value: Obj): Obj[] => (value.isStream() ? [value] : value.isDictionary() ? entries(value).flatMap(([, inner]) => looks(inner)) : []);
  // A list above the pages is read by all of them: each page takes it, and it goes away there.
  const above = pages.flatMap((page) => { const nodes: Obj[] = []; for (let node = page.get("Parent"); node.isDictionary(); node = node.get("Parent")) nodes.push(node); return nodes; }).filter((node) => node.get("Resources").isDictionary());
  if (above.some((node) => reaches(node.get("Resources")))) {
    for (const page of pages) if (!page.get("Resources").isDictionary()) page.put("Resources", page.getInheritable("Resources"));
    for (const node of above) node.delete("Resources");
  }
  for (const page of held) dropUnused(pdf, page);
  for (const page of pages) for (const annotation of items(page.get("Annots"))) for (const look of looks(annotation.get("AP"))) if (reaches(look.get("Resources"))) dropUnusedBy(pdf, look, look.get("Resources"), look.readStream().asUint8Array().slice());
}

/** The streams that draw a page: its own, and all the drawings and pictures that its resources give. */
function streamsOf(page: Obj, found = new Set<number>()): Set<number> {
  const add = (resources: Obj) => {
    for (const [, drawing] of entries(resources.get("XObject"))) {
      if (found.has(numberOf(drawing))) continue;
      found.add(numberOf(drawing));
      add(drawing.get("Resources"));
    }
  };
  for (const content of [page.get("Contents"), ...items(page.get("Contents"))]) if (content.isStream()) found.add(numberOf(content));
  add(page.getInheritable("Resources"));
  return found;
}

/** The streams that more than one page draws, such as a sheet of which each page shows a part. */
export function sharedStreams(pdf: Pdf): Set<number> {
  const [once, shared, lists] = [new Set<number>(), new Set<number>(), new Map<number, Set<number>>()];
  for (let index = 0; index < pdf.countPages(); index++) {
    const page = pdf.findPage(index), list = numberOf(page.getInheritable("Resources"));
    const contents = [page.get("Contents"), ...items(page.get("Contents"))].filter((content) => content.isStream()).map(numberOf);
    // Many pages can have the same list, which is read once.
    const known = list ? lists.get(list) : undefined;
    if (known) for (const number of known) shared.add(number);
    const streams = known ? new Set(contents) : streamsOf(page);
    if (list && !known) lists.set(list, streams);
    for (const number of streams) (once.has(number) ? shared : once).add(number);
  }
  return shared;
}

const isBeyond = ([x0, y0, x1, y1]: mupdf.Rect, [left, top, right, bottom]: Box, margin: number): boolean => x0 < left - margin || y0 < top - margin || x1 > right + margin || y1 > bottom + margin;

/** Whether a page has words, or a good part of a picture, outside its edges. */
function hidesOutside(pdf: Pdf, index: number): boolean {
  const page = pdf.loadPage(index);
  const bounds = page.getBounds() as Box;
  let found = false;
  const text = (words: mupdf.Text, ctm: Matrix) => words.walk({
    showGlyph(_font, place) {
      const [, , , , x, y] = concat(place, ctm);
      found ||= isBeyond([x, y, x, y], bounds, 2);
    },
  });
  const picture = (_: mupdf.Image, ctm: Matrix) => { found ||= isBeyond(transformRect([0, 0, 1, 1], ctm), bounds, 20); };
  const device = new mupdf.Device({ fillText: text, strokeText: (words, _stroke, ctm) => text(words, ctm), clipText: text, clipStrokeText: (words, _stroke, ctm) => text(words, ctm), ignoreText: text, fillImage: picture, fillImageMask: picture, clipImageMask: picture });
  page.runPageContents(device, mupdf.Matrix.identity);
  device.close();
  page.destroy();
  return found;
}

/** Really takes away what a page draws outside a frame, given from the top left corner of the page as it is seen. Comments, links and fields are left as they are. */
export function cutOutside(pdf: Pdf, index: number, [left, top, right, bottom]: Box): void {
  const object = pdf.findPage(index);
  const annotations = object.get("Annots");
  // Marks that wait to be removed would be applied too.
  object.delete("Annots");
  const page = pdf.loadPage(index);
  const [x0, y0, x1, y1] = page.getBounds();
  const FAR = 20000; // far enough to reach what an earlier crop has hidden
  const outside: Box[] = [[x0 - FAR, y0 - FAR, x1 + FAR, top], [x0 - FAR, bottom, x1 + FAR, y1 + FAR], [x0 - FAR, top, left, bottom], [right, top, x1 + FAR, bottom]];
  for (const box of outside) page.createAnnotation("Redact").setRect(box);
  page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_REMOVE);
  page.destroy();
  object.delete("Annots");
  if (!annotations.isNull()) object.put("Annots", annotations);
}

/** Cuts the pages that draw something together with other pages, and hide a part of it. Gives the pages that were cut. `before` is called first with them. */
export function cutShared(pdf: Pdf, pages: number[], shared: Set<number>, before: (pages: number[]) => void): number[] {
  if (!shared.size) return [];
  const hiding = [...new Set(pages)].filter((index) => [...streamsOf(pdf.findPage(index))].some((number) => shared.has(number)) && hidesOutside(pdf, index));
  before(hiding);
  for (const index of hiding) {
    const page = pdf.loadPage(index), bounds = page.getBounds() as Box;
    page.destroy();
    cutOutside(pdf, index, bounds);
  }
  return hiding;
}

/** Whether something draws more than boxes and gradients, itself or in what it places. */
function hasContent(part: Obj, seen = new Set<number>()): boolean {
  if (!part.isStream() || seen.has(numberOf(part))) return false;
  seen.add(numberOf(part));
  return parseContent(part.readStream().asUint8Array().slice()).some(({ name, operands }) => {
    if (name !== "Do") return /^(Tj|TJ|'|"|BI|l|c|v|y)$/.test(name);
    const drawing = part.get("Resources", "XObject", written(operands[0]!));
    return !isKind(drawing, "Subtype", "Form") || hasContent(drawing, seen);
  });
}

/** What a cut leaves whole: drawings that cross the frame, and patterns and masks, which are drawn from a part of their own. Unused ones must be gone. */
export function crossing(pdf: Pdf, index: number, frame: Box): { drawings: number; patterns: number; masks: number } {
  const page = pdf.loadPage(index);
  const found = { drawings: 0, patterns: 0, masks: 0 };
  const seen = new Set<number>();
  const count = (resources: Obj): void => {
    // An empty pattern stands for one that is no longer painted.
    for (const [, pattern] of entries(resources.get("Pattern"))) if (pattern.isStream() && !seen.has(numberOf(pattern))) {
      seen.add(numberOf(pattern));
      if (parseContent(pattern.readStream().asUint8Array().slice()).length) found.patterns++;
    }
    for (const [, state] of entries(resources.get("ExtGState"))) {
      const mask = state.get("SMask", "G");
      if (!mask.isStream() || seen.has(numberOf(mask))) continue;
      seen.add(numberOf(mask));
      if (hasContent(mask)) found.masks++;
    }
    for (const [, drawing] of entries(resources.get("XObject"))) if (isKind(drawing, "Subtype", "Form") && !seen.has(numberOf(drawing))) {
      seen.add(numberOf(drawing));
      count(drawing.get("Resources"));
    }
  };
  count(page.getObject().getInheritable("Resources"));
  const look = (path: mupdf.Path, ctm: Matrix) => {
    const points: [number, number][] = [];
    const add = (x: number, y: number) => { points.push([ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]); };
    path.walk({ moveTo: add, lineTo: add, curveTo: (a, b, c, d, e, f) => { add(a, b); add(c, d); add(e, f); } });
    // A plain rectangle, such as a background, says nothing.
    const isPlain = points.length <= 5 && points.every(([x, y], at) => !at || Math.abs(x - points[at - 1]![0]) < 0.01 || Math.abs(y - points[at - 1]![1]) < 0.01);
    if (!isPlain && points.some(([x, y]) => isBeyond([x, y, x, y], frame, 1))) found.drawings++;
  };
  const device = new mupdf.Device({
    fillPath: (path, _evenOdd, ctm) => look(path, ctm), strokePath: (path, _stroke, ctm) => look(path, ctm), clipPath: (path, _evenOdd, ctm) => look(path, ctm), clipStrokePath: (path, _stroke, ctm) => look(path, ctm),
  });
  page.runPageContents(device, mupdf.Matrix.identity);
  device.close();
  page.destroy();
  return found;
}
