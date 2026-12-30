import { boundsOf, cornersOfBox, pagesOf, textOf, type Corners, type Objects, type PageChanges, type RedactObject, type Told } from "./edit-types";
import { bytesOf, mupdf, openPdf, type Pdf } from "./pdf";
import { UserError } from "../types";
import { copyDictionary, erase, groupsAround, multiply, Name, numbers, parse, readContent, transformRect, type Mask, type Matrix, type Paint, type Rect, type Stream } from "./edit-content";
import { toRect } from "./edit-draw";
import { wordsUnder } from "./edit-follow";
import { bandsOf, boxOf, inkOf, inkOn, MARGIN } from "./edit-ink";
import { fontsUnder, looksOf } from "./edit-letters";
import { named, removeField } from "./edit-fields";
import { barsOver, doubtsOn, gut, inOrder, JOINED, lettersOf, UNKNOWN, hasWords, ordinaryIn, redraw, removeFiles, search, wordsOf, zonesOn, type Search, type Trace, type Words } from "./edit-traces";
import { dropLeft, knownIn, leftIn, toldOf, touchedOn, type Known, type Touched } from "./edit-proof";
import { drawnBy, type Uncovered } from "./edit-shown";
import { dropUnlisted } from "./leftovers";
import { prune, remember } from "./structure";

/** Really remove parts of a PDF: what is under a zone goes away with all that is attached to it, and the same words are looked for in the rest of the file. */

export interface Zone {
  page: number;
  object: RedactObject;
  isShifted: boolean; // whether a text or a field of its page changed: its words may be elsewhere
  isLeft: boolean; // whether a text that it was drawn over took its words away
  showing: Uncovered[]; // what it hides of a picture and that shows elsewhere
}

export interface Redaction {
  words: Words;
  listed: Set<string>; // the ones to tell the person
  traces: Trace[]; // the same words, in other places
  matches: Search["matches"]; // the ones on the pages
  notes: string[];
  hadText: boolean; // whether something could be read under the zones
  isDoubtful: boolean; // whether what was read there may be wrong
  zones: Zones;
  fonts: Set<number>; // of what changed
  bars: Bars; // the black that is drawn at the end
  slipped: Slipped[];
  touched: Touched[]; // the pictures under the zones, as they were
  known: Known; // the pictures of the file before
  told: Map<RedactObject, Set<number>>; // the pages where one was already told to be
  ink: Zones; // around the letters under the zones that are seen in a picture or a drawing
}

type Letter = ReturnType<typeof lettersOf>[number];

type Zones = { page: number; areas: Rect[]; drawn?: Rect[] }[]; // `drawn` are the ones that a person drew: the letters that they only touch go away too

type Bars = { page: number; corners: Corners }[];

/** A zone whose words are no longer all under it. */
interface Slipped {
  page: number;
  object: RedactObject;
  words: string; // that had to be there: none for a picture
  picture: Uncovered | null;
}

const overlap = (a: Rect, b: Rect): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const numberOf = (object: mupdf.PDFObject): number => object.asIndirect();

/** A zone over a line, up to the ends of the boxes that the person drew there when they are close: the letters of a picture are not exactly where the ones of the text are. */
function alongside(band: Rect, areas: Rect[]): Rect {
  const side = band[2] - band[0] >= band[3] - band[1] ? 0 : 1, size = band[3 - side]! - band[1 - side]!, ends = areas.filter((area) => overlap(area, band)), longer = [...band] as Rect;
  for (const area of ends) {
    if (area[side]! < band[side]!) longer[side] = Math.min(longer[side]!, Math.max(area[side]! - MARGIN * size, band[side]! - 1.5 * size));
    if (area[side + 2]! > band[side + 2]!) longer[side + 2] = Math.max(longer[side + 2]!, Math.min(area[side + 2]! + MARGIN * size, band[side + 2]! + 1.5 * size));
  }
  return longer;
}

/** Whether each letter has its middle in a zone. An accent has no width of its own: it goes with the letter that it is on. */
function areIn(letters: Letter[], [x0, y0, x1, y1]: Rect): boolean[] {
  const isFlat = ({ quad }: Letter) => Math.hypot(quad[2] - quad[0], quad[3] - quad[1]) < 0.01;
  const inside = letters.map(({ quad }) => { const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4; return x > x0 && x < x1 && y > y0 && y < y1; });
  letters.forEach((letter, index) => {
    const isMark = /^\p{M}/u.test(letter.text), before = letters[index - 1], after = letters[index + 1];
    if (isMark && before?.text.trim()) inside[index] = inside[index - 1]!;
    else if ((isMark || (letter.text.trim() && isFlat(letter))) && after?.text.trim() && inside[index + 1]) inside[index] = true;
  });
  return inside;
}

/** Whether each letter is under one of these zones. */
function areUnder(letters: Letter[], areas: Rect[]): boolean[] { const inside = areas.map((area) => areIn(letters, area)); return letters.map((_, index) => inside.some((one) => one[index])); }
const lettersUnder = (letters: Letter[], areas: Rect[]): Letter[] => { const inside = areUnder(letters, areas); return letters.filter((_, index) => inside[index]); };

