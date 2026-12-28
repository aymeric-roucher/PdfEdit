import type { InputFile, OutputFile } from "../types";

export const extension = (name: string): string => (/\.[^.]+$/.exec(name)?.[0] ?? "").toLowerCase();

export const accepts = (accept: string[], name: string): boolean => !accept.length || accept.includes(extension(name));

export const readFiles = (files: Iterable<File>): Promise<InputFile[]> =>
  Promise.all(Array.from(files, async (file) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })));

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

export async function zip(name: string, files: OutputFile[]): Promise<OutputFile> {
  const { zipSync } = await import("fflate");
  const entries: Record<string, Uint8Array> = {};
  for (const file of files) {
    let unique = file.name;
    for (let copy = 2; unique in entries; copy++) unique = file.name.replace(/(\.[^.]+)?$/, ` (${copy})$1`);
    entries[unique] = file.bytes;
  }
  return { name, bytes: zipSync(entries, { level: 1 }), type: "application/zip" };
}
