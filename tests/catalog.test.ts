import { expect, test } from "vitest";
import { CATALOG, search } from "../src/catalog";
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
