import { mupdf, openPdf, parsePages, pdfFile, rename, savePdf, type Pdf } from "../engine/pdf";
import { pageContent, parseContent, wrapContent } from "./content";
import { concat, eachPdf, formFields, invert, numbers, plural, sizeOf, transformPage, uprightMatrix, visibleBox, type Obj } from "./objects";
import { forgetStructure, readPixels, replaceByPicture, type Pixels } from "./pictures";
import type { Op } from "../types";
import { ghostscript } from "./wasm";

interface Layer { blend: string; color: [number, number, number]; opacity?: number }

/** Changes the colors of whole pages by painting over them with blend modes: the text stays text, and pictures are not touched. */
function paintLayers(pdf: Pdf, layers: Layer[]): void {
  pdf.bake();
  for (let index = 0; index < pdf.countPages(); index++) {
    const page = pdf.loadPage(index);
    const object = page.getObject();
    const [left, bottom, right, top] = visibleBox(page);
    const box = `${numbers([left, bottom, right - left, top - bottom])} re f`;
    let resources: Obj = object.getInheritable("Resources");
    if (resources.isNull()) resources = object.put("Resources", pdf.newDictionary());
    if (resources.get("ExtGState").isNull()) resources.put("ExtGState", pdf.newDictionary());
    for (const { blend, opacity = 1 } of layers) resources.get("ExtGState").put(`${blend}${Math.round(opacity * 1000)}`, { BM: pdf.newName(blend), ca: opacity });
    const painted = layers.map(({ blend, color, opacity = 1 }) => `/${blend}${Math.round(opacity * 1000)} gs ${numbers(color)} rg ${box}`).join("\n");
    wrapContent(pdf, object, `q 1 1 1 rg ${box} Q`, `q ${painted} Q`);
    object.put("Group", { Type: pdf.newName("Group"), S: pdf.newName("Transparency"), CS: pdf.newName("DeviceRGB"), I: true });
  }
}

const gray = (value: number): [number, number, number] => [value, value, value];

export const invertColors = eachPdf("-inverted", (pdf) => paintLayers(pdf, [{ blend: "Difference", color: gray(1) }]));

export const adjustColors = eachPdf("-adjusted", (pdf, options) => {
  const [brightness, contrast, saturation] = [options.brightness, options.contrast, options.saturation].map((value) => (value as number) / 100) as [number, number, number];
  const layers: Layer[] = [];
  if (saturation < 0) layers.push({ blend: "Saturation", color: gray(0.5), opacity: -saturation });
  if (saturation > 0) layers.push({ blend: "Saturation", color: [1, 0, 0], opacity: saturation / 2 });
  if (brightness > 0) layers.push({ blend: "ColorDodge", color: gray(brightness / 2) });
  if (brightness < 0) layers.push({ blend: "Multiply", color: gray(1 + brightness * 0.75) });
  if (contrast < 0) layers.push({ blend: "Normal", color: gray(0.5), opacity: -contrast * 0.8 });
  if (contrast > 0) {
    // Together these multiply the distance to middle gray by 1 + 2 * contrast.
    layers.push({ blend: "ColorDodge", color: gray(1 - (1 + contrast) / (1 + 2 * contrast)) });
    layers.push({ blend: "ColorBurn", color: gray(1 / (1 + contrast)) });
  }
  if (!layers.length) return "Nothing was changed: move a slider first.";
  paintLayers(pdf, layers);
});

export const flip = eachPdf("-flipped", (pdf, options) => {
  pdf.bake();
  for (const index of new Set(parsePages(options.pages as string, pdf.countPages()))) {
    const page = pdf.loadPage(index);
    const [width, height] = sizeOf(page);
    const upright = uprightMatrix(page);
    const mirror = options.direction === "horizontal" ? ([-1, 0, 0, 1, width, 0] as const) : ([1, 0, 0, -1, 0, height] as const);
    transformPage(pdf, page.getObject(), visibleBox(page), concat(concat(invert(upright), [...mirror]), upright));
  }
});

export const flatten = eachPdf("-flat", (pdf, options) => {
  const fields = formFields(pdf).length;
  let comments = 0;
  for (let index = 0; index < pdf.countPages(); index++) comments += pdf.loadPage(index).getAnnotations().length;
  pdf.bake(options.what !== "fields", options.what !== "annotations");
  const done = [options.what !== "annotations" && fields ? plural(fields, "field") : "", options.what !== "fields" && comments ? plural(comments, "annotation") : ""].filter(Boolean);
  return done.length ? `${done.join(" and ")} became part of the page.` : "There was nothing to flatten.";
});

function render(page: mupdf.PDFPage, dpi: number, space: mupdf.ColorSpace, turn = 0): Pixels {
  const [width, height] = sizeOf(page);
  const scale = dpi / 72;
  const [w, h] = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
  const pixmap = new mupdf.Pixmap(space, [0, 0, w, h], false);
  pixmap.clear(255);
  const [left, top] = page.getBounds();
  const { concat, translate, rotate } = mupdf.Matrix;
  const centered = concat(concat(translate(-left - width / 2, -top - height / 2), rotate(turn)), concat(mupdf.Matrix.scale(w / width, h / height), translate(w / 2, h / 2)));
  const device = new mupdf.DrawDevice(centered, pixmap);
  page.run(device, mupdf.Matrix.identity);
  device.close();
  const pixels = readPixels(pixmap);
  device.destroy();
  pixmap.destroy();
  return pixels;
}

