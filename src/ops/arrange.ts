import { keepPages } from "../engine/append";
import { plainLabels, readLabels, writeLabels, type Label } from "../engine/labels";
import { mupdf, openPdf, parsePages, pdfFile, rename, savePdf, unshared, type Pdf } from "../engine/pdf";
import { UserError, type InputFile, type Op, type Options, type OutputFile } from "../types";
import { pageContent, parseContent, wrapContent } from "./content";
import { COMPACT, concat, copier, destinations, eachPdf, entries, formFields, invert, items, nameDrawing, numbers, PAPERS, pageDrawing, plural, rootOf, sizeOf, transformAnnotation, transformPage, transformRect, uprightMatrix, visibleBox, type Matrix, type Obj, type Size } from "./objects";

const withoutExtension = (name: string): string => name.replace(/\.[^.]+$/, "");
const fileName = (text: string): string => text.replace(/[\\/:*?"<>|\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim().replace(/^\.+|\.+$/g, "").slice(0, 100).trim();

// Merge

/** Puts PDFs one after the other, whole: links, forms, layers, attachments and bookmarks come along. */
async function mergeFiles(files: InputFile[], progress: (fraction: number) => void): Promise<{ merged: Pdf; parts: { name: string; count: number; outline: Obj }[]; notes: string[] }> {
  const merged = new mupdf.PDFDocument();
  const root = rootOf(merged);
  const kids = merged.newArray();
  const fields = merged.newArray();
  const order = merged.newArray();
  const fonts = merged.newDictionary();
  const layers = { OCGs: merged.newArray(), Order: merged.newArray(), OFF: merged.newArray(), Locked: merged.newArray(), RBGroups: merged.newArray() };
  const parts: { name: string; count: number; outline: Obj }[] = [];
  const labels: { own: Label[] | null; count: number }[] = [];
  let language = "";
  const taken = new Set<string>();
  const attached = new Set<string>();
  const notes: string[] = [];
  let formStyle: Obj | undefined;

  for (const [index, file] of files.entries()) {
    const isPdf = /\.pdf$/i.test(file.name);
    const source = openPdf(isPdf ? file.bytes : await (await import("./images")).imageToPdf(file));
    const from = rootOf(source);
    const copy = copier(merged);
    destinations(source);
    let renamed = 0;
    let signed = 0;
    for (const { field } of formFields(source)) {
      if (field.getInheritable("FT").toString() === "/Sig" && !field.get("V").isNull()) {
        field.delete("V");
        signed++;
      }
    }
    if (signed) notes.push(`${file.name} was signed. A merged file is a new document, so its signature no longer counts.`);
    for (const field of items(from.get("AcroForm", "Fields"))) {
      const name = field.get("T").isString() ? field.get("T").asString() : "field";
      let free = name;
      for (let number = 2; taken.has(free); number++) free = `${name}_${number}`;
      if (free !== name) renamed++;
      taken.add(free);
      field.put("T", source.newString(free));
    }
    if (renamed) notes.push(`${plural(renamed, "form field")} of ${file.name} had the same name as a field of another file, and got a new name.`);

    labels.push({ own: readLabels(source), count: source.countPages() });
    const spoken = from.get("Lang").isString() ? from.get("Lang").asString() : "";
    language ||= spoken;
    // A PDF has one language, so the pages of a file in another one say it themselves.
    if (spoken && spoken !== language) for (let page = 0; page < source.countPages(); page++) wrapContent(source, source.findPage(page), `/Span <</Lang ${source.newString(spoken)}>> BDC`, "EMC");
    const pages = copy(from.get("Pages"));
    pages.put("Parent", root.get("Pages"));
    kids.push(pages);
    for (const field of items(from.get("AcroForm", "Fields"))) fields.push(copy(field));
    for (const field of items(from.get("AcroForm", "CO"))) order.push(copy(field));
    for (const [name, font] of entries(from.get("AcroForm", "DR", "Font"))) if (fonts.get(name).isNull()) fonts.put(name, copy(font));
    const style = from.get("AcroForm", "DA");
    if (style.isString()) formStyle ??= copy(style);

    const optional = from.get("OCProperties");
    for (const layer of items(optional.get("OCGs"))) layers.OCGs.push(copy(layer));
    for (const key of ["Order", "Locked", "RBGroups"] as const) for (const layer of items(optional.get("D", key))) layers[key].push(copy(layer));
    const on = new Set(items(optional.get("D", "ON")).map((layer) => layer.asIndirect()));
    const hidden = optional.get("D", "BaseState").toString() === "/OFF" ? items(optional.get("OCGs")).filter((layer) => !on.has(layer.asIndirect())) : items(optional.get("D", "OFF"));
    for (const layer of hidden) layers.OFF.push(copy(layer));

    for (const [name, attachment] of Object.entries(source.getEmbeddedFiles())) {
      let free = name;
      for (let number = 2; attached.has(free); number++) free = `${number}-${name}`;
      attached.add(free);
      merged.insertEmbeddedFile(free, copy(attachment));
    }
    parts.push({ name: withoutExtension(file.name), count: source.countPages(), outline: copy(from.get("Outlines")) });
    source.destroy();
    progress((index + 1) / files.length);
  }

  root.put("Pages", { Type: merged.newName("Pages"), Kids: kids, Count: parts.reduce((sum, { count }) => sum + count, 0) });
  const pages = merged.addObject(root.get("Pages"));
  root.put("Pages", pages);
  for (const kid of items(pages.get("Kids"))) kid.put("Parent", pages);
  if (fields.length) root.put("AcroForm", { Fields: fields, CO: order, DR: { Font: fonts }, DA: formStyle ?? merged.newString("/Helv 0 Tf 0 g") });
  if (layers.OCGs.length) root.put("OCProperties", { OCGs: layers.OCGs, D: { Order: layers.Order, OFF: layers.OFF, Locked: layers.Locked, RBGroups: layers.RBGroups } });
  if (language) root.put("Lang", merged.newString(language));
  if (labels.some(({ own }) => own)) {
    const all: Label[] = [];
    for (const { own, count } of labels) all.push(...(own ?? plainLabels(count, all.length + 1)));
    writeLabels(merged, all);
  }
  return { merged, parts, notes };
}

/** One bookmark for each file, above the bookmarks it had. Without them, the old bookmarks simply follow each other. */
function mergeOutlines(merged: Pdf, parts: { name: string; count: number; outline: Obj }[], perFile: boolean): void {
  const outlines = merged.addObject({ Type: merged.newName("Outlines") });
  const top: Obj[] = [];
  let page = 0;
  for (const { name, count, outline } of parts) {
    const chain: Obj[] = [];
    for (let item = outline.get("First"); item.isDictionary(); item = item.get("Next")) chain.push(item);
    if (perFile) {
      const item = merged.addObject({ Title: merged.newString(name), Dest: [merged.findPage(page), merged.newName("Fit")] });
      if (chain.length) {
        item.put("First", chain[0]);
        item.put("Last", chain.at(-1));
        item.put("Count", chain.length);
        for (const child of chain) child.put("Parent", item);
      }
      top.push(item);
    } else {
      top.push(...chain);
    }
    page += count;
  }
  if (!top.length) return;
  for (const [index, item] of top.entries()) {
    item.put("Parent", outlines);
    if (index) item.put("Prev", top[index - 1]);
    if (top[index + 1]) item.put("Next", top[index + 1]);
  }
  outlines.put("First", top[0]);
  outlines.put("Last", top.at(-1));
  outlines.put("Count", top.length);
  rootOf(merged).put("Outlines", outlines);
}

export const merge: Op = async (files, options, { progress }) => {
  const { merged, parts, notes } = await mergeFiles(files, progress);
  mergeOutlines(merged, parts, options.outline as boolean);
  return { files: [pdfFile("merged.pdf", savePdf(merged, COMPACT))], notes };
};

export const mix: Op = async (files, options, { progress }) => {
  const { merged, parts, notes } = await mergeFiles(files, progress);
  let first = 0;
  const piles = parts.map(({ count }, index) => {
    const pages = Array.from({ length: count }, (_, page) => first + page);
    first += count;
    return index === 1 && options.reverse ? pages.reverse() : pages;
  });
  const order: number[] = [];
  while (piles.some((pile) => pile.length)) for (const pile of piles) order.push(...pile.splice(0, options.every as number));
  keepPages(merged, order);
  return { files: [pdfFile("mixed.pdf", savePdf(merged, COMPACT))], notes };
};

// Split

/** Pages often share one list of all the pictures and fonts of the document. This keeps what they really use. */
function dropUnusedResources(pdf: Pdf): void {
  const groups = new Map<number, { resources: Obj; used: Set<string> }>();
  for (let index = 0; index < pdf.countPages(); index++) {
    const page = pdf.findPage(index);
    const resources = page.getInheritable("Resources");
    if (!resources.isDictionary()) continue;
    const key = resources.isIndirect() ? resources.asIndirect() : -1 - index;
    if (!groups.has(key)) groups.set(key, { resources, used: new Set() });
    for (const { name, operands } of parseContent(pageContent(page))) if (name === "Do" || name === "Tf") groups.get(key)!.used.add(operands[0]!.slice(1));
  }
  for (const { resources, used } of groups.values()) {
    const drawings = entries(resources.get("XObject"));
    // A drawing without a list of its own takes from the list of the page.
    if (drawings.some(([, drawing]) => drawing.get("Subtype").toString() === "/Form" && drawing.get("Resources").isNull())) continue;
    const written = (name: string) => used.has(name) || [...used].some((other) => other.includes("#"));
    for (const kind of ["XObject", "Font"]) for (const [name] of entries(resources.get(kind))) if (!written(name)) resources.get(kind).delete(name);
  }
}

function takePages(bytes: Uint8Array, pages: number[]): Uint8Array {
  const pdf = openPdf(bytes);
  keepPages(pdf, pages);
  dropUnusedResources(pdf);
  const saved = savePdf(pdf, "garbage=3,compress=yes,objstms=yes");
  pdf.destroy();
  return saved;
}

const range = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, index) => from + index);

