import { copyDictionary, erase, readContent, transformRect, type Content, type Matrix, type Picture, type Rect } from "./edit-content";
import { Drawing, rgb, SavedFonts, toBox, toRect } from "./edit-draw";
import { changeField, createField, fillFields, readField, removeField } from "./edit-fields";
import { Fonts } from "./edit-fonts";
import { forgetLetters } from "./edit-letters";
import { comparing, coveredBy, drawnBy, originOf, shownAs, shownIn, sourceOf, uncovered, type Shown, type Uncovered } from "./edit-shown";
import { check, hasLeft, redact, type Redaction } from "./edit-redact";
import type { Kind } from "./edit-kinds";
import { boxOf as inkRect } from "./edit-ink";
import { findOnPage, hiddenOn, lettersOf, plainOf, type Letter, type Trace } from "./edit-traces";
import { readParagraphs, type Paragraph } from "./edit-text";
import { boxOf, contains, keptLines, rectangle, replacedLines, sample, smooth, stampText, symbolPath, type Box, type Changes, type EditorObject, type FieldObject, type Found, type Hidden, type LinkObject, type Objects, type PageChanges, type PageContent, type RedactObject, type StampObject, type TextBlock, type Told } from "./edit-types";
import { dropUnlisted } from "./leftovers";
import { UserError } from "../types";
import { mupdf, openPdf, savePdf, type Pdf } from "./pdf";

interface PageModel {
  object: mupdf.PDFObject;
  transform: Matrix; // from the PDF to the page as it is shown
  content: Content;
  paragraphs: Map<string, Paragraph>;
  pictures: Map<string, Picture>;
  annotations: Map<string, mupdf.PDFObject>; // links, fields and the others
  objects: Objects;
  values: Record<string, string>;
}

const annotationsOf = (page: mupdf.PDFObject): mupdf.PDFObject[] => { const list = page.get("Annots"); return list.isArray() ? Array.from({ length: list.length }, (_, index) => list.get(index)) : []; };
const rectOf = (object: mupdf.PDFObject): Rect => { const [a, b, c, d] = [0, 1, 2, 3].map((index) => object.get("Rect", index).asNumber()) as [number, number, number, number]; return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)]; };

function readPage(document: Pdf, fonts: Fonts, number: number): PageModel {
  const page = document.loadPage(number), object = page.getObject(), transform = page.getTransform(), content = readContent(document, page);
  const objects: Objects = {}, values: Record<string, string> = {}, annotations = new Map<string, mupdf.PDFObject>();
  const links = page.getLinks().map((link) => ({ link, bounds: link.getBounds() })), widgets = page.getWidgets(), others = page.getAnnotations();
  const areas: { id: string; areas: Rect[] }[] = [];
  let widgetCount = 0;
  for (const [index, annotation] of annotationsOf(object).entries()) {
    const type = annotation.get("Subtype"), kind = type.isName() ? type.asName() : "";
    if (!annotation.get("Rect").isArray() || kind === "Popup") continue;
    const rect = transformRect(transform, rectOf(annotation));
    if (kind === "Link") {
      const id = `link:${index}`, found = links.find(({ bounds }) => bounds.every((edge, side) => Math.abs(edge - rect[side]!) < 0.5));
      const uri = found?.link.getURI() ?? "", inside = found && !found.link.isExternal();
      objects[id] = { kind: "link", areas: [toBox(rect)], url: inside ? "" : uri, page: inside ? Math.max(0, document.resolveLink(uri)) : 0 };
      annotations.set(id, annotation);
      areas.push({ id, areas: [rect] });
    } else if (kind === "Widget") {
      const widget = widgets[widgetCount++];
      if (!widget) continue;
      const { field, value } = readField(widget, toBox(rect)), id = `field:${index}`;
      objects[id] = field;
      annotations.set(id, annotation);
      if (value || !(field.name in values)) values[field.name] = value;
    } else {
      const id = `annotation:${index}`, other = others.find((candidate) => candidate.getObject().asIndirect() === annotation.asIndirect() && annotation.isIndirect());
      objects[id] = { kind: "annotation", type: kind, box: toBox(other?.getBounds() ?? rect), text: annotation.get("Contents").isString() ? annotation.get("Contents").asString() : "" };
      annotations.set(id, annotation);
    }
  }
  const paragraphs = new Map(readParagraphs(page, content, fonts.read(content), areas).map((paragraph, index) => [`text:${index}`, paragraph]));
  const pictures = new Map(content.pictures.map((picture, index) => [`picture:${index}`, picture]));
  for (const [id, { block }] of paragraphs) objects[id] = block;
  for (const [id, { box }] of pictures) objects[id] = { kind: "picture", box: toBox(box), image: "" };
  page.destroy();
  return { object, transform, content, paragraphs, pictures, annotations, objects, values };
}

