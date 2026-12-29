import { openPdf, pdfFile, rename, savePdf, type Pdf } from "../engine/pdf";
import { forgetUnknown, isKnownMark, kindOf } from "../engine/known";
import { prune } from "../engine/structure";
import { UserError, type Op } from "../types";
import { join, latinBytes, pageContent, parseContent } from "./content";
import { COMPACT, eachPdf, entries, everyDictionary, formFields, items, plural, rootOf, type Obj } from "./objects";
import { qpdf } from "./wasm";

export const protect: Op = async (files, options, { progress }) => {
  const password = options.password as string;
  let owner = options.owner as string;
  const restricted = !options.print || !options.copy || !options.modify;
  if (!password && !owner && !restricted) throw new UserError("Write a password. To only forbid printing, copying or changes, see More options.");
  if (restricted && owner && owner === password) throw new UserError("Use two different passwords. Otherwise whoever opens the PDF can also change what is allowed.");
  // Readers cut a longer one, each in its own way, so nobody could open the file.
  for (const each of [password, owner]) if (new TextEncoder().encode(each).length > 127) throw new UserError("This password is too long. A PDF takes up to 127 letters, and fewer with accents or other alphabets.");
  const notes: string[] = [];
  if (!owner && !restricted) owner = password;
  if (!owner) {
    owner = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
    notes.push(`Your own password was made for you: ${owner} Keep it: it opens the PDF without the limits.`);
  }
  if (password) notes.push("Open it once with your password before you delete the original.");
  else notes.push("Anyone can open this PDF. Most readers respect what you forbid, but a few tools can ignore it. Only a password really protects the content.");
  const made = [];
  for (const [index, file] of files.entries()) {
    const bytes = await qpdf(file.bytes, [
      "--encrypt", `--user-password=${password}`, `--owner-password=${owner}`, "--bits=256",
      `--print=${options.print ? "full" : "none"}`, `--extract=${options.copy ? "y" : "n"}`, `--modify=${options.modify ? "all" : "none"}`, "--",
    ]);
    made.push({ ...pdfFile(rename(file.name, "-protected"), bytes), ...(password && { password }) });
    progress((index + 1) / files.length);
  }
  return { files: made, notes };
};

export const unlock: Op = async (files, _options, { progress }) => ({
  files: files.map((file, index) => {
    const pdf = openPdf(file.bytes);
    if (pdf.needsPassword()) throw new UserError(`Write the password of ${file.name} first.`);
    const bytes = savePdf(pdf, `${COMPACT},decrypt=yes`);
    pdf.destroy();
    progress((index + 1) / files.length);
    return pdfFile(rename(file.name, "-unlocked"), bytes);
  }),
});

/** Whether a part of a JPEG is needed to show it: its kind, its color profile and how Adobe programs write colors. */
function isNeeded(bytes: Uint8Array, marker: number, at: number): boolean {
  const says = (text: string) => [...text].every((char, index) => bytes[at + 4 + index] === char.charCodeAt(0));
  if (marker === 0xe0) return says("JFIF");
  if (marker === 0xe2) return says("ICC_PROFILE");
  if (marker === 0xee) return says("Adobe");
  return marker !== 0xfe && !(marker >= 0xe0 && marker <= 0xef);
}

/** A JPEG without what cameras and programs write in it and after it, or null when there is nothing. */
export function cleanJpeg(bytes: Uint8Array): Uint8Array | null {
  const kept: Uint8Array[] = [];
  let from = 0;
  let at = 2;
  while (at + 1 < bytes.length) {
    const marker = bytes[at + 1]!;
    if (bytes[at] !== 0xff || marker === 0xff || marker === 0 || (marker >= 0xd0 && marker <= 0xd7)) {
      at++; // the pixels
      continue;
    }
    if (marker === 0xd9) {
      if (!bytes.subarray(at + 2).some((byte) => ![0, 10, 13, 32].includes(byte))) break;
      return join([...kept, bytes.subarray(from, at + 2)]);
    }
    const end = at + 2 + bytes[at + 2]! * 256 + bytes[at + 3]!;
    if (!isNeeded(bytes, marker, at)) {
      kept.push(bytes.subarray(from, at));
      from = end;
    }
    at = end;
  }
  return kept.length ? join([...kept, bytes.subarray(from)]) : null;
}