/** As many pages as fit in each file. */
function splitBySize(bytes: Uint8Array, count: number, limit: number, progress: (fraction: number) => void): { parts: number[][]; tooLarge: number[] } {
  const parts: number[][] = [];
  const tooLarge: number[] = [];
  for (let start = 0; start < count; ) {
    let [fits, over] = [start, count + 1];
    let step = parts.at(-1)?.length ?? Math.ceil((limit / bytes.length) * count);
    while (over - fits > 1) {
      const end = Math.max(fits + 1, Math.min(over - 1, start + step));
      if (takePages(bytes, range(start, end)).length <= limit) fits = end;
      else over = end;
      step = over <= count ? Math.floor((fits + over) / 2) - start : (fits - start) * 2;
    }
    if (fits === start) tooLarge.push(++fits);
    parts.push(range(start, fits));
    start = fits;
    progress(start / count);
  }
  return { parts, tooLarge };
}

export const split: Op = async (files, options, { progress }) => {
  const made: OutputFile[] = [];
  const notes: string[] = [];
  for (const [index, file] of files.entries()) {
    const step = (fraction: number) => progress((index + fraction) / files.length);
    const pdf = openPdf(file.bytes);
    const count = pdf.countPages();
    let parts: { pages: number[]; name?: string }[] = [];
    const startingAt = (starts: { page: number; name?: string }[]) => {
      const known = [...new Map(starts.map((start) => [start.page, start])).values()].sort((a, b) => a.page - b.page);
      if (known[0]!.page > 0) known.unshift({ page: 0 });
      return known.map(({ page, name }, place) => ({ name, pages: range(page, known[place + 1]?.page ?? count) }));
    };
    if (options.by === "ranges") {
      const groups = (options.ranges as string).split(/[,;]/).filter((part) => part.trim());
      parts = groups.length ? groups.map((group) => ({ pages: parsePages(group, count) })) : range(0, count).map((page) => ({ pages: [page] }));
    } else if (options.by === "every") {
      const every = options.every as number;
      if (!(every >= 1)) throw new UserError("Write how many pages go in each file.");
      parts = range(0, Math.ceil(count / every)).map((part) => ({ pages: range(part * every, Math.min(count, (part + 1) * every)) }));
    } else if (options.by === "size") {
      const megabytes = options.megabytes as number;
      if (!(megabytes > 0)) throw new UserError("Write the largest size a file can have.");
      const { parts: found, tooLarge } = splitBySize(file.bytes, count, megabytes * 1e6, (fraction) => step(fraction / 2));
      parts = found.map((pages) => ({ pages }));
      if (tooLarge.length) notes.push(`${file.name}: page${tooLarge.length > 1 ? "s" : ""} ${tooLarge.join(", ")} alone ${tooLarge.length > 1 ? "are" : "is"} larger than ${megabytes} MB. Compress the PDF to make ${tooLarge.length > 1 ? "them" : "it"} smaller.`);
    } else if (options.by === "bookmarks") {
      const starts = (pdf.loadOutline() ?? []).filter(({ page }) => page !== undefined && page >= 0).map(({ page, title }) => ({ page: page!, name: fileName(title ?? "") }));
      if (!starts.length) throw new UserError(`${file.name} has no bookmarks to split at.`);
      parts = startingAt(starts);
    } else {
      const text = (options.text as string).trim();
      if (!text) throw new UserError("Write the text that starts each new file.");
      const starts = range(0, count).filter((page) => pdf.loadPage(page).search(text, "ignore-case,ignore-diacritics").length).map((page) => ({ page }));
      if (!starts.length) throw new UserError(`"${text}" is nowhere in ${file.name}. If it is a scan, recognize its text first.`);
      parts = startingAt(starts);
    }
    pdf.destroy();
    const digits = String(parts.length).length;
    for (const [place, { pages, name }] of parts.entries()) {
      const [first, last] = [pages[0]! + 1, pages.at(-1)! + 1];
      const suffix = name ? `-${String(place + 1).padStart(digits, "0")} ${name}` : first === last ? `-page-${first}` : `-pages-${first}-${last}`;
      made.push(pdfFile(rename(file.name, suffix), takePages(file.bytes, pages)));
      step(0.5 + (place + 1) / parts.length / 2);
    }
  }
  return { files: made, notes };
};

