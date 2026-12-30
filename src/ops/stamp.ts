import { finishPdf, mupdf, openPdf, parsePages, pdfFile, rename, type Pdf } from "../engine/pdf";
import { UserError, type InputFile, type Op, type Options } from "../types";
import { wrapContent } from "./content";
import { COMPACT, concat, copier, eachPdf, nameDrawing, numbers, pageDrawing, sizeOf, transformRect, uprightMatrix, type Matrix, type Obj, type Size } from "./objects";

const color = (hex: string): string => [1, 3, 5].map((at) => (parseInt(hex.slice(at, at + 2), 16) / 255).toFixed(3)).join(" ");

/** Letters come from Helvetica, which has Latin, Greek and Cyrillic, then from a font for Chinese, Japanese and Korean. */
class Pen {
  #fonts = [new mupdf.Font("Helvetica")];
  #used = new Map<number, Obj>();
  constructor(readonly pdf: Pdf) {}

  #glyphs(text: string): { font: number; glyph: number; width: number }[] {
    return [...text].map((char) => {
      const find = () => this.#fonts.findIndex((font) => font.encodeCharacter(char) > 0);
      if (find() < 0 && this.#fonts.length < 2) this.#fonts.push(new mupdf.Font("zh-Hans")); // large, so only when a letter needs it
      const font = find();
      if (font < 0) throw new UserError(`"${char}" cannot be written here yet. Latin, Greek, Cyrillic, Chinese, Japanese and Korean letters can.`);
      const glyph = this.#fonts[font]!.encodeCharacter(char);
      return { font, glyph, width: this.#fonts[font]!.advanceGlyph(glyph) };
    });
  }
  width(text: string, size: number): number {
    return this.#glyphs(text).reduce((sum, { width }) => sum + width, 0) * size;
  }
  write(text: string, size: number, fill: string): string {
    const runs: string[] = [];
    for (const { font, glyph } of this.#glyphs(text)) {
      if (!this.#used.has(font)) this.#used.set(font, this.pdf.addFont(this.#fonts[font]!));
      runs.push(`/F${font} ${size} Tf <${glyph.toString(16).padStart(4, "0")}> Tj`);
    }
    return `BT ${color(fill)} rg ${runs.join("\n")} ET`;
  }
  get resources(): object {
    return { Font: Object.fromEntries([...this.#used].map(([font, object]) => [`F${font}`, object])) };
  }
}

type Draw = (size: Size, order: number) => { content: string; resources: object };

/** Draws on pages as they are seen: turned pages get an upright stamp. The same stamp is stored once. */
function stamp(pdf: Pdf, pages: number[], source: Pdf, draw: Draw, { under = false, watermark = false } = {}): void {
  // The stamps are made in a PDF of their own, to keep only the letters used without touching the fonts of the document.
  const made = new Map<string, number>();
  const placed = pages.map((index, order) => {
    const size = sizeOf(pdf.loadPage(index));
    const { content, resources } = draw(size, order);
    const key = `${size.join()} ${content}`;
    if (!made.has(key)) {
      source.insertPage(-1, source.addPage([0, 0, ...size], 0, resources, content));
      made.set(key, made.size);
    }
    return { index, stamp: made.get(key)! };
  });
  source.subsetFonts();
  const copy = copier(pdf);
  const drawings = Array.from({ length: made.size }, (_, index) => pageDrawing(pdf, source.loadPage(index), copy));
  if (watermark) for (const drawing of drawings) drawing.put("PieceInfo", { ADBE_CompoundType: { Private: pdf.newName("Watermark") } });
  const [begin, end] = watermark ? ["/Artifact <</Subtype /Watermark /Type /Pagination>> BDC ", " EMC"] : ["/Artifact <</Type /Pagination>> BDC ", " EMC"];
  for (const { index, stamp } of placed) {
    const page = pdf.loadPage(index);
    const object = page.getObject();
    const content = `${begin}q ${numbers(uprightMatrix(page))} cm /${nameDrawing(pdf, object, drawings[stamp]!)} Do Q${end}`;
    if (under) wrapContent(pdf, object, content, "");
    else wrapContent(pdf, object, "", content);
  }
}

/** Where the bottom left corner of a box goes. */
function corner(position: string, [width, height]: Size, [boxWidth, boxHeight]: Size, margin: number): [number, number] {
  const [row, column] = position.split("-");
  const x = column === "left" ? margin : column === "right" ? width - margin - boxWidth : (width - boxWidth) / 2;
  const y = row === "bottom" ? margin : row === "top" ? height - margin - boxHeight : (height - boxHeight) / 2;
  return [x, y];
}

const DESCENT = 0.21;
const LETTER_HEIGHT = 0.93; // from the bottom of a "g" to the top of an "l"

/** One line of text, made smaller when it is wider than the page. */
function line(pen: Pen, text: string, options: Options, position: string, page: Size): string {
  const margin = options.margin as number;
  const room = page[0] - 2 * margin;
  if (room < 20) throw new UserError("The text is too far from the edge for this page.");
  const size = Math.min(options.size as number, (options.size as number) * (room / pen.width(text, options.size as number)));
  const [x, y] = corner(position, page, [pen.width(text, size), LETTER_HEIGHT * size], margin);
  return `q 1 0 0 1 ${numbers([x, y + DESCENT * size])} cm ${pen.write(text, size, options.color as string)} Q`;
}

function roman(value: number): string {
  const parts: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let rest = value;
  return parts.map(([size, letters]) => {
    const times = Math.floor(rest / size);
    rest -= times * size;
    return letters.repeat(times);
  }).join("") || "0";
}

const fill = (format: string, values: Record<string, string | number>): string => format.replace(/\{(\w+)\}/g, (whole, key: string) => String(values[key] ?? whole));

export const pageNumbers = eachPdf("-numbered", (pdf, options) => {
  const pages = parsePages(options.pages as string, pdf.countPages());
  const start = options.start as number;
  const pen = new Pen(new mupdf.PDFDocument());
  stamp(pdf, pages, pen.pdf, (size, order) => {
    const n = start + order;
    const text = fill(options.format as string, { n, total: start + pages.length - 1, roman: roman(n) });
    return { content: line(pen, text, options, options.position as string, size), resources: pen.resources };
  });
});

export const headerFooter = eachPdf("-header", (pdf, options, file) => {
  const pages = parsePages(options.pages as string, pdf.countPages());
  if (!`${options.header}${options.footer}`.trim()) throw new UserError("Write a header or a footer.");
  const values = { total: pdf.countPages(), date: new Date().toISOString().slice(0, 10), file: file.name.replace(/\.[^.]+$/, "") };
  const pen = new Pen(new mupdf.PDFDocument());
  stamp(pdf, pages, pen.pdf, (size, order) => {
    const content = [["top", options.header], ["bottom", options.footer]].map(([row, text]) => {
      const written = fill(text as string, { ...values, n: pages[order]! + 1 }).trim();
      return written ? line(pen, written, options, `${row}-${options.align}`, size) : "";
    }).join("\n");
    return { content, resources: pen.resources };
  });
});

export const bates: Op = async (files, options, { progress }) => {
  let next = options.start as number;
  const notes: string[] = [];
  const made = files.map((file, index) => {
    const pdf = openPdf(file.bytes);
    const pen = new Pen(new mupdf.PDFDocument());
    const label = (value: number) => `${options.prefix}${String(value).padStart(options.digits as number, "0")}${options.suffix}`;
    const count = pdf.countPages();
    stamp(pdf, parsePages("", count), pen.pdf, (size, order) => ({ content: line(pen, label(next + order), options, options.position as string, size), resources: pen.resources }));
    notes.push(`${file.name}: ${label(next)} to ${label(next + count - 1)}`);
    next += count;
    progress((index + 1) / files.length);
    return pdfFile(rename(file.name, "-bates"), finishPdf(pdf, COMPACT));
  });
  return { files: made, notes };
};

export const watermark: Op = (files, options, context) => {
  const picture = options.image as InputFile | null;
  if (options.source === "image" && !picture) throw new UserError("Choose a picture.");
  if (options.source === "text" && !(options.text as string).trim()) throw new UserError("Write the text of the watermark.");
  return eachPdf("-watermark", (pdf, options) => {
    const pages = parsePages(options.pages as string, pdf.countPages());
    const own = new mupdf.PDFDocument();
    const pen = new Pen(own);
    const image = picture && options.source === "image" ? new mupdf.Image(picture.bytes) : null;
    const imageObject = image && own.addImage(image);
    const angle = ((options.angle as number) * Math.PI) / 180;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    stamp(pdf, pages, own, (page) => {
      // The mark is drawn in a box from (0, 0) to (width, height), which is then turned and placed.
      let mark: string;
      let width: number;
      let height: number;
      if (image) {
        width = (page[0] * (options.scale as number)) / 100;
        height = (width * image.getHeight()) / image.getWidth();
        mark = `q ${numbers([width, 0, 0, height, 0, 0])} cm /Picture Do Q`;
      } else {
        const size = options.size as number;
        width = pen.width(options.text as string, size);
        height = LETTER_HEIGHT * size;
        mark = `q 1 0 0 1 0 ${numbers([DESCENT * size])} cm ${pen.write(options.text as string, size, options.color as string)} Q`;
      }
      const turn: Matrix = [cos, sin, -sin, cos, 0, 0];
      const [left, bottom, right, top] = transformRect([0, 0, width, height], turn);
      const [boxWidth, boxHeight] = [right - left, top - bottom];
      const shrink = Math.min(1, page[0] / boxWidth, page[1] / boxHeight);
      const at = (x: number, y: number): Matrix => concat(turn, [shrink, 0, 0, shrink, x - left * shrink, y - bottom * shrink]);
      const places: Matrix[] = [];
      if (options.tile) {
        const [stepX, stepY] = [boxWidth * shrink + 40, boxHeight * shrink + 40];
        for (let y = -stepY / 2; y < page[1]; y += stepY) for (let x = -stepX / 2; x < page[0]; x += stepX) places.push(at(x, y));
      } else {
        const size: Size = [boxWidth * shrink, boxHeight * shrink];
        const room = Math.min(28, (page[0] - size[0]) / 2, (page[1] - size[1]) / 2);
        places.push(at(...corner(options.position as string, page, size, room)));
      }
      return {
        content: `/Faint gs\n${places.map((matrix) => `q ${numbers(matrix)} cm ${mark} Q`).join("\n")}`,
        resources: {
          ...pen.resources,
          ...(imageObject && { XObject: { Picture: imageObject } }),
          ExtGState: { Faint: { ca: (options.opacity as number) / 100, CA: (options.opacity as number) / 100 } },
        },
      };
    }, { under: options.place === "under", watermark: true });
  })(files, options, context);
};