/** The lines of text whose middle is in one of these zones, as they are read, then as they are drawn when it is another order. */
export function linesUnder(page: mupdf.PDFPage, areas: Rect[]): string[] {
  const letters = lettersOf(page), read = linesIn(inOrder(letters), areas), flat = (line: string) => ` ${line.replace(/\s+/g, " ").trim()} `, isKnown = (line: string) => read.some((other) => flat(other).includes(flat(line)));
  return [...read, ...linesIn(letters, areas).filter((line) => !RIGHT_TO_LEFT.test(line) && !isKnown(line))];
}

/** The lines where two texts lie one over the other, read letter by letter: they are looked for too, but nobody wrote them. `drawn` are the ones that somebody wrote. */
function mixedUnder(page: mupdf.PDFPage, areas: Rect[]): { read: string[]; drawn: string[] } {
  const all = lettersOf(page), letters = inOrder(all), middle = ({ quad }: Letter) => [(quad[0] + quad[6]) / 2, (quad[1] + quad[7]) / 2] as const, width = ({ quad }: Letter) => Math.hypot(quad[2] - quad[0], quad[3] - quad[1]);
  const over = areas.filter((area) => {
    const inside = areIn(letters, area), under = letters.filter(({ text }, index) => inside[index] && /[^\s\p{M}]/u.test(text));
    return under.some((letter, index) => { const before = under[index - 1]; if (!before) return false; const [x, y] = middle(letter), [left, top] = middle(before); return Math.hypot(x - left, y - top) < 0.25 * (width(letter) + width(before)); });
  });
  return { read: linesIn(letters, over), drawn: linesIn(all, over) };
}

const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

/** Whether the letters under these zones may be read wrongly, or the file says that they stand for others. */
function isDoubtfulUnder(page: mupdf.PDFPage, areas: Rect[]): boolean {
  const letters = lettersUnder(lettersOf(page), areas).filter(({ text }) => text.trim());
  if (letters.some(({ text }) => RIGHT_TO_LEFT.test(text) || JOINED.test(text) || UNKNOWN.test(text))) return letters.some(doubtsOn(page));
  const drawn: Letter[] = [], sorted = (all: Letter[]) => all.map(({ text }) => text).join("").normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "").split("").sort().join("");
  page.toStructuredText("preserve-whitespace").walk({ onChar(text, origin, _font, size, quad) { drawn.push({ text, origin, size, quad }); } });
  return sorted(letters) !== sorted(lettersUnder(drawn, areas));
}

/** The chosen letters. Where a zone cuts a line, what follows is another line. */
function linesOf(letters: Letter[], inside: boolean[]): string[] {
  let found = "";
  letters.forEach(({ text }, index) => { if (inside[index]) found += text; else if (text.trim() && !found.endsWith("\n")) found += "\n"; });
  return found.split("\n").filter((line) => line.trim());
}
const linesIn = (letters: Letter[], areas: Rect[]): string[] => areas.flatMap((area) => linesOf(letters, areIn(letters, area)));

/** Whether a text that was under a zone drawn by hand now has its words beside it. The same words of another text can be there instead. */
export function hasLeft({ areas, texts, under }: RedactObject, before: Objects, now: PageChanges): boolean {
  return !texts.length && Object.entries(before).some(([id, text]) => {
    const after = now[id];
    if (text.kind !== "text" || after?.kind !== "text") return false;
    const words = wordsUnder(areas, { [id]: text }), plain = (all: string) => all.replace(/\s/g, "");
    return words !== "" && hasWords(under, words) && !hasWords(wordsUnder(areas, { [id]: after }), words) && plain(textOf(after)).includes(plain(words));
  });
}

/** The zones that a text left when it changed, after they were laid. The words that they now cut go away whole: a few letters would tell the others. */
function slippedFrom(document: Pdf, zones: Zone[]): { slipped: Slipped[]; cut: { page: number; areas: Rect[]; bars: Corners[] }[] } {
  const slipped: Slipped[] = [], cut: { page: number; areas: Rect[]; bars: Corners[] }[] = [];
  for (const { page: number, object, isShifted, isLeft, showing } of zones) {
    slipped.push(...showing.filter(({ isGround }) => !isGround).map((picture) => ({ page: number, object, words: "", picture })));
    const words = object.under || object.term;
    if (!isShifted || !words || !object.areas.length) continue;
    const page = document.loadPage(number), drawn = lettersOf(page), letters = inOrder(drawn), areas = object.areas.map(toRect), gone = new Set(lettersUnder(letters, areas));
    const values = page.getWidgets().filter((widget) => areas.some((area) => overlap(area, widget.getBounds()))).map((widget) => widget.getValue());
    // Words that went over others are read letter by letter with them: they are still whole in the order they are drawn in. A turned word has a zone for each letter.
    const isThere = [[...gone].map(({ text }) => text).join(""), linesOf(drawn, areUnder(drawn, areas)).join(" ")].some((under) => hasWords([under, ...values].join(" "), words));
    if (!isThere || isLeft) slipped.push({ page: number, object, words, picture: null });
    if (!isThere) {
      const whole = [...Map.groupBy(letters, startOf()).values()].filter((word) => word.some((letter) => gone.has(letter) || (!object.term && areas.some((area) => overlap(area, boxOf(letter)))))).flat().filter(({ text }) => text.trim());
      if (whole.length) cut.push({ page: number, areas: zonesOn(page, letters)(whole), bars: barsOver(whole) });
    }
    page.destroy();
  }
  return { slipped, cut };
}

