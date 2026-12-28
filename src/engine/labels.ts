import type { Pdf } from "./pdf";
import { items, rootOf, type Obj } from "../ops/objects";

/** How a page is numbered: "/D" for 1, 2, 3, "/r" for i, ii, iii, or nothing, after a prefix. */
export interface Label { style: string; prefix: string; number: number }

/** The number written on each page, as readers show it, or null when the PDF does not say. */
export function readLabels(pdf: Pdf): Label[] | null {
  const starts = new Map<number, Obj>();
  const read = (tree: Obj, depth = 0): void => {
    if (depth > 20) return;
    const list = items(tree.get("Nums"));
    for (let at = 0; at + 1 < list.length; at += 2) starts.set(list[at]!.asNumber(), list[at + 1]!);
    for (const kid of items(tree.get("Kids"))) read(kid, depth + 1);
  };
  read(rootOf(pdf).get("PageLabels"));
  if (!starts.size) return null;
  let now: Label = { style: "D", prefix: "", number: 0 };
  return Array.from({ length: pdf.countPages() }, (_, index) => {
    const start = starts.get(index);
    now = start
      ? { style: start.get("S").isName() ? start.get("S").asName() : "", prefix: start.get("P").isString() ? start.get("P").asString() : "", number: start.get("St").isNumber() ? start.get("St").asNumber() : 1 }
      : { ...now, number: now.number + 1 };
    return now;
  });
}

export const plainLabels = (count: number, first = 1): Label[] => Array.from({ length: count }, (_, index) => ({ style: "D", prefix: "", number: first + index }));

export function writeLabels(pdf: Pdf, labels: Label[]): void {
  const list = pdf.newArray();
  for (const [index, { style, prefix, number }] of labels.entries()) {
    const before = labels[index - 1];
    if (before && before.style === style && before.prefix === prefix && before.number + 1 === number) continue;
    list.push(pdf.newInteger(index));
    list.push({ ...(style ? { S: pdf.newName(style) } : {}), ...(prefix ? { P: pdf.newString(prefix) } : {}), St: pdf.newInteger(number) });
  }
  rootOf(pdf).put("PageLabels", { Nums: list });
}
