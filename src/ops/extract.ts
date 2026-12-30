import { bytesOf, loadPicture, mupdf, openPdf, type Pdf } from "../engine/pdf";
import { UserError, type Op, type OutputFile } from "../types";
import { entries, items, plural, type Obj } from "./objects";
import { readPixels, resample, type Pixels } from "./pictures";

const withoutExtension = (name: string): string => name.replace(/\.[^.]+$/, "");

/** The pictures of a page, and those inside its drawings and patterns. */
function picturesIn(resources: Obj, seen: Set<number>): Obj[] {
  const found: Obj[] = [];
  for (const kind of ["XObject", "Pattern"]) {
    for (const [, object] of entries(resources.get(kind))) {
      if (!object.isIndirect() || seen.has(object.asIndirect())) continue;
      seen.add(object.asIndirect());
      if (object.get("Subtype").toString() === "/Image") found.push(object);
      else found.push(...picturesIn(object.get("Resources"), seen));
    }
  }
  return found;
}

/** The picture is given back once it is read. */
function toPixels(image: mupdf.Image): Pixels {
  let pixmap = image.toPixmap();
  image.destroy();
  const space = pixmap.getColorSpace();
  if (space && !space.isGray() && !space.isRGB()) {
    const other = pixmap;
    pixmap = other.convertToColorSpace(mupdf.ColorSpace.DeviceRGB, false);
    other.destroy();
  }
  const pixels = readPixels(pixmap);
  pixmap.destroy();
  return pixels;
}

/** A PNG with the see-through parts of the picture. */
function toPng(pixels: Pixels, mask: Pixels | null): Uint8Array {
  const { data, width, height, colors } = pixels;
  const space = colors === 1 ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
  const pixmap = new mupdf.Pixmap(space, [0, 0, width, height], mask !== null);
  if (!mask) pixmap.getPixels().set(data);
  else {
    const see = mask.width === width && mask.height === height ? mask : resample(mask, width, height);
    const mixed = new Uint8Array(width * height * (colors + 1));
    for (let pixel = 0; pixel < width * height; pixel++) {
      const alpha = see.data[pixel]!;
      for (let color = 0; color < colors; color++) mixed[pixel * (colors + 1) + color] = Math.round((data[pixel * colors + color]! * alpha) / 255);
      mixed[pixel * (colors + 1) + colors] = alpha;
    }
    pixmap.getPixels().set(mixed);
  }
  const png = pixmap.asPNG().slice();
  pixmap.destroy();
  return png;
}

function save(pdf: Pdf, object: Obj, name: string): OutputFile {
  const filter = object.get("Filter").isArray() && object.get("Filter").length === 1 ? object.get("Filter", 0) : object.get("Filter");
  const soft = object.get("SMask");
  const hard = object.get("Mask");
  const mask = soft.isStream() ? soft : hard.isStream() ? hard : null;
  if (!mask && object.get("Decode").isNull()) {
    // As it was before it went into the PDF.
    if (filter.toString() === "/DCTDecode") return { name: `${name}.jpg`, type: "image/jpeg", bytes: bytesOf(object.readRawStream()) };
    if (filter.toString() === "/JPXDecode") return { name: `${name}.jp2`, type: "image/jp2", bytes: bytesOf(object.readRawStream()) };
  }
  const maskPixels = mask && toPixels(loadPicture(pdf, mask));
  // A hard mask hides where it is painted, the other way round from a soft one.
  return { name: `${name}.png`, type: "image/png", bytes: toPng(toPixels(loadPicture(pdf, object)), maskPixels) };
}

export const extractImages: Op = async (files, options, { progress }) => {
  const made: OutputFile[] = [];
  const smallest = options.smallest as number;
  let small = 0;
  for (const [index, file] of files.entries()) {
    const pdf = openPdf(file.bytes);
    const seen = new Set<number>();
    const count = pdf.countPages();
    for (let page = 0; page < count; page++) {
      const object = pdf.findPage(page);
      const pictures = [object, ...items(object.get("Annots")).map((annotation) => annotation.get("AP", "N"))].flatMap((holder) => picturesIn(holder.isDictionary() ? holder.getInheritable("Resources") : holder, seen));
      const large = pictures.filter((picture) => Math.min(picture.get("Width").asNumber(), picture.get("Height").asNumber()) >= smallest);
      small += pictures.length - large.length;
      for (const [place, picture] of large.entries()) made.push(save(pdf, picture, `${withoutExtension(file.name)}-page-${page + 1}${large.length > 1 ? `-${place + 1}` : ""}`));
      progress((index + (page + 1) / count) / files.length);
    }
    pdf.destroy();
  }
  if (!made.length) throw new UserError(small ? `Only pictures smaller than ${smallest} pixels were found.` : "There are no pictures in this PDF. Drawings made of lines are not pictures: use PDF to PNG or PDF to SVG for them.");
  return { files: made, notes: small ? [`${plural(small, "picture")} smaller than ${smallest} pixels ${small > 1 ? "were" : "was"} left out.`] : [] };
};

/** Only the end of a name, since some files keep the folders they came from, without what a computer gives another meaning. */
const safeName = (name: string): string => name.split(/[\\/]/).at(-1)!.replace(/[:*?"<>|\p{Cc}\p{Bidi_Control}]/gu, " ").trim().replace(/^\.+$/, "") || "attachment";

export const extractAttachments: Op = async (files) => {
  const made: OutputFile[] = [];
  for (const file of files) {
    const pdf = openPdf(file.bytes);
    const attached = Object.values(pdf.getEmbeddedFiles());
    for (let page = 0; page < pdf.countPages(); page++) for (const annotation of items(pdf.findPage(page).get("Annots"))) if (annotation.get("Subtype").toString() === "/FileAttachment") attached.push(annotation.get("FS"));
    for (const one of attached) {
      const { filename, mimetype } = pdf.getFilespecParams(one);
      const contents = pdf.getEmbeddedFileContents(one);
      if (contents) made.push({ name: safeName(filename), type: mimetype || "application/octet-stream", bytes: bytesOf(contents) });
    }
    pdf.destroy();
  }
  if (!made.length) throw new UserError(files.length > 1 ? "No file is attached to these PDFs." : "No file is attached to this PDF.");
  return { files: made };
};
