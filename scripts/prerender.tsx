// Writes one page per tool, so that search engines and slow connections get its text at once.
import { readFileSync, writeFileSync } from "node:fs";
import { renderToString } from "react-dom/server";
import { SITE } from "../src/site";
import { TOOLS } from "../src/tools";
import { App } from "../src/ui/App";
import { pageTitle } from "../src/ui/head";

const template = readFileSync("dist/index.html", "utf8");
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

function write(path: string, description: string, file: string): void {
  const title = escape(pageTitle(path)), about = escape(description), url = SITE.url + path;
  const head = `<title>${title}</title><meta name="description" content="${about}" /><link rel="canonical" href="${url}" /><meta property="og:title" content="${title}" /><meta property="og:description" content="${about}" /><meta property="og:url" content="${url}" /><meta property="og:type" content="website" />`;
  writeFileSync(file, template.replace("<!--head-->", () => head).replace("<!--app-->", () => renderToString(<App initialPath={path} />)));
}

for (const tool of TOOLS) {
  write(`/${tool.id}`, `${tool.blurb} Free, with no account, no limits and no watermark. Your files stay on your device.`, `dist/${tool.id}.html`);
}
write("/not-found", "This page does not exist", "dist/404.html");
write("/", `${TOOLS.length} free PDF tools: merge, split, compress, edit, sign, convert. No account, no limits, no watermark.`, "dist/index.html");
writeFileSync("dist/sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${["/", ...TOOLS.map(({ id }) => `/${id}`)].map((path) => `<url><loc>${SITE.url}${path}</loc></url>`).join("\n")}\n</urlset>\n`);
writeFileSync("dist/robots.txt", `User-agent: *\nAllow: /\nSitemap: ${SITE.url}/sitemap.xml\n`);
console.log(`${SITE.name}: ${TOOLS.length + 2} pages written`);
