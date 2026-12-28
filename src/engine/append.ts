import { unshared, type Pdf } from "./pdf";
import type { Bookmark } from "./views";
import type { PDFObject, OutlineIterator } from "mupdf";

/** Write bookmarks where the iterator is, with their children. */
export function insertBookmarks(iterator: OutlineIterator, bookmarks: Bookmark[]): void {
  for (const { title, uri, children } of bookmarks) {
    iterator.insert({ title, uri, open: children.length > 0 });
    if (!children.length) continue;
    iterator.prev();
    iterator.down();
    insertBookmarks(iterator, children);
    iterator.up();
    iterator.next();
  }
}

/** Put all the pages of a PDF at the end of another, with their links, form fields and bookmarks. The source cannot be used afterwards. */
export function appendPages(target: Pdf, source: Pdf): void {
  const offset = target.countPages();
  const count = source.countPages();
  type Items = NonNullable<ReturnType<Pdf["loadOutline"]>>;
  const shift = (items: Items): Bookmark[] => items.map(({ title, uri, page, down }) => {
    let address = uri ?? "";
    if (page !== undefined && page >= 0 && uri) {
      const place = source.resolveLinkDestination(uri);
      address = target.formatLinkURI({ ...place, page: page + offset });
    }
    return { title: title ?? "", uri: address, page: -1, children: shift(down ?? []) };
  });
  const outline = shift(source.loadOutline() ?? []);

  // Links to a name become links to a page, since the names stay behind.
  for (let index = 0; index < count; index++) {
    for (const link of source.loadPage(index).getLinks()) {
      if (link.isExternal() || source.resolveLink(link) < 0) continue;
      link.setURI(source.formatLinkURI(source.resolveLinkDestination(link)));
    }
  }

  const pages = Array.from({ length: count }, (_, index) => source.findPage(index));
  for (const page of pages) {
    for (const key of ["Resources", "MediaBox", "CropBox", "Rotate"]) {
      const value = page.getInheritable(key);
      if (!value.isNull()) page.put(key, value);
    }
  }
  // Without the way up to its document, a page only brings what it uses.
  for (const page of pages) for (const key of ["Parent", "StructParents", "B"]) page.delete(key);

  const graft = target.newGraftMap();
  for (const page of pages) target.insertPage(-1, graft.graftObject(page));

  const form = source.getTrailer().get("Root", "AcroForm");
  if (form.isDictionary() && form.get("Fields").length) {
    const root = target.getTrailer().get("Root");
    if (!root.get("AcroForm").isDictionary()) root.put("AcroForm", { Fields: [] });
    const targetForm = root.get("AcroForm");
    if (!targetForm.get("Fields").isArray()) targetForm.put("Fields", []);
    const fields = targetForm.get("Fields");
    const names = new Set<string>();
    fields.forEach((field) => names.add(field.get("T").asString()));
    form.get("Fields").forEach((field) => {
      const copy = graft.graftObject(field);
      const name = copy.get("T").asString();
      let unique = name;
      for (let number = 2; names.has(unique); number++) unique = `${name} (${number})`;
      names.add(unique);
      copy.put("T", target.newString(unique));
      fields.push(copy);
    });
    const resources = graft.graftObject(form.get("DR"));
    if (!targetForm.get("DR").isDictionary()) targetForm.put("DR", resources);
    else mergeFonts(targetForm.get("DR"), resources);
    for (const key of ["DA", "NeedAppearances"]) if (targetForm.get(key).isNull() && !form.get(key).isNull()) targetForm.put(key, graft.graftObject(form.get(key)));
  }

  const iterator = target.outlineIterator();
  while (iterator.item()) iterator.next();
  insertBookmarks(iterator, outline);
}

function mergeFonts(into: PDFObject, from: PDFObject): void {
  const fonts = from.get("Font");
  if (!fonts.isDictionary()) return;
  if (!into.get("Font").isDictionary()) into.put("Font", {});
  fonts.forEach((font, name) => { if (into.get("Font", name).isNull()) into.get("Font").put(name, font); });
}

/** A second copy of a page, with its own annotations. Its form fields show the same value as the first. */
export function duplicatePage(document: Pdf, index: number): PDFObject {
  const original = document.findPage(index);
  const copy = document.addObject({});
  original.forEach((value, key) => { if (key !== "Parent") copy.put(key, unshared(document, value)); });
  for (const key of ["Resources", "MediaBox", "CropBox", "Rotate"]) {
    const value = original.getInheritable(key);
    if (!value.isNull()) copy.put(key, unshared(document, value));
  }
  const annotations = original.get("Annots");
  if (!annotations.isArray()) return copy;
  const copies = document.newArray();
  annotations.forEach((annotation) => {
    const twin = document.addObject({});
    annotation.forEach((value, key) => twin.put(key, value));
    twin.put("P", copy);
    if (annotation.get("Subtype").asName() === "Widget") {
      if (annotation.get("T").isString()) splitField(document, annotation, twin);
      else annotation.get("Parent", "Kids").push(twin);
    }
    copies.push(twin);
  });
  copy.put("Annots", copies);
  return copy;
}

const FIELD_KEYS = ["FT", "T", "TU", "TM", "Ff", "V", "DV", "Opt", "MaxLen", "TI", "I", "AA"];

/** A field shown in one place becomes a field shown in two. */
function splitField(document: Pdf, widget: PDFObject, twin: PDFObject): void {
  const field = document.addObject({ Kids: [widget, twin] });
  const parent = widget.get("Parent");
  const siblings = parent.isDictionary() ? parent.get("Kids") : document.getTrailer().get("Root", "AcroForm", "Fields");
  if (parent.isDictionary()) field.put("Parent", parent);
  for (const key of FIELD_KEYS) {
    const value = widget.get(key);
    if (value.isNull()) continue;
    field.put(key, value);
    widget.delete(key);
    twin.delete(key);
  }
  for (const each of [widget, twin]) each.put("Parent", field);
  siblings.forEach((sibling, position) => { if (sibling.asIndirect() === widget.asIndirect()) siblings.put(position, field); });
}

/** Keep these pages, in this order, with the links, fields and bookmarks that still lead somewhere. */
export function keepPages(document: Pdf, order: number[]): void {
  const root = document.getTrailer().get("Root");
  const form = root.get("AcroForm"); // taken away by rearrangePages
  const fields: PDFObject[] = [];
  form.get("Fields").forEach((field) => fields.push(field));
  document.rearrangePages(order);
  if (!fields.length) return;
  const shown = new Set<number>();
  for (let index = 0; index < document.countPages(); index++) document.findPage(index).get("Annots").forEach((annotation) => shown.add(annotation.asIndirect()));
  const alive = (field: PDFObject): boolean => {
    const kids = field.get("Kids");
    if (!kids.isArray()) return shown.has(field.asIndirect());
    const kept: PDFObject[] = [];
    kids.forEach((kid) => { if (alive(kid)) kept.push(kid); });
    field.put("Kids", kept);
    return kept.length > 0;
  };
  form.put("Fields", fields.filter(alive));
  root.put("AcroForm", form);
}