/** The place of the first letter of the word of each letter. */
function startOf(): (letter: Letter, index: number) => number {
  let start = 0;
  return ({ text }, index) => { if (!text.trim()) start = index + 1; return start; };
}

/** A text, or the ones of a list. */
function textsOf(value: mupdf.PDFObject): string[] {
  const texts: string[] = [];
  if (value.isString()) texts.push(value.asString()); else if (value.isArray()) value.forEach((one) => { if (one.isString()) texts.push(one.asString()); });
  return texts;
}

/** What a list shows for the choice that it keeps under another name. */
function shownFor(options: mupdf.PDFObject, choice: string): string[] {
  const shown: string[] = [];
  if (options.isArray()) options.forEach((option) => { const [name, text] = textsOf(option); if (option.isArray() && name === choice && text) shown.push(text); });
  return shown;
}

/** Whether a pattern draws words or pictures: they would be under the zone again and again. */
function hasContent(pattern: mupdf.PDFObject): boolean {
  return pattern.isStream() && parse(bytesOf(pattern.readStream())).some(({ name }) => /^(Tj|TJ|'|"|Do|BI)$/.test(name));
}

/** Remove what is under the zones. Gives the lines of text that were there, and what the person should know. */
function removeZones(document: Pdf, zones: Zones, note: (index: number, page: number) => void): { lines: string[]; plain: string[]; notes: string[]; isDoubtful: boolean; ink: Zones; fonts: number[] } {
  const dead = new Set<number>(), cut = new Set<number>(), lines: string[] = [], mixed = new Set<string>(), plain: string[] = [], notes = new Set<string>(), covered: mupdf.PDFObject[] = [], touched = new Map<number, Set<number>>(), ink: Zones = [], fonts: number[] = [];
  const pages = zones.map(({ page }) => document.findPage(page)), memory = remember(pages);
  let isDoubtful = false;
  for (const { page: number, areas } of zones) {
    const page = document.loadPage(number), object = page.getObject(), transform = page.getTransform(), letters = lettersOf(page), gone = lettersUnder(letters, areas), under = gone.flatMap((letter) => letter.parts ?? [letter]);
    const seen = gone.filter(inkOn(page).has);
    if (seen.length) ink.push({ page: number, areas: bandsOf(inOrder(letters), seen, inkOf).map((band) => alongside(band, areas)) });
    lines.push(...linesUnder(page, areas));
    const { read, drawn } = mixedUnder(page, areas);
    for (const line of read) mixed.add(line);
    plain.push(...drawn);
    isDoubtful ||= isDoubtfulUnder(page, areas);
    const shown = [...page.getAnnotations(), ...page.getWidgets()], taken = takeCovered(document, object, areas, transform);
    covered.push(...taken);
    fonts.push(...fontsUnder(document, object), ...taken.flatMap((annotation) => looksOf(annotation).flatMap((look) => fontsUnder(document, look))));
    for (const annotation of shown) if (taken.some((other) => numberOf(other) && numberOf(other) === numberOf(annotation.getObject())) && annotation.getObject().get("AP", "N").isIndirect()) lines.push(...lettersOf(annotation.toDisplayList()).map(({ text }) => text).join("").split("\n").filter((line) => line.trim()));
    const content = readContent(document, page), isUnder = ({ box }: { box: Rect }) => areas.some((area) => overlap(area, box));
    page.destroy();
    const paints = content.paints.filter(isUnder), patterns = paints.filter(({ pattern }) => pattern && hasContent(pattern));
    if (patterns.length) notes.add("A repeated pattern with words or pictures went under a zone: it was removed as a whole.");
    for (const { pattern } of patterns) dead.add(numberOf(pattern!));
    // MuPDF would move the end of some lines. Here the letters leave a gap of their width, and MuPDF only has to remove the rest.
    const glyphs = content.glyphs.filter((glyph) => { const { x, y, size } = glyph; return under.some(({ origin }) => Math.abs(origin[0] - x) < 0.02 * size + 0.02 && Math.abs(origin[1] - y) < 0.02 * size + 0.02) || (!glyph.text && areas.some(([x0, y0, x1, y1]) => x > x0 && x < x1 && y > y0 && y < y1)); });
    const pictures = content.pictures.filter(isUnder), changed = [...paints, ...glyphs, ...pictures];
    for (const number of pictures.flatMap(drawnBy)) cut.add(number);
    for (const { stream } of changed) for (let from: Stream | undefined = stream; from?.form; from = from.parent?.stream) cut.add(numberOf(from.form));
    // What only changes a little is not seen as different later, so its marks are noted now.
    for (const [stream, ops] of Map.groupBy(changed, ({ stream }) => stream)) if (!stream.form) touched.set(numberOf(object), new Set(groupsAround(stream, new Set(ops.map(({ op }) => op))).flatMap(({ number: mark }) => (mark === null ? [] : [mark]))));
    erase(document, object, content, { glyphs: new Set(glyphs), pictures: new Set(), strokes: new Set(), paints: patterns, touched: changed, isSecret: true });
  }
  for (const annotation of covered) for (let holder = annotation; holder.isDictionary(); holder = holder.get("Parent")) for (const key of ["V", "Contents"]) for (const text of textsOf(holder.get(key))) {
    lines.push(...[text, ...shownFor(annotation.getInheritable("Opt"), text)].flatMap((all) => all.split(/[\r\n]+/)).filter((line) => line.trim()));
  }
  for (const annotation of covered) if (annotation.get("A", "URI").isString()) lines.push(annotation.get("A", "URI").asString().replace(/^(mailto|tel|https?):(\/\/)?/i, ""));

  for (const [page, marks] of touched) for (const mark of marks) memory.numbered.get(page)!.set(mark, "\u0001changed");
  for (const { page: number, areas } of ink) {
    const page = document.loadPage(number);
    for (const area of areas) page.createAnnotation("Redact").setRect(area);
    page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_NONE);
    page.update();
    page.destroy();
  }
  for (const { page: number, areas, drawn = [] } of zones) for (const group of [drawn, areas.filter((area) => !drawn.includes(area))]) {
    if (!group.length) continue;
    const page = document.loadPage(number);
    for (const area of group) page.createAnnotation("Redact").setRect(area);
    // MuPDF also removes the letters that a zone only touches, as in the lines above and below, and other letters of a turned line, where it moves the next ones. There, what was removed above is enough.
    const letters = lettersOf(page), isDone = (group !== drawn || letters.some(({ quad }) => Math.abs(quad[7] - quad[5]) > 0.01)) && !lettersUnder(letters, group).some(({ text }) => text.trim());
    page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, isDone ? mupdf.PDFPage.REDACT_TEXT_NONE : mupdf.PDFPage.REDACT_TEXT_REMOVE);
    page.update();
    page.destroy();
  }
  for (const { page: number, areas } of zones) for (const removed of cutMasks(document, number, areas, (index) => note(index, number))) cut.add(removed);
  for (const page of pages) for (const key of ["Thumb", "PieceInfo"]) page.delete(key);
  for (const { page: number } of zones) keepUsed(document, number, dead);
  dropUnlisted(document, new Set([...cut, ...dead].filter(Boolean)));
  prune(document, undefined, memory);
  removeAnnotations(document, covered, notes);
  return { lines, plain: [...lines.filter((line) => !mixed.has(line)), ...plain], notes: [...notes], isDoubtful, ink, fonts };
}

