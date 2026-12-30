import { finishPdf, mupdf, openPdf, pdfFile, rename, unshared, type Pdf } from "../engine/pdf";
import type { InputFile, Op, Options, OutputFile } from "../types";
import { pageContent, wrapContent } from "./content";

export type Obj = mupdf.PDFObject;
export type Matrix = mupdf.Matrix;
export type Size = [width: number, height: number];
export const { concat, invert } = mupdf.Matrix;

export const PAPERS: Record<string, Size> = { a3: [841.89, 1190.55], a4: [595.28, 841.89], a5: [419.53, 595.28], letter: [612, 792], legal: [612, 1008] };

export const COMPACT = "garbage=2,compress=yes,objstms=yes";

type Work = (pdf: Pdf, options: Options, file: InputFile, progress: (fraction: number) => void) => string | void | Promise<string | void>;

/** A tool that changes each PDF on its own. The work can return a note. */
export const eachPdf = (suffix: string, work: Work): Op => async (files, options, { progress }) => {
  const made: OutputFile[] = [];
  const notes: string[] = [];
  for (const [index, file] of files.entries()) {
    const pdf = openPdf(file.bytes);
    const note = await work(pdf, options, file, (fraction) => progress((index + fraction) / files.length));
    if (note) notes.push(files.length > 1 ? `${file.name}: ${note}` : note);
    made.push(pdfFile(rename(file.name, suffix), finishPdf(pdf, COMPACT)));
    progress((index + 1) / files.length);
  }
  return { files: made, notes: [...new Set(notes)] };
};

export const numbers = (values: number[]): string => values.map((value) => Number(value.toFixed(5))).join(" ");
export const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;
export const megabytes = (size: number): string => (size < 1e6 ? `${Math.max(1, Math.round(size / 1000))} kB` : `${(size / 1e6).toFixed(2)} MB`);
export const rootOf = (pdf: Pdf): Obj => pdf.getTrailer().get("Root");
export const items = (array: Obj): Obj[] => Array.from({ length: array.isArray() ? array.length : 0 }, (_, index) => array.get(index));
export const entries = (dictionary: Obj): [string, Obj][] => {
  const found: [string, Obj][] = [];
  if (dictionary.isDictionary()) dictionary.forEach((value, key) => found.push([String(key), value]));
  return found;
};

/** The size of a page as it is seen, turned and cropped. */
export function sizeOf(page: mupdf.PDFPage): Size {
  const [left, top, right, bottom] = page.getBounds();
  return [right - left, bottom - top];
}

/** From the page as it is seen, with its origin at the bottom left, to the space its content is written in. */
export function uprightMatrix(page: mupdf.PDFPage): Matrix {
  const [left, , , bottom] = page.getBounds();
  return concat([1, 0, 0, -1, left, bottom], invert(page.getTransform()));
}

export function transformRect(rect: number[], matrix: Matrix): mupdf.Rect {
  const [a, b, c, d] = rect as mupdf.Rect;
  return mupdf.Rect.transform([Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)], matrix);
}

export const toNumbers = (array: Obj): number[] => items(array).map((item) => item.asNumber());

/**
 * Copies an object and all it refers to into another PDF.
 * MuPDF can do this too, but it gives up on long chains, such as a few hundred bookmarks.
 */
export function copier(target: Pdf): (value: Obj) => Obj {
  const copies = new Map<number, Obj>();
  const waiting: [Obj, Obj][] = [];
  const copy = (value: Obj): Obj => {
    if (value.isIndirect()) {
      // A PDF can speak of something that it no longer has, such as a page cut out of it. An object with nothing in it would be missing from the copy too.
      if (value.resolve().isNull()) return target.newNull();
      const number = value.asIndirect();
      if (!copies.has(number)) {
        copies.set(number, target.createObject());
        waiting.push([value, copies.get(number)!]);
      }
      return copies.get(number)!;
    }
    if (value.isArray()) {
      const made = target.newArray();
      value.forEach((item) => made.push(copy(item)));
      return made;
    }
    if (value.isDictionary()) {
      const made = target.newDictionary();
      value.forEach((item, key) => made.put(key, copy(item)));
      return made;
    }
    if (value.isName()) return target.newName(value.asName());
    if (value.isString()) return target.newByteString(value.asByteString());
    if (value.isInteger()) return target.newInteger(value.asNumber());
    if (value.isReal()) return target.newReal(value.asNumber());
    if (value.isBoolean()) return target.newBoolean(value.asBoolean());
    return target.newNull();
  };
  return (value) => {
    const made = copy(value);
    for (let next = waiting.pop(); next; next = waiting.pop()) {
      const [from, to] = next;
      to.writeObject(copy(from.resolve()));
      if (!from.isStream()) continue;
      const bytes = from.readRawStream();
      to.writeRawStream(bytes);
      bytes.destroy();
    }
    return made;
  };
}

/** Goes through every list of properties that is really used in a file, each once, and before what it holds. What `visit` takes away is not gone through. */
export function everyDictionary(pdf: Pdf, visit: (dictionary: Obj) => void): void {
  const seen = new Set<number>();
  const waiting: Obj[] = [rootOf(pdf)];
  for (let holder = waiting.pop(); holder; holder = waiting.pop()) {
    if (holder.isIndirect()) {
      if (seen.has(holder.asIndirect())) continue;
      seen.add(holder.asIndirect());
    }
    if (holder.isDictionary()) visit(holder);
    for (const value of holder.isArray() ? items(holder) : entries(holder).map(([, value]) => value)) if (value.isArray() || value.isDictionary()) waiting.push(value);
  }
}