/** The same for a JPEG 2000 picture, which is a row of boxes. */
function cleanJpeg2000(bytes: Uint8Array): Uint8Array | null {
  if (bytes[4] !== 0x6a || bytes[5] !== 0x50) return null; // only the pixels, without boxes
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const kept: Uint8Array[] = [];
  let dropped = false;
  for (let at = 0; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at);
    const length = size === 1 ? Number(view.getBigUint64(at + 8)) : size || bytes.length - at;
    if (length < 8) return null;
    if (["uuid", "xml ", "uinf", "jp2i"].includes(String.fromCharCode(...bytes.subarray(at + 4, at + 8)))) dropped = true;
    else kept.push(bytes.subarray(at, at + length));
    at += length;
  }
  return dropped ? join(kept) : null;
}

const isEmbedded = (filter: string): boolean => /^\/(DCTDecode|DCT|JPXDecode)$/.test(filter);
const LONG: Record<string, string> = { AHx: "ASCIIHexDecode", A85: "ASCII85Decode", LZW: "LZWDecode", Fl: "FlateDecode", RL: "RunLengthDecode" };

/** Cleans what draws a page: comments between the instructions, and the files of pictures written among them. Gives null when there was nothing. */
function cleanDrawing(pdf: Pdf, bytes: Uint8Array): { bytes: Uint8Array; comments: number; pictures: number; marks: number } | null {
  const changes: { start: number; end: number; put: Uint8Array }[] = [];
  const nothing = new Uint8Array();
  const operations = parseContent(bytes, (start, end) => changes.push({ start, end, put: nothing }));
  const comments = changes.length;
  let marks = 0;
  for (const { name, operands, start, end, data } of operations) {
    const own = operands[1];
    if ((name === "BDC" || name === "DP") && own?.startsWith("<<")) {
      const inner = parseContent(latinBytes(`${own.slice(2, -2)} X`))[0]!.operands;
      const kept = inner.flatMap((key, index) => (index % 2 || !isKnownMark(key.slice(1)) ? [] : [key, inner[index + 1]!]));
      if (kept.length === inner.length) continue;
      marks++;
      changes.push({ start, end, put: latinBytes(`${operands[0]} <<${kept.join(" ")}>> ${name}`) });
    }
    if (name !== "BI") continue;
    const pairs = new Map(Array.from({ length: operands.length >> 1 }, (_, index) => [operands[index * 2]!, operands[index * 2 + 1]!]));
    const filters = (pairs.get("/F") ?? pairs.get("/Filter") ?? "").match(/\/\w+/g) ?? [];
    if (!isEmbedded(filters.at(-1) ?? "")) continue;
    let raw = bytes.slice(data, end - 3);
    if (filters.length > 1) raw = pdf.addRawStream(raw, { Filter: filters.slice(0, -1).map((filter) => pdf.newName(LONG[filter.slice(1)] ?? filter.slice(1))) }).readStream().asUint8Array().slice();
    const cleaned = cleanJpeg(raw);
    if (!cleaned) continue;
    for (const key of ["/F", "/Filter", "/DP", "/DecodeParms", "/L", "/Length"]) pairs.delete(key);
    const head = latinBytes(`BI ${[...pairs].flat().join(" ")} /F /DCT ID `);
    changes.push({ start, end, put: join([head, cleaned, latinBytes("\nEI")]) });
  }
  if (!changes.length) return null;
  const parts: Uint8Array[] = [];
  let at = 0;
  for (const { start, end, put } of changes.sort((a, b) => a.start - b.start)) {
    if (start < at) continue; // a comment among the settings of a picture
    parts.push(bytes.subarray(at, start), put);
    at = end;
  }
  parts.push(bytes.subarray(at));
  return { bytes: join(parts), comments, marks, pictures: changes.length - comments - marks };
}

