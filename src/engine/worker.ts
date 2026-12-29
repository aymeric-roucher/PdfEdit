// The engine takes a moment to load, and a worker loses the messages that come before it listens. They are kept here.
const early: MessageEvent[] = [];
const keep = (event: MessageEvent) => early.push(event);
addEventListener("message", keep);
// The page downloads the engine for the viewer, and says when the browser has it: asian-font.ts then takes it from there.
postMessage("begun");
if (self.name === "viewer") globalThis.engineCame = new Promise((resolve) => addEventListener("message", ({ data }) => { if (data === "engine") resolve(); }));
await import("./api").catch((error: unknown) => {
  postMessage("lost"); // the page cannot see that a download failed here
  throw error;
});
postMessage("ready");
removeEventListener("message", keep);
for (const { data } of early) dispatchEvent(new MessageEvent("message", { data }));

declare global { var engineCame: Promise<void> | undefined }
export {};
