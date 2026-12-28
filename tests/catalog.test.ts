import { expect, test } from "vitest";
import { CATALOG, search } from "../src/catalog";
import { pages } from "../scripts/pages";
import { TOOLS } from "../src/tools";

test("every tool belongs to one entry, and there are few entries", () => {
  const ids = CATALOG.flatMap((entry) => entry.tools.map((tool) => tool.id));
  expect(ids.toSorted()).toEqual(TOOLS.map((tool) => tool.id).toSorted());
  expect(CATALOG.length).toBeLessThanOrEqual(32);
});

test.each([
  ["word", ["word-to-pdf", "pdf-to-word"], "protect-pdf"],
  ["heic", ["heic-to-pdf"], "word-to-pdf"],
  ["Merge", ["merge-pdf"], "redact-pdf"],
  ["rotate", ["rotate-pdf"], "merge-pdf"],
  ["ocr", ["ocr-pdf"], "merge-pdf"],
  ["password", ["protect-pdf"], "word-to-pdf"],
])("searching %s shows the right tools first", (query, first, absent) => {
  const found = search(query).map(({ tool }) => tool.id);
  expect(found.slice(0, first.length)).toEqual(first);
  expect(found).not.toContain(absent);
});

const HTML = await pages();
const ADDRESSES = new Set(HTML.map(({ path }) => path));

test("no two pages have the same title, description or question and answer", () => {
  expect(HTML.length).toBe(TOOLS.length + 2);
  for (const list of [HTML.map(({ title }) => title), HTML.map(({ description }) => description), HTML.map(({ html }) => /<h1.*?<\/h1>/.exec(html)![0]), HTML.flatMap(({ html }) => [...html.matchAll(/<h3[^>]*>[^<]*<\/h3><p>[^<]*<\/p>/g)].map(String))]) {
    expect(list.filter((text, index) => list.indexOf(text) !== index)).toEqual([]);
  }
});

test.each(HTML.map((page) => [page.path, page] as const))("search engines can read %s", (path, { title, description, html }) => {
  expect(title.length).toBeLessThanOrEqual(62);
  expect(description.length).toBeGreaterThanOrEqual(path === "/not-found" ? 20 : 110);
  expect(description.length).toBeLessThanOrEqual(160);
  expect(html).not.toMatch(/—|undefined|<!--(head|app)-->/);
  expect(html).not.toMatch(/<script(?![^>]*(application\/ld\+json|type="module"))/); // the security policy refuses scripts in the page
  const levels = [...html.matchAll(/<h([1-6])/g)].map(([, level]) => Number(level));
  expect(levels[0]).toBe(1);
  expect(levels.filter((level) => level === 1)).toHaveLength(1);
  expect(levels.every((level, index) => !index || level <= levels[index - 1]! + 1)).toBe(true);
  for (const [, link] of html.matchAll(/<a [^>]*?href="(\/[^"#]*)/g)) expect(ADDRESSES).toContain(link);
  const [data] = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map(([, json]) => JSON.parse(json!) as { "@graph": { "@type": string; name?: string }[] });
  expect(data?.["@graph"].map((thing) => thing["@type"]) ?? []).toEqual(path === "/not-found" ? [] : path === "/" ? ["WebSite", "WebApplication"] : ["WebApplication", "BreadcrumbList"]);
  expect(html.includes('content="noindex"')).toBe(path === "/not-found");
});
