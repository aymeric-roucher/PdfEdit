import { proxy, type Remote } from "comlink";
import type { EngineApi } from "../../engine/api";
import { inWorker, isUserError } from "../../engine/client";
import { layOut, type Scene } from "../../engine/html";
import { kindOf } from "../../engine/kind";
import { UserError, type InputFile, type Op, type Options, type OutputFile } from "../../types";
import { arePictures, extension, shorten } from "../../ui/files";
import type { Flow } from "./office/flow";
import { unzip } from "./unzip";
import type { Web } from "./web";

type Engine = Remote<EngineApi>;
const web = () => import("./web");

/** The files that the browser lays out as web pages. */
const WEB: Record<string, (file: InputFile, options: Options, api: Engine) => Promise<Web>> = {
  ...every([".html", ".htm", ".xhtml"], async (file, options) => (await web()).html(file, options)),
  ...every([".mhtml", ".mht"], async (file, options) => (await web()).mhtml(file, options)),
  ...every([".md", ".markdown"], async (file, options) => (await web()).markdown(file, options)),
  ...every([".txt", ".log", ".text", ".json"], async (file, options) => (await web()).text(file, options)),
  ...every([".csv", ".tsv"], async (file, options) => (await web()).csv(file, options)),
  ".xml": async (file, options) => (await web()).xml(file, options),
  ...every([".eml", ".msg"], async (file, options) => (await web()).email(file, options)),
  ...every([".mobi", ".azw", ".azw3", ".prc"], async (file, options) => (await web()).kindle(file, options)),
  ".fb2": async (file, options) => (await web()).fictionBook(file, options),
  ".chm": async (file, options, api) => (await web()).help(file, options, (archive) => api.unpack(archive)),
};
/** The Office documents, read here and laid out by the browser. */
const OFFICE: Record<string, (file: InputFile) => Promise<{ scenes: Scene[]; notes: string[] }>> = {
  ...every([".docx", ".docm", ".dotx", ".dotm"], async (file) => flowing((await import("./office/docx")).docx(file))),
  ...every([".doc", ".dot"], async (file) => flowing((await import("./office/doc")).doc(file))),
  ...every([".xlsx", ".xlsm", ".xltx", ".xltm", ".xls", ".xlsb", ".ods", ".ots", ".fods", ".numbers"], async (file) => flowing(await (await import("./office/sheets")).sheets(file))),
  ...every([".pptx", ".ppsx", ".pptm", ".potx", ".ppsm"], async (file) => (await import("./office/slides")).slides(file)),
  ...every([".ppt", ".pps", ".pot"], async (file) => (await import("./office/ppt")).ppt(file)),
  ...every([".odt", ".ott", ".fodt"], async (file) => flowing((await import("./office/odf")).odt(file))),
  ".rtf": async (file) => flowing((await import("./office/rtf")).rtf(file)),
  ...every([".odp", ".otp", ".fodp", ".odg", ".fodg"], async (file) => (await import("./office/odf")).odp(file)),
};
/** What to do with the files that no light program reads well. */
const REFUSED: Record<string, string> = {
  ...every([".wps", ".wpd"], "Open it in Word, Pages or Google Docs, save it as .docx, then convert it here."),
  ...every([".pages", ".key"], "Open it in Pages or Keynote, on a Mac, an iPhone or iCloud.com, and choose Export to PDF."),
  ".pub": "Open it in Publisher and save it as PDF.",
  ...every([".vsd", ".vsdx"], "Open it in Visio and save it as PDF."),
  ...every([".hwp", ".hwpx"], "Open it in Hangul and save it as .docx or PDF."),
};
const flowing = async (flow: Flow): Promise<{ scenes: Scene[]; notes: string[] }> => ({ scenes: await (await import("./office/flow")).flowScenes(flow), notes: flow.notes });

/** The files that MuPDF, Ghostscript and others draw in a worker. */
const DRAWN = [
  ".pdf", ".jpg", ".jpeg", ".jfif", ".png", ".webp", ".heic", ".heif", ".avif", ".tif", ".tiff", ".gif", ".bmp", ".svg", ".psd", ".ico", ".jp2", ".jpx", ".j2k", ".epub",
  ".cbz", ".cbr", ".cb7", ".cbt", ".ps", ".eps", ".ai", ".dxf", ".dwg", ".djvu", ".djv", ".xps", ".oxps", ".dcm", ".dicom",
];

function every<T>(kinds: string[], value: T): Record<string, T> {
  return Object.fromEntries(kinds.map((kind) => [kind, value]));
}

async function draw(scenes: Scene[], api: Engine, notes: string[]): Promise<Uint8Array> {
  const { bytes, missing, unread } = await api.drawScenes(scenes);
  if (missing.length) notes.push(`No font here has these letters, so they are left blank: ${missing.slice(0, 20).join(" ")}${missing.length > 20 ? "..." : ""}`);
  if (unread) notes.push(unread === 1 ? "One drawing in it cannot be read, and is missing." : `${unread} drawings in it cannot be read, and are missing.`);
  return bytes;
}

async function drawWeb({ pages, paper }: Web, api: Engine, notes: string[]): Promise<Uint8Array> {
  const scenes: Scene[] = [];
  for (const { html, title } of pages) {
    const scene = await layOut(html, paper);
    if (title && !scene.headings.length) scene.headings.push({ title, level: 1, y: 0 });
    scenes.push(scene);
  }
  return draw(scenes, api, notes);
}