// Page layouts

/** Puts one drawing in the middle of a frame, as large as it can be. */
function fit([width, height]: Size, [left, bottom, right, top]: number[]): Matrix {
  const scale = Math.min((right! - left!) / width, (top! - bottom!) / height);
  return [scale, 0, 0, scale, (left! + right! - width * scale) / 2, (bottom! + top! - height * scale) / 2];
}

const paperOf = (options: Options): Size => PAPERS[options.paper as string]!;
const turned = ([width, height]: Size): Size => [height, width];

interface Place { page: number; matrix: Matrix; frame: number[] }

/** Replaces the pages by sheets on which they are drawn. Links and bookmarks follow. */
function arrange(pdf: Pdf, sheets: { size: Size; places: Place[]; extra?: string }[], keepLinks = true): void {
  const count = pdf.countPages();
  const targets = destinations(pdf);
  pdf.bake();
  const pages = range(0, count).map((index) => pdf.loadPage(index));
  const drawings = pages.map((page) => pageDrawing(pdf, page));
  const sheetOf = new Map<number, Obj>();
  for (const { size, places, extra = "" } of sheets) {
    const sheet = pdf.addPage([0, 0, ...size], 0, {}, "");
    pdf.insertPage(-1, sheet);
    const links = pdf.newArray();
    let content = "";
    for (const { page, matrix, frame: [left, bottom, right, top] } of places) {
      const object = pages[page]!.getObject();
      content += `q ${numbers([left!, bottom!, right! - left!, top! - bottom!])} re W n ${numbers(matrix)} cm /${nameDrawing(pdf, sheet, drawings[page]!)} Do Q\n`;
      if (!sheetOf.has(object.asIndirect())) sheetOf.set(object.asIndirect(), sheet);
      if (keepLinks) for (const link of items(object.get("Annots"))) {
        transformAnnotation(pdf, link, concat(invert(uprightMatrix(pages[page]!)), matrix));
        link.put("P", sheet);
        links.push(link);
      }
    }
    sheet.put("Contents", pdf.addStream(content + extra, {}));
    if (links.length) sheet.put("Annots", links);
  }
  for (const target of targets) {
    const sheet = sheetOf.get(target.get(0).asIndirect());
    if (!sheet) continue;
    while (target.length) target.delete(target.length - 1);
    target.push(sheet);
    target.push(pdf.newName("Fit"));
  }
  const root = rootOf(pdf);
  for (const key of ["AcroForm", "PageLabels", "StructTreeRoot"]) root.delete(key);
  keepPages(pdf, range(count, count + sheets.length));
}