/** An open PDF. It stays as it was: the changes are made in a copy when it is saved. */
export class EditDocument {
  private readonly document: Pdf;
  readonly fonts: Fonts;
  private readonly pages = new Map<number, PageModel>();
  readonly sizes: { width: number; height: number }[];

  private looked: { changes: string; redaction: Redaction | null } | null = null; // the last search for removed words: a long file takes seconds

  constructor(private readonly bytes: Uint8Array) {
    this.document = openPdf(bytes);
    this.fonts = new Fonts(this.document);
    this.sizes = Array.from({ length: this.document.countPages() }, (_, index) => {
      const page = this.document.loadPage(index), [x0, y0, x1, y1] = page.getBounds();
      page.destroy();
      return { width: x1 - x0, height: y1 - y0 };
    });
  }

  close(): void {
    this.document.destroy();
  }

  private model(number: number): PageModel {
    const model = this.pages.get(number) ?? readPage(this.document, this.fonts, number);
    this.pages.delete(number);
    this.pages.set(number, model); // the last ones used stay: a whole long file would not fit in the memory of a phone
    if (this.pages.size > 12) this.pages.delete(this.pages.keys().next().value!);
    return model;
  }

  page(number: number): PageContent {
    const { objects, values } = this.model(number), page = this.document.loadPage(number);
    const hidden = hiddenOn(page).map(({ box, line, ...letter }) => ({ ...letter, box: toBox(box), line: `hidden ${line}` }));
    page.destroy();
    return { objects, values, hidden };
  }

  /** The image of a page, without what the editor draws itself. */
  render(number: number, scale: number, hidden: Hidden): mupdf.Pixmap {
    const isHidden = hidden.objects.length || Object.keys(hidden.lines).length;
    return isHidden ? this.withPage(this.model(number), (model) => { hide(this.document, model, hidden, []); return this.draw(number, scale); }) : this.draw(number, scale);
  }