/** Take the comments, links and fields that a zone touches out of the page, with the ones that answer them. */
function takeCovered(document: Pdf, page: mupdf.PDFObject, areas: Rect[], transform: mupdf.Matrix): mupdf.PDFObject[] {
  const list = page.get("Annots"), all: mupdf.PDFObject[] = [];
  if (!list.isArray()) return [];
  list.forEach((annotation) => { if (annotation.isDictionary()) all.push(annotation); });
  const gone = new Set(all.filter((annotation) => {
    const rect = annotation.get("Rect");
    return rect.isArray() && areas.some((area) => overlap(area, transformRect(transform, [0, 1, 2, 3].map((index) => rect.get(index).asNumber()) as Rect)));
  }));
  for (let size = -1; size !== gone.size; ) {
    size = gone.size;
    const numbers = new Set([...gone].map(numberOf).filter(Boolean));
    for (const annotation of all) {
      const isWindow = annotation.get("Subtype").toString() === "/Popup";
      if (numbers.has(numberOf(annotation.get("IRT"))) || (isWindow && numbers.has(numberOf(annotation.get("Parent"))))) gone.add(annotation);
      if (isWindow && gone.has(annotation) && annotation.get("Parent").isDictionary()) for (const other of all) if (numberOf(other) === numberOf(annotation.get("Parent"))) gone.add(other);
    }
  }
  const kept = document.newArray();
  for (const annotation of all) if (!gone.has(annotation)) kept.push(annotation);
  page.put("Annots", kept);
  return [...gone];
}

