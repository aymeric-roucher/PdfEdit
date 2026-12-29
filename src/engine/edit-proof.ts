import { loadPicture, mupdf, type Pdf } from "./pdf";
import { Name, parse, readContent, type Arg, type Op, type Picture, type Rect } from "./edit-content";
import { toRect } from "./edit-draw";
import { looksOf } from "./edit-letters";
import { pagesOf, type RedactObject } from "./edit-types";
import { dropUnlisted } from "./leftovers";

/** The proof that what a box covered of a picture left the file. It starts from the points of the pictures, and compares them with every picture of the file, whoever names it and however it is written: a place that nobody thought of gives a warning, and not a silence. */

type Obj = mupdf.PDFObject;
const TILE = 8, MOST = 1000; // the size of the pieces that are compared, in points of the picture, and how many of each kind
const NEAR = 3, NEAR_PHOTO = 8, PLAIN = 8; // tones of 255: what counts as the same, also when another program unpacked a photo, and what a piece in one tone can hold

const numberOf = (object: Obj): number => object.asIndirect();
const isKind = (object: Obj, kind: string): boolean => object.isStream() && object.get("Subtype").toString() === `/${kind}`;
const entriesOf = (list: Obj): Obj[] => { const all: Obj[] = []; if (list.isArray() || list.isDictionary()) list.forEach((one) => all.push(one)); return all; };
const sizeOf = (image: Obj): string => `${image.get("Width")} ${image.get("Height")}`;
/** A number for some bytes: two pictures with the same length and the same number are the same. */
function printOf(length: number, byteAt: (index: number) => number): string {
  let print = 0x811c9dc5;
  for (let index = 0; index < length; index++) print = Math.imul(print ^ byteAt(index), 0x01000193);
  return `${length} ${print}`;
}
/** The memory of the bytes is given back at once: a file can have hundreds of scans. */
function printIn(buffer: mupdf.Buffer): string {
  const bytes = buffer.asUint8Array(), print = printOf(bytes.length, (index) => bytes[index]!);
  buffer.destroy();
  return print;
}
const isPacked = (image: Obj): boolean => !image.get("Filter").isNull();
const rawPrint = (image: Obj): string => `${image.get("Filter")} ${printIn(image.readRawStream())}`;
/** What stays the same when a picture is saved: one that was not packed is packed then. */
const loosePrint = (image: Obj): string => `${sizeOf(image)} ${printIn(image.readStream())}`;
const packedKey = (image: Obj): string => `${sizeOf(image)} ${image.get("Filter")} ${image.get("Length")}`;
/** Whether a packing changes the points of a picture a little. */
const isLossy = (filter: string): boolean => /DCT|JPX/.test(filter);
/** Pictures in black and white are often kept as their negative. */
const isInBits = (image: Obj): boolean => image.get("BitsPerComponent").asNumber() === 1 || image.get("ImageMask").toString() === "true" || /CCITT|JBIG2/.test(image.get("Filter").toString());
const wholePrint = ({ width, height, at }: Tones, inBits: boolean): string => printOf(width * height, inBits && at(0) > 127 ? (point) => 255 - at(point) : at);
interface Tones { width: number; height: number; at: (point: number) => number }

/** Work with the tones of a picture, which are read where MuPDF has them and then given back, or nothing when it cannot be decoded. The work must not call MuPDF. */
function withTones<T>(document: Pdf, image: Obj, work: (tones: Tones) => T): T | null {
  let pixmap: mupdf.Pixmap;
  // MuPDF only says that a picture is broken by failing.
  try { const read = loadPicture(document, image); pixmap = read.toPixmap(); read.destroy(); } catch { return null; }
  const width = pixmap.getWidth(), height = pixmap.getHeight(), stride = pixmap.getStride(), parts = pixmap.getNumberOfComponents(), pixels = pixmap.getPixels(), from = (point: number) => Math.floor(point / width) * stride + (point % width) * parts;
  // Each ink has another weight: two colors as bright as each other stay apart.
  const at = parts === 1 ? (point: number) => pixels[from(point)]!
    : parts === 3 ? (point: number) => { const start = from(point); return (128 * pixels[start]! + 77 * pixels[start + 1]! + 51 * pixels[start + 2]!) >> 8; }
    : (point: number) => { const start = from(point); let tone = 0; for (let part = 0; part < parts; part++) tone += pixels[start + part]! * (parts - part); return Math.floor((2 * tone) / (parts * (parts + 1))); };
  const result = work({ width, height, at });
  pixmap.destroy();
  return result;
}

