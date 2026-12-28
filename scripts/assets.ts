import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { SCRIPT_FONTS } from "../src/engine/fonts";
import { numberByPlace } from "./cid-font";

// Puts in public/fonts the fonts that the tools need, from their official sources.
const STYLES = ["Regular", "Bold", "Italic", "BoldItalic"];
const google = (family: string) => STYLES.map((style): [string, string] => [`${family}-${style}.ttf`, `https://raw.githubusercontent.com/google/fonts/main/ofl/${family.toLowerCase()}/${family}-${style}.ttf`]);
const noto = (family: string, style: string): [string, string] => [`${family}-${style}.ttf`, `https://cdn.jsdelivr.net/gh/notofonts/notofonts.github.io@main/fonts/${family}/hinted/ttf/${family}-${style}.ttf`];
const FONTS: [file: string, from: string][] = [
  ...google("Carlito"), ...google("Caladea"), // as wide as Calibri and Cambria
  noto("NotoNaskhArabic", "Regular"),
  ...SCRIPT_FONTS.map(({ file, from }): [string, string] => [file, from]),
];
const LIBERATION = "https://github.com/liberationfonts/liberation-fonts/files/7261482/liberation-fonts-ttf-2.1.5.tar.gz"; // as wide as Arial, Times New Roman and Courier New

async function download(from: string): Promise<Uint8Array> {
  const response = await fetch(from);
  if (!response.ok) throw new Error(`${from} answered ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

mkdirSync("public/fonts", { recursive: true });
for (const [file, from] of FONTS) {
  if (existsSync(`public/fonts/${file}`)) continue;
  const font = await download(from);
  writeFileSync(`public/fonts/${file}`, file.endsWith(".otf") ? numberByPlace(font) : font);
}
if (!existsSync("public/fonts/LiberationSans-Regular.ttf")) {
  const archive = gunzipSync(await download(LIBERATION));
  // A tar archive: before each file, a block of 512 bytes with its name, and its size in base 8.
  for (let at = 0; archive[at];) {
    const [name, size] = [archive.toString("latin1", at, at + 100).replace(/\0.*$/s, ""), Number.parseInt(archive.toString("latin1", at + 124, at + 136), 8)];
    if (name.endsWith(".ttf")) writeFileSync(`public/fonts/${name.split("/").at(-1)}`, archive.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
}