  private draw(number: number, scale: number): mupdf.Pixmap {
    const page = this.document.loadPage(number), pixmap = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, true);
    page.destroy();
    return pixmap;
  }

  /** Change a page for a moment. */
  private withPage<T>(model: PageModel, use: (model: PageModel) => T): T {
    const keys = ["Contents", "Resources", "Annots"] as const, before = keys.map((key) => model.object.get(key));
    const result = use(model);
    keys.forEach((key, index) => { if (before[index]!.isNull()) model.object.delete(key); else model.object.put(key, before[index]!); });
    return result;
  }

  /** A picture of the page alone, as PNG. */
  picture(number: number, id: string, scale: number): Uint8Array {
    const model = this.model(number), picture = model.pictures.get(id)!, [x0, y0, x1, y1] = picture.box;
    return this.withPage(model, () => {
      const drawing = new Drawing(this.document, model.object.getInheritable("Resources"), new SavedFonts(this.document));
      drawing.moved(picture, toBox(picture.box));
      drawing.addTo(model.object, model.transform, null);
      const page = this.document.loadPage(number), pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, Math.ceil((x1 - x0) * scale), Math.ceil((y1 - y0) * scale)], true);
      pixmap.clear();
      const device = new mupdf.DrawDevice([scale, 0, 0, scale, -x0 * scale, -y0 * scale], pixmap);
      page.runPageContents(device, mupdf.Matrix.identity);
      device.close();
      page.destroy();
      return pixmap.asPNG().slice();
    });
  }

  /** The PDF with its changes, and what the person should know about it. */
  async save(changes: Changes, images: Record<string, Uint8Array>, chosen?: string[]): Promise<{ bytes: Uint8Array } & Told> {
    const { document, redaction, zones } = await this.make(changes, images, chosen);
    const listed = redaction ? forgetLetters(document, redaction.fonts) : [], bytes = savePdf(document, "garbage=3,compress=yes");
    document.destroy();
    return { bytes, ...(redaction ? check(bytes, redaction, zones.map(({ object }) => object), listed) : { warnings: [], notes: [], quiet: [], details: [] }) };
  }

  /** The letters of a page, without its paragraphs, or nothing when they do not say enough. */
  plain(number: number): string | null {
    const page = this.document.loadPage(number), text = plainOf(page);
    page.destroy();
    return text;
  }

  /** Where a page has some words. */
  find(page: number, words: string, kinds: Kind[] = []): Found {
    const { found, ...doubts } = findOnPage(this.document, page, words, kinds);
    return { found: found.map((hit) => ({ ...hit, areas: hit.areas.map(toBox) })), ...doubts };
  }

  /** The other places of the file with the words that the changes redact. */
  async traces(changes: Changes, images: Record<string, Uint8Array>): Promise<Trace[]> {
    const { document, redaction } = await this.make(changes, images, []);
    document.destroy();
    return redaction?.traces ?? [];
  }

  /** A copy with its changes. `chosen` are the places where the words that are redacted go away too. */
  private async make(changes: Changes, images: Record<string, Uint8Array>, chosen?: string[]) {
    const document = openPdf(this.bytes), saved = new SavedFonts(document);
    const pages = Object.entries(changes.pages).map(([number, objects]) => ({ number: Number(number), objects })).filter(({ objects }) => Object.keys(objects).length);
    const models = new Map(pages.map(({ number }) => [number, readPage(document, this.fonts, number)]));
    const drawn = pages.map(({ number, objects }) => ({ number, fragments: Object.entries(objects).flatMap(([id, object]) => (object?.kind === "text" ? toDraw(models.get(number)!, id, object) : object?.kind === "stamp" ? [stampText(object).fragments[0]!] : [])) }));
    const late = await saved.add(this.fonts, drawn.flatMap(({ fragments }) => fragments));
    if (late.size) {
      const left = drawn.flatMap(({ number, fragments }) => { const letters = new Set(fragments.flatMap(({ text, style }) => { const none = late.get(style.font); return none === undefined ? [] : [...text].filter((letter) => none.includes(letter) && letter.trim()); })); return letters.size ? [`“${[...letters].slice(0, 20).join("")}” on page ${number + 1}`] : []; });
      document.destroy();
      throw new UserError(`${left.join(", ")} cannot be written, because its font did not arrive. Check your connection, then save again, or take these letters out. Your changes are still here.`);
    }
    const copied = new Map(pages.flatMap(({ objects }) => Object.values(objects).flatMap((object): [string, Picture][] => {
      const origin = object?.kind === "picture" && originOf(object.image);
      if (!origin) return [];
      const model = models.get(origin.page) ?? readPage(document, this.fonts, origin.page);
      models.set(origin.page, model);
      return [[object.image, model.pictures.get(origin.id)!]];
    })));
    for (const { number, objects } of pages) this.apply(document, saved, models.get(number)!, number, objects, images, copied);
    dropUnlisted(document, new Set(pages.flatMap(({ number, objects }) => {
      const { objects: before, pictures, content } = models.get(number)!, changed = Object.keys(objects).filter((id) => before[id]);
      return changed.length ? [...changed.flatMap((id) => (pictures.has(id) ? drawnBy(pictures.get(id)!) : [])), ...content.streams.flatMap(({ form }) => (form ? [form.asIndirect()] : []))] : [];
    })));
    fillFields(document, changes.values);
    const showing = this.uncovered(changes.pages, images);
    const zones = pages.flatMap(({ number, objects }) => {
      const isShifted = Object.entries(objects).some(([id, object]) => [object, models.get(number)!.objects[id]].some((one) => one?.kind === "text" || one?.kind === "field"));
      return Object.values(objects).flatMap((object) => (object?.kind === "redact" ? [{ page: number, object, isShifted, isLeft: hasLeft(object, models.get(number)!.objects, objects), showing: showing.get(object) ?? [] }] : []));
    });
    const same = JSON.stringify(changes), redaction = redact(document, zones, chosen, (this.looked?.changes === same && this.looked.redaction) || undefined);
    this.looked = { changes: same, redaction };
    return { document, redaction, zones };
  }

  /** For each zone, the pictures and drawings whose hidden part shows somewhere in the file with its changes. */
  private uncovered(pages: Changes["pages"], images: Record<string, Uint8Array>): Map<RedactObject, Uncovered[]> {
    const zones = Object.entries(pages).flatMap(([page, objects]) => Object.values(objects).flatMap((object) => (object?.kind === "redact" ? [{ page: Number(page), object }] : [])));
    if (!zones.length) return new Map();
    const shown = (page: number, id: string, object: EditorObject) => shownAs(page, id, object, (from, own) => this.model(from).pictures.get(own)!, images, this.isOwn(page, id, object, pages));
    const changed = new Map(Object.keys(pages).map(Number).map((page) => { // each page is read once
      const objects: Objects = Object.fromEntries(Object.entries({ ...this.model(page).objects, ...pages[page] }).filter((entry): entry is [string, EditorObject] => entry[1] !== null));
      return [page, { objects, shown: Object.entries(objects).flatMap(([id, object]) => shown(page, id, object)) }];
    }));
    const hidden = zones.map(({ page, object: zone }) => ({ zone, parts: [...zone.pictures, ...coveredBy(page, changed.get(page)!.objects, zone.areas)].flatMap(({ page: from, id, object, areas }) => shown(from, id, object).map((one) => ({ shown: one, areas }))) }));
    const wanted = [...new Map(hidden.flatMap(({ parts }) => parts.map(({ shown: { source } }) => [source.id, source] as const))).values()], isSame = comparing();
    if (!wanted.length) return new Map();
    const black = new Map([...Map.groupBy(zones, ({ page }) => page)].map(([page, group]) => [page, group.flatMap(({ object }) => object.areas)]));
    const isWanted = (image: mupdf.PDFObject): boolean => { const source = sourceOf(image); return wanted.some((one) => isSame(source, one)); }, isInline = wanted.some(({ id }) => id.startsWith("inline"));
    const all = this.sizes.flatMap((_, number): Shown[] => {
      if (changed.has(number)) return changed.get(number)!.shown;
      if (!isInline && !holds(this.document.findPage(number).getInheritable("Resources"), isWanted)) return [];
      const page = this.document.loadPage(number), { pictures } = readContent(this.document, page);
      page.destroy();
      return pictures.map((picture) => shownIn(number, picture));
    });
    return new Map(hidden.map(({ zone, parts }) => [zone, uncovered(parts, (one) => zone.texts.length > 0 || (one.isOwn && this.isGround(one, zone.areas)), all, black, isSame)]));
  }

  private isOwn(page: number, id: string, object: EditorObject, pages: Changes["pages"]): boolean {
    const before = this.model(page).objects[id];
    return before?.kind === "picture" && object.kind === "picture" && pages[page]?.[id] === undefined && !object.image && JSON.stringify(before.box) === JSON.stringify(object.box);
  }

  /** Whether a picture is only the ground of the words under some areas: these words fill the areas and one sees them over it. The ones of a scan are read in the picture itself. */
  private isGround({ page: number, box: { x, y, w, h } }: Shown, areas: Box[]): boolean {
    const page = this.document.loadPage(number), letters = lettersOf(page).filter(({ text }) => text.trim()), scale = 2;
    page.destroy();
    const under = areas.filter((area) => x < area.x + area.w && area.x < x + w && y < area.y + area.h && area.y < y + h).map((area) => ({ area, own: letters.filter((letter) => { const [x0, y0, x1, y1] = inkRect(letter); return contains(area, (x0 + x1) / 2, (y0 + y1) / 2); }) }));
    if (!under.every(({ area, own }) => {
      if (!own.length) return false;
      const rects = own.map(inkRect), more = 2 * Math.max(...own.map(({ size }) => size));
      return Math.min(...rects.map(([left]) => left)) - more < area.x && Math.min(...rects.map(([, top]) => top)) - more < area.y && Math.max(...rects.map(([, , right]) => right)) + more > area.x + area.w && Math.max(...rects.map(([, , , bottom]) => bottom)) + more > area.y + area.h && own.some((letter) => { const [x0, y0, x1, y1] = inkRect(letter); return contains({ x, y, w, h }, (x0 + x1) / 2, (y0 + y1) / 2); });
    })) return false;
    const texts = Object.entries(this.model(number).objects).filter(([, object]) => object.kind === "text").map(([id]) => id), [seen, bare] = [[], texts].map((objects) => this.render(number, scale, { objects, lines: {} })) as [mupdf.Pixmap, mupdf.Pixmap];
    const [all, others, stride, parts, width, height] = [seen.getPixels(), bare.getPixels(), seen.getStride(), seen.getNumberOfComponents(), seen.getWidth(), seen.getHeight()];
    const isSeen = (letter: Letter): boolean => {
      const [x0, y0, x1, y1] = inkRect(letter).map((edge) => Math.round(edge * scale)) as Rect;
      for (let row = Math.max(0, y0); row < Math.min(height, y1); row++) for (let at = row * stride + Math.max(0, x0) * parts; at < row * stride + Math.min(width, x1) * parts; at++) if (Math.abs(all[at]! - others[at]!) > 24) return true;
      return false;
    };
    return under.every(({ own }) => own.every(isSeen));
  }

  private apply(document: Pdf, saved: SavedFonts, model: PageModel, number: number, objects: PageChanges, images: Record<string, Uint8Array>, copied: Map<string, Picture>): void {
    const { object: page, transform, content } = model, hidden: Hidden = { objects: [], lines: {} };
    for (const [id, object] of Object.entries(objects)) {
      const before = model.objects[id];
      if (before?.kind === "text" && object?.kind === "text") hidden.lines[id] = replacedLines(before, object);
      else if (before && (before.kind === "text" || before.kind === "picture")) hidden.objects.push(id);
    }
    // The words that text recognition wrote over a scan leave with it. The ones that stand on another picture too stay.
    const isOn = ({ box: [x0, y0, x1, y1] }: Picture, { x, y }: Content["glyphs"][number]) => x > x0 && x < x1 && y > y0 && y < y1;
    const [gone, kept] = [true, false].map((isGone) => [...model.pictures].filter(([id]) => (objects[id] === null) === isGone).map(([, picture]) => picture)) as [Picture[], Picture[]];
    hide(document, model, hidden, gone.length ? content.glyphs.filter((glyph) => glyph.hidden && gone.some((picture) => isOn(picture, glyph)) && !kept.some((picture) => isOn(picture, glyph))) : []);
    const drawing = new Drawing(document, page.getInheritable("Resources"), saved);
    for (const [id, object] of Object.entries(objects)) {
      if (object?.kind === "text") drawing.text(object, toDraw(model, id, object));
      if (object?.kind === "picture") {
        const picture = object.image ? copied.get(object.image) : model.pictures.get(id)!;
        if (picture && (!object.image || picture.stream.ops[picture.op]!.name !== "BI")) drawing.moved(picture, object.box); // a picture written in the page itself can need what this page names
        else drawing.image(object.image, images[object.image]!, object.box);
      }
      if (object?.kind === "cover") drawing.fill(rectangle(object.box), object.color);
      if (object?.kind === "symbol") { const { path, width } = symbolPath(object); if (width) drawing.stroke(path, object.color, width); else drawing.fill(path, object.color); }
      if (object?.kind === "ink" && object.content) for (const stroke of object.strokes) drawing.stroke(smooth(stroke), object.color, object.width, object.opacity);
    }
    if (!drawing.empty) drawing.addTo(page, transform, content.streams[0]!.ops);
    for (const [id, object] of Object.entries(objects)) if (model.annotations.has(id)) changeAnnotation(document, model, id, object);
    this.annotate(document, saved, model, number, Object.entries(objects).flatMap(([id, object]) => (object && !model.objects[id] ? [object] : [])));
  }

  private annotate(document: Pdf, saved: SavedFonts, { object: dictionary, transform }: PageModel, number: number, added: EditorObject[]): void {
    const page = document.loadPage(number), back = mupdf.Matrix.invert(transform), fields: FieldObject[] = [];
    for (const object of added) {
      if (object.kind === "shape") {
        const [from, to] = object.points as [[number, number], [number, number]], line = object.shape === "line" || object.shape === "arrow";
        const annotation = page.createAnnotation(line ? "Line" : object.shape === "ellipse" ? "Circle" : "Square");
        if (line) { annotation.setLine(from, to); if (object.shape === "arrow") annotation.setLineEndingStyles("None", "OpenArrow"); }
        else { annotation.setRect(toRect(boxOf([from, to]))); if (object.fill) annotation.setInteriorColor(rgb(object.fill)); }
        annotation.setColor(rgb(object.color));
        annotation.setBorderWidth(object.width);
        annotation.setOpacity(object.opacity);
        annotation.update();
      }
      if (object.kind === "ink" && !object.content) {
        const annotation = page.createAnnotation("Ink");
        annotation.setInkList(object.strokes.map(sample));
        annotation.setColor(rgb(object.color));
        annotation.setBorderWidth(object.width);
        annotation.setOpacity(object.opacity);
        annotation.update();
      }
      if (object.kind === "mark") {
        const annotation = page.createAnnotation(({ highlight: "Highlight", underline: "Underline", strike: "StrikeOut" } as const)[object.mark]);
        annotation.setQuadPoints(object.areas.map(({ x, y, w, h }) => [x, y, x + w, y, x, y + h, x + w, y + h]));
        annotation.setColor(rgb(object.color));
        annotation.update();
      }
      if (object.kind === "note") {
        const annotation = page.createAnnotation("Text");
        annotation.setRect(toRect(object.box));
        annotation.setContents(object.text);
        annotation.setColor(rgb(object.color));
        annotation.update();
      }
      if (object.kind === "stamp") push(document, dictionary, stamp(document, saved, back, object));
      if (object.kind === "link") for (const area of object.areas) addLink(document, dictionary, transformRect(back, toRect(area)), object);
      if (object.kind === "field") fields.push(object);
    }
    page.update();
    page.destroy();
    for (const field of fields) push(document, dictionary, createField(document, dictionary, field, transformRect(back, toRect(field.box))));
    if (fields.length) {
      const again = document.loadPage(number);
      for (const widget of again.getWidgets()) if (fields.some(({ name, type }) => name === widget.getName() && type !== "check" && type !== "radio")) widget.update();
      again.destroy();
    }
  }
}

