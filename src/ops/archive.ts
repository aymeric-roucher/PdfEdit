import { pagesOf } from "../engine/edit-types";
import { openPdf, pdfFile, rename, savePdf, type Pdf } from "../engine/pdf";
import type { Op, Result } from "../types";
import { carryOver, isTagged, shortenTitles, TAGS_LOST } from "./carry";
import { KEEP } from "./colors";
import { changedPages, keepLetters } from "./letters";
import { entries, everyDictionary, formFields, items, rootOf, type Obj } from "./objects";
import { ghostscript } from "./wasm";

const isName = (value: Obj, ...names: string[]): boolean => value.isName() && names.includes(value.asName());

export function metadataOf(pdf: Pdf): string {
  const stream = rootOf(pdf).get("Metadata");
  return stream.isStream() ? stream.readStream().asString() : "";
}

/** "2b", from what the file says of itself, or nothing. */
export function claimedLevel(pdf: Pdf): string {
  const text = metadataOf(pdf);
  const read = (key: string) => new RegExp(`pdfaid:${key}(?:>|=["'])\\s*(\\w+)`).exec(text)?.[1] ?? "";
  return read("part") + read("conformance").toLowerCase();
}

export interface FontFact { name: string; kind: string; embedded: boolean }

export function fontsOf(pdf: Pdf): FontFact[] {
  const found = new Map<string, FontFact>();
  everyDictionary(pdf, (font) => {
    if (!isName(font.get("Type"), "Font") || !font.get("Subtype").isName()) return;
    const kind = font.get("Subtype").asName();
    if (kind.startsWith("CIDFont")) return;
    const descriptor = (kind === "Type0" ? font.get("DescendantFonts", 0) : font).get("FontDescriptor");
    const embedded = kind === "Type3" || ["FontFile", "FontFile2", "FontFile3"].some((key) => !descriptor.get(key).isNull());
    const name = font.get("BaseFont").isName() ? font.get("BaseFont").asName().replace(/^[A-Z]{6}\+/, "") : "Unnamed";
    found.set(`${name} ${embedded}`, { name, embedded, kind: { Type0: "Unicode", Type1: "Type 1", MMType1: "Type 1", TrueType: "TrueType", Type3: "drawn in the PDF" }[kind] ?? kind });
  });
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const FORBIDDEN_ACTIONS = ["JavaScript", "Launch", "Sound", "Movie", "ResetForm", "ImportData", "Hide", "SetOCGState", "Rendition", "Trans", "GoTo3DView"];
const FORBIDDEN_ANNOTATIONS = ["Movie", "Sound", "Screen", "3D", "RichMedia", "FileAttachment"];

/** Whether a color profile really is one, from its first 128 bytes, which say what it is for. */
function profileProblem(stream: Obj, part: number): string | undefined {
  const bytes = stream.readStream().asUint8Array().slice();
  const word = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 132 || word(36) !== "acsp" || new DataView(bytes.buffer).getUint32(0) !== bytes.length) return "What is given as a color profile is not one";
  const colors = { "GRAY": 1, "RGB ": 3, "CMYK": 4 }[word(16)];
  if (!colors || colors !== stream.get("N").asNumber()) return "The color profile is for other colors than it says";
  if (!["mntr", "prtr"].includes(word(12))) return "The color profile is not for a screen or a printer";
  return bytes[8]! > (part === 1 ? 2 : 4) ? "The color profile is too recent for this version of PDF/A" : undefined;
}

/** What commonly keeps a PDF from being PDF/A, for one part of the standard. Each problem is said once. */
export function archiveChecks(pdf: Pdf, part: number): [name: string, problem: string][] {
  const root = rootOf(pdf);
  const trailer = pdf.getTrailer();
  const problems = { transparency: new Set<string>(), actions: new Set<string>(), annotations: new Set<string>(), streams: new Set<string>() };
  everyDictionary(pdf, (object) => {
    if (part === 1) {
      if (object.get("SMask").isDictionary()) problems.transparency.add("soft masks");
      if (isName(object.get("Group", "S"), "Transparency")) problems.transparency.add("transparency groups");
      for (const key of ["ca", "CA"]) if (object.get(key).isNumber() && object.get(key).asNumber() < 1 && !object.get("Subtype").isName()) problems.transparency.add("see-through drawings");
    }
    for (const action of [object, object.get("A"), object.get("OpenAction")]) if (action.isDictionary() && action.get("P").isNull() && isName(action.get("S"), ...FORBIDDEN_ACTIONS)) problems.actions.add(action.get("S").asName());
    if (!object.get("AA").isNull()) problems.actions.add("automatic actions");
    if (object.get("Rect").isArray() && object.get("Subtype").isName()) {
      const kind = object.get("Subtype").asName();
      const [left, bottom, right, top] = items(object.get("Rect")).map((value) => value.asNumber());
      if (FORBIDDEN_ANNOTATIONS.includes(kind) && !(kind === "FileAttachment" && part === 3)) problems.annotations.add(kind);
      if (!["Link", "Popup"].includes(kind) && object.get("AP", "N").isNull() && left !== right && bottom !== top) problems.annotations.add(`${kind} without a fixed look`);
      if (kind !== "Popup" && !(object.get("F").isNumber() && object.get("F").asNumber() & 4)) problems.annotations.add(`${kind} that does not print`);
    }
    if (object.isStream()) {
      const filters = object.get("Filter").toString();
      if (/LZWDecode/.test(filters)) problems.streams.add("LZW compression");
      if (/Crypt/.test(filters)) problems.streams.add("encryption");
      if (part === 1 && /JPXDecode/.test(filters)) problems.streams.add("JPEG 2000 pictures");
      if (!object.get("F").isNull() && !object.get("Length").isNull() && object.get("F").isString()) problems.streams.add("content kept in other files");
      if (isName(object.get("Subtype"), "PS")) problems.streams.add("PostScript");
    }
  });
  const loose = fontsOf(pdf).filter((font) => !font.embedded).map((font) => font.name);
  const intents = items(root.get("OutputIntents")).filter((intent) => isName(intent.get("S"), "GTS_PDFA1") && intent.get("DestOutputProfile").isStream());
  const falseProfile = intents.map((intent) => profileProblem(intent.get("DestOutputProfile"), part)).find((problem) => problem);
  const attached = Object.keys(pdf.getEmbeddedFiles()).length;
  const list = (set: Set<string>) => [...set].join(", ");
  return [
    ["Says which version it follows", claimedLevel(pdf) ? "" : "The metadata does not say PDF/A"],
    ["Metadata", metadataOf(pdf) ? "" : "Missing"],
    ["Color profile", intents.length ? falseProfile ?? "" : "No output intent, so colors may look different elsewhere"],
    ["Fonts inside the file", loose.length ? `Missing: ${loose.join(", ")}` : ""],
    ["No password", trailer.get("Encrypt").isNull() ? "" : "The PDF is encrypted"],
    ["File identifier", trailer.get("ID").isArray() ? "" : "Missing"],
    ["No scripts or forbidden actions", list(problems.actions)],
    ["Annotations", list(problems.annotations)],
    ["Compression and content", list(problems.streams)],
    ["Transparency", problems.transparency.size ? `Not allowed in PDF/A-1: ${list(problems.transparency)}` : ""],
    ["Attached files", attached && part === 1 ? "Not allowed in PDF/A-1" : attached && part === 2 ? "Only allowed if they are PDF/A themselves, which was not checked" : ""],
    ["Layers", part === 1 && !root.get("OCProperties").isNull() ? "Not allowed in PDF/A-1" : ""],
    ["Form", isName(root.get("AcroForm", "XFA"), "") || !root.get("AcroForm", "XFA").isNull() ? "Uses XFA" : root.get("AcroForm", "NeedAppearances").toString() === "true" ? "Relies on the reader to draw its fields" : ""],
  ];
}