/** Cleans the file of a picture, also when it was packed a second time. */
function cleanPicture(pdf: Pdf, picture: Obj): boolean {
  const filters = picture.get("Filter").isArray() ? items(picture.get("Filter")) : [picture.get("Filter")];
  const kind = filters.at(-1)?.toString();
  const clean = kind === "/DCTDecode" || kind === "/DCT" ? cleanJpeg : kind === "/JPXDecode" ? cleanJpeg2000 : null;
  if (!clean) return false;
  let raw = picture.readRawStream().asUint8Array().slice();
  const settings = picture.get("DecodeParms");
  if (filters.length > 1) {
    const outer = pdf.addRawStream(raw, { Filter: filters.slice(0, -1), ...(settings.isArray() ? { DecodeParms: items(settings).slice(0, -1).map((each) => (each.isDictionary() ? each : {})) } : {}) });
    raw = outer.readStream().asUint8Array().slice();
  }
  const cleaned = clean(raw);
  if (!cleaned) return false;
  if (filters.length > 1) {
    picture.put("Filter", filters.at(-1));
    const own = settings.isArray() ? settings.get(filters.length - 1) : settings;
    if (own.isDictionary()) picture.put("DecodeParms", own);
    else picture.delete("DecodeParms");
  }
  picture.writeRawStream(cleaned);
  return true;
}

const RISKY = /^\/(JavaScript|Launch|SubmitForm|ImportData|Rendition|GoToE)$/;
const INFO: Record<string, string> = { Title: "title", Author: "author", Subject: "subject", Keywords: "keywords", CreationDate: "dates", ModDate: "dates", Creator: "program names", Producer: "program names" };

/** What programs and people leave in the parts of a PDF. */
const TRACES = ["Metadata", "PieceInfo", "LastModified", "Thumb"];

