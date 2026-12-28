import { mupdf, openPdf, pdfFile, savePdf } from "../engine/pdf";
import type { Op } from "../types";

export const merge: Op = async (files, options, { progress }) => {
  const merged = new mupdf.PDFDocument();
  const starts: { name: string; page: number }[] = [];
  for (const [index, file] of files.entries()) {
    const source = openPdf(file.bytes);
    starts.push({ name: file.name.replace(/\.[^.]+$/, ""), page: merged.countPages() });
    const graft = merged.newGraftMap();
    for (let page = 0; page < source.countPages(); page++) graft.graftPage(-1, source, page);
    source.destroy();
    progress((index + 1) / files.length);
  }
  if (options.outline) {
    const outline = merged.outlineIterator();
    for (const { name, page } of starts) outline.insert({ title: name, uri: `#page=${page + 1}`, open: true });
  }
  return { files: [pdfFile("merged.pdf", savePdf(merged))] };
};
