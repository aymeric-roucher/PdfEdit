// Runs LibreOffice. This is a classic worker, since LibreOffice starts its own threads with importScripts: it cannot import anything.

interface OfficeModule {
  HEAPU8: Uint8Array;
  ENV: Record<string, string>;
  FS: { writeFile(path: string, data: Uint8Array): void; readFile(path: string): Uint8Array; unlink(path: string): void };
  _malloc(size: number): number;
  _free(pointer: number): void;
  _libreofficekit_hook(path: number): number;
  _lok_enableSyncEvents(): void;
  _lok_getError(office: number): number;
  _lok_documentLoadWithOptions(office: number, url: number, options: number): number;
  _lok_documentSaveAs(document: number, url: number, format: number, options: number): number;
  _lok_documentDestroy(document: number): void;
  UTF8ToString(pointer: number): string;
}
type FromPage =
  | { kind: "start"; wasm: ReadableStream<Uint8Array>; data: ReadableStream<Uint8Array>; fonts: { file: string; bytes: Uint8Array }[] }
  | { kind: "convert"; extension: string; bytes: Uint8Array; to: string; options: string };

const page = self as unknown as DedicatedWorkerGlobalScope & { Module: object };
let office = 0;

/** Call a function of LibreOffice, giving it texts as C strings. */
function call(run: (...pointers: number[]) => number, ...texts: string[]): number {
  const module = page.Module as OfficeModule;
  const pointers = texts.map((text) => {
    const bytes = new TextEncoder().encode(`${text}\0`);
    const pointer = module._malloc(bytes.length);
    module.HEAPU8.set(bytes, pointer);
    return pointer;
  });
  const result = run(...pointers);
  for (const pointer of pointers) module._free(pointer);
  return result;
}

async function start({ wasm, data, fonts }: Extract<FromPage, { kind: "start" }>): Promise<void> {
  const [compiled, files] = await Promise.all([
    WebAssembly.compileStreaming(new Response(wasm, { headers: { "Content-Type": "application/wasm" } })),
    new Response(data).arrayBuffer(),
  ]);
  const base = `${location.origin}/engines/office/`;
  await new Promise<void>((ready, failed) => {
    page.Module = {
      mainScriptUrlOrBlob: `${base}soffice.js`,
      locateFile: (name: string) => base + name,
      instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
        void WebAssembly.instantiate(compiled, imports).then((instance) => done(instance, compiled));
        return {};
      },
      preRun: [() => { (page.Module as OfficeModule).ENV.MAX_CONCURRENCY = "1"; }],
      getPreloadedPackage: () => files,
      onRuntimeInitialized: ready,
      onAbort: (reason: unknown) => failed(new Error(`The Office converter stopped: ${String(reason)}`)),
      print: () => {},
      printErr: () => {},
    };
    importScripts(`${base}soffice.js`);
  });
  const module = page.Module as OfficeModule;
  for (const { file, bytes } of fonts) module.FS.writeFile(`/instdir/share/fonts/truetype/${file}`, bytes);
  office = call(module._libreofficekit_hook, "/instdir/program");
  if (!office) throw new Error("The Office converter did not start");
  module._lok_enableSyncEvents(); // otherwise its threads can wait for each other forever
}

function convert({ extension, bytes, to, options }: Extract<FromPage, { kind: "convert" }>): Uint8Array {
  const module = page.Module as OfficeModule;
  const input = `/tmp/input.${extension}`;
  const output = `/tmp/output.${to}`;
  module.FS.writeFile(input, bytes);
  const document = call((url, settings) => module._lok_documentLoadWithOptions(office, url!, settings!), `file://${input}`, "Batch=true");
  module.FS.unlink(input);
  if (!document) throw new Error(module.UTF8ToString(module._lok_getError(office)) || "The document could not be opened");
  const saved = call((url, format, settings) => module._lok_documentSaveAs(document, url!, format!, settings!), `file://${output}`, to, options);
  module._lok_documentDestroy(document);
  if (!saved) throw new Error(module.UTF8ToString(module._lok_getError(office)) || `The document could not be saved as ${to}`);
  const result = module.FS.readFile(output).slice();
  module.FS.unlink(output);
  return result;
}

page.onmessage = ({ data }: MessageEvent<FromPage>) => {
  const work = data.kind === "start" ? start(data) : new Promise<Uint8Array>((done) => done(convert(data)));
  work.then(
    (result) => page.postMessage({ result }, result ? [result.buffer as ArrayBuffer] : []),
    (error: Error) => page.postMessage({ error: error.message }),
  );
};
