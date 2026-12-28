import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { paragraphsOf, plain, readDocument, tablesOf, type DocumentLayout } from "../src/engine/layout";
import { openPdf } from "../src/engine/pdf";

const read = (name: string): DocumentLayout => readDocument(openPdf(readFileSync(`tests/fixtures/${name}.pdf`)));
const texts = (layout: DocumentLayout): string[] => layout.pages.flatMap((page) => paragraphsOf(page.blocks).map(plain));
const grid = (layout: DocumentLayout): string[][] => tablesOf(layout.pages.flatMap((page) => page.blocks)).flatMap((table) =>
  table.rows.slice(1).map((_, row) => table.cells.filter((cell) => cell.row === row).map((cell) => paragraphsOf(cell.blocks).map(plain).join(" / "))));

test.each([
  ["chrome", ["Conseil stratégique", "3", "1 500,00 €"]],
  ["libreoffice", ["Conseil stratégique", "3", "1 500,00 €"]],
  ["invoice", ["Website design / Six page templates", "2026-10-12", "38", "$85.00", "$3,230.00"]],
  ["report", ["Total", "65 016,74 €"]],
  ["slides", ["Americas", "410,000", "+12%"]],
])("finds the table of %s", (name, row) => {
  expect(grid(read(name)).map((cells) => cells.map((cell) => cell.replace(/\s/g, " ")))).toContainEqual(row);
});

test("reads columns one after the other, with whole words", () => {
  const found = texts(read("latex"));
  expect(found.findIndex((text) => text.startsWith("Recent advances"))).toBeLessThan(found.findIndex((text) => text.startsWith("Psychometrics")));
  expect(found.join(" ")).toContain("We adapted the most studied test in psychological literature");
  expect(found.join(" ")).toContain("Large language models (LLMs) hold the potential");
  expect(found.join(" ")).toMatch(/personality-oriented prompts.*significant differences.*surface-level traits/);
});

test("finds headings, lists, headers and page numbers", () => {
  const { pages } = read("report");
  const blocks = paragraphsOf(pages[0]!.blocks);
  expect(blocks.filter((block) => block.level).map((block) => [block.level, plain(block)])).toEqual([[1, "Rapport annuel 2026"], [2, "1. Résultats"], [3, "1.1 Faits marquants"], [2, "2. Méthode"]]);
  expect(blocks.flatMap((block) => (block.list ? [`${block.list.level} ${block.list.marker}`] : []))).toEqual(["0 1.", "0 2.", "1 ◦", "1 ◦", "0 3."]);
  expect(pages.map((page) => paragraphsOf([...page.header, ...page.footer]).map(plain))).toEqual([1, 2, 3].map((number) => ["Rapport annuel 2026", String(number)]));
});
