// Writes one page per tool, so that search engines and slow connections get its text at once.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { renderToString } from "react-dom/server";
import { SITE } from "../src/site";
import { TOOLS } from "../src/tools";
import { App } from "../src/ui/App";
import { pageTitle } from "../src/ui/head";

const template = readFileSync("dist/index.html", "utf8");
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

function write(path: string, description: string, file: string): void {
  const head = `<title>${escape(pageTitle(path))}</title><meta name="description" content="${escape(description)}" />`;
  writeFileSync(file, template.replace("<!--head-->", () => head).replace("<!--app-->", () => renderToString(<App initialPath={path} />)));
}

for (const tool of TOOLS) {
  mkdirSync(`dist/${tool.id}`, { recursive: true });
  write(`/${tool.id}`, `${tool.blurb} Free, with no account, no limits and no watermark. Your files stay on your device.`, `dist/${tool.id}/index.html`);
}
write("/not-found", "This page does not exist", "dist/404.html");
write("/", `${TOOLS.length} free PDF tools: merge, split, compress, edit, sign, convert. No account, no limits, no watermark.`, "dist/index.html");
console.log(`${SITE.name}: ${TOOLS.length + 2} pages written`);
