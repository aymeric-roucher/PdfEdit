import { IMAGES } from "../tools";
import type { GivenFile, OutputFile } from "../types";

export const extension = (name: string): string => (/\.[^.]+$/.exec(name)?.[0] ?? "").toLowerCase();

export const accepts = (accept: string[], name: string): boolean => !accept.length || accept.includes(extension(name));

export const arePictures = (files: { name: string }[]): boolean => files.every(({ name }) => IMAGES.includes(extension(name)));

/** What a tool takes, in words: "PDF and pictures". */
export function kinds(accept: string[]): string {
  const others = accept.filter((kind) => !IMAGES.includes(kind)).map((kind) => (kind === ".pdf" ? "PDF" : kind));
  const words = [...others.slice(0, 6), ...(accept.some((kind) => IMAGES.includes(kind)) ? ["pictures"] : []), ...(others.length > 6 ? ["other documents"] : [])];
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0]!;
}

/** A long name without its middle. */
export const shorten = (name: string): string => (name.length > 44 ? `${name.slice(0, 26).trim()}…${name.slice(-14).trim()}` : name);

export const readFiles = (files: Iterable<File>): Promise<GivenFile[]> =>
  Promise.all(Array.from(files, async (file) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), hadPassword: false })));

export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1e6) return `${Math.round(bytes / 1000)} kB`;
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

export function save(file: OutputFile): void {
  const url = URL.createObjectURL(new Blob([file.bytes as BlobPart], { type: file.type }));
  const link = Object.assign(document.createElement("a"), { href: url, download: file.name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The name of several files together: what their names share, and how many they are. */
export function nameOfAll(names: string[]): string {
  const [first, ...others] = names.map((name) => name.replace(/\.[^.]+$/, "")), end = [...first!].findIndex((letter, index) => others.some((other) => other[index] !== letter));
  const shared = (end < 0 ? first! : first!.slice(0, end)).replace(/([-_ ]+pages?)?[-_ (\d]*$/i, "");
  return shared.length > 2 ? `${shared} (${names.length} files).zip` : `${first} and ${others.length} more.zip`;
}

/** Many files in one, made in a worker, since the page would freeze. */
export function zip(name: string, files: OutputFile[]): Promise<OutputFile> {
  const worker = new Worker(new URL("./zip-worker.ts", import.meta.url), { type: "module" });
  return new Promise<OutputFile>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Uint8Array>) => resolve({ name, bytes: data, type: "application/zip" });
    worker.onerror = (event) => reject(new Error(`The ZIP could not be made: ${event.message}`));
    worker.postMessage(files.map(({ name, bytes }) => ({ name, bytes })));
  }).finally(() => worker.terminate());
}
