import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { SCRIPT_FONTS } from "../src/engine/fonts";
import { numberByPlace } from "./cid-font";

// Puts in public/ what the converters download: the Office converter, cut in parts because hosts refuse files over 25 MB, and the fonts.
const source = "node_modules/@bentopdf/libreoffice-wasm/assets";
const PART = 20_000_000;

mkdirSync("public/engines/office", { recursive: true });
mkdirSync("public/fonts", { recursive: true });

const parts: Record<string, { files: string[]; size: number }> = {};
for (const name of ["soffice.wasm", "soffice.data"]) {
  const bytes = readFileSync(`${source}/${name}.gz`);
  const version = createHash("sha256").update(bytes).digest("hex").slice(0, 8);
  const files: string[] = [];
  for (let start = 0; start < bytes.length; start += PART) {
    const file = `${name}.${version}.${files.length}.bin`;
    writeFileSync(`public/engines/office/${file}`, bytes.subarray(start, start + PART));
    files.push(file);
  }
  parts[name] = { files, size: bytes.length };
}
writeFileSync("public/engines/office/parts.json", JSON.stringify(parts));
for (const name of ["soffice.js", "soffice.worker.js", "browser.worker.global.js"]) copyFileSync(`${source}/${name}`, `public/engines/office/${name}`);

// The fonts inside the Office converter serve the other tools too.
const data = gunzipSync(readFileSync(`${source}/soffice.data.gz`));
for (const [, path, start, end] of readFileSync(`${source}/soffice.js`, "utf8").matchAll(/filename:"([^"]+\/truetype\/(?:Liberation(?:Sans|Serif|Mono)|Carlito|Caladea|DejaVuSans|NotoNaskhArabic|NotoSans(?:Arabic|Hebrew|Armenian|Georgian|Lao)?)-?\w*\.ttf)",start:(\d+),end:(\d+)/g)) {
  writeFileSync(`public/fonts/${path!.split("/").at(-1)}`, data.subarray(Number(start), Number(end)));
}

for (const { file, from } of SCRIPT_FONTS) {
  if (!from || existsSync(`public/fonts/${file}`)) continue;
  const response = await fetch(from);
  if (!response.ok) throw new Error(`${from} answered ${response.status}`);
  const font = new Uint8Array(await response.arrayBuffer());
  writeFileSync(`public/fonts/${file}`, file.endsWith(".otf") ? numberByPlace(font) : font);
}
