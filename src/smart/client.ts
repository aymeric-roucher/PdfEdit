import * as Comlink from "comlink";
import type { SmartApi } from "./worker";

/** Set to 1 to stop the model that writes. */
export const stopFlag = new Int32Array(new SharedArrayBuffer(4));

let running: { worker: Worker; api: Comlink.Remote<SmartApi> } | undefined;

/** The worker of the models. It listens once its engine is loaded. */
export async function startSmart(): Promise<Comlink.Remote<SmartApi>> {
  stopSmart();
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  running = { worker, api: Comlink.wrap<SmartApi>(worker) };
  await new Promise<void>((resolve, reject) => {
    worker.addEventListener("message", ({ data }) => { if (data === "ready") resolve(); });
    worker.addEventListener("error", (event) => reject(new Error(event.message)));
  });
  return running.api;
}

/** Stop at once what is being downloaded or computed, and give the memory back. */
export function stopSmart(): void {
  running?.worker.terminate();
  running = undefined;
}
