import { prerender } from "react-dom/static";
import { guidesOf } from "../src/guides";
import { HEADINGS } from "../src/headings";
import { SITE } from "../src/site";
import { TOOLS } from "../src/tools";
import { App } from "../src/ui/App";
import { HOME_TITLE, pageTitle } from "../src/ui/head";

export interface Page {
  path: string;
  title: string;
  description: string;
  html: string; // the head, then the body
  listed: boolean; // in the sitemap
}

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
const HOME = `${SITE.url}/`;

/** What is true of every tool: it runs in a browser and costs nothing. */
const application = (name: string, description: string, url: string) => ({
  "@type": "WebApplication", name, description, url, applicationCategory: "UtilitiesApplication", operatingSystem: "Any", browserRequirements: "Requires JavaScript", isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
});

const data = (...things: object[]) => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": things }).replaceAll("<", "\\u003c")}</script>`;

async function page(path: string, name: string, description: string, things: object[], canonical = path): Promise<Page> {
  const title = pageTitle(name), known = path !== "/not-found" && path !== "/licenses";
  const { prelude } = await prerender(<App initialPath={path} />, { progressiveChunkSize: Infinity }); // in one piece, without the scripts that would put pieces in place
  const head = [
    `<title>${escape(title)}</title>`,
    known ? `<meta name="description" content="${escape(description)}" /><link rel="canonical" href="${SITE.url}${canonical}" />` : '<meta name="robots" content="noindex" />',
    ...(known ? Object.entries({ title: name, description, url: SITE.url + canonical, type: "website", site_name: SITE.name, image: `${SITE.url}/social.png`, "image:width": 1200, "image:height": 630, "image:alt": "A document being edited, highlighted and signed" }) : [])
      .map(([property, content]) => `<meta property="og:${property}" content="${escape(String(content))}" />`),
    ...(known ? ['<meta name="twitter:card" content="summary_large_image" />', data(...things)] : []),
  ].join("");
  return { path, title, description, html: `${head}\n${await new Response(prelude).text()}`, listed: known && canonical === path };
}

/** Every page of the site, written in advance. */
export async function pages(): Promise<Page[]> {
  const about = `Edit, sign, merge, compress and convert PDFs for free, with ${TOOLS.length} tools that run in your browser. No account, no limits, no watermark, no upload.`;
  const all = [
    await page("/", HOME_TITLE, about, [{ "@type": "WebSite", name: SITE.name, alternateName: "EveryPDF", url: HOME }, application(SITE.name, about, HOME)]),
    await page("/not-found", "This page does not exist", "This page does not exist", []),
    await page("/licenses", "Licenses", "Licenses of the site and of its PDF engine", []),
  ];
  for (const tool of TOOLS) {
    const { title, description, sameAs } = (await guidesOf(tool.group))[tool.id]!;
    const path = `/${tool.id}`, name = HEADINGS[tool.id] ?? tool.name;
    const trail = [[SITE.name, HOME], [name, SITE.url + path]].map(([name, item], index) => ({ "@type": "ListItem", position: index + 1, name, item }));
    all.push(await page(path, title, description, [application(name, description, SITE.url + path), { "@type": "BreadcrumbList", itemListElement: trail }], sameAs ? `/${sameAs}` : path));
  }
  return all;
}