function removeAnnotations(document: Pdf, covered: mupdf.PDFObject[], notes: Set<string>): void {
  const form = document.getTrailer().get("Root", "AcroForm"), others = new Set<number>(), empty: mupdf.PDFObject[] = [];
  for (const annotation of covered) {
    if (annotation.get("FS").isDictionary()) removeFiles(document, [annotation.get("FS")]);
    if (annotation.get("Subtype").toString() !== "/Widget") { empty.push(annotation); continue; }
    for (let above = annotation.get("Parent"); above.isDictionary(); above = above.get("Parent")) above.delete("TU");
    const field = named(annotation), isAlone = numberOf(field) === numberOf(annotation);
    removeField(document, annotation);
    empty.push(annotation);
    if (isAlone) continue;
    if (field.get("Kids").length) { // the same field is shown elsewhere: it stays, empty
      for (const key of ["V", "DV", "RV"]) field.delete(key);
      field.get("Kids").forEach((kid) => { if (kid.get("AS").isName()) kid.put("AS", document.newName("Off")); });
      others.add(numberOf(field));
    } else empty.push(field);
  }
  const order = form.get("CO"), numbers = new Set(empty.map(numberOf));
  if (order.isArray()) for (let at = order.length - 1; at >= 0; at--) if (numbers.has(numberOf(order.get(at)))) order.delete(at);
  if (covered.some((annotation) => annotation.get("Subtype").toString() === "/Widget") && !form.get("XFA").isNull()) {
    form.delete("XFA");
    notes.add("This form had a second copy of its fields, in a format called XFA. It was removed, since it held the values under the zones.");
  }
  gut(empty);
  if (others.size) redraw(document, others);
}

/** Forget the drawings, patterns and marks that a page no longer uses: they could still be read. A pattern that was removed can still be named without being drawn: an empty one takes its place. */
/** MuPDF leaves alone what the soft masks of a page draw under some areas. Each mask is laid on a page of its own, where the areas are removed, and comes back. Gives the numbers of what they drew. */
function cutMasks(document: Pdf, number: number, areas: Rect[], note: (index: number) => void, outer: number[] = []): number[] {
  const page = document.loadPage(number), object = page.getObject(), transform = page.getTransform(), found: number[] = [];
  const isUnder = ({ form, matrix }: Mask) => { const own = form.get("Matrix"); return !outer.includes(numberOf(form)) && areas.some((area) => overlap(area, transformRect(own.isArray() ? multiply(numbers(own) as Matrix, matrix) : matrix, numbers(form.get("BBox")) as Rect))); };
  const masks = readContent(document, page).masks.filter(isUnder);
  page.destroy();
  for (const { stream, name, form, matrix } of masks) {
    const own = document.newDictionary(), place = multiply(matrix, mupdf.Matrix.invert(transform)), last = document.countPages();
    for (const [key, value] of [["Type", document.newName("Page")], ["Contents", document.addStream(`${place.join(" ")} cm /Mask Do`, {})], ["Resources", { XObject: { Mask: stream.resources.get("ExtGState", name, "SMask", "G") } }]] as const) own.put(key, value);
    for (const key of ["MediaBox", "CropBox", "Rotate", "UserUnit"]) if (!object.getInheritable(key).isNull()) own.put(key, object.getInheritable(key));
    document.insertPage(-1, document.addObject(own));
    const laid = document.loadPage(last), drawn = readContent(document, laid);
    found.push(numberOf(form), ...drawn.pictures.flatMap(drawnBy), ...drawn.streams.flatMap((one) => (one.form ? [numberOf(one.form)] : [])));
    note(last);
    for (const area of areas) laid.createAnnotation("Redact").setRect(area);
    laid.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_REMOVE);
    laid.update();
    found.push(...cutMasks(document, last, areas, note, [...outer, numberOf(form)]));
    const left = readContent(document, laid).streams.find((one) => one.form && one.parent!.stream.form === null), holder = stream.form ?? object;
    laid.destroy();
    document.deletePage(last);
    const [resources, states, state, mask] = [stream.resources, stream.resources.get("ExtGState"), stream.resources.get("ExtGState", name), stream.resources.get("ExtGState", name, "SMask")].map((one) => copyDictionary(document, one)) as [mupdf.PDFObject, mupdf.PDFObject, mupdf.PDFObject, mupdf.PDFObject];
    mask.put("G", left?.form ?? document.addStream(" ", emptied(document, form)));
    state.put("SMask", mask);
    states.put(name, state);
    resources.put("ExtGState", states);
    holder.put("Resources", resources);
    stream.resources = resources; // the next one of the same stream adds to it
  }
  return found;
}

/** The settings of a drawing that draws nothing. */
function emptied(document: Pdf, form: mupdf.PDFObject): mupdf.PDFObject {
  const empty = copyDictionary(document, form);
  for (const key of ["Length", "Filter", "DecodeParms"]) empty.delete(key);
  empty.put("Resources", document.newDictionary());
  return empty;
}

function keepUsed(document: Pdf, number: number, dead: Set<number>): void {
  const page = document.loadPage(number), { streams, paints } = readContent(document, page), kinds: Record<string, string> = { Do: "XObject", scn: "Pattern", SCN: "Pattern", BDC: "Properties", DP: "Properties" };
  const holderOf = (stream: Stream): Stream => (stream.form && !stream.form.get("Resources").isDictionary() ? holderOf(stream.parent!.stream) : stream);
  const drawn = new Set(paints.flatMap(({ pattern }) => (pattern ? [numberOf(pattern)] : [])));
  for (const [holder, group] of Map.groupBy(streams, holderOf)) {
    const used = new Set(group.flatMap(({ ops }) => ops.flatMap(({ name, args }) => { const last = args.at(-1); return kinds[name] && last instanceof Name ? [`${kinds[name]} ${last.value}`] : []; })));
    const resources = copyDictionary(document, holder.resources);
    for (const kind of ["XObject", "Pattern", "Properties"]) {
      if (!resources.get(kind).isDictionary()) continue;
      const kept = document.newDictionary();
      resources.get(kind).forEach((value, name) => {
        if (!used.has(`${kind} ${name}`)) return;
        if (!dead.has(numberOf(value)) || drawn.has(numberOf(value))) { kept.put(name, value); return; }
        kept.put(name, document.addStream(" ", emptied(document, value)));
      });
      resources.put(kind, kept);
    }
    (holder.form ?? page.getObject()).put("Resources", resources);
  }
  page.destroy();
}