const GRIDS: Record<string, Size> = { 2: [2, 1], 4: [2, 2], 6: [3, 2], 9: [3, 3], 16: [4, 4] };

export const pagesPerSheet = eachPdf("-sheets", (pdf, options) => {
  const count = pdf.countPages();
  const paper = paperOf(options);
  const grid = GRIDS[options.count as string]!;
  const gap = 12;
  const page = sizeOf(pdf.loadPage(0));
  const cell = ([columns, rows]: Size, [width, height]: Size): Size => [(width - gap * (columns + 1)) / columns, (height - gap * (rows + 1)) / rows];
  const scale = (way: { grid: Size; paper: Size }) => fit(page, [0, 0, ...cell(way.grid, way.paper)])[0];
  const best = [grid, turned(grid)].flatMap((grid) => [paper, turned(paper)].map((paper) => ({ grid, paper }))).sort((a, b) => scale(b) - scale(a))[0]!;
  const [columns, rows] = best.grid;
  const [width, height] = cell(best.grid, best.paper);
  const each = columns * rows;
  arrange(pdf, range(0, Math.ceil(count / each)).map((sheet) => {
    const places = range(sheet * each, Math.min(count, (sheet + 1) * each)).map((page, index): Place => {
      const left = gap + (index % columns) * (width + gap);
      const bottom = best.paper[1] - (Math.floor(index / columns) + 1) * (height + gap);
      const matrix = fit(sizeOf(pdf.loadPage(page)), [left, bottom, left + width, bottom + height]);
      const [pageWidth, pageHeight] = sizeOf(pdf.loadPage(page));
      return { page, matrix, frame: transformRect([0, 0, pageWidth, pageHeight], matrix) };
    });
    const border = places.map(({ frame: [left, bottom, right, top] }) => `${numbers([left!, bottom!, right! - left!, top! - bottom!])} re S`).join("\n");
    return { size: best.paper, places, extra: options.border ? `0.5 w ${border}` : "" };
  }));
});

