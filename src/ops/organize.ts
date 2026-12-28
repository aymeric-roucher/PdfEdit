import { appendPages, duplicatePage, keepPages } from "../engine/append";
import { openPdf, pdfFile, rename, savePdf } from "../engine/pdf";
import { plainLabels, readLabels, type Label } from "../engine/labels";
import { UserError, type Op, type OutputFile } from "../types";

/** A page of the new PDF: one of the pages received, or a blank one. */
export type PlannedPage = ({ file: number; page: number } | { width: number; height: number }) & { turn: number };

/** `plan` is a list of PlannedPage in JSON. With `each`, every page makes a file. */
export const organize: Op = async (files, options, { progress }) => {
  const plan = JSON.parse(options.plan as string) as PlannedPage[];
  if (!plan.length) throw new UserError("There is no page left. Keep at least one.");
  const document = openPdf(files[0]!.bytes);
  const starts = [0];
  const labels: (Label | undefined)[] = readLabels(document) ?? plainLabels(document.countPages());
  let labeled = readLabels(document) !== null;
  for (const file of files.slice(1)) {
    const source = openPdf(file.bytes);
    const own = readLabels(source);
    labeled ||= own !== null;
    starts.push(document.countPages());
    labels.push(...(own ?? plainLabels(source.countPages(), document.countPages() + 1)));
    appendPages(document, source);
  }

  const used = new Set<number>();
  const order = plan.map((planned) => {
    let index = document.countPages();
    if ("width" in planned) {
      document.insertPage(-1, document.addPage([0, 0, planned.width, planned.height], 0, {}, ""));
      return index;
    }
    const original = starts[planned.file]! + planned.page;
    if (used.has(original)) {
      document.insertPage(-1, duplicatePage(document, original));
      labels[index] = labels[original];
    } else index = original;
    used.add(original);
    return index;
  });
  for (const [position, { turn }] of plan.entries()) {
    const page = document.findPage(order[position]!);
    if (turn) page.put("Rotate", ((page.getInheritable("Rotate").asNumber() || 0) + turn + 360) % 360);
  }

  if (!options.each) {
    keepPages(document, order, labeled ? labels : null);
    return { files: [pdfFile(rename(files[0]!.name, options.suffix as string), savePdf(document))] };
  }
  const all = savePdf(document, "");
  const outputs: OutputFile[] = [];
  const digits = String(plan.length).length;
  for (const [position, index] of order.entries()) {
    const single = openPdf(all);
    keepPages(single, [index], labeled ? labels : null);
    outputs.push(pdfFile(rename(files[0]!.name, `-${String(position + 1).padStart(digits, "0")}`), savePdf(single)));
    single.destroy();
    progress((position + 1) / plan.length);
  }
  return { files: outputs };
};
