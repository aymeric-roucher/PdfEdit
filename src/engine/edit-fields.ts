import type { Box, FieldObject, FieldType } from "./edit-types";
import { mupdf, type Pdf } from "./pdf";

/** The fields of the forms: read, fill, change and create. */

const TYPES: Record<string, FieldType> = { text: "text", checkbox: "check", radiobutton: "radio", combobox: "combo", listbox: "list", signature: "signature", button: "button" };
const REQUIRED = 2, MULTILINE = 1 << 12, RADIO = 1 << 15, NO_OFF = 1 << 14, COMBO = 1 << 17;

/** The value that turns a check box or a radio button on. */
function choiceOf(widget: mupdf.PDFObject): string {
  let choice = "";
  const states = widget.get("AP", "N");
  if (states.isDictionary() && !states.isStream()) states.forEach((_, key) => { if (key !== "Off") choice = String(key); });
  return choice || "Yes";
}

const nameOf = (value: mupdf.PDFObject): string => (value.isName() ? value.asName() : value.isString() ? value.asString() : "");

export function readField(widget: mupdf.PDFWidget, box: Box): { field: FieldObject; value: string } {
  const object = widget.getObject(), type = TYPES[widget.getFieldType()] ?? "button", flags = widget.getFieldFlags();
  const toggles = type === "check" || type === "radio", choice = toggles ? choiceOf(object) : "";
  const value = type === "radio" ? nameOf(object.getInheritable("V")) : type === "check" ? (nameOf(object.get("AS")) === choice ? choice : "") : type === "signature" || type === "button" ? "" : widget.getValue();
  const size = Number(/([\d.]+)\s+Tf/.exec(nameOf(object.getInheritable("DA")))?.[1] ?? 0);
  return {
    value: value === "Off" ? "" : value,
    field: {
      kind: "field", type, name: widget.getName(), box, options: type === "combo" || type === "list" ? widget.getOptions() : [], choice, required: Boolean(flags & REQUIRED),
      readOnly: widget.isReadOnly(), multiline: type === "text" && widget.isMultiline(), maxLength: type === "text" ? Math.max(0, widget.getMaxLen()) : 0, size,
    },
  };
}

/** Fill the fields of every page. */
export function fillFields(document: Pdf, values: Record<string, string>): void {
  if (!Object.keys(values).length) return;
  document.getTrailer().get("Root", "AcroForm").delete("XFA"); // an older copy of the form, that some readers would show instead
  for (let number = 0; number < document.countPages(); number++) {
    const page = document.loadPage(number);
    for (const widget of page.getWidgets()) {
      const value = values[widget.getName()];
      if (value === undefined) continue;
      const { field, value: before } = readField(widget, { x: 0, y: 0, w: 0, h: 0 });
      if (field.type === "check" ? Boolean(value) !== Boolean(before) : field.type === "radio" && value !== before && (value === field.choice || (!value && before === field.choice))) widget.toggle();
      else if (field.type === "text") widget.setTextValue(value);
      else if (field.type === "combo" || field.type === "list") widget.setChoiceValue(value);
      widget.update();
    }
    page.update();
    page.destroy();
  }
}