async function convert(file: InputFile, options: Options, api: Engine, notes: string[]): Promise<Uint8Array> {
  if (!file.bytes.length) throw new UserError("This file is empty.");
  const kind = kindOf(file);
  if (DRAWN.includes(kind)) {
    const drawn = await api.toPdf(file, options);
    notes.push(...drawn.notes);
    return drawn.bytes;
  }
  const office = OFFICE[kind];
  if (office) {
    const { scenes, notes: own } = await office(file);
    const replaced = new Set(scenes.flatMap((scene) => [...scene.replaced, ...(scene.under?.replaced ?? [])]));
    notes.push(...own);
    if (replaced.size) notes.push(`These fonts are replaced by similar ones, so lines may end at another word: ${[...replaced].join(", ")}.`);
    return draw(scenes, api, notes);
  }
  const refused = REFUSED[kind];
  if (refused) {
    // Older files of Pages and Keynote carry a PDF of all their pages.
    const preview = file.bytes[0] === 0x50 ? unzip(file, { filter: ({ name }) => name === "QuickLook/Preview.pdf" })["QuickLook/Preview.pdf"] : undefined;
    if (preview) return preview;
    throw new UserError(`${file.name}: ${kind} files cannot be read here. ${refused}`);
  }
  const read = WEB[kind];
  if (!read) throw new UserError(`${file.name} cannot be turned into PDF: ${kind ? `${shown(kind)} files are` : "a file without an extension is"} not known here.`);
  const made = await read(file, options, api);
  notes.push(...(made.notes ?? []));
  return drawWeb(made, api, notes);
}

/** What was said while converting many files. */
interface Said { notes: string[]; failed: string[] }
/** Names as they are shown: not too long, and without the invisible marks that turn letters around. */
const shown = (name: string): string => shorten(name.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ""));
const tidy = (file: InputFile, words: string): string => words.replaceAll(file.name, () => shown(file.name));
const about = (file: InputFile, words: string): string => (words.includes(file.name) ? tidy(file, words) : `${shown(file.name)}: ${words}`);

/** Convert each file. One that is damaged or refused does not stop the others: it is named with its reason. */
async function convertEach<T>(files: InputFile[], said: Said, work: (file: InputFile, notes: string[], index: number) => Promise<T>): Promise<T[]> {
  const made: T[] = [];
  for (const [index, file] of files.entries()) {
    const notes: string[] = [];
    try {
      made.push(await work(file, notes, index));
    } catch (error) {
      if (!isUserError(error)) throw error;
      if (files.length === 1) throw new UserError(tidy(file, (error as Error).message));
      said.failed.push(about(file, (error as Error).message));
    }
    said.notes.push(...notes.map((note) => (files.length > 1 ? about : tidy)(file, note)));
  }
  if (!made.length) throw new UserError(`None of these files could be converted. ${said.failed.join(" ")}`);
  return made;
}

const pdfOf = (name: string, bytes: Uint8Array): OutputFile => ({ name: `${name}.pdf`, bytes, type: "application/pdf" });
const nameOf = (file: InputFile): string => file.name.replace(/\.[^.]+$/, "").split("/").at(-1)!;

async function join(pdfs: OutputFile[], name: string, api: Engine, outline: boolean): Promise<OutputFile> {
  if (pdfs.length === 1) return { ...pdfs[0]!, name: `${name}.pdf` };
  return { ...(await api.run("merge-pdf", pdfs, { outline }, proxy(() => {}))).files[0]!, name: `${name}.pdf` };
}

/** All that a ZIP holds, one after the other in one PDF. */
async function archive(file: InputFile, options: Options, api: Engine, said: Said): Promise<OutputFile> {
  const inside = Object.entries(unzip(file)).map(([name, bytes]) => ({ name, bytes }))
    .filter(({ name }) => !name.endsWith("/") && !/(^|\/)(\.|__MACOSX|Thumbs\.db)/i.test(name)).sort((one, other) => one.name.localeCompare(other.name, undefined, { numeric: true }));
  const known = inside.filter((one) => [...DRAWN, ...Object.keys(WEB), ...Object.keys(OFFICE)].includes(kindOf(one)));
  const others = inside.filter((one) => !known.includes(one));
  if (!known.length) throw new UserError(`${file.name} has no file that can be turned into PDF.`);
  if (others.length) said.failed.push(`Left out, since they cannot be turned into PDF here: ${others.map(({ name }) => shown(name)).join(", ")}.`);
  return join(await convertEach(known, said, async (one, notes) => pdfOf(nameOf(one), await convert(one, options, api, notes))), nameOf(file), api, true);
}

/** One PDF for each file, or one for all when `together` is chosen. */
const convertAll = (mode?: "html"): Op => (files, options, { progress, signal }) => inWorker(async (api) => {
  const said: Said = { notes: [], failed: [] };
  const made = await convertEach(files, said, async (file, notes, index) => {
    signal?.throwIfAborted();
    progress(index / files.length, files.length > 1 ? `File ${index + 1} of ${files.length}` : undefined);
    if (extension(file.name) !== ".zip") return pdfOf(nameOf(file), await convert(file, options, api, notes));
    if (mode !== "html") return archive(file, options, api, said);
    const site = await (await web()).html(file, options);
    notes.push(...site.notes!);
    return pdfOf(nameOf(file), await drawWeb(site, api, notes));
  });
  return { files: options.together ? [await join(made, made.length < 2 ? nameOf(files[0]!) : arePictures(files) ? "pictures" : "documents", api, !arePictures(files))] : made, notes: said.notes, warnings: said.failed };
}, signal);

export const toPdf = convertAll();
export const htmlToPdf = convertAll("html");

export const webPageToPdf: Op = (_files, options, { progress, signal }) => inWorker(async (api) => {
  progress(0, "Reading the page");
  const { webPage } = await web();
  const page = await webPage(String(options.url).trim(), options);
  const notes = page.notes ?? [];
  return { files: [pdfOf(page.name, await drawWeb(page, api, notes))], notes };
}, signal);
