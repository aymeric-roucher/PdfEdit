import { UserError, type InputFile } from "../types";
import { fontsFor, loadFont } from "./fonts";

type Progress = (fraction: number, label?: string) => void;

const FOLDER = "/engines/office/";
const megabytes = (bytes: number): number => Math.round(bytes / 1e6);

/** The Office converter comes in parts. The browser keeps each one, so that a cut download goes on where it stopped. */
async function download(progress: Progress): Promise<{ wasm: ReadableStream<Uint8Array>; data: ReadableStream<Uint8Array> }> {
  const response = await fetch(`${FOLDER}parts.json`);
  if (!response.ok) throw new Error(`The Office converter could not be found (${response.status}).`);
  const parts = (await response.json()) as Record<"soffice.wasm" | "soffice.data", { files: string[]; size: number }>;
  const cache = await caches.open("office");
  const wanted = Object.values(parts).flatMap(({ files }) => files.map((file) => FOLDER + file));
  const stored = (await cache.keys()).map(({ url }) => new URL(url).pathname);
  for (const old of stored) if (!wanted.includes(old)) await cache.delete(old);

  const total = parts["soffice.wasm"].size + parts["soffice.data"].size;
  let received = 0;
  const missing = wanted.some((url) => !stored.includes(url));
  const read = async (url: string): Promise<Blob> => {
    const kept = await cache.match(url);
    if (kept) {
      const blob = await kept.blob();
      received += blob.size;
      return blob;
    }
    const answer = await fetch(url);
    if (!answer.ok) throw new Error(`The Office converter could not be downloaded (${answer.status}).`);
    const chunks: Uint8Array[] = [];
    for await (const chunk of answer.body as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
      received += chunk.length;
      progress(received / total, `Getting the Office converter, once only: ${megabytes(received)} of ${megabytes(total)} MB`);
    }
    const blob = new Blob(chunks as BlobPart[]);
    await cache.put(url, new Response(blob));
    return blob;
  };
  const join = async (files: string[]): Promise<ReadableStream<Uint8Array>> =>
    new Blob(await Promise.all(files.map((file) => read(FOLDER + file)))).stream().pipeThrough(new DecompressionStream("gzip") as ReadableWritablePair<Uint8Array, Uint8Array<ArrayBuffer>>);
  if (missing) progress(0, `Getting the Office converter, once only: 0 of ${megabytes(total)} MB`);
  const [wasm, data] = await Promise.all([join(parts["soffice.wasm"].files), join(parts["soffice.data"].files)]);
  return { wasm, data };
}

interface Office {
  worker: Worker;
  fonts: Set<string>;
  fail?: (reason: Error) => void; // ends what it is doing
}
let office: Office | undefined;
let last: Promise<unknown> = Promise.resolve();

const covers = (present: Set<string>, needed: Set<string>): boolean => [...needed].every((file) => present.has(file));

function ask({ worker }: Office, message: object, transfer: Transferable[] = []): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    office!.fail = reject;
    worker.onmessage = ({ data }: MessageEvent<{ result: Uint8Array } | { error: string }>) => ("error" in data ? reject(new Error(data.error)) : resolve(data.result));
    worker.onerror = (event) => reject(new Error(event.message));
    worker.postMessage(message, transfer);
  });
}

function stop(reason: Error): void {
  office?.worker.terminate();
  office?.fail?.(reason);
  office = undefined;
}

/** LibreOffice finds its fonts when it starts, so more fonts need a new start. */
async function start(fonts: Set<string>, progress: Progress): Promise<Office> {
  if (office && covers(office.fonts, fonts)) return office;
  const all = new Set([...fonts, ...(office?.fonts ?? [])]);
  stop(new Error("The Office converter starts again with more fonts"));
  const [{ wasm, data }, loaded] = await Promise.all([download(progress), Promise.all([...all].map(async (file) => ({ file, bytes: await loadFont(file) })))]);
  progress(0, "Starting the Office converter");
  office = { worker: new Worker(new URL("./office-worker.ts", import.meta.url), { name: "office" }), fonts: all };
  await ask(office, { kind: "start", wasm, data, fonts: loaded }, [wasm, data]);
  return office;
}

const OPTIONS: Record<string, string> = { txt: "UTF8", csv: "44,34,76,1,,0,false,true,false,false,false,-1" };

async function convert(file: InputFile, to: string, progress: Progress, signal?: AbortSignal, fonts = new Set<string>()): Promise<Uint8Array> {
  const ready = await start(fonts, progress);
  signal?.throwIfAborted();
  progress(0, `Converting ${file.name}`);
  const extension = file.name.split(".").at(-1)!.toLowerCase();
  const result = await ask(ready, { kind: "convert", extension, bytes: file.bytes, to, options: OPTIONS[to] ?? "" }).catch((error: Error) => {
    signal?.throwIfAborted();
    // After a failure its memory cannot be trusted: the next file starts it again.
    stop(error);
    console.error(error);
    throw new UserError(`${file.name} could not be converted. It may be damaged, or protected by a password.`);
  });
  if (to !== "pdf") return result;
  // Letters of other scripts show as boxes until their fonts are there. These are heavy, so only a file that needs them gets them.
  const { engine } = await import("./client");
  const needed = new Set(fontsFor(await engine().allText(result)).filter(({ from }) => from).map(({ file }) => file));
  return covers(ready.fonts, needed) ? result : convert(file, to, progress, signal, needed);
}

/** Convert a document with LibreOffice, which stays ready for the next ones. `to` is an extension, like "pdf" or "docx". */
export function convertOffice(file: InputFile, to: string, progress: Progress, signal?: AbortSignal): Promise<Uint8Array> {
  const run = async (): Promise<Uint8Array> => {
    signal?.throwIfAborted();
    const abort = () => stop(new DOMException("Stopped", "AbortError"));
    signal?.addEventListener("abort", abort);
    return convert(file, to, progress, signal).finally(() => signal?.removeEventListener("abort", abort));
  };
  const turn = last.then(run, run);
  last = turn;
  return turn;
}
