// Writes one page per tool, so that search engines and slow connections get its text at once.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { SITE } from "../src/site";
import { pages } from "./pages";

const assets = readdirSync("dist/assets"), font = assets.find((name) => name.startsWith("figtree-latin-wght"))!; // of nearly all the letters
const template = readFileSync("dist/index.html", "utf8").replace("<!--font-->", `<link rel="preload" href="/assets/${font}" as="font" type="font/woff2" crossorigin />`);
const all = await pages();

for (const { path, html } of all) {
  const cut = html.indexOf("\n");
  const file = path === "/" ? "index" : path === "/not-found" ? "404" : path.slice(1);
  writeFileSync(`dist/${file}.html`, template.replace("<!--head-->", () => html.slice(0, cut)).replace("<!--app-->", () => html.slice(cut + 1)));
}
const listed = all.filter((page) => page.listed);
writeFileSync("dist/sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${listed.map(({ path }) => `<url><loc>${SITE.url}${path}</loc></url>`).join("\n")}\n</urlset>\n`);
writeFileSync("dist/robots.txt", `User-agent: *\nAllow: /\nSitemap: ${SITE.url}/sitemap.xml\n`);
console.log(`${SITE.name}: ${all.length} pages written, ${listed.length} in the sitemap`);