/** Remove the zones, then the same words in the places that are chosen: by default, the hidden copies that nothing needs. `known` was found with the same zones. */
export function redact(document: Pdf, zones: Zone[], chosen?: string[], known?: Pick<Redaction, "words" | "matches">): Redaction | null {
  if (!zones.length) return null;
  const first = [...Map.groupBy(zones, ({ page }) => page)].map(([page, group]) => {
    const all = group.map(({ object }) => ({ isDrawn: !object.term, areas: object.areas.map(toRect) }));
    return { page, areas: all.flatMap(({ areas }) => areas), drawn: all.flatMap(({ isDrawn, areas }) => (isDrawn ? areas : [])) };
  });
  const { slipped, cut } = slippedFrom(document, zones);
  for (const { page, areas } of cut) first.find((zone) => zone.page === page)!.areas.push(...areas);
  const drawn = zones.flatMap(({ page, object }) => barsOf(document, page, object).map((corners) => ({ page, corners })));
  drawn.push(...cut.flatMap(({ page, bars: own }) => own.map((corners) => ({ page, corners }))));
  const touched: Touched[] = [], before = knownIn(document), note = (index: number, page: number) => { touched.push(...touchedOn(document, index, page, zones.filter((zone) => zone.page === page).map(({ object }) => object))); };
  for (const { page } of first) note(page, page);
  const { lines, plain, notes, isDoubtful, ink, fonts } = removeZones(document, first, note), wordsIn = (all: string[], isOrdinary: (word: string) => boolean) => wordsOf([...all, ...slipped.flatMap(({ words: left }) => left || [])], zones.flatMap(({ object }) => (object.term ? [object.term] : [])), isOrdinary);
  const words = known?.words ?? wordsIn(lines, ordinaryIn(document)), { sure, maybe } = wordsIn(plain, () => false);
  const { traces, more, matches } = search(document, words, ({ id, usual }) => (chosen ? chosen.includes(id) : usual), false, known?.matches);
  const second = [...Map.groupBy(more, ({ page }) => page)].map(([page, group]) => ({ page, areas: group.flatMap(({ areas }) => areas) }));
  if (second.length) { const more = removeZones(document, second, () => {}); notes.push(...more.notes); ink.push(...more.ink); fonts.push(...more.fonts); }
  const whole = new Set(zones.flatMap(({ showing }) => showing.filter(({ isGround }) => isGround).flatMap(({ pages, cropped }) => [...pages, ...cropped])));
  if (whole.size) notes.push(`A picture under a zone is also on ${pagesOf([...whole].sort((a, b) => a - b).map((index) => index + 1))}, where it stays whole.`);
  const bars = [...drawn, ...more.flatMap(({ page, bars: own }) => own.map((corners) => ({ page, corners })))];
  cover(document, bars);
  dropLeft(document, touched, before);
  const told = new Map(zones.map(({ object, showing }) => [object, new Set(showing.flatMap(({ pages, cropped }) => [...pages, ...cropped]))]));
  return { words, listed: new Set([...sure, ...maybe]), traces, matches, notes, hadText: lines.length > 0, isDoubtful, zones: [...first, ...second], bars, slipped, touched, known: before, told, ink, fonts: new Set(fonts) };
}

/** What was not looked for, in one sentence for the pictures and the words together. */
const limitsOf = (pictures: number, hasWords: boolean): string[] => (pictures
  ? [`We looked for other copies of ${pictures === 1 ? "this picture" : "these pictures"}, but not for the same photo at another size or quality, nor for words inside pictures${hasWords ? ", initials or other spellings" : ""}. Look through the pages once more.`]
  : hasWords ? ["Words inside pictures, initials and other spellings were not searched: look at the pages once more."] : []);

/** The black of an object. The areas of words that were found follow their letters, whose number and widths would tell them: they never show. */
function barsOf(document: Pdf, number: number, { areas, bars, term }: RedactObject): Corners[] {
  if (bars) return bars;
  const page = document.loadPage(number), letters = term ? lettersUnder(inOrder(lettersOf(page)), areas.map(toRect)) : [];
  page.destroy();
  return letters.length ? barsOver(letters) : areas.map(cornersOfBox);
}