export const removeMetadata = eachPdf("-clean", (pdf, options) => {
  const root = rootOf(pdf);
  const removed = new Set<string>();
  const count = { pictures: 0, scripts: 0, signatures: 0, authors: 0, traces: 0, comments: 0 };
  // Files ready for the web lead to it from two places, so it is emptied too.
  const info = pdf.getTrailer().get("Info");
  for (const [key, value] of entries(info)) {
    if (value.isString() ? value.asString() : !value.isNull()) removed.add(INFO[key] ?? "other properties");
    info.delete(key);
  }
  for (const holder of [pdf.getTrailer(), root]) holder.delete("Info");
  if (root.get("Metadata").isStream()) removed.add("the description of the document");
  root.delete("Metadata");

  const files = new Set<number | Obj>();
  const addFile = (file: Obj) => { if (file.isDictionary()) files.add(file.isIndirect() ? file.asIndirect() : file); };
  if (options.attachments) {
    for (const file of Object.values(pdf.getEmbeddedFiles())) addFile(file);
    root.get("Names").delete("EmbeddedFiles");
    for (let index = 0; index < pdf.countPages(); index++) {
      const list = pdf.findPage(index).get("Annots");
      for (let at = items(list).length - 1; at >= 0; at--) {
        if (list.get(at).get("Subtype").toString() !== "/FileAttachment") continue;
        addFile(list.get(at).get("FS"));
        list.delete(at);
      }
    }
  }
  let hasXfa = false;
  if (options.scripts) {
    count.scripts += Object.keys(pdf.loadNameTree("JavaScript")).length;
    root.get("Names").delete("JavaScript");
    hasXfa = !root.get("AcroForm", "XFA").isNull();
    root.get("AcroForm").delete("XFA");
  }
  // A signature names who signed, in its certificate too, and does not count any more once the file has changed.
  for (const { field } of formFields(pdf)) {
    if (field.getInheritable("FT").toString() !== "/Sig" || !field.getInheritable("V").isDictionary()) continue;
    for (const holder of [field, field.get("Parent")]) holder.delete("V");
    count.signatures++;
  }
  if (count.signatures) root.get("AcroForm").delete("SigFlags");
  for (const key of ["Perms", "DSS"]) root.delete(key);
  // Web pages that were captured leave their addresses.
  for (const key of ["IDS", "URLS"]) if (!root.get("Names", key).isNull()) {
    root.get("Names").delete(key);
    count.traces++;
  }
  // What each part of a print run is for, such as the name of who receives it.
  for (const holder of [root, ...Array.from({ length: pdf.countPages() }, (_, index) => pdf.findPage(index))]) for (const key of ["DPartRoot", "DPart"]) if (!holder.get(key).isNull()) {
    holder.delete(key);
    count.traces++;
  }
  // Links that say only a part of their address need the rest.
  let isPartial = false;
  everyDictionary(pdf, (object) => { isPartial ||= object.get("S").toString() === "/URI" && object.get("URI").isString() && !/^[a-z][a-z\d+.-]*:/i.test(object.get("URI").asString()); });
  if (!isPartial && !root.get("URI").isNull()) {
    root.delete("URI");
    count.traces++;
  }
  // The names of the columns in the list of attached files.
  if (options.attachments && !root.get("Collection").isNull()) {
    root.delete("Collection");
    count.traces++;
  }
  count.traces += forgetUnknown(root, "root") + forgetUnknown(root.get("ViewerPreferences"), "view") + forgetUnknown(root.get("AcroForm"), "form") + forgetUnknown(pdf.getTrailer(), "end");
  for (const { field } of formFields(pdf)) for (const holder of [field, field.get("Parent")]) count.traces += forgetUnknown(holder, "comment");
  for (const settings of [root.get("OCProperties", "D"), ...items(root.get("OCProperties", "Configs"))]) if (!settings.get("Name").isNull()) {
    settings.delete("Name");
    count.traces++;
  }
  for (let index = 0; index < pdf.countPages(); index++) {
    const page = pdf.findPage(index);
    // The streams of a page are read as one, since an instruction can go on from one to the next.
    const clean = page.get("Contents").isNull() ? null : cleanDrawing(pdf, pageContent(page));
    if (!clean) continue;
    page.put("Contents", pdf.addStream(clean.bytes, {}));
    count.comments += clean.comments;
    count.pictures += clean.pictures;
    count.traces += clean.marks;
  }
  for (const thread of items(root.get("Threads"))) if (!thread.get("I").isNull()) {
    thread.delete("I");
    count.traces++;
  }

  const isRisky = (action: Obj) => action.isDictionary() && RISKY.test(action.get("S").toString());
  everyDictionary(pdf, (object) => {
    for (const key of TRACES) if (!object.get(key).isNull()) {
      object.delete(key);
      count.traces++;
    }
    if (options.attachments && !object.get("AF").isNull()) {
      for (const file of [object.get("AF"), ...items(object.get("AF"))]) addFile(file);
      object.delete("AF");
    }
    const kind = kindOf(object);
    if (kind) count.traces += forgetUnknown(object, kind);
    // What the marks in a page say of its content. Layers are in the same list.
    for (const [, mark] of entries(object.get("Properties"))) if (!/^\/OC(G|MD)$/.test(mark.get("Type").toString())) count.traces += forgetUnknown(mark, "mark");
    if (object.get("O").toString() === "/UserProperties" && object.get("P").length) {
      object.put("P", []);
      count.traces++;
    }
    if (!object.get("OutputConditionIdentifier").isNull() && !object.get("Info").isNull()) {
      object.delete("Info");
      count.traces++;
    }
    const drawings = object.isStream() && (object.get("Subtype").toString() === "/Form" || object.get("PatternType").isNumber()) ? [object] : object.get("Subtype").toString() === "/Type3" ? entries(object.get("CharProcs")).map(([, letter]) => letter) : [];
    for (const drawing of drawings) {
      const clean = drawing.isStream() ? cleanDrawing(pdf, drawing.readStream().asUint8Array().slice()) : null;
      if (!clean) continue;
      drawing.writeStream(clean.bytes);
      count.comments += clean.comments;
      count.pictures += clean.pictures;
      count.traces += clean.marks;
    }
    if (object.get("Type").toString() === "/OCG" || !object.get("OCGs").isNull()) {
      for (const [holder, key] of [[object.get("Usage"), "CreatorInfo"], [object.get("Usage"), "User"], [object.get("D"), "Creator"]] as const) if (!holder.get(key).isNull()) {
        holder.delete(key);
        count.traces++;
      }
    }
    if (object.get("Rect").isArray() && object.get("Subtype").isName()) {
      for (const key of ["M", "CreationDate"]) object.delete(key);
      const rich = object.get("RC").isString() ? object.get("RC").asString() : "", plain = rich.replace(/\s+xfa:(APIVersion|spec)\s*=\s*("[^"]*"|'[^']*')/g, "");
      if (plain !== rich) {
        object.put("RC", pdf.newString(plain));
        count.traces++;
      }
      if (object.get("T").isString() && object.get("FT").isNull() && object.get("Subtype").toString() !== "/Widget") count.authors++;
    }
    if (options.scripts) {
      if (object.get("AA").isDictionary()) {
        count.scripts += entries(object.get("AA")).length;
        object.delete("AA");
      }
      for (const key of ["A", "OpenAction", "Next"]) {
        const action = object.get(key);
        if (isRisky(action)) {
          object.delete(key);
          count.scripts++;
        }
        for (let at = items(action).length - 1; at >= 0; at--) if (isRisky(action.get(at))) {
          action.delete(at);
          count.scripts++;
        }
      }
    }
    if (object.isStream() && !object.get("Filter").isNull() && cleanPicture(pdf, object)) count.pictures++;
  });
  if (options.attachments) prune(pdf);
  const all = [
    ...removed,
    count.traces && "notes that programs left in the file",
    count.comments && "comments in the code of the pages",
    count.scripts && plural(count.scripts, "script or action", "scripts and actions"),
    hasXfa && "the XFA copy of the form",
    files.size && plural(files.size, "attached file"),
    count.signatures && `${plural(count.signatures, "digital signature")}, which no longer counted in a changed file`,
    count.pictures && `hidden data in ${plural(count.pictures, "picture")}`,
  ].filter(Boolean);
  const kept = count.authors ? ` ${plural(count.authors, "comment")} still ${count.authors > 1 ? "show" : "shows"} who wrote ${count.authors > 1 ? "them" : "it"}: use Remove annotations to delete comments.` : "";
  return `${all.length ? `Removed: ${all.join(", ")}.` : "There was nothing to remove."}${kept} Not looked at, and can still say something: the text, links and bookmarks, what pictures show and their descriptions, the names of fields, layers and colors, the insides of fonts${options.attachments ? "" : " and attached files"}, and what programs hide in ways that this tool does not know.`;
});

export const removeAnnotations = eachPdf("-clean", (pdf, options) => {
  let removed = 0;
  for (let index = 0; index < pdf.countPages(); index++) {
    const list = pdf.findPage(index).get("Annots");
    for (let at = items(list).length - 1; at >= 0; at--) {
      const kind = list.get(at).get("Subtype").toString();
      if (kind === "/Widget" || (kind === "/Link" && !options.links)) continue;
      list.delete(at);
      if (kind !== "/Popup") removed++;
    }
  }
  if (removed) prune(pdf);
  return removed ? `${plural(removed, options.links ? "annotation or link" : "annotation", options.links ? "annotations and links" : undefined)} removed.` : "There were no annotations.";
});