/** Some points of a picture. The ones that are all white or all black are left out: what was removed looks the same. */
interface Piece { points: Uint32Array; tones: Uint8Array; isPlain: boolean }
interface Pieces { hidden: Piece[]; other: Piece[]; isSure: boolean } // whether some points are hidden for sure

/** A picture that a box touched, as it was before. */
export interface Touched {
  zone: RedactObject;
  page: number;
  kind: "picture" | "mask" | "outline"; // a mask over one plain color carries what one sees, and any other mask only gives an outline
  size: string;
  print: string; // of its bytes
  length: number;
  filter: string;
  inBits: boolean;
  pieces: Pieces | null; // nothing when it cannot be decoded
  whole: string; // a number for all its points when the box is too small to say which ones it hides
}

/** What a box hides of a picture. The points are counted from its top left corner. */
interface Hides {
  near: Rect[]; // around the boxes: the other points are not hidden
  isIn: (x: number, y: number) => boolean | null; // nothing for a point that does not count
}

/** The pieces of a picture that tell it, spread over it. */
function piecesOf({ width, height, at }: Tones, { near, isIn }: Hides): Pieces {
  const found: { hidden: Piece[]; other: Piece[] } = { hidden: [], other: [] };
  let isSure = false;
  const across = Math.ceil(width / TILE), down = Math.ceil(height / TILE), step = Math.max(1, Math.floor((across * down) / (4 * MOST)));
  for (let tile = 0; tile < across * down; tile++) {
    const left = TILE * (tile % across), top = TILE * Math.floor(tile / across), isNear = near.some(([x0, y0, x1, y1]) => left < x1 && left + TILE > x0 && top < y1 && top + TILE > y0);
    if (!isNear && tile % step) continue;
    const lists = { hidden: [] as number[], other: [] as number[] };
    for (let y = top; y < Math.min(height, top + TILE); y++) for (let x = left; x < Math.min(width, left + TILE); x++) { const place = isIn(x, y); if (place !== null) lists[place ? "hidden" : "other"].push(y * width + x); }
    isSure ||= lists.hidden.length > 0;
    for (const kind of ["hidden", "other"] as const) {
      const tones = Uint8Array.from(lists[kind], at), least = Math.min(...tones), most = Math.max(...tones);
      if (tones.length && least < 255 - NEAR && most > NEAR) found[kind].push({ points: Uint32Array.from(lists[kind]), tones, isPlain: most - least <= PLAIN });
    }
  }
  const spread = (pieces: Piece[]) => (pieces.length > MOST ? Array.from({ length: MOST }, (_, index) => pieces[Math.floor((index * pieces.length) / MOST)]!) : pieces);
  return { hidden: spread(found.hidden), other: spread(found.other), isSure };
}

const has = (tones: Tones, near: number, isNegative: boolean) => ({ points, tones: before }: Piece): boolean => points.every((point, index) => Math.abs((isNegative ? 255 - tones.at(point) : tones.at(point)) - before[index]!) <= near);

const KEYS: Record<string, string> = { W: "Width", H: "Height", BPC: "BitsPerComponent", CS: "ColorSpace", F: "Filter", DP: "DecodeParms", D: "Decode", IM: "ImageMask", I: "Interpolate" };
const VALUES: Record<string, string> = { G: "DeviceGray", RGB: "DeviceRGB", CMYK: "DeviceCMYK", I: "Indexed", AHx: "ASCIIHexDecode", A85: "ASCII85Decode", LZW: "LZWDecode", Fl: "FlateDecode", RL: "RunLengthDecode", CCF: "CCITTFaxDecode", DCT: "DCTDecode" };

