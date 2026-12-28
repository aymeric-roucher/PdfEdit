import { copyFileSync, mkdirSync, readdirSync } from "node:fs";

// Puts in public/engines/ocr/ the worker, the engine and the languages of the text recognition.
const target = "public/engines/ocr";
mkdirSync(target, { recursive: true });
copyFileSync("node_modules/tesseract.js/dist/worker.min.js", `${target}/worker.min.js`);
for (const file of readdirSync("node_modules/tesseract.js-core")) if (file.endsWith(".wasm.js")) copyFileSync(`node_modules/tesseract.js-core/${file}`, `${target}/${file}`);
for (const language of readdirSync("node_modules/@tesseract.js-data")) copyFileSync(`node_modules/@tesseract.js-data/${language}/4.0.0_best_int/${language}.traineddata.gz`, `${target}/${language}.traineddata.gz`);