/** Draw the black over what was removed: it hides, and removes nothing. */
function cover(document: Pdf, bars: Bars): void {
  for (const [number, group] of Map.groupBy(bars, ({ page }) => page)) {
    const page = document.loadPage(number);
    for (const [a, b, c, d] of group.map(({ corners }) => corners.map((point) => point.map((value) => Math.round(100 * value) / 100)) as Corners)) page.createAnnotation("Redact").setQuadPoints([[...a, ...b, ...d, ...c]]);
    page.applyRedactions(true, mupdf.PDFPage.REDACT_IMAGE_NONE, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_NONE);
    page.update();
    page.destroy();
  }
}

const quoted = (words: string): string => { const line = words.replace(/\s+/g, " ").trim(); return `“${line.length > 60 ? `${line.slice(0, 57)}…` : line}”`; };

/** What went away, in the words of the person when they searched for them. */
function removed(objects: RedactObject[]): string {
  const terms = Map.groupBy(objects, ({ term }) => term.replace(/\s+/g, " ").trim().toLowerCase()), drawn = terms.get("")?.length ?? 0;
  terms.delete("");
  const named = [...terms.values()].map((group) => `${quoted(group[0]!.term)}${group.length > 1 ? ` (${group.length} times)` : ""}`);
  return [...(named.length ? [list(named, 5)] : []), ...(drawn ? [`what was under ${drawn === 1 ? "the black box" : `the ${drawn} black boxes`}${named.length ? " that you drew" : ""}`] : [])].join(", and ");
}

const list = (all: string[], most: number): string => (all.length > most ? `${all.slice(0, most).join(", ")} and ${all.length - most} more` : all.join(", "));

