import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

// Puts in public/engines/ocr/ the worker, the engine and the languages of the text recognition.
const target = "public/engines/ocr";
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
copyFileSync("node_modules/tesseract.js/dist/worker.min.js", `${target}/worker.min.js`);
for (const file of readdirSync("node_modules/tesseract.js-core")) if (file.endsWith("-lstm.wasm.js")) copyFileSync(`node_modules/tesseract.js-core/${file}`, `${target}/${file}`);
for (const language of readdirSync("node_modules/@tesseract.js-data")) copyFileSync(`node_modules/@tesseract.js-data/${language}/4.0.0_best_int/${language}.traineddata.gz`, `${target}/${language}.traineddata.gz`);
// How large each file is, and how much of it is sent: the server packs the engine, and the languages are packed already.
const sizes = Object.fromEntries(readdirSync(target).map((file) => {
  const bytes = readFileSync(`${target}/${file}`);
  return [file, { size: bytes.length, sent: file.endsWith(".gz") ? bytes.length : gzipSync(bytes).length }];
}));
writeFileSync(`${target}/sizes.json`, JSON.stringify(sizes));