function formOf(document: Pdf): mupdf.PDFObject {
  const root = document.getTrailer().get("Root");
  if (!root.get("AcroForm").isDictionary()) root.put("AcroForm", document.addObject({ Fields: [] }));
  const form = root.get("AcroForm");
  if (!form.get("Fields").isArray()) form.put("Fields", []);
  if (!form.get("DR", "Font", "Helv").isDictionary()) {
    const fonts = form.get("DR", "Font").isDictionary() ? form.get("DR", "Font") : document.newDictionary();
    fonts.put("Helv", document.addObject({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
    if (!form.get("DR").isDictionary()) form.put("DR", {});
    form.get("DR").put("Font", fonts);
  }
  if (!form.get("DA").isString()) form.put("DA", document.newString("/Helv 0 Tf 0 g"));
  return form;
}

const DATE = "dd/mm/yyyy";

/** What a check box or a radio button looks like, on and off. */
function buttonLooks(document: Pdf, { type, box: { w, h }, choice }: FieldObject): mupdf.PDFObject {
  const round = type === "radio", r = Math.min(w, h) / 2 - 0.5, k = 0.5523, cx = w / 2, cy = h / 2;
  const circle = (size: number) => `${cx + size} ${cy} m ${cx + size} ${cy + k * size} ${cx + k * size} ${cy + size} ${cx} ${cy + size} c ${cx - k * size} ${cy + size} ${cx - size} ${cy + k * size} ${cx - size} ${cy} c ${cx - size} ${cy - k * size} ${cx - k * size} ${cy - size} ${cx} ${cy - size} c ${cx + k * size} ${cy - size} ${cx + size} ${cy - k * size} ${cx + size} ${cy} c h`;
  const frame = `q 1 g 0.3 G 1 w ${round ? circle(r) : `0.5 0.5 ${w - 1} ${h - 1} re`} B Q\n`;
  const mark = round ? `q 0 g ${circle(0.55 * r)} f Q` : `q 0 G ${0.12 * w} w 1 J 1 j ${0.2 * w} ${0.5 * h} m ${0.42 * w} ${0.24 * h} l ${0.8 * w} ${0.78 * h} l S Q`;
  const look = (content: string) => document.addStream(content, { Type: "XObject", Subtype: "Form", BBox: [0, 0, w, h], Resources: {} });
  const states = document.newDictionary(), looks = document.newDictionary();
  states.put(choice, look(frame + mark));
  states.put("Off", look(frame));
  looks.put("N", states);
  return looks;
}

/** Add a field to a page. The radio buttons of the same name go together. */
export function createField(document: Pdf, page: mupdf.PDFObject, field: FieldObject, rect: mupdf.Rect): mupdf.PDFObject {
  const fields = formOf(document).get("Fields"), { type } = field, toggles = type === "check" || type === "radio";
  const kinds: Record<FieldType, string> = { text: "Tx", date: "Tx", check: "Btn", radio: "Btn", button: "Btn", combo: "Ch", list: "Ch", signature: "Sig" };
  const widget = document.newDictionary();
  const flags = (field.required ? REQUIRED : 0) | (field.multiline ? MULTILINE : 0) | (type === "combo" ? COMBO : 0) | (type === "radio" ? RADIO | NO_OFF : 0);
  const shared: Record<string, unknown> = { FT: document.newName(kinds[type]), Ff: flags, T: document.newString(field.name) };
  const own: Record<string, unknown> = { Type: document.newName("Annot"), Subtype: document.newName("Widget"), Rect: rect, F: 4, P: page, MK: { BC: [0.3], BG: [1] }, BS: { W: 1, S: document.newName("S") } };
  if (toggles) { own.AP = buttonLooks(document, field); own.AS = document.newName("Off"); }
  else if (type === "signature") { // a frame to sign in: some viewers draw a flag over the ones that have no look
    const w = Math.abs(rect[2] - rect[0]), h = Math.abs(rect[3] - rect[1]), look = document.newDictionary();
    look.put("N", document.addStream(`0.3 G 0.5 0.5 ${w - 1} ${h - 1} re S`, { Type: document.newName("XObject"), Subtype: document.newName("Form"), BBox: [0, 0, w, h] }));
    own.AP = look;
  } else own.DA = document.newString(`/Helv ${field.size || 0} Tf 0 g`);
  if (type === "combo" || type === "list") shared.Opt = field.options.map((option) => document.newString(option));
  if (field.maxLength) shared.MaxLen = field.maxLength;
  if (type === "date") {
    const script = (name: string) => ({ S: document.newName("JavaScript"), JS: document.newString(`AFDate_${name}Ex("${DATE}");`) });
    shared.AA = { F: script("Format"), K: script("Keystroke") };
    shared.TU = document.newString(`Date, like ${DATE}`);
  }
  for (const [key, value] of Object.entries(own)) widget.put(key, value);
  const reference = document.addObject(widget);
  if (type === "radio") {
    let group: mupdf.PDFObject | undefined;
    fields.forEach((other) => { if (other.get("Kids").isArray() && nameOf(other.get("T")) === field.name) group = other; });
    if (!group) {
      const made = document.newDictionary();
      for (const [key, value] of Object.entries(shared)) made.put(key, value);
      made.put("Kids", []);
      group = document.addObject(made);
      fields.push(group);
    }
    group.get("Kids").push(reference);
    reference.put("Parent", group);
  } else {
    for (const [key, value] of Object.entries(shared)) reference.put(key, value);
    fields.push(reference);
  }
  return reference;
}

/** The dictionary that holds the name of a field, which can be above its widgets. */
export function named(widget: mupdf.PDFObject): mupdf.PDFObject {
  let object = widget;
  while (object.get("T").isNull() && object.get("Parent").isDictionary()) object = object.get("Parent");
  return object;
}

export function changeField(document: Pdf, widget: mupdf.PDFObject, before: FieldObject, after: FieldObject, rect: mupdf.Rect): void {
  const field = named(widget);
  widget.put("Rect", rect);
  if (before.name !== after.name) field.put("T", document.newString(after.name.split(".").at(-1)!));
  if (before.required !== after.required) { const flags = field.getInheritable("Ff"); field.put("Ff", ((flags.isNumber() ? flags.asNumber() : 0) & ~REQUIRED) | (after.required ? REQUIRED : 0)); }
  if (before.options.join("\n") !== after.options.join("\n")) field.put("Opt", after.options.map((option) => document.newString(option)));
}

export function removeField(document: Pdf, widget: mupdf.PDFObject): void {
  const same = (a: mupdf.PDFObject, b: mupdf.PDFObject) => a.asIndirect() === b.asIndirect();
  const without = (list: mupdf.PDFObject, gone: mupdf.PDFObject): void => { for (let index = list.length - 1; index >= 0; index--) if (same(list.get(index), gone)) list.delete(index); };
  for (let object = widget; ; ) {
    const parent = object.get("Parent"), list = parent.isDictionary() ? parent.get("Kids") : document.getTrailer().get("Root", "AcroForm", "Fields");
    if (list.isArray()) without(list, object);
    if (!parent.isDictionary() || list.length) return;
    object = parent; // it has no widget left
  }
}
