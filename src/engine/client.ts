import * as Comlink from "comlink";
import { UserError, type InputFile, type Options, type Result } from "../types";
import type { EngineApi } from "./api";

const start = () => {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  return { worker, api: Comlink.wrap<EngineApi>(worker) };
};

/** Shows pages. It is apart from the tools, so that thumbnails never wait for a long conversion. */
let viewer: Comlink.Remote<EngineApi> | undefined;
export const engine = (): Comlink.Remote<EngineApi> => (viewer ??= start().api);

/** Do something heavy in a worker of its own. Aborting stops it at once, and its memory is freed at the end. */
export async function inWorker<T>(work: (api: Comlink.Remote<EngineApi>) => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  signal?.throwIfAborted();
  const { worker, api } = start();
  const stopped = new Promise<never>((_, reject) => {
    signal?.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")));
    worker.addEventListener("error", (event) => reject(new Error(event.message)));
  });
  return Promise.race([work(api), stopped]).finally(() => worker.terminate());
}

/** Run a tool, on the page or in a worker. */
export async function runTool(id: string, files: InputFile[], options: Options, progress: (fraction: number, label?: string) => void, signal: AbortSignal): Promise<Result> {
  const { MAIN_OPS } = await import("../ops/main");
  const onMain = MAIN_OPS[id];
  if (onMain) return (await onMain())(files, options, { progress, signal });
  return inWorker((api) => api.run(id, files, options, Comlink.proxy(progress)), signal);
}

export const isUserError = (error: unknown): boolean => error instanceof UserError || (error instanceof Error && error.name === "UserError");