/** Whether some resources, or the ones of the drawings in them, hold a picture. */
function holds(resources: mupdf.PDFObject, isWanted: (image: mupdf.PDFObject) => boolean, seen = new Set<number>()): boolean {
  let isHeld = false;
  resources.get("XObject").forEach((value) => {
    if (isHeld || seen.has(value.asIndirect())) return;
    seen.add(value.asIndirect());
    isHeld = value.get("Subtype").toString() === "/Image" ? isWanted(value) : holds(value.get("Resources"), isWanted, seen);
  });
  return isHeld;
}

const push = (document: Pdf, page: mupdf.PDFObject, annotation: mupdf.PDFObject): void => {
  if (!page.get("Annots").isArray()) page.put("Annots", document.newArray());
  page.get("Annots").push(annotation);
};

function stamp(document: Pdf, saved: SavedFonts, back: Matrix, object: StampObject): mupdf.PDFObject {
  const { box: { x, y, w, h }, color, text } = object, drawing = new Drawing(document, document.newDictionary(), saved), words = stampText(object);
  const line = 0.07 * h;
  drawing.stroke(rectangle({ x: x + line, y: y + line, w: w - 2 * line, h: h - 2 * line }), color, line);
  drawing.text(words, words.fragments);
  const annotation = document.newDictionary(), rect = transformRect(back, [x, y, x + w, y + h]);
  const entries = { Type: document.newName("Annot"), Subtype: document.newName("Stamp"), Rect: rect, F: 4, Contents: document.newString(text), AP: { N: drawing.toForm([x, y, x + w, y + h], back) } };
  for (const [key, value] of Object.entries(entries)) annotation.put(key, value);
  return document.addObject(annotation);
}

