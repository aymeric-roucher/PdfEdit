import { expect, test } from "vitest";
import { CATALOG } from "../src/catalog";
import { TOOLS } from "../src/tools";

test("every tool belongs to one entry, and there are few entries", () => {
  const ids = CATALOG.flatMap((entry) => entry.tools.map((tool) => tool.id));
  expect(ids.toSorted()).toEqual(TOOLS.map((tool) => tool.id).toSorted());
  expect(CATALOG.length).toBeLessThanOrEqual(32);
});
