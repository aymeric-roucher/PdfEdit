import { hexString, multiply, transformRect, copyDictionary, type Matrix, type Op, type Picture, type Rect } from "./edit-content";
import type { Fonts } from "./edit-fonts";
import { extentOf, rectangle, rotate, type Box, type Fragment, type Segment, type TextBlock } from "./edit-types";
import { mupdf, type Pdf } from "./pdf";

const number = (value: number): string => String(+value.toFixed(4));
const numbers = (...values: number[]): string => values.map(number).join(" ");
export const rgb = (color: string): [number, number, number] => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255) as [number, number, number];
export const toRect = ({ x, y, w, h }: Box): Rect => [x, y, x + w, y + h];
export const toBox = ([x0, y0, x1, y1]: Rect): Box => ({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
const path = (segments: Segment[]): string => segments.map(([name, ...values]) => (name === "Z" ? "h" : `${numbers(...(values as number[]))} ${{ M: "m", L: "l", C: "c" }[name]}`)).join("\n");

type Kind = "Font" | "XObject" | "ExtGState";

/** The fonts of a document being saved. Each one is written once, with the letters of all its pages. */
export class SavedFonts {
  private readonly ready = new Map<string, { font: mupdf.Font; object: mupdf.PDFObject }>();
  constructor(private readonly document: Pdf) {}

  /** Gives the letters that cannot be written, because their font did not arrive, for each font. */
  async add(fonts: Fonts, fragments: Fragment[]): Promise<Map<string, string>> {
    const groups = [...Map.groupBy(fragments, ({ style }) => style.font)], late = new Map<string, string>();
    const made = await Promise.all(groups.map(async ([id, group]) => ({ id, file: await fonts.forPage(id, new Set(group.flatMap(({ text }) => [...text]))) })));
    for (const { id, file } of made) {
      if ("late" in file) { late.set(id, file.late); continue; }
      const font = new mupdf.Font(file.name, file.bytes);
      this.ready.set(id, { font, object: this.document.addFont(font) });
    }
    return late;
  }
  get(id: string): { font: mupdf.Font; object: mupdf.PDFObject } {
    return this.ready.get(id)!;
  }
}

/** Adds to what a page draws. Positions are the ones of the page as it is shown. */
export class Drawing {
  private readonly buffer = new mupdf.Buffer();
  private readonly used: Record<Kind, Map<string, mupdf.PDFObject>> = { Font: new Map(), XObject: new Map(), ExtGState: new Map() };
  private readonly names = new Map<unknown, string>();
  empty = true;

  constructor(private readonly document: Pdf, private readonly resources: mupdf.PDFObject, private readonly fonts: SavedFonts) {}

  private write(text: string): void {
    this.buffer.writeLine(text);
    this.empty = false;
  }

  private name(kind: Kind, key: unknown, make: () => mupdf.PDFObject): string {
    if (!this.names.has(key)) {
      let count = this.used[kind].size, name: string;
      do name = `Added${kind}${count++}`; while (!this.resources.get(kind, name).isNull() || this.used[kind].has(name));
      this.used[kind].set(name, make());
      this.names.set(key, `/${name}`);
    }
    return this.names.get(key)!;
  }

  private opacity(value: number): string {
    return value === 1 ? "" : `${this.name("ExtGState", `opacity ${value}`, () => this.document.addObject({ Type: "ExtGState", ca: value, CA: value }))} gs `;
  }

  fill(segments: Segment[], color: string, opacity = 1): void {
    this.write(`q ${this.opacity(opacity)}${numbers(...rgb(color))} rg\n${path(segments)}\nf Q`);
  }

  stroke(segments: Segment[], color: string, width: number, opacity = 1): void {
    this.write(`q ${this.opacity(opacity)}${numbers(...rgb(color))} RG ${number(width)} w 1 J 1 j\n${path(segments)}\nS Q`);
  }

  text(block: TextBlock, fragments: Fragment[]): void {
    if (block.background) {
      const { x, y, w, h } = extentOf(block), corner = (across: number, down: number) => rotate(across, down, block.angle);
      this.fill([["M", ...corner(x - 2, y)], ["L", ...corner(x + w + 2, y)], ["L", ...corner(x + w + 2, y + h)], ["L", ...corner(x - 2, y + h)], ["Z"]], block.background);
    }
    const turn = (block.angle * Math.PI) / 180, direction = numbers(Math.cos(turn), Math.sin(turn), Math.sin(turn), -Math.cos(turn));
    for (const { text, xs, right, line, style } of fragments) {
      const { font, object } = this.fonts.get(style.font), baseline = block.baseline + line * block.leading;
      const letters = [...text], glyphs = letters.map((letter) => font.encodeCharacter(letter));
      const shown = glyphs.map((glyph, index) => {
        const next = xs[index + 1], gap = next === undefined ? 0 : 1000 * (font.advanceGlyph(glyph) - (next - xs[index]!) / style.size);
        return `${hexString(Uint8Array.of(glyph >> 8, glyph & 255))}${Math.abs(gap) > 0.5 ? ` ${number(gap)}` : ""}`;
      }).join(" ");
      const outline = style.stroke ? `2 Tr ${number(style.stroke)} w ${numbers(...rgb(style.color))} RG ` : "";
      this.write(`q ${this.opacity(style.opacity)}${numbers(...rgb(style.color))} rg ${outline}BT ${this.name("Font", style.font, () => object)} ${number(style.size)} Tf ${direction} ${numbers(...rotate(xs[0]!, baseline - style.rise, block.angle))} Tm [${shown}] TJ ET Q`);
      if (style.underline && text.trim()) {
        const { place, width, color } = style.underline, middle = baseline + place, end = text.endsWith(" ") ? xs[text.trimEnd().length]! : right;
        const corner = (x: number, y: number) => rotate(x, y, block.angle);
        this.fill([["M", ...corner(xs[0]!, middle - width / 2)], ["L", ...corner(end, middle - width / 2)], ["L", ...corner(end, middle + width / 2)], ["L", ...corner(xs[0]!, middle + width / 2)], ["Z"]], color, style.opacity);
      }
    }
  }

  image(key: string, bytes: Uint8Array, { x, y, w, h }: Box): void {
    const name = this.name("XObject", key, () => this.document.addImage(new mupdf.Image(bytes)));
    this.write(`q ${numbers(w, 0, 0, -h, x, y + h)} cm ${name} Do Q`);
  }

  /** A picture of the page, at another place. */
  moved(picture: Picture, to: Box): void {
    const from = toBox(picture.box), sx = to.w / from.w, sy = to.h / from.h, move: Matrix = [sx, 0, 0, sy, to.x - sx * from.x, to.y - sy * from.y];
    const { stream, op } = picture, { name, start, end, args } = stream.ops[op]!;
    this.write(`q ${this.opacity(picture.opacity)}${numbers(...rgb(picture.color))} rg`);
    if (picture.clip) this.write(`${path(rectangle(toBox(transformRect(move, picture.clip))))} W n`);
    this.write(`${numbers(...multiply(picture.matrix, move))} cm`);
    if (name === "BI") this.buffer.writeBuffer(stream.bytes.slice(start, end));
    else { const key = (args[0] as { value: string }).value, object = stream.resources.get("XObject", key); this.write(`${this.name("XObject", object.asIndirect(), () => object)} Do`); }
    this.write("\nQ");
  }

  private addResources(resources: mupdf.PDFObject): void {
    for (const [kind, objects] of Object.entries(this.used)) {
      if (!objects.size) continue;
      const all = copyDictionary(this.document, resources.get(kind));
      for (const [name, object] of objects) all.put(name, object);
      resources.put(kind, all);
    }
  }

  /** As the look of an annotation. */
  toForm(box: Rect, matrix: Matrix): mupdf.PDFObject {
    const resources = this.document.newDictionary();
    this.addResources(resources);
    return this.document.addStream(this.buffer, { Type: "XObject", Subtype: "Form", BBox: box, Matrix: matrix, Resources: resources });
  }

  /** Put all this on a page, over what its operators draw already, or instead of it. */
  addTo(page: mupdf.PDFObject, transform: Matrix, ops: Op[] | null): void {
    const resources = copyDictionary(this.document, page.getInheritable("Resources"));
    this.addResources(resources);
    page.put("Resources", resources);
    const added = new mupdf.Buffer(`\nq ${numbers(...mupdf.Matrix.invert(transform))} cm\n`);
    added.writeBuffer(this.buffer);
    added.write("Q\n");
    if (!ops) { page.put("Contents", this.document.addStream(added, {})); return; }
    const contents = page.get("Contents"), all = this.document.newArray();
    let depth = 0, lowest = 0; // some pages restore more than they saved, or less
    for (const { name } of ops) { if (name === "q") depth++; if (name === "Q") lowest = Math.min(lowest, --depth); }
    all.push(this.document.addStream("q\n".repeat(1 - lowest), {}));
    if (contents.isArray()) contents.forEach((part) => all.push(part)); else if (contents.isStream()) all.push(contents);
    const end = new mupdf.Buffer(`\n${"Q\n".repeat(1 + depth - lowest)}`);
    end.writeBuffer(added);
    all.push(this.document.addStream(end, {}));
    page.put("Contents", all);
  }
}