/** The letters of a text that are not in the PDF as they are. */
function toDraw(model: PageModel, id: string, object: TextBlock): TextBlock["fragments"] {
  const before = model.objects[id], kept = before?.kind === "text" ? keptLines(before, object) : new Set<number>();
  return object.fragments.filter(({ line, text }) => !kept.has(line) && text.length);
}

function hide(document: Pdf, model: PageModel, { objects, lines }: Hidden, unseen: Content["glyphs"]): void {
  const gone = { glyphs: new Set(unseen), pictures: new Set<Picture>(), strokes: new Set<Content["strokes"][number]>() };
  const leave = (id: string, wanted: (line: number) => boolean) => model.paragraphs.get(id)?.lines.forEach(({ glyphs, strokes }, line) => {
    if (!wanted(line)) return;
    for (const glyph of glyphs) gone.glyphs.add(glyph);
    for (const stroke of strokes) gone.strokes.add(stroke);
  });
  for (const id of objects) { leave(id, () => true); const picture = model.pictures.get(id); if (picture) gone.pictures.add(picture); }
  for (const [id, numbers] of Object.entries(lines)) leave(id, (line) => numbers.includes(line));
  if (gone.glyphs.size || gone.pictures.size || gone.strokes.size) erase(document, model.object, model.content, gone);
  const annotations = new Set(objects.flatMap((id) => { const annotation = model.annotations.get(id); return annotation ? [Number(id.split(":")[1])] : []; }));
  if (!annotations.size) return;
  const kept = document.newArray();
  annotationsOf(model.object).forEach((annotation, index) => { if (!annotations.has(index)) kept.push(annotation); });
  model.object.put("Annots", kept);
}

