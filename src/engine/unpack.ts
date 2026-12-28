import wasmUrl from "7z-wasm/7zz.wasm?url";
import { UserError, type InputFile } from "../types";

/** The files inside an archive of any kind that 7-Zip opens: ZIP, RAR, 7Z, TAR, CHM. */
export async function unpack({ name, bytes }: InputFile): Promise<InputFile[]> {
  const { default: start } = await import("7z-wasm");
  const log: string[] = [];
  const program = await start({ locateFile: () => (import.meta.env.SSR ? `.${wasmUrl}` : wasmUrl), print: (line) => log.push(line), printErr: (line) => log.push(line) });
  const stream = program.FS.open("/archive", "w+");
  program.FS.write(stream, bytes, 0, bytes.length);
  program.FS.close(stream);
  program.callMain(["x", "/archive", "-o/out", "-y", "-pnone"]);
  const report = log.join("\n");
  if (/Wrong password|Encrypted = \+/.test(report)) throw new UserError(`${name} is protected by a password. Extract its files first.`);
  if (!/Everything is Ok/.test(report)) throw new UserError(`${name} is damaged, or is not an archive.`);
  const files: InputFile[] = [];
  const visit = (folder: string): void => {
    for (const entry of program.FS.readdir(folder)) {
      if (entry === "." || entry === "..") continue;
      const path = `${folder}/${entry}`;
      if (program.FS.isDir(program.FS.stat(path).mode)) visit(path);
      else files.push({ name: path.slice("/out/".length), bytes: program.FS.readFile(path).slice() });
    }
  };
  visit("/out");
  return files.sort((one, other) => one.name.localeCompare(other.name, undefined, { numeric: true }));
}
