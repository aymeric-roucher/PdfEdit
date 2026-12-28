import { unshared, type Pdf } from "../engine/pdf";
import { UserError } from "../types";
import { join, pageContent, parseContent, type Operation } from "./content";
import { concat, eachPdf, items, plural, toNumbers, type Matrix, type Obj } from "./objects";

const PAIRS: Record<string, string> = { q: "Q", BT: "ET", BDC: "EMC", BMC: "EMC" };
const PAINTS = new Set(["Do", "Tj", "TJ", "'", '"', "f", "F", "f*", "S", "s", "B", "B*", "b", "b*", "sh", "BI"]);
const letters = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const latin = new TextDecoder("latin1");

interface Unit { first: number; last: number; matrix: Matrix; faint: boolean; font: string }

/** Finds the watermark in the drawing instructions of one page. */
class Page {
  readonly bytes: Uint8Array;
  readonly operations: Operation[];
  readonly #resources: Obj;
  readonly #removed: Operation[] = [];
  constructor(readonly pdf: Pdf, readonly object: Obj, readonly area: number) {
    this.bytes = pageContent(object);
    this.operations = parseContent(this.bytes);
    this.#resources = object.getInheritable("Resources");
  }

  /** The end of what starts at an instruction: the Q of its q, or itself. */
  #end(first: number): number {
    const open = this.operations[first]!.name;
    const close = PAIRS[open];
    if (!close) return first;
    let depth = 0;
    for (let index = first; index < this.operations.length; index++) {
      const { name } = this.operations[index]!;
      if (PAIRS[name] === close) depth++;
      else if (name === close && --depth === 0) return index;
    }
    return this.operations.length - 1;
  }

  /** Goes through groups, texts and drawings. When `visit` returns true, the inside of the group is not visited. */
  walk(visit: (unit: Unit) => boolean, first = 0, last = this.operations.length - 1, state: Omit<Unit, "first" | "last"> = { matrix: [1, 0, 0, 1, 0, 0], faint: false, font: "" }): void {
    let { matrix, faint, font } = state;
    for (let index = first; index <= last; index++) {
      const { name, operands, start, end } = this.operations[index]!;
      if (name === "cm") matrix = concat(operands.map(Number) as Matrix, matrix);
      else if (name === "gs") faint = this.#isFaint(operands[0]!);
      else if (name === "Tf") font = latin.decode(this.bytes.subarray(start, end));
      else if (name === "Do" || PAIRS[name]) {
        const close = this.#end(index);
        const stop = visit({ first: index, last: close, matrix, faint, font });
        if (!stop && PAIRS[name] && name !== "BT") this.walk(visit, index + 1, close - 1, { matrix, faint, font });
        index = close;
      }
    }
  }

  #isFaint(name: string): boolean {
    const opacity = this.#resources.get("ExtGState", name.slice(1), "ca");
    return opacity.isNumber() && opacity.asNumber() < 0.95;
  }
  #drawing = (name: string): Obj => this.#resources.get("XObject", name.slice(1));

  #isEmpty(name: string): boolean {
    const drawing = this.#drawing(name);
    return drawing.get("Subtype").toString() === "/Form" && !drawing.readStream().asString().trim();
  }

  source({ first, last }: Unit): string {
    return latin.decode(this.bytes.subarray(this.operations[first]!.start, this.operations[last]!.end));
  }
  /** The same for the same content on another page, where names can differ. */
  key(unit: Unit): string {
    return `${unit.matrix.map(Math.round).join()} ${this.source(unit).replace(/\/\S+(?=\s+Do)/g, (name) => `${this.#drawing(name).asIndirect()}`)}`;
  }

  isLabeled({ first }: Unit): boolean {
    const { name, operands } = this.operations[first]!;
    if (name === "Do") return this.#drawing(operands[0]!).get("PieceInfo", "ADBE_CompoundType", "Private").toString() === "/Watermark";
    if (name !== "BDC") return false;
    const properties = this.#resources.get("Properties", operands[1]!.slice(1));
    return `${operands[1]} ${properties.get("Subtype")}`.includes("/Watermark") || (properties.get("Name").isString() && /water\s?mark/i.test(properties.get("Name").asString()));
  }

  /** Slanted, see-through, or a drawing over a good part of the page. */
  looksLikeOne(unit: Unit): boolean {
    let faint = unit.faint;
    let slanted = false;
    let large = false;
    let matrix = unit.matrix;
    const isSlanted = ([a, b]: Matrix) => Math.min(Math.abs(a), Math.abs(b)) > 0.05 * Math.hypot(a, b);
    for (const { name, operands } of this.operations.slice(unit.first, unit.last + 1)) {
      if (name === "gs") faint ||= this.#isFaint(operands[0]!);
      else if (name === "cm") matrix = concat(operands.map(Number) as Matrix, matrix);
      else if (name === "Tm") slanted ||= isSlanted(concat(operands.map(Number) as Matrix, matrix));
      else if (name === "Do") {
        const drawing = this.#drawing(operands[0]!);
        const box = drawing.get("BBox").isArray() ? toNumbers(drawing.get("BBox")) : [0, 0, 1, 1];
        const own = drawing.get("Matrix").isArray() ? (toNumbers(drawing.get("Matrix")) as Matrix) : ([1, 0, 0, 1, 0, 0] as Matrix);
        const [a, b, c, d] = concat(own, matrix);
        large ||= Math.abs((a * d - b * c) * (box[2]! - box[0]!) * (box[3]! - box[1]!)) > this.area / 4;
        slanted ||= isSlanted([a, b, c, d, 0, 0]);
      }
    }
    const draws = this.operations.slice(unit.first, unit.last + 1).some(({ name, operands }) => PAINTS.has(name) && !(name === "Do" && this.#isEmpty(operands[0]!)));
    return draws && (faint || slanted || large);
  }

  /** What a piece of the page says, found by putting it alone on a page. */
  textOf(content: string): string {
    const bytes = Uint8Array.from(content, (char) => char.charCodeAt(0));
    this.pdf.insertPage(-1, this.pdf.addPage([-20000, -20000, 20000, 20000], 0, unshared(this.pdf, this.#resources), bytes));
    const at = this.pdf.countPages() - 1;
    const text = this.pdf.loadPage(at).toStructuredText("preserve-whitespace").asText();
    this.pdf.deletePage(at);
    return letters(text);
  }

  remove({ first, last }: Unit): void {
    this.#removed.push({ name: "", operands: [], start: this.operations[first]!.start, end: this.operations[last]!.end });
  }
  /** Removes from a text what says something, and leaves the rest of it. */
  removeLines(unit: Unit, says: (content: string) => boolean): void {
    const inside = this.operations.slice(unit.first, unit.last + 1);
    const shows = (operation: Operation) => ["Tj", "TJ"].includes(operation.name);
    for (const [index, operation] of inside.entries()) {
      if (!shows(operation)) continue;
      const alone = inside.filter((other, place) => other === operation || (place < index && !shows(other)));
      if (says(`${unit.font} ${alone.map(({ start, end }) => latin.decode(this.bytes.subarray(start, end))).join(" ")} ET`)) this.#removed.push(operation);
    }
  }

  save(): number {
    if (!this.#removed.length) return 0;
    const kept: Uint8Array[] = [];
    let at = 0;
    for (const { start, end } of this.#removed.sort((a, b) => a.start - b.start)) {
      if (start < at) continue;
      kept.push(this.bytes.subarray(at, start));
      at = end;
    }
    kept.push(this.bytes.subarray(at));
    this.object.put("Contents", this.pdf.addStream(join(kept), {}));
    return this.#removed.length;
  }
}

export const removeWatermark = eachPdf("-clean", (pdf, options, file) => {
  const wanted = letters(options.text as string);
  const isWanted = (text: string) => Boolean(wanted) && text.includes(wanted) && text.replaceAll(wanted, "").length <= wanted.length / 2;
  let annotations = 0;
  const pages = Array.from({ length: pdf.countPages() }, (_, index) => {
    const page = pdf.loadPage(index);
    const [left, top, right, bottom] = page.getBounds();
    const object = page.getObject();
    const list = object.get("Annots");
    for (let at = items(list).length - 1; at >= 0; at--) {
      const annotation = list.get(at);
      const contents = annotation.get("Contents");
      if (annotation.get("Subtype").toString() !== "/Watermark" && !(contents.isString() && isWanted(letters(contents.asString())))) continue;
      list.delete(at);
      annotations++;
    }
    return new Page(pdf, object, (right - left) * (bottom - top));
  });

  // In how many pages each piece is.
  const seen = new Map<string, number>();
  if (!wanted) for (const page of pages) {
    const mine = new Set<string>();
    page.walk((unit) => { mine.add(page.key(unit)); return false; });
    for (const key of mine) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const texts = new Map<string, string>();
  const textOf = (page: Page, content: string, key: string): string => {
    if (!texts.has(key)) texts.set(key, page.textOf(content));
    return texts.get(key)!;
  };
  let changed = 0;
  for (const page of pages) {
    page.walk((unit) => {
      let found = page.isLabeled(unit);
      if (!found && wanted) {
        const text = textOf(page, `${unit.font} ${page.source(unit)}`, page.key(unit));
        found = isWanted(text);
        if (!found && !text.includes(wanted)) return true;
        if (!found && page.operations[unit.first]!.name === "BT") page.removeLines(unit, (content) => isWanted(page.textOf(content)));
      } else if (!found) {
        found = pages.length > 1 && seen.get(page.key(unit))! >= Math.max(2, pages.length * 0.6) && page.looksLikeOne(unit);
      }
      if (found) page.remove(unit);
      return found;
    });
    if (page.save()) changed++;
  }
  if (!changed && !annotations) {
    throw new UserError(wanted
      ? `No watermark saying "${options.text}" was found in ${file.name}. It may be part of a scanned picture, which this tool cannot clean.`
      : `No watermark was found in ${file.name}. If it is a text, write it in the box. If it is part of a scanned picture, this tool cannot remove it.`);
  }
  return changed ? `Removed from ${plural(changed, "page")}. Look through the result before you use it.` : `${plural(annotations, "watermark")} removed.`;
});