/** Work with a picture that is written in a page as if it was an object of the file. */
function withInline<T>(document: Pdf, bytes: Uint8Array, { args, start, end }: Op, resources: Obj, work: (image: Obj) => T): T {
  const valueOf = (arg: Arg): Obj => {
    if (arg instanceof Name) { const named = resources.get("ColorSpace", arg.value); return named.isNull() ? document.newName(VALUES[arg.value] ?? arg.value) : named; }
    if (arg instanceof Uint8Array) return document.newByteString(arg);
    if (arg instanceof Map) { const dictionary = document.newDictionary(); for (const [key, value] of arg) dictionary.put(key, valueOf(value)); return dictionary; }
    if (Array.isArray(arg)) { const array = document.newArray(); for (const one of arg) array.push(valueOf(one)); return array; }
    return typeof arg === "number" ? (Number.isInteger(arg) ? document.newInteger(arg) : document.newReal(arg)) : arg === "null" ? document.newNull() : document.newBoolean(arg === "true");
  };
  const dictionary = document.newDictionary();
  dictionary.put("Subtype", document.newName("Image"));
  for (let index = 0; index + 1 < args.length; index += 2) { const key = (args[index] as Name).value; dictionary.put(KEYS[key] ?? key, valueOf(args[index + 1]!)); }
  const written = bytes.subarray(start, end), from = /[\s>\])]ID\s/.exec(new TextDecoder("latin1").decode(written.subarray(0, 4000)))!, image = document.addRawStream(written.slice(from.index + 4, -3), dictionary), result = work(image);
  document.deleteObject(numberOf(image));
  return result;
}

const AS_MASK = "as the mask of a picture on";
interface Place { role: string; page: number }
interface Inline { bytes: Uint8Array; op: Op; resources: Obj; places: Place[]; holder: number }
/** Where the pictures of a file are drawn. */
interface Survey { objects: Map<number, Place[]>; inline: Inline[] }

/** Follow all that some resources can draw. */
function follow(survey: Survey, seen: Set<string>, streams: Obj[], resources: Obj, place: Place): void {
  const isNew = (object: Obj, role: string) => { const key = `${numberOf(object)} ${role} ${place.page}`; if (numberOf(object) && seen.has(key)) return false; seen.add(key); return true; };
  for (const stream of streams.filter((one) => one.isStream())) {
    const known = survey.inline.filter(({ holder }) => holder === numberOf(stream));
    if (known.length) { for (const one of known) one.places.push(place); continue; }
    if (seen.has(`read ${numberOf(stream)}`)) continue;
    seen.add(`read ${numberOf(stream)}`);
    const bytes = stream.readStream().asUint8Array().slice();
    if (/(^|\s)BI[\s/]/.test(new TextDecoder("latin1").decode(bytes))) for (const op of parse(bytes)) if (op.name === "BI") survey.inline.push({ bytes, op, resources, places: [place], holder: numberOf(stream) });
  }
  const draw = (object: Obj, role: string) => {
    if (!isNew(object, role)) return;
    if (isKind(object, "Image")) {
      survey.objects.set(numberOf(object), [...(survey.objects.get(numberOf(object)) ?? []), { ...place, role }]);
      for (const key of ["SMask", "Mask"]) draw(object.get(key), AS_MASK);
      for (const version of entriesOf(object.get("Alternates"))) draw(version.get("Image"), "as another version of a picture on");
    } else if (object.isStream()) follow(survey, seen, [object], object.get("Resources").isDictionary() ? object.get("Resources") : resources, { ...place, role });
  };
  for (const object of entriesOf(resources.get("XObject"))) draw(object, place.role);
  for (const pattern of entriesOf(resources.get("Pattern"))) draw(pattern, "in a pattern on");
  for (const state of entriesOf(resources.get("ExtGState"))) draw(state.get("SMask", "G"), "in a soft mask on");
  for (const font of entriesOf(resources.get("Font"))) if (font.get("Subtype").toString() === "/Type3" && isNew(font, "font")) follow(survey, seen, entriesOf(font.get("CharProcs")), font.get("Resources").isDictionary() ? font.get("Resources") : resources, { ...place, role: "in a letter on" });
}

const partsOf = (contents: Obj): Obj[] => (contents.isArray() ? entriesOf(contents) : [contents]);
const drawingsOf = (annotation: Obj): Obj[] => [...looksOf(annotation), ...["I", "RI", "IX"].map((key) => annotation.get("MK", key)).filter((icon) => icon.isStream())];

