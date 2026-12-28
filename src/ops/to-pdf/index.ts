import { proxy, type Remote } from "comlink";
import { unzipSync } from "fflate";
import type { EngineApi } from "../../engine/api";
import { inWorker } from "../../engine/client";
import { layOut, type Scene } from "../../engine/html";
import { UserError, type InputFile, type Op, type Options, type OutputFile } from "../../types";
import { extension } from "../../ui/files";
import type { Flow } from "./office/flow";
import type { Web } from "./web";

type Engine = Remote<EngineApi>;
const web = () => import("./web");

/** The files that the browser lays out as web pages. */
const WEB: Record<string, (file: InputFile, options: Options, api: Engine) => Promise<Web>> = {
  ...every([".html", ".htm", ".xhtml"], async (file, options) => (await web()).html(file, options)),
  ...every([".mhtml", ".mht"], async (file, options) => (await web()).mhtml(file, options)),
  ...every([".md", ".markdown"], async (file, options) => (await web()).markdown(file, options)),
  ...every([".txt", ".log", ".text"], async (file, options) => (await web()).text(file, options)),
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
  ...every([".xlsx", ".xlsm", ".xltx", ".xls", ".xlsb", ".ods", ".fods", ".ots", ".numbers"], async (file) => flowing(await (await import("./office/sheets")).sheets(file))),
  ...every([".pptx", ".ppsx", ".pptm", ".potx", ".ppsm"], async (file) => (await import("./office/slides")).slides(file)),
  ...every([".odt", ".ott", ".fodt"], async (file) => flowing((await import("./office/odf")).odt(file))),
  ".rtf": async (file) => flowing((await import("./office/rtf")).rtf(file)),
  ...every([".odp", ".otp", ".fodp", ".odg", ".fodg"], async (file) => (await import("./office/odf")).odp(file)),
};
const flowing = async (flow: Flow): Promise<{ scenes: Scene[]; notes: string[] }> => ({ scenes: await (await import("./office/flow")).flowScenes(flow), notes: flow.notes });

/** The files that MuPDF, Ghostscript and others draw in a worker. */
const DRAWN = [
  ".pdf", ".jpg", ".jpeg", ".jfif", ".png", ".webp", ".heic", ".heif", ".avif", ".tif", ".tiff", ".gif", ".bmp", ".svg", ".psd", ".epub",
  ".cbz", ".cbr", ".cb7", ".cbt", ".ps", ".eps", ".ai", ".dxf", ".dwg", ".djvu", ".djv", ".xps", ".oxps", ".dcm", ".dicom",
];

function every<T>(kinds: string[], value: T): Record<string, T> {
  return Object.fromEntries(kinds.map((kind) => [kind, value]));
}

async function drawWeb({ pages, paper }: Web, api: Engine): Promise<Uint8Array> {
  const scenes: Scene[] = [];
  for (const { html, title } of pages) {
    const scene = await layOut(html, paper);
    if (title && !scene.headings.length) scene.headings.push({ title, level: 1, y: 0 });
    scenes.push(scene);
  }
  return api.drawScenes(scenes);
}

async function convert(file: InputFile, options: Options, api: Engine, notes: string[]): Promise<Uint8Array> {
  const kind = extension(file.name);
  if (DRAWN.includes(kind)) return api.toPdf(file, options);
  const office = OFFICE[kind];
  if (office) {
    const { scenes, notes: own } = await office(file);
    notes.push(...own);
    return api.drawScenes(scenes);
  }
  const read = WEB[kind];
  if (!read) throw new UserError(`${file.name} cannot be turned into PDF: ${kind ? `${kind} files are` : "a file without an extension is"} not known here.`);
  const made = await read(file, options, api);
  notes.push(...(made.notes ?? []));
  return drawWeb(made, api);
}

const pdfOf = (name: string, bytes: Uint8Array): OutputFile => ({ name: `${name}.pdf`, bytes, type: "application/pdf" });
const nameOf = (file: InputFile): string => file.name.replace(/\.[^.]+$/, "").split("/").at(-1)!;

async function join(pdfs: OutputFile[], name: string, api: Engine, outline: boolean): Promise<OutputFile> {
  if (pdfs.length === 1) return { ...pdfs[0]!, name: `${name}.pdf` };
  return { ...(await api.run("merge-pdf", pdfs, { outline }, proxy(() => {}))).files[0]!, name: `${name}.pdf` };
}

/** All that a ZIP holds, one after the other in one PDF. */
async function archive(file: InputFile, options: Options, api: Engine, notes: string[]): Promise<OutputFile> {
  const inside = Object.entries(unzipSync(file.bytes)).map(([name, bytes]) => ({ name, bytes }))
    .filter(({ name }) => !name.endsWith("/") && !/(^|\/)(\.|__MACOSX|Thumbs\.db)/i.test(name)).sort((one, other) => one.name.localeCompare(other.name, undefined, { numeric: true }));
  const known = inside.filter(({ name }) => [...DRAWN, ...Object.keys(WEB), ...Object.keys(OFFICE)].includes(extension(name)));
  const others = inside.filter((one) => !known.includes(one));
  if (!known.length) throw new UserError(`${file.name} has no file that can be turned into PDF.`);
  if (others.length) notes.push(`Left out, since they cannot be turned into PDF here: ${others.map(({ name }) => name).join(", ")}.`);
  const pdfs = [];
  for (const one of known) pdfs.push(pdfOf(nameOf(one), await convert(one, options, api, notes)));
  return join(pdfs, nameOf(file), api, true);
}

/** One PDF for each file, or one for all when `together` is chosen. */
const convertAll = (mode?: "html"): Op => (files, options, { progress, signal }) => inWorker(async (api) => {
  const notes: string[] = [];
  const made: OutputFile[] = [];
  for (const [index, file] of files.entries()) {
    progress(index / files.length, files.length > 1 ? `File ${index + 1} of ${files.length}` : undefined);
    if (extension(file.name) !== ".zip") made.push(pdfOf(nameOf(file), await convert(file, options, api, notes)));
    else if (mode === "html") {
      const site = await (await web()).html(file, options);
      notes.push(...site.notes!);
      made.push(pdfOf(nameOf(file), await drawWeb(site, api)));
    } else made.push(await archive(file, options, api, notes));
    signal?.throwIfAborted();
  }
  return { files: options.together ? [await join(made, made.length > 1 ? "pictures" : nameOf(files[0]!), api, false)] : made, notes };
}, signal);

export const toPdf = convertAll();
export const htmlToPdf = convertAll("html");

export const webPageToPdf: Op = (_files, options, { progress, signal }) => inWorker(async (api) => {
  progress(0, "Reading the page");
  const { webPage } = await web();
  const page = await webPage(String(options.url).trim(), options);
  return { files: [pdfOf(page.name, await drawWeb(page, api))], notes: page.notes ?? [] };
}, signal);
