import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

// Puts in public/engines/ the runtime of the smart tools, packed because hosts refuse files over 25 MB, and the dictionaries of the spellcheck.
mkdirSync("public/engines/smart", { recursive: true });
for (const name of ["ort-wasm-simd-threaded.asyncify", "ort-wasm-simd-threaded"]) {
  copyFileSync(`node_modules/onnxruntime-web/dist/${name}.mjs`, `public/engines/smart/${name}.mjs`);
  writeFileSync(`public/engines/smart/${name}.wasm.pack`, gzipSync(readFileSync(`node_modules/onnxruntime-web/dist/${name}.wasm`), { level: 9 }));
}

mkdirSync("public/engines/spelling", { recursive: true });
for (const folder of readdirSync("node_modules").filter((name) => name.startsWith("dictionary-"))) {
  const language = folder.replace("dictionary-", "");
  for (const kind of ["aff", "dic"]) writeFileSync(`public/engines/spelling/${language}.${kind}.pack`, gzipSync(readFileSync(`node_modules/${folder}/index.${kind}`), { level: 9 }));
}