function surveyOf(document: Pdf): Survey {
  const survey: Survey = { objects: new Map(), inline: [] }, seen = new Set<string>();
  for (let number = 0; number < document.countPages(); number++) {
    const page = document.findPage(number);
    follow(survey, seen, partsOf(page.get("Contents")), page.getInheritable("Resources"), { role: "on", page: number });
    for (const annotation of entriesOf(page.get("Annots"))) for (const look of drawingsOf(annotation)) follow(survey, seen, [look], look.get("Resources"), { role: annotation.get("Subtype").toString() === "/Widget" ? "in a form field on" : "in a stamp or comment on", page: number });
  }
  // What no page draws: other drawings, and the pages kept as models.
  for (let number = 1; number < document.countObjects(); number++) {
    const object = document.newIndirect(number);
    const streams = object.get("Type").toString() === "/Page" || object.get("Type").toString() === "/Template" ? partsOf(object.get("Contents")) : isKind(object, "Form") || (object.isStream() && !object.get("PatternType").isNull()) ? [object] : [];
    for (const stream of streams) if (!seen.has(`read ${numberOf(stream)}`)) { const lost: Survey = { objects: new Map(), inline: [] }; follow(lost, seen, [stream], document.newDictionary(), { role: "", page: 0 }); survey.inline.push(...lost.inline.map((one) => ({ ...one, places: [] }))); }
  }
  return survey;
}

/** The pictures of a page under some zones, before anything is removed. The page can be one that is made for a mask of the page with this number. */
export function touchedOn(document: Pdf, index: number, number: number, zones: RedactObject[]): Touched[] {
  const page = document.loadPage(index), { pictures, paints } = readContent(document, page), transform = page.getTransform(), object = page.getObject();
  page.destroy();
  const areas = zones.flatMap((zone) => zone.areas.map((area) => ({ zone, rect: toRect(area) }))), isOver = ([a, b, c, d]: Rect, [e, f, g, h]: Rect) => a < g && e < c && b < h && f < d;
  const touchedBy = (image: Obj, zones: RedactObject[], hiddenBy: (zone: RedactObject, tones: Tones) => Hides): Touched[] => {
    const inBits = isInBits(image), own = { page: number, kind: "picture" as const, size: sizeOf(image), print: rawPrint(image), length: image.get("Length").asNumber(), filter: image.get("Filter").toString(), inBits };
    const read = withTones(document, image, (tones) => zones.map((zone) => {
      const pieces = piecesOf(tones, hiddenBy(zone, tones));
      if (pieces.isSure) return { pieces, whole: "" };
      const { width, height, at } = tones, first = at(0);
      let isPlain = true; // as the masks that many pictures share
      for (let point = 1; isPlain && point < width * height; point++) isPlain = at(point) === first;
      return { pieces, whole: isPlain ? "" : wholePrint(tones, inBits) };
    }));
    return zones.map((zone, index) => ({ zone, ...own, ...(read ? read[index]! : { pieces: null, whole: "" }) }));
  };
  /** Whether a picture has several tones under its box. The parts that are all black or all white are not in its pieces: words can only be in its mask there. */
  const isVaried = ({ pieces }: Touched): boolean => {
    let least = 255, most = 0;
    for (const { tones } of pieces?.hidden ?? []) for (const tone of tones) { least = Math.min(least, tone); most = Math.max(most, tone); }
    return most - least > PLAIN;
  };
  const found = pictures.flatMap(({ stream, op, matrix: [a, b, c, d, e, f], box }: Picture) => {
    const own = [...new Set(areas.filter(({ rect }) => isOver(rect, box)).map(({ zone }) => zone))];
    if (!own.length) return [];
    const readOne = (image: Obj) => touchedBy(image, own, (zone, { width, height }) => {
      // The points at the edge of a zone can be in a dot of the picture that stays.
      const across = 1 + Math.abs(a) / width + Math.abs(c) / height, down = 1 + Math.abs(b) / width + Math.abs(d) / height;
      const [ia, ib, ic, id, ie, jf] = mupdf.Matrix.invert([a, b, c, d, e, f]);
      const near = areas.map(({ rect: [x0, y0, x1, y1] }) => {
        const corners = [[x0 - across, y0 - down], [x1 + across, y0 - down], [x0 - across, y1 + down], [x1 + across, y1 + down]].map(([x, y]) => [(ia * x! + ic * y! + ie) * width, (1 - (ib * x! + id * y! + jf)) * height] as const), xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y);
        return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as Rect;
      });
      return { near, isIn: (x, y) => {
        const u = (x + 0.5) / width, v = 1 - (y + 0.5) / height, px = a * u + c * v + e, py = b * u + d * v + f;
        let isNear = px < box[0] || px > box[2] || py < box[1] || py > box[3]; // cut off by its frame: neither hidden nor sure to stay
        for (const { zone: one, rect: [x0, y0, x1, y1] } of areas) {
          if (one === zone && !isNear && px > x0 + across && px < x1 - across && py > y0 + down && py < y1 - down) return true;
          if (px > x0 - across && px < x1 + across && py > y0 - down && py < y1 + down) isNear = true;
        }
        return isNear ? null : false;
      } };
    });
    const read = (image: Obj): Touched[] => {
      const seen = readOne(image), images = (all: Obj[]) => all.filter((one) => isKind(one, "Image"));
      return [
        ...seen, ...images(entriesOf(image.get("Alternates")).map((version) => version.get("Image"))).flatMap(readOne),
        ...images([image.get("SMask"), image.get("Mask")]).flatMap((mask) => readOne(mask).map((one, index): Touched => ({ ...one, kind: isVaried(seen[index]!) ? "outline" : "mask" }))),
      ];
    };
    const { args } = stream.ops[op]!, name = args.at(-1);
    return stream.ops[op]!.name === "Do" ? read(stream.resources.get("XObject", (name as Name).value)) : withInline(document, stream.bytes, stream.ops[op]!, stream.resources, read);
  });
  // Patterns, stamps, comments and fields go away as a whole.
  const wholes = [
    ...paints.flatMap(({ pattern, box }) => (pattern?.isStream() ? [{ drawing: pattern, box }] : [])),
    ...entriesOf(object.get("Annots")).flatMap((annotation) => { const rect = annotation.get("Rect"); return rect.isArray() ? drawingsOf(annotation).map((drawing) => ({ drawing, box: mupdf.Rect.transform([0, 1, 2, 3].map((at) => rect.get(at).asNumber()) as Rect, transform) as Rect })) : []; }),
  ];
  return [...found, ...wholes.flatMap(({ drawing, box }) => {
    const own = [...new Set(areas.filter(({ rect }) => isOver(rect, box)).map(({ zone }) => zone))], survey: Survey = { objects: new Map(), inline: [] };
    if (!own.length) return [];
    follow(survey, new Set(), [drawing], drawing.get("Resources"), { role: "", page: number });
    const read = (image: Obj) => touchedBy(image, own, () => ({ near: [[-Infinity, -Infinity, Infinity, Infinity]], isIn: () => true }));
    return [...[...survey.objects.keys()].flatMap((one) => read(document.newIndirect(one))), ...survey.inline.flatMap((one) => withInline(document, one.bytes, one.op, one.resources, read))];
  })];
}

