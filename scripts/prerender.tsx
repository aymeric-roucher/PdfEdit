// Writes one page per tool, so that search engines and slow connections get its text at once.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { SITE } from "../src/site";
import { maxFiles, toolById } from "../src/tools";
import { pages } from "./pages";

const assets = readdirSync("dist/assets"), font = assets.find((name) => name.startsWith("figtree-latin-wght"))!; // of nearly all the letters
const template = readFileSync("dist/index.html", "utf8").replace("<!--font-->", `<link rel="preload" href="/assets/${font}" as="font" type="font/woff2" crossorigin />`);
// The engine starts to come with the page of a tool, after what the page shows, and its worker before it. src/engine/client.ts uses both.
const worker = assets.find((name) => name.startsWith("worker-") && readFileSync(`dist/assets/${name}`, "utf8").includes("engineCame"))!;
const engine = `<link rel="modulepreload" href="/assets/${worker}" /><link rel="preload" href="/assets/${assets.find((name) => name.startsWith("mupdf-wasm"))}" as="fetch" type="application/wasm" fetchpriority="low" crossorigin />`;
const all = await pages();

for (const { path, html } of all) {
  const cut = html.indexOf("\n");
  const file = path === "/" ? "index" : path === "/not-found" ? "404" : path.slice(1);
  const tool = toolById.get(path.slice(1)), opensFiles = tool && maxFiles(tool) > 0 && !["scan", "transcribe"].includes(tool.screen!); // the others would leave it unused
  writeFileSync(`dist/${file}.html`, template.replace("<!--head-->", () => html.slice(0, cut) + (opensFiles ? engine : "")).replace("<!--app-->", () => html.slice(cut + 1)));
}
const listed = all.filter((page) => page.listed);
writeFileSync("dist/sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${listed.map(({ path }) => `<url><loc>${SITE.url}${path}</loc></url>`).join("\n")}\n</urlset>\n`);
writeFileSync("dist/robots.txt", `User-agent: *\nAllow: /\nSitemap: ${SITE.url}/sitemap.xml\n`);
console.log(`${SITE.name}: ${all.length} pages written, ${listed.length} in the sitemap`);