export const checkArchive: Op = async (files) => {
  const report: Result["report"] = files.map((file) => {
    const pdf = openPdf(file.bytes);
    const claimed = claimedLevel(pdf);
    const checks = archiveChecks(pdf, Number(claimed[0] ?? 2));
    const wrong = checks.filter(([, problem]) => problem).length;
    pdf.destroy();
    const verdict = !claimed ? "Not PDF/A" : wrong ? `Says it is PDF/A-${claimed}, but has problems` : `Says it is PDF/A-${claimed}, and no common problem was found`;
    return { title: file.name, rows: [["Result", verdict], ...checks.map(([name, problem]): [string, string] => [name, problem || "Fine"])] };
  });
  return { files: [], report, notes: ["This looks for the most common problems. It is not a full validation: for a legal archive, use a certified validator such as veraPDF."] };
};

const DEFINITION = (part: string) => `
[/_objdef {profile} /type /stream /OBJ pdfmark
[{profile} << /N 3 >> /PUT pdfmark
[{profile} (%rom%iccprofiles/srgb.icc) (r) file /PUT pdfmark
[/_objdef {intent} /type /dict /OBJ pdfmark
[{intent} << /Type /OutputIntent /S /GTS_PDFA1 /DestOutputProfile {profile} /OutputConditionIdentifier (sRGB) /Info (sRGB) >> /PUT pdfmark
[{Catalog} << /OutputIntents [{intent}] >> /PUT pdfmark
% PDF/A-${part}
`;

export const toArchive: Op = async (files, options, { progress }) => {
  const part = options.level as string;
  const made = [];
  const notes = new Set<string>();
  for (const [index, file] of files.entries()) {
    const pdf = openPdf(file.bytes);
    if (formFields(pdf).length) notes.add("Form fields became part of the page, so that they always look the same.");
    if (Object.keys(pdf.getEmbeddedFiles()).length || entries(rootOf(pdf).get("Names", "EmbeddedFiles")).length) notes.add("Attached files were left out.");
    if (isTagged(pdf)) notes.add(TAGS_LOST);
    shortenTitles(pdf);
    pdf.bake(true, true);
    const result = openPdf(await ghostscript(savePdf(pdf, "garbage=2,decrypt=yes"), [
      ...KEEP, `-dPDFA=${part}`, "-dPDFACompatibilityPolicy=1", "-sColorConversionStrategy=RGB", "-dProcessColorModel=/DeviceRGB", "/definition.ps", "/input",
    ], { "/definition.ps": DEFINITION(part) }));
    keepLetters(pdf, result);
    const bytes = carryOver(pdf, result);
    result.destroy();
    const saved = openPdf(bytes);
    const changed = changedPages(pdf, saved);
    pdf.destroy();
    if (changed.length) notes.add(`${file.name}: some letters of ${pagesOf(changed)} look the same, but searching for them or copying them may give others.`);
    const problems = archiveChecks(saved, Number(part)).filter(([, problem]) => problem);
    saved.destroy();
    for (const [name, problem] of problems) notes.add(`${file.name} still has a problem. ${name}: ${problem}.`);
    made.push(pdfFile(rename(file.name, "-pdfa"), bytes));
    progress((index + 1) / files.length);
  }
  if (![...notes].some((note) => note.includes("still has a problem"))) notes.add("The structure of the result was checked for the common problems of PDF/A, and has none. For a legal archive, confirm it with a certified validator such as veraPDF.");
  return { files: made, notes: [...notes] };
};
