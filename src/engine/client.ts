import * as Comlink from "comlink";
import { UserError, type InputFile, type Options, type Result } from "../types";
import type { EngineApi, PdfSummary } from "./api";
import type { FontNews } from "./asian-font";

const start = (name = "") => {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name });
  const says = (word: string) => new Promise<void>((resolve) => worker.addEventListener("message", ({ data }) => { if (data === word) resolve(); }));
  worker.addEventListener("message", ({ data }) => { if (typeof data.letters === "string") hear(worker, data.letters); });
  return { worker, api: Comlink.wrap<EngineApi>(worker), ready: says("ready"), lost: says("lost") };
};

/** Shows pages. It is apart from the tools, so that thumbnails never wait for a long conversion. */
let viewer: ReturnType<typeof start> | undefined;
export const engine = (): Comlink.Remote<EngineApi> => (viewer ??= watched()).api;
function watched(): ReturnType<typeof start> {
  const made = start("viewer"), { worker } = made;
  // Browsers ask for a worker after everything else: the engine lets it go first, or its files would wait for the end.
  const begun = new Promise<void>((resolve, reject) => {
    worker.addEventListener("message", () => resolve(), { once: true });
    worker.addEventListener("error", () => reject(new Error("The worker did not start")), { once: true });
  });
  const failed = begun.then(() => (coming ??= bring())).then(() => { worker.postMessage("engine"); return made.lost; }, () => {
    coming = undefined;
    worker.terminate();
  });
  return { ...made, lost: Promise.race([made.lost, failed]) };
}

/** The engine is large: it is downloaded here, while the worker gets its own files, to tell how much of it has come. The browser keeps it for the workers. */
let coming: Promise<void> | undefined;
async function bring(): Promise<void> {
  const { ok, body } = await fetch(new URL("./mupdf/mupdf-wasm.wasm", import.meta.url));
  if (!ok) throw new Error("The engine is not there");
  let got = 0;
  for (let reader = body!.getReader(), part = await reader.read(); !part.done; part = await reader.read()) {
    const share = (got += part.value.length) / Number(import.meta.env.ENGINE_BYTES);
    if (share > download.share + 0.01) tell({ share });
  }
}

/** What to tell the person who waits for the download of the engine, or of its font for Asian letters. */
export interface Download extends FontNews { state: "" | "loading" | "lost"; share: number }
export const NO_DOWNLOAD: Download = { state: "", share: 0, letters: "" };
let download = NO_DOWNLOAD, again = Promise.withResolvers<void>();
const listeners = new Set<() => void>();
function tell(next: Partial<Download>): void {
  download = { ...download, ...next };
  for (const listener of listeners) listener();
}
export const downloadNow = (): Download => download;
export function onDownload(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** Download the engine again. The files that waited for it open then. */
export function retryDownload(): void {
  viewer = undefined;
  tell({ state: "loading", share: 0 });
  again.resolve();
  again = Promise.withResolvers();
}

/** The workers that wait for the font. It is only told when it takes a while. */
const waiting = new Map<Worker, FontNews["letters"]>();
function hear(worker: Worker, letters: FontNews["letters"]): void {
  if (letters) waiting.set(worker, letters); else waiting.delete(worker);
  const show = () => tell({ letters: [...waiting.values()].at(-1) ?? "" });
  if (letters === "loading") setTimeout(show, 1000); else show();
}

/** The files that the viewer is opening or drawing, once for each piece of work. */
const atWork: string[] = [];
export const isBusy = (file: string): boolean => atWork.includes(file);

async function track<T>(file: string, work: Promise<T>): Promise<T> {
  atWork.push(file);
  return work.finally(() => atWork.splice(atWork.indexOf(file), 1));
}
async function open(file: string, bytes: Uint8Array): Promise<PdfSummary> {
  engine();
  const { api, ready, lost } = viewer!, slow = setTimeout(() => tell({ state: "loading" }), 1000);
  void ready.then(() => { clearTimeout(slow); tell({ state: "" }); });
  const summary = await Promise.race([api.open(file, bytes), lost]);
  if (summary) return summary;
  clearTimeout(slow);
  tell({ state: "lost" });
  await again.promise;
  return open(file, bytes);
}
export const openFile = (file: string, bytes: Uint8Array) => track(file, open(file, bytes));
export const drawPage = (file: string, page: number, scale: number) => track(file, engine().render(file, page, scale));

/** Stop the viewer at once, when it is stuck on a heavy file. It forgets the files it had open. */
export function restartEngine(): void {
  if (viewer) hear(viewer.worker, "");
  viewer?.worker.terminate();
  viewer = undefined;
  atWork.length = 0; // stopped work never ends
  again = Promise.withResolvers();
  tell(NO_DOWNLOAD);
}

/** Do something heavy in a worker of its own. Aborting stops it at once, and its memory is freed at the end. */
export async function inWorker<T>(work: (api: Comlink.Remote<EngineApi>) => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  signal?.throwIfAborted();
  const { worker, api, lost } = start();
  const stopped = new Promise<never>((_, reject) => {
    signal?.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")));
    void lost.then(() => reject(new UserError("The tool could not be downloaded. Check your connection, then try again.")));
    worker.addEventListener("error", (event) => reject(new Error(event.message)));
  });
  return Promise.race([work(api), stopped]).finally(() => { worker.terminate(); hear(worker, ""); });
}

/** Run a tool, on the page or in a worker. */
export async function runTool(id: string, files: InputFile[], options: Options, progress: (fraction: number, label?: string) => void, signal: AbortSignal): Promise<Result> {
  const { MAIN_OPS } = await import("../ops/main");
  const onMain = MAIN_OPS[id];
  if (onMain) return (await onMain())(files, options, { progress, signal });
  return inWorker((api) => api.run(id, files, options, Comlink.proxy(progress)), signal);
}

export const isUserError = (error: unknown): boolean => error instanceof UserError || (error instanceof Error && error.name === "UserError");