function* imagesOf(document: Pdf): Generator<Obj> {
  for (let number = 1; number < document.countObjects(); number++) { const object = document.newIndirect(number); if (isKind(object, "Image")) yield object; }
}

/** What is known of the pictures of a file. */
export interface Known {
  before: Set<string>; // the ones that the file had, and that saving did not make
  clear: Set<string>; // the ones that were compared, and hold nothing of what was touched
}
export const knownIn = (document: Pdf): Known => ({ before: new Set([...imagesOf(document)].map((image) => (isPacked(image) ? packedKey(image) : loosePrint(image)))), clear: new Set() });

/** Takes out of a file, before it is saved, what still holds a hidden part and that nothing draws. */
export function dropLeft(document: Pdf, touched: Touched[], known: Known): void {
  const left = leftIn(document, touched, known).map(({ number }) => number);
  if (!left.length) return;
  dropUnlisted(document, new Set(left));
  const { objects, inline } = surveyOf(document), drawn = new Set([...objects.keys(), ...inline.flatMap(({ holder, places }) => (places.length ? [holder] : []))]);
  for (const number of new Set(left)) if (number && !drawn.has(number)) document.deleteObject(number); // whatever still names it finds nothing
}

/** Whether a picture with these tones has what was hidden of a touched one. */
function holds({ pieces }: Touched, tones: Tones, isKnown: boolean, near: number, isNegative: boolean): boolean {
  const { hidden, other } = pieces!, isSame = has(tones, near, isNegative), varied = hidden.filter(({ isPlain }) => !isPlain), telling = varied.length ? varied : hidden, around = other.some(({ isPlain }) => !isPlain) ? other.filter(({ isPlain }) => !isPlain) : other;
  /** Whether more than a part of the pieces are the same: it stops as soon as that is sure. */
  const agree = (all: Piece[], part: number): boolean => {
    let same = 0;
    for (let index = 0; index < all.length && same + all.length - index > part * all.length; index++) if (isSame(all[index]!) && ++same > part * all.length) return true;
    return false;
  };
  // Another picture of the file can have a frame or a title in common. One that saving made comes from the touched one when they agree around the boxes.
  if (isKnown) return agree(telling, 0.9) && (varied.length > 0 || !other.length || agree(other, 0.9));
  return around.length ? agree(telling, 0) && agree(around, 0.5) : agree(telling, 0.1);
}