export function outlineItems(pdf: Pdf): Obj[] {
  const found: Obj[] = [];
  const seen = new Set<number>();
  const waiting = [rootOf(pdf).get("Outlines", "First")];
  for (let item = waiting.pop(); item; item = waiting.pop()) {
    if (!item.isDictionary() || seen.has(item.asIndirect())) continue;
    seen.add(item.asIndirect());
    found.push(item);
    waiting.push(item.get("Next"), item.get("First"));
  }
  return found;
}

/** Everywhere bookmarks and links lead, written as a page and a place instead of a name. */
export function destinations(pdf: Pdf): Obj[] {
  const root = rootOf(pdf);
  const named = new Map([...entries(root.get("Dests")), ...Object.entries(pdf.loadNameTree("Dests"))]);
  const holders: Obj[] = [root, ...outlineItems(pdf)];
  for (let page = 0; page < pdf.countPages(); page++) holders.push(...items(pdf.findPage(page).get("Annots")));
  const found: Obj[] = [];
  const settle = (holder: Obj, key: string) => {
    let target = holder.get(key);
    if (target.isName() || target.isString()) target = named.get(target.isName() ? target.asName() : target.asString()) ?? target;
    if (target.isDictionary()) target = target.get("D");
    if (!target.isArray()) return;
    const own = pdf.newArray();
    target.forEach((item) => own.push(item));
    holder.put(key, own);
    found.push(holder.get(key));
  };
  for (const holder of holders) {
    settle(holder, "Dest");
    for (const action of [holder.get("A"), holder.get("OpenAction")]) if (action.isDictionary() && action.get("S").toString() === "/GoTo") settle(action, "D");
  }
  return found;
}

/** The fields at the end of the tree of a form, with their full names. */
export function formFields(pdf: Pdf): { name: string; field: Obj }[] {
  const walk = (field: Obj, parent: string): { name: string; field: Obj }[] => {
    const own = field.get("T");
    const name = [parent, own.isString() ? own.asString() : ""].filter(Boolean).join(".");
    const children = items(field.get("Kids")).filter((kid) => !kid.get("T").isNull());
    return children.length ? children.flatMap((kid) => walk(kid, name)) : [{ name, field }];
  };
  return items(rootOf(pdf).get("AcroForm", "Fields")).flatMap((field) => walk(field, ""));
}

/** A page as a drawing that can be placed on other pages, upright, with its bottom left corner at the origin. */
export function pageDrawing(pdf: Pdf, page: mupdf.PDFPage, copy: (value: Obj) => Obj = (value) => unshared(pdf, value)): Obj {
  const matrix = invert(uprightMatrix(page));
  const resources = page.getObject().getInheritable("Resources");
  return pdf.addStream(pageContent(page.getObject()), {
    Type: pdf.newName("XObject"),
    Subtype: pdf.newName("Form"),
    BBox: visibleBox(page),
    Matrix: matrix,
    Resources: resources.isNull() ? {} : copy(resources),
  });
}

/** Gives a drawing a name on a page. */
export function nameDrawing(pdf: Pdf, page: Obj, drawing: Obj): string {
  let resources = page.getInheritable("Resources");
  if (resources.isNull()) resources = page.put("Resources", pdf.newDictionary());
  if (resources.get("XObject").isNull()) resources.put("XObject", pdf.newDictionary());
  const name = `Added${drawing.asIndirect()}`;
  resources.get("XObject").put(name, drawing);
  return name;
}

function transformPoints(array: Obj, matrix: Matrix): void {
  const [a, b, c, d, e, f] = matrix;
  const values = toNumbers(array);
  for (let index = 0; index + 1 < values.length; index += 2) {
    const [x, y] = [values[index]!, values[index + 1]!];
    array.put(index, a * x + c * y + e);
    array.put(index + 1, b * x + d * y + f);
  }
}

export function transformAnnotation(pdf: Pdf, annotation: Obj, matrix: Matrix): void {
  annotation.put("Rect", transformRect(toNumbers(annotation.get("Rect")), matrix));
  for (const key of ["QuadPoints", "Vertices", "L", "CL"]) transformPoints(annotation.get(key), matrix);
  for (const stroke of items(annotation.get("InkList"))) transformPoints(stroke, matrix);
  if (annotation.get("Subtype").toString() !== "/Widget") return;
  const inherited = annotation.getInheritable("DA");
  const style = inherited.isString() ? inherited : rootOf(pdf).get("AcroForm", "DA");
  if (style.isString()) annotation.put("DA", pdf.newString(style.asString().replace(/([\d.]+)(\s+Tf)/, (_, size: string, rest: string) => numbers([Number(size) * Math.hypot(matrix[0], matrix[1])]) + rest)));
}

/** The visible part of a page, in the space its content is written in. */
export const visibleBox = (page: mupdf.PDFPage): mupdf.Rect => transformRect([0, 0, ...sizeOf(page)], uprightMatrix(page));

/** Moves all that is on a page. What was outside its visible box stays hidden. */
export function transformPage(pdf: Pdf, page: Obj, [left, bottom, right, top]: mupdf.Rect, matrix: Matrix): void {
  wrapContent(pdf, page, `q ${numbers(matrix)} cm ${numbers([left, bottom, right - left, top - bottom])} re W n`, "Q");
  for (const annotation of items(page.get("Annots"))) transformAnnotation(pdf, annotation, matrix);
}