/** Read the saved file again: what stays in it, then what was done and what was looked at. Nothing is said to be gone from a place that was not read. */
export function check(bytes: Uint8Array, { words, listed: said, zones, bars, slipped, touched, known, told, ink, notes, hadText, isDoubtful }: Redaction, objects: RedactObject[], listed: string[]): Told {
  const count = objects.length, document = openPdf(bytes), drawings = new Set<Paint>(), shapes = new Set<Paint>();
  for (const { page: number, areas } of zones) {
    const page = document.loadPage(number), left = linesUnder(page, areas), transform = page.getTransform();
    if (left.length) throw new UserError(`Some text is still under a zone of page ${number + 1}: ${left.join(" ")}`);
    const annotations = page.getObject().get("Annots");
    if (annotations.isArray()) annotations.forEach((annotation) => {
      const rect = transformRect(transform, [0, 1, 2, 3].map((index) => annotation.get("Rect", index).asNumber()) as Rect);
      if (areas.some((area) => overlap(area, rect))) throw new UserError(`A comment, link or field is still under a zone of page ${number + 1}.`);
    });
    const here = (all: Zones): Rect[] => all.filter(({ page: other }) => other === number).flatMap(({ areas: more }) => more), covered = [...areas, ...here(ink)], black = [...covered, ...bars.filter(({ page: other }) => other === number).map(({ corners }) => toRect(boundsOf(corners)))];
    for (const paint of readContent(document, page).paints) {
      const { box, points } = paint, inside = covered.map(([x0, y0, x1, y1]): Rect => [x0 + 0.5, y0 + 0.5, x1 - 0.5, y1 - 0.5]);
      if (points.length > 5 && points.some(([x, y]) => inside.some(([x0, y0, x1, y1]) => x > x0 && x < x1 && y > y0 && y < y1))) drawings.add(paint);
      // The black of the zones is a shape too.
      else if (inside.some((area) => overlap(area, box)) && !black.some(([x0, y0, x1, y1]) => box[0] > x0 - 1 && box[1] > y0 - 1 && box[2] < x1 + 1 && box[3] < y1 + 1)) shapes.add(paint);
    }
    page.destroy();
  }
  const { traces, unread, common, crowded, blind } = search(document, words, () => false, true), looked = [...words.sure, ...words.maybe].filter((word) => said.has(word)).map((word) => `“${word}”`);
  const left = leftIn(document, touched, known).map((one) => ({ ...one, places: one.places.filter(({ role, page }) => role !== "on" || !told.get(one.touched.zone)!.has(page)), isTold: one.places.length > 0 })).filter(({ places, isTold }) => places.length || !isTold), broken = touched.filter(({ pieces }) => !pieces);
  document.destroy();
  const kept = objects.filter((object) => !slipped.some((other) => other.object === object) && !left.some(({ touched: { zone } }) => zone === object) && !broken.some(({ zone }) => zone === object)), isOne = drawings.size === 1, isLeft = traces.length + common.size + crowded.size > 0;
  const pictures = Math.max(new Set(touched.filter(({ kind }) => kind === "picture").map(({ print }) => print)).size, slipped.filter(({ picture }) => picture?.name === "picture").length), elsewhere = "so they were not looked for elsewhere in the file. Use “Find words” to look for them.";
  return {
    warnings: [
      ...new Set(slipped.flatMap(({ page, words: left, picture }) => {
        const isMany = /\s/.test(left.trim());
        return picture ? [...(picture.pages.length ? [`${picture.isCopy ? `The same ${picture.name} as under the black on page ${page + 1} is also on ${pagesOf(picture.pages.map((index) => index + 1))}.` : `The ${picture.name} under the black on page ${page + 1} changed after you covered it.`} Look at ${pagesOf(picture.pages.map((index) => index + 1))} before you share this file: what you still see there was not removed.`] : []), ...(picture.cropped.length ? [`The same ${picture.name} as under the black on page ${page + 1} is also cropped on ${pagesOf(picture.cropped.map((index) => index + 1))}. You do not see there what you covered, but it is still in the file, where other programs can find it. Delete that ${picture.name} there before you share this file.`] : [])]
          : `${quoted(left)} ${isMany ? "are" : "is"} no longer all under the black on page ${page + 1}, because the text changed after you covered ${isMany ? "them" : "it"}. Look at page ${page + 1} before you share this file: what you still see there was not removed.`;
      })),
      ...[...Map.groupBy(left, ({ touched: { page } }) => page)].flatMap(([page, group]) => toldOf(page, group)),
      ...[...new Set(broken.map(({ page }) => page + 1))].map((page) => `A picture under the black on page ${page} could not be read, so we could not check that it is gone. Do not share this file if it must stay secret.`),
      ...(isDoubtful ? [`The words under the ${count === 1 ? "zone" : "zones"} could not be read for certain, so copies of them elsewhere may have been missed. Search for them with “Find words”, look at the title and the other pages, and use “Remove metadata”.`] : []),
      ...(listed.length ? [`The font${listed.length > 1 ? "s" : ""} ${list(listed.map((name) => `“${name}”`), 4)} could not be cleaned, so the file may still let the removed words be guessed: a font lists the letters that were used, often in the order of the text.`] : []),
      ...(drawings.size ? [`${isOne ? "A drawing crosses" : `${drawings.size} drawings cross`} the edge of a zone and ${isOne ? "is" : "are"} still whole under the black. Draw a larger zone to remove ${isOne ? "it" : "them"}.`] : []),
      ...traces.slice(0, 12).map(({ where, text }) => `Still there: ${where.charAt(0).toLowerCase()}${where.slice(1)} (${text})`),
      ...(traces.length > 12 ? [`Still there: ${traces.length - 12} other places.`] : []),
      ...(common.size ? [`Still on the pages, since they may be ordinary words: ${list([...common].map(([word, pages]) => `“${word}” (${pagesOf(pages, 5)})`), 6)}. Use “Find words” to remove them.`] : []),
      ...[...crowded].map(([word, places]) => `“${word}” is also inside longer words in ${places} places, too many to list. They were left. Use “Find words” to see them.`),
      ...(blind.length && looked.length ? [`Some letters of ${pagesOf(blind, 5)} have no known code, so the words there could not all be searched. Look at ${blind.length === 1 ? "it" : "them"} yourself.`] : []),
      ...(unread.length ? [`${unread.length === 1 ? "An attached file stays" : `${unread.length} attached files stay`} in this PDF: ${list(unread, 5)}. Open ${unread.length === 1 ? "it" : "them"} to check, since documents inside a PDF cannot all be read from here.`] : []),
    ],
    notes: [
      ...(kept.length ? [`${isLeft ? "Removed under the black" : "Removed for good"}: ${removed(kept)}.`] : []),
    ],
    quiet: [
      ...notes,
      ...(shapes.size ? [`${shapes.size} simple shape${shapes.size === 1 ? "" : "s"} (a line, a frame or a background) that go${shapes.size === 1 ? "es" : ""} past the edge of a zone stay${shapes.size === 1 ? "s" : ""} whole under the black.`] : []),
      ...(looked.length ? [isDoubtful ? `We searched the saved file for ${list(looked, 4)}, but this may not be what was under the ${count === 1 ? "zone" : "zones"}${isLeft ? ". The copies found are listed above" : ""}.` : `We searched the saved file for ${list(looked, 4)} and found ${isLeft ? "the copies listed above" : "no other copy written this way"}.`]
        : isDoubtful ? ["The words were not looked for elsewhere in the file."]
        : words.hasOrdinary ? [`There were only ordinary words under the zone, ${elsewhere}`]
        : hadText ? [`There were only single letters under the zone, ${elsewhere}`]
        : pictures ? [] : ["No text could be read under the zone, so nothing else was searched in the file. Words drawn as shapes cannot be read."]),
      ...(hadText || isDoubtful ? ["The length of a black bar still shows how long the words were."] : []),
      ...limitsOf(pictures, looked.length > 0),
    ],
    details: [
      `Removed: the text, the parts of pictures and the drawings inside the ${count === 1 ? "zone" : `${count} zones`}, with the comments, links, fields and descriptions attached to them.`,
      ...(looked.length ? ["Searched: the text of the pages, comments, fields, bookmarks, links, descriptions, scripts, attached files and hidden information.", `Not searched: words inside pictures or drawn as shapes, initials, other spellings and translations, words written only in letters of another alphabet that look the same, days and amounts written in another form (like 90k), single letters, words parted between zones, words of less than 5 letters inside longer ones or with spaces between their letters, ${words.hasOrdinary ? "the ordinary words of the zone one by one (like “the”), " : ""}coded text, hidden text whose font uses its own codes, the tables of fonts, and what is packed inside attached files.`] : []),
    ],
  };
}