export const booklet = eachPdf("-booklet", (pdf, options) => {
  const count = pdf.countPages();
  const [height, width] = paperOf(options);
  const total = Math.ceil(count / 4) * 4;
  const sides = range(0, total / 2).map((side) => (side % 2 ? [side, total - 1 - side] : [total - 1 - side, side]));
  arrange(pdf, sides.map((pages) => ({
    size: [width, height],
    places: pages.flatMap((page, half): Place[] => {
      if (page >= count) return [];
      const frame = [(half * width) / 2, 0, ((half + 1) * width) / 2, height];
      return [{ page, frame, matrix: fit(sizeOf(pdf.loadPage(page)), frame) }];
    }),
  })));
  return `${plural(total / 4, "sheet")} of paper. Print on both sides, turned on the short edge, then fold the pile in the middle.`;
});

export const poster = eachPdf("-poster", (pdf, options) => {
  const [columns, rows, overlap] = [options.columns as number, options.rows as number, options.overlap as number];
  if (!(columns >= 1 && rows >= 1 && overlap >= 0)) throw new UserError("Write how many sheets go across and down.");
  arrange(pdf, range(0, pdf.countPages()).flatMap((page) => {
    const size = sizeOf(pdf.loadPage(page));
    const area = ([width, height]: Size): Size => [columns * (width - overlap) + overlap, rows * (height - overlap) + overlap];
    const paper = [paperOf(options), turned(paperOf(options))].sort((a, b) => fit(size, [0, 0, ...area(b)])[0] - fit(size, [0, 0, ...area(a)])[0])[0]!;
    const whole = fit(size, [0, 0, ...area(paper)]);
    return range(0, columns * rows).map((sheet) => {
      const shift = [-(sheet % columns) * (paper[0] - overlap), -(rows - 1 - Math.floor(sheet / columns)) * (paper[1] - overlap)] as const;
      return { size: paper, places: [{ page, matrix: concat(whole, [1, 0, 0, 1, ...shift]), frame: [0, 0, ...paper] }] };
    });
  }), false);
  return `${plural(columns * rows, "sheet")} for each page, from left to right and top to bottom. Print them at their real size.`;
});

