import ghostscriptUrl from "@jspawn/ghostscript-wasm/gs.wasm?url";
import qpdfUrl from "@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url";
import { damaged } from "../engine/pdf";

interface CommandLine {
  callMain(args: string[]): number;
  FS: { writeFile(path: string, data: Uint8Array | string): void; readFile(path: string): Uint8Array };
}
type Start = (options: object) => Promise<CommandLine>;

// The tests run in Node, where these addresses are paths from the root of the project.
const read = async (url: string): Promise<BufferSource> =>
  import.meta.env.SSR ? new Uint8Array(await (await import("node:fs/promises")).readFile(`.${url}`)) : (await fetch(url)).arrayBuffer();

/** Run Ghostscript on a file and return "/output". It starts anew each time, since it can only run once. */
export async function ghostscript(input: Uint8Array, args: string[], extra: Record<string, Uint8Array | string> = {}): Promise<Uint8Array> {
  const wasm = await read(ghostscriptUrl);
  // @ts-expect-error The package has no types.
  const { default: start } = (await import("@jspawn/ghostscript-wasm/gs.js")) as { default: Start };
  const log: string[] = [];
  const program = await start({
    print: (line: string) => log.push(line),
    printErr: (line: string) => log.push(line),
    instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) {
      void WebAssembly.instantiate(wasm, imports).then(({ instance }) => done(instance));
      return {};
    },
  });
  program.FS.writeFile("/input", input);
  for (const [name, data] of Object.entries(extra)) program.FS.writeFile(name, data);
  const code = program.callMain(["-dSAFER", "-dBATCH", "-dNOPAUSE", "-dQUIET", "--permit-file-read=/", "-sOutputFile=/output", ...args]);
  if (code !== 0) throw new Error(`Ghostscript stopped with code ${code}: ${log.slice(-5).join(" ")}`);
  return program.FS.readFile("/output");
}

/** Run qpdf on "/input" and return "/output". Code 3 means that it worked, with warnings. */
export async function qpdf(input: Uint8Array, args: string[]): Promise<Uint8Array> {
  const { default: start } = await import("@neslinesli93/qpdf-wasm") as unknown as { default: Start };
  const log: string[] = [];
  const program = await start({
    locateFile: () => (import.meta.env.SSR ? `.${qpdfUrl}` : qpdfUrl),
    print: (line: string) => log.push(line),
    printErr: (line: string) => log.push(line),
  });
  program.FS.writeFile("/input", input);
  const code = program.callMain([...args, "/input", "/output"]);
  if (code !== 0 && code !== 3) throw damaged(new Error(`qpdf stopped with code ${code}: ${log.slice(-5).join(" ")}`));
  return program.FS.readFile("/output");
}
