import { UserError } from "../types";

/** Page indexes, from 0, in the order written: "1-3, 7" gives [0, 1, 2, 6]. "5-3" goes backwards, "3-" goes to the end, and nothing means all. */
export function parsePages(text: string, count: number): number[] {
  if (!text.trim()) return Array.from({ length: count }, (_, index) => index);
  return text.split(/[,;]/).filter((part) => part.trim()).flatMap((part) => {
    const match = /^\s*(\d+)\s*(?:(-)\s*(\d+)?)?\s*$/.exec(part);
    if (!match) throw new UserError(`"${part.trim()}" is not a page. Write pages like 1-3, 7.`);
    const from = Number(match[1]);
    const to = match[2] ? Number(match[3] ?? count) : from;
    for (const page of [from, to]) if (page < 1 || page > count) throw new UserError(`There is no page ${page}: this PDF has ${count} page${count > 1 ? "s" : ""}.`);
    const step = from <= to ? 1 : -1;
    return Array.from({ length: Math.abs(to - from) + 1 }, (_, index) => from + index * step - 1);
  });
}