function linkTarget(document: Pdf, link: mupdf.PDFObject, { url, page }: LinkObject): void {
  for (const key of ["A", "Dest", "PA"]) link.delete(key);
  if (url) link.put("A", { S: document.newName("URI"), URI: document.newString(url) });
  else { const target = document.newArray(); target.push(document.findPage(page)); target.push(document.newName("Fit")); link.put("Dest", target); }
}

function addLink(document: Pdf, page: mupdf.PDFObject, rect: Rect, object: LinkObject): void {
  const link = document.newDictionary();
  for (const [key, value] of Object.entries({ Type: document.newName("Annot"), Subtype: document.newName("Link"), Rect: rect, Border: [0, 0, 0] })) link.put(key, value);
  linkTarget(document, link, object);
  push(document, page, document.addObject(link));
}

function changeAnnotation(document: Pdf, model: PageModel, id: string, after: EditorObject | null): void {
  const annotation = model.annotations.get(id)!, before = model.objects[id]!, { object: page, transform } = model, back = mupdf.Matrix.invert(transform);
  if (!after || (after.kind === "link" && !after.areas.length)) {
    if (before.kind === "field") removeField(document, annotation);
    const kept = document.newArray(), number = annotation.asIndirect();
    // The numbers of the annotations do not change while others go away, since the first list is kept in the model.
    for (const other of annotationsOf(page)) if (number ? other.asIndirect() !== number && other.get("Parent").asIndirect() !== number : other.toString() !== annotation.toString()) kept.push(other);
    page.put("Annots", kept);
    return;
  }
  if (before.kind === "link" && after.kind === "link") {
    annotation.put("Rect", transformRect(back, toRect(after.areas[0]!)));
    annotation.delete("QuadPoints");
    if (before.url !== after.url || before.page !== after.page) linkTarget(document, annotation, after);
    for (const area of after.areas.slice(1)) {
      const copy = copyDictionary(document, annotation);
      copy.put("Rect", transformRect(back, toRect(area)));
      push(document, page, document.addObject(copy));
    }
  }
  if (before.kind === "annotation" && after.kind === "annotation") annotation.put("Contents", document.newString(after.text));
  if (before.kind === "field" && after.kind === "field") changeField(document, annotation, before, after, transformRect(back, toRect(after.box)));
}