export const rasterize = eachPdf("-rasterized", (pdf, options, _, progress) => {
  const count = pdf.countPages();
  for (let index = 0; index < count; index++) {
    const page = pdf.loadPage(index);
    replaceByPicture(pdf, page, render(page, Number(options.dpi), mupdf.ColorSpace.DeviceRGB), 88);
    progress((index + 1) / count);
  }
  forgetStructure(pdf);
});

export const scannedLook = eachPdf("-scanned", (pdf, options, _, progress) => {
  const count = pdf.countPages();
  const space = options.gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
  for (let index = 0; index < count; index++) {
    const page = pdf.loadPage(index);
    const turn = options.tilt ? (Math.random() < 0.5 ? -1 : 1) * (0.3 + Math.random() * 0.6) : 0;
    const pixels = render(page, 150, space, turn);
    const { data, width, height, colors } = pixels;
    // Paper is not quite white, ink is not quite black, one side gets less light, and the sensor adds grain.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const light = 1 - 0.05 * (x / width) ** 4 - 0.04 * (y / height) ** 6;
        const grain = (Math.random() + Math.random() - 1) * 14;
        for (let color = 0; color < colors; color++) {
          const at = (y * width + x) * colors + color;
          data[at] = Math.max(0, Math.min(255, (38 + (data[at]! / 255) * 210) * light + grain));
        }
      }
    }
    replaceByPicture(pdf, page, pixels, 60);
    progress((index + 1) / count);
  }
  forgetStructure(pdf);
});

/** What Ghostscript should leave as it is. */
export const KEEP = [
  "-sDEVICE=pdfwrite", "-dPDFSETTINGS=/prepress", "-dAutoRotatePages=/None", "-dCannotEmbedFontPolicy=/Warning",
  "-dDownsampleColorImages=false", "-dDownsampleGrayImages=false", "-dDownsampleMonoImages=false",
];

const LOST = "Form fields became part of the page.";

/** Black text and lines written in red, green and blue would come out in four inks. This writes them in gray, which only takes black ink. */
function useBlackInk(pdf: Pdf): void {
  const rewriteContent = (bytes: Uint8Array): Uint8Array => {
    const parts: string[] = [];
    let spaces = { sc: "", SC: "" }; // the last color spaces chosen
    const saved: typeof spaces[] = [];
    let at = 0;
    const text = new TextDecoder("latin1").decode(bytes);
    for (const { name, operands, start, end } of parseContent(bytes)) {
      if (name === "q") saved.push({ ...spaces });
      else if (name === "Q") spaces = saved.pop() ?? spaces;
      else if (name === "cs") spaces.sc = operands[0]!;
      else if (name === "CS") spaces.SC = operands[0]!;
      const [fill, stroke] = [/^(rg|sc|scn)$/.test(name), /^(RG|SC|SCN)$/.test(name)];
      if ((!fill && !stroke) || operands.length !== 3) continue;
      const black = operands.every((value) => Number(value) === 0);
      const space = fill ? spaces.sc : spaces.SC;
      if (!black && (/rg/i.test(name) || !space)) continue;
      parts.push(text.slice(at, start), black ? (fill ? "0 g" : "0 G") : `${space} ${fill ? "cs" : "CS"} ${operands.join(" ")} ${name}`);
      at = end;
    }
    return Uint8Array.from(parts.join("") + text.slice(at), (char) => char.charCodeAt(0));
  };
  for (let index = 0; index < pdf.countPages(); index++) {
    const page = pdf.findPage(index);
    page.put("Contents", pdf.addStream(rewriteContent(pageContent(page)), {}));
  }
  for (let number = 1; number < pdf.countObjects(); number++) {
    const object = pdf.newIndirect(number);
    if (object.isStream() && object.get("Subtype").toString() === "/Form") object.writeStream(rewriteContent(object.readStream().asUint8Array().slice()));
  }
}

/** A tool that has Ghostscript write the whole file anew. */
const rewrite = (suffix: string, args: string[], { note, prepare }: { note?: string; prepare?: (pdf: Pdf) => void } = {}): Op => async (files, _options, { progress }) => {
  const made = [];
  const notes = new Set<string>(note ? [note] : []);
  for (const [index, file] of files.entries()) {
    const pdf = openPdf(file.bytes);
    if (formFields(pdf).length) notes.add(LOST);
    pdf.bake(false, true);
    prepare?.(pdf);
    made.push(pdfFile(rename(file.name, suffix), await ghostscript(savePdf(pdf, "garbage=2,decrypt=yes"), [...KEEP, ...args, "/input"])));
    pdf.destroy();
    progress((index + 1) / files.length);
  }
  return { files: made, notes: [...notes] };
};

export const grayscale = rewrite("-gray", ["-sColorConversionStrategy=Gray", "-dProcessColorModel=/DeviceGray"]);
export const cmyk = rewrite("-cmyk", ["-sColorConversionStrategy=CMYK", "-dProcessColorModel=/DeviceCMYK"], { prepare: useBlackInk, note: "The colors were converted with a general CMYK profile. If your print shop gives you a profile of its own, ask them to check the colors." });
// The shapes of the letters are rounded to this resolution, and the usual 720 dots per inch shows on small text.
export const outlines = rewrite("-outlines", ["-dNoOutputFonts", "-r1440"], { note: "The text can no longer be selected, searched or read aloud." });