export const halve = eachPdf("-halves", (pdf, options) => {
  const targets = destinations(pdf);
  for (let index = pdf.countPages() - 1; index >= 0; index--) {
    const page = pdf.loadPage(index);
    const object = page.getObject();
    const [width, height] = sizeOf(page);
    const across = options.cut === "vertical" || (options.cut === "auto" && width >= height);
    const matrix = uprightMatrix(page);
    const halves = across ? [[0, 0, width / 2, height], [width / 2, 0, width, height]] : [[0, height / 2, width, height], [0, 0, width, height / 2]];
    if (across && options.rightFirst) halves.reverse();
    const boxes = halves.map((half) => transformRect(half, matrix));
    const isFirst = (x: number, y: number) => x >= boxes[0]![0] && x <= boxes[0]![2] && y >= boxes[0]![1] && y <= boxes[0]![3];
    const second = pdf.addObject({ Type: pdf.newName("Page") });
    for (const key of ["Resources", "Rotate", "Contents", "Group", "UserUnit"]) {
      const value = object.getInheritable(key);
      if (!value.isNull()) second.put(key, unshared(pdf, value));
    }
    const annotations = [pdf.newArray(), pdf.newArray()];
    for (const annotation of items(object.get("Annots"))) {
      const [left, bottom, right, top] = items(annotation.get("Rect")).map((value) => value.asNumber());
      const half = isFirst((left! + right!) / 2, (bottom! + top!) / 2) ? 0 : 1;
      if (half) annotation.put("P", second);
      annotations[half]!.push(annotation);
    }
    for (const [half, target] of [object, second].entries()) {
      for (const key of ["TrimBox", "BleedBox", "ArtBox"]) target.delete(key);
      target.put("MediaBox", boxes[half]);
      target.put("CropBox", boxes[half]);
      target.put("Annots", annotations[half]);
    }
    for (const target of targets) {
      if (target.get(0).asIndirect() !== object.asIndirect() || target.get(1).toString() !== "/XYZ") continue;
      const [x, y] = [target.get(2).asNumber(), target.get(3).asNumber()];
      if (!isFirst(Math.max(x, boxes[0]![0]), Math.min(y, boxes[0]![3])) || (!across && y < boxes[0]![1])) target.put(0, second);
    }
    pdf.insertPage(index + 1, second);
  }
  rootOf(pdf).delete("PageLabels");
});

export const overlay: Op = (files, options, context) => {
  const other = options.overlay as InputFile | null;
  if (!other) throw new UserError("Choose the other PDF.");
  return eachPdf("-overlay", (pdf) => {
    const source = openPdf(other.bytes);
    if (source.needsPassword()) throw new UserError(`${other.name} has a password. Unlock it first.`);
    source.bake();
    const copy = copier(pdf);
    const layers = range(0, source.countPages()).map((index) => {
      const page = source.loadPage(index);
      return { size: sizeOf(page), page, drawing: undefined as Obj | undefined };
    });
    for (let index = 0; index < pdf.countPages(); index++) {
      const layer = layers[options.repeat ? index % layers.length : index];
      if (!layer) break;
      layer.drawing ??= pageDrawing(pdf, layer.page, copy);
      const page = pdf.loadPage(index);
      const object = page.getObject();
      const matrix = concat(fit(layer.size, [0, 0, ...sizeOf(page)]), uprightMatrix(page));
      const content = `q ${numbers(matrix)} cm /${nameDrawing(pdf, object, layer.drawing)} Do Q`;
      if (options.place === "under") wrapContent(pdf, object, content, "");
      else wrapContent(pdf, object, "", content);
    }
  })(files, options, context);
};