export interface Left { touched: Touched; number: number; places: Place[] }

/** The pictures of a file that hold what was hidden of the touched ones. */
export function leftIn(document: Pdf, touched: Touched[], known: Known): Left[] {
  if (!touched.length) return [];
  const bySize = Map.groupBy(touched, ({ size }) => size), survey = surveyOf(document);
  const compare = (image: Obj): Touched[] => {
    const same = bySize.get(sizeOf(image)) ?? [], length = image.get("Length").asNumber(), filter = image.get("Filter").toString();
    // Photos that were packed apart are not the same: nothing has to be read.
    if (same.every((one) => one.length !== length && one.filter === filter && isLossy(filter) && !one.whole) && known.before.has(packedKey(image))) return [];
    const print = rawPrint(image), key = [packedKey(image), print, image.get("BitsPerComponent"), image.get("Decode"), image.get("DecodeParms")].join(" ");
    if (known.clear.has(key)) return [];
    const twins = same.filter((one) => one.length === length && one.filter === filter && one.print === print && (!one.pieces || one.pieces.hidden.length));
    if (twins.length === same.length) return twins;
    const isKnown = known.before.has(packedKey(image)) || known.before.has(loosePrint(image)), inBits = isInBits(image);
    const able = same.filter((one) => !twins.includes(one) && one.pieces?.hidden.length && !(isKnown && isLossy(filter) && one.filter === filter && one.length !== length)), small = same.filter(({ whole }) => whole);
    const alike = able.length || small.length ? withTones(document, image, (tones) => {
      const whole = small.length ? wholePrint(tones, inBits) : "";
      return [...small.filter((one) => one.whole === whole), ...able.filter((one) => (one.inBits && inBits ? [false, true] : [false]).some((isNegative) => holds(one, tones, isKnown, isKnown && isLossy(filter) !== isLossy(one.filter) ? NEAR_PHOTO : NEAR, isNegative)))];
    }) ?? [] : [];
    if (!twins.length && !alike.length) known.clear.add(key);
    return [...twins, ...alike];
  };
  return [
    ...[...imagesOf(document)].flatMap((image) => compare(image).map((one): Left => ({ touched: one, number: numberOf(image), places: survey.objects.get(numberOf(image)) ?? [] }))),
    ...survey.inline.flatMap(({ bytes, op, resources, places, holder }) => withInline(document, bytes, op, resources, compare).map((one): Left => ({ touched: one, number: holder, places }))),
  ].flatMap((one) => {
    // Different photos often share round corners or a shadow.
    const places = one.touched.kind === "outline" ? one.places.filter(({ role }) => role !== AS_MASK) : one.places;
    return places.length || !one.places.length ? [{ ...one, places }] : [];
  });
}

/** Where the pictures under the black of a page still are, in words: the pages where one can see them, then the places where one may not. */
export function toldOf(page: number, left: Left[]): string[] {
  const byRole = Map.groupBy(left.flatMap(({ places }) => places), ({ role }) => role), pagesWith = (places: Place[]) => pagesOf([...new Set(places.map((place) => place.page + 1))].sort((a, b) => a - b));
  const seen = byRole.has("on") ? pagesWith(byRole.get("on")!) : "";
  byRole.delete("on");
  const hidden = [...[...byRole].map(([role, places]) => `${role} ${pagesWith(places)}`), ...(left.some(({ places }) => !places.length) ? ["in a place that no page draws"] : [])];
  return [
    ...(seen ? [`The same picture as under the black on page ${page + 1} is also on ${seen}. Look at ${seen} before you share this file: what you still see there was not removed.`] : []),
    ...(hidden.length ? [`The picture under the black on page ${page + 1} is still in the file with what you covered: ${hidden.join(", ")}. You may not see it, but other programs can find it. Remove it there before you share this file.`] : []),
  ];
}
