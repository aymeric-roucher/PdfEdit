// The engine takes a moment to load, and a worker loses the messages that come before it listens. They are kept here.
const early: MessageEvent[] = [];
const keep = (event: MessageEvent) => early.push(event);
addEventListener("message", keep);
await import("./api").catch((error: unknown) => {
  postMessage("lost"); // the page cannot see that a download failed here
  throw error;
});
postMessage("ready");
removeEventListener("message", keep);
for (const { data } of early) dispatchEvent(new MessageEvent("message", { data }));

export {};
