import { UserError } from "../types";
import place from "./mupdf/place";

// The font of MuPDF for Chinese, Japanese and Korean is large, and most files do without it. scripts/engine-assets.ts takes it out
// of the engine, which calls `bring` when it is about to read it. MuPDF cannot wait, so the font comes while the worker stands still.
const ENGINE = new URL("./mupdf/mupdf-wasm.wasm", import.meta.url), FONT = new URL("./mupdf/asian-font.ttf", import.meta.url);
const inNode = ENGINE.protocol === "file:"; // for the tests
const readFile = (url: URL): Uint8Array<ArrayBuffer> => new Uint8Array(process.getBuiltinModule("node:fs").readFileSync(url));

/** What a worker tells the page about the font. */
export interface FontNews { letters: "" | "loading" | "lost" }
const tell = (letters: FontNews["letters"]) => postMessage({ letters } satisfies FontNews);

let anew = false; // the browser may keep something else under this address
/** The font, or null when what comes is not it. */
function download(): Uint8Array | null {
  const request = new XMLHttpRequest();
  request.open("GET", FONT, false);
  request.responseType = "arraybuffer";
  if (anew) request.setRequestHeader("Cache-Control", "no-cache");
  try {
    request.send();
  } catch (error) {
    if (error instanceof DOMException && error.name === "NetworkError") return null;
    throw error;
  }
  const bytes = new Uint8Array(request.response as ArrayBuffer);
  anew = request.status !== 200 || bytes.length !== place.size;
  return anew ? null : bytes;
}

let missing = false;
/** Stops what was made without its letters: MuPDF goes on with empty places when a font fails. */
export function checkLetters(): void {
  if (missing) throw new UserError("The letters for Chinese, Japanese and Korean could not be downloaded. Check your connection, then try again.");
}

/** A tool stops when the font does not come. The viewer waits for it: the files that it holds open must not keep pages without letters. */
function get(): Uint8Array {
  for (let tries = 0; ; tries++) {
    tell("loading");
    const bytes = download();
    if (bytes) {
      tell("");
      return bytes;
    }
    if (self.name === "viewer") {
      tell("lost");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
    } else if (tries) {
      missing = true;
      checkLetters();
    }
  }
}

const engine = inNode ? WebAssembly.compile(readFile(ENGINE)) : Promise.resolve(globalThis.engineCame).then(() => WebAssembly.compileStreaming(fetch(ENGINE)));
const settings = {
  HEAPU8: new Uint8Array(), // the memory of the engine, which it puts here
  instantiateWasm(imports: { a: Record<string, (...given: number[]) => number> }, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void): void {
    const run = imports.a[place.ask]!;
    let here = false;
    const bring = (): number => {
      if (!here) settings.HEAPU8.set(inNode ? readFile(FONT) : get(), place.address);
      here = true;
      return 0;
    };
    imports.a[place.ask] = (address, ...given) => (address ? run(address, ...given) : bring());
    void engine.then(async (module) => done(await WebAssembly.instantiate(module, imports), module));
  },
};
Object.assign(globalThis, { $libmupdf_wasm_Module: settings }); // MuPDF looks for it as soon as this file waits
await engine; // a failed download is told to those who import this file
