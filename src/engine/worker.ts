// The engine takes a moment to load, and a worker loses the messages that come before it listens. They are kept here.
const early: MessageEvent[] = [];
const keep = (event: MessageEvent) => early.push(event);
addEventListener("message", keep);
/** The engine is large: the page tells how much of it has come. The browser keeps it, so that it is not downloaded again below. */
async function download(): Promise<void> {
  const { body } = await fetch(new URL("../../node_modules/mupdf/dist/mupdf-wasm.wasm", import.meta.url));
  let got = 0;
  for (let reader = body!.getReader(), part = await reader.read(); !part.done; part = await reader.read()) postMessage({ share: (got += part.value.length) / Number(import.meta.env.ENGINE_BYTES) });
}
await (self.name === "viewer" ? download() : Promise.resolve()).then(() => import("./api")).catch((error: unknown) => {
  postMessage("lost"); // the page cannot see that a download failed here
  throw error;
});
postMessage("ready");
removeEventListener("message", keep);
for (const { data } of early) dispatchEvent(new MessageEvent("message", { data }));

export {};