export const resize = eachPdf("-resized", (pdf, options) => {
  const pages = new Set(parsePages(options.pages as string, pdf.countPages()));
  const margin = options.margin as number;
  const targets = destinations(pdf);
  for (const index of pages) {
    const page = pdf.loadPage(index);
    const object = page.getObject();
    const size = sizeOf(page);
    const landscape = options.orientation === "landscape" || (options.orientation === "auto" && size[0] > size[1]);
    const paper = landscape ? turned(paperOf(options)) : paperOf(options);
    if (!(margin >= 0) || margin * 2 >= Math.min(...paper) - 20) throw new UserError("This margin leaves no room for the page.");
    const before = invert(uprightMatrix(page));
    const visible = visibleBox(page);
    for (const key of ["UserUnit", "TrimBox", "BleedBox", "ArtBox"]) object.delete(key);
    const box = page.getObject().getInheritable("Rotate").asNumber() % 180 ? turned(paper) : paper;
    object.put("MediaBox", [0, 0, ...box]);
    object.put("CropBox", [0, 0, ...box]);
    const matrix = concat(concat(before, fit(size, [margin, margin, paper[0] - margin, paper[1] - margin])), uprightMatrix(pdf.loadPage(index)));
    transformPage(pdf, object, visible, matrix);
    for (const target of targets) {
      if (target.get(0).asIndirect() !== object.asIndirect() || target.get(1).toString() !== "/XYZ") continue;
      const [x, y] = [target.get(2).asNumber(), target.get(3).asNumber()];
      target.put(2, matrix[0] * x + matrix[2] * y + matrix[4]);
      target.put(3, matrix[1] * x + matrix[3] * y + matrix[5]);
    }
  }
});

// Names

interface Line { text: string; size: number }

function linesOf(page: mupdf.PDFPage): Line[] {
  const { blocks } = JSON.parse(page.toStructuredText("preserve-whitespace").asJSON()) as { blocks: { type: string; lines?: { text: string; font: { size: number } }[] }[] };
  return blocks.flatMap(({ lines = [] }) => lines).map(({ text, font }) => ({ text: text.trim(), size: font.size })).filter(({ text }) => /[\p{L}\p{N}]/u.test(text));
}

function nameByContent(pdf: Pdf, options: Options): string {
  if (options.by === "title") return pdf.getMetaData("info:Title") ?? "";
  if (options.by === "after") {
    const word = (options.word as string).trim();
    if (!word) throw new UserError("Write the word that comes before the name.");
    const pattern = new RegExp(`${word.replace(/[^\p{L}\p{N}\s]/gu, "\\$&")}[\\s:.#°]*([^\\n]+)`, "iu");
    for (let page = 0; page < pdf.countPages(); page++) {
      const found = pattern.exec(pdf.loadPage(page).toStructuredText("preserve-whitespace").asText());
      if (found) return found[1]!.split(/\s{2,}|\t/)[0]!;
    }
    return "";
  }
  const lines = linesOf(pdf.loadPage(0));
  if (options.by === "first") return lines[0]?.text ?? "";
  const largest = Math.max(...lines.map(({ size }) => size));
  const from = lines.findIndex(({ size }) => size > largest - 0.5);
  const to = lines.findIndex(({ size }, index) => index > from && size <= largest - 0.5);
  return lines.slice(from, to < 0 ? undefined : to).map(({ text }) => text).join(" ");
}

export const renameByContent: Op = async (files, options) => {
  const taken = new Set<string>();
  const notes: string[] = [];
  const made = files.map((file) => {
    const pdf = openPdf(file.bytes);
    const found = fileName(nameByContent(pdf, options));
    pdf.destroy();
    if (!found) notes.push(`${file.name} kept its name: nothing to name it after was found.`);
    const name = found || withoutExtension(file.name);
    let free = name;
    for (let number = 2; taken.has(free.toLowerCase()); number++) free = `${name} (${number})`;
    taken.add(free.toLowerCase());
    if (found) notes.push(`${file.name} is now ${free}.pdf`);
    return pdfFile(`${free}.pdf`, file.bytes);
  });
  return { files: made, notes };
};

