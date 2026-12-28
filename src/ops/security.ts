import { openPdf, pdfFile, rename, savePdf } from "../engine/pdf";
import { UserError, type Op } from "../types";
import { join } from "./content";
import { COMPACT, eachPdf, entries, items, plural, rootOf, type Obj } from "./objects";
import { qpdf } from "./wasm";

export const protect: Op = async (files, options, { progress }) => {
  const password = options.password as string;
  let owner = options.owner as string;
  const restricted = !options.print || !options.copy || !options.modify;
  if (!password && !owner && !restricted) throw new UserError("Write a password, or choose something to forbid.");
  if (restricted && owner && owner === password) throw new UserError("Use two different passwords. Otherwise whoever opens the PDF can also change what is allowed.");
  const notes: string[] = [];
  if (!owner && !restricted) owner = password;
  if (!owner) {
    owner = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
    notes.push(`The password to change permissions was chosen for you: ${owner} Keep it if you may want to change them later.`);
  }
  if (!password) notes.push("Anyone can open this PDF. Most readers respect what you forbid, but a few tools can ignore it. Only a password to open really protects the content.");
  const made = [];
  for (const [index, file] of files.entries()) {
    const bytes = await qpdf(file.bytes, [
      "--encrypt", `--user-password=${password}`, `--owner-password=${owner}`, "--bits=256",
      `--print=${options.print ? "full" : "none"}`, `--extract=${options.copy ? "y" : "n"}`, `--modify=${options.modify ? "all" : "none"}`, "--",
    ]);
    made.push(pdfFile(rename(file.name, "-protected"), bytes));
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

const EXIF = new Set([0xe1, 0xed, 0xfe]); // camera and place, press information, comments

/** A JPEG without what cameras and programs write in it, or null when there is nothing. */
function cleanJpeg(bytes: Uint8Array): Uint8Array | null {
  const kept: Uint8Array[] = [];
  let from = 0;
  let at = 2;
  while (bytes[at] === 0xff && bytes[at + 1] !== 0xda && at + 4 < bytes.length) {
    const end = at + 2 + bytes[at + 2]! * 256 + bytes[at + 3]!;
    if (EXIF.has(bytes[at + 1]!)) {
      kept.push(bytes.subarray(from, at));
      from = end;
    }
    at = end;
  }
  return kept.length ? join([...kept, bytes.subarray(from)]) : null;
}

const RISKY = /^\/(JavaScript|Launch|SubmitForm|ImportData|Rendition|GoToE)$/;

export const removeMetadata = eachPdf("-clean", (pdf, options) => {
  const root = rootOf(pdf);
  const count = { pictures: 0, scripts: 0, attachments: 0, authors: 0 };
  // Files ready for the web lead to it from two places, so it is emptied too.
  const info = pdf.getTrailer().get("Info");
  for (const [key] of entries(info)) info.delete(key);
  for (const holder of [pdf.getTrailer(), root]) holder.delete("Info");
  if (options.attachments) {
    count.attachments += Object.keys(pdf.getEmbeddedFiles()).length;
    root.get("Names").delete("EmbeddedFiles");
    for (let index = 0; index < pdf.countPages(); index++) {
      const list = pdf.findPage(index).get("Annots");
      for (let at = items(list).length - 1; at >= 0; at--) {
        if (list.get(at).get("Subtype").toString() !== "/FileAttachment") continue;
        list.delete(at);
        count.attachments++;
      }
    }
  }
  if (options.scripts) {
    const scripts = root.get("Names", "JavaScript");
    if (!scripts.isNull()) count.scripts++;
    root.get("Names").delete("JavaScript");
    root.get("AcroForm").delete("XFA");
  }
  const dropActions = (holder: Obj, keys: string[]) => {
    if (!holder.get("AA").isNull()) count.scripts++;
    holder.delete("AA");
    for (const key of keys) {
      const action = holder.get(key);
      if (!action.isDictionary()) continue;
      if (RISKY.test(action.get("S").toString())) {
        holder.delete(key);
        count.scripts++;
      } else dropActions(action, ["Next"]);
    }
  };
  for (let number = 1; number < pdf.countObjects(); number++) {
    const object = pdf.newIndirect(number);
    if (!object.isDictionary()) continue;
    for (const key of ["Metadata", "PieceInfo", "LastModified", "Thumb", ...(options.attachments ? ["AF"] : [])]) object.delete(key);
    if (!object.get("Subtype").isNull() && object.get("Rect").isArray()) {
      for (const key of ["M", "CreationDate"]) object.delete(key);
      if (object.get("T").isString() && object.get("FT").isNull() && object.get("Subtype").toString() !== "/Widget") count.authors++;
    }
    if (options.scripts) dropActions(object, ["A", "OpenAction"]);
    if (object.isStream() && object.get("Filter").toString() === "/DCTDecode") {
      const clean = cleanJpeg(object.readRawStream().asUint8Array());
      if (clean) {
        object.writeRawStream(clean);
        count.pictures++;
      }
    }
  }
  const more = [
    count.scripts && plural(count.scripts, "script or action", "scripts and actions"),
    count.attachments && plural(count.attachments, "attached file"),
    count.pictures && `camera data in ${plural(count.pictures, "picture")}`,
  ].filter(Boolean);
  const kept = count.authors ? ` ${plural(count.authors, "comment")} still ${count.authors > 1 ? "show" : "shows"} who wrote ${count.authors > 1 ? "them" : "it"}: use Remove annotations to delete comments.` : "";
  return `Removed: author, title, dates and program names${more.length ? `, ${more.join(", ")}` : ""}.${kept}`;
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
  return removed ? `${plural(removed, options.links ? "annotation or link" : "annotation", options.links ? "annotations and links" : undefined)} removed.` : "There were no annotations.";
});
