import type { mupdf } from "../engine/pdf";
import { openPdf } from "../engine/pdf";
import { UserError, type Op } from "../types";
import { writeCsv } from "./csv";

const LEFT_OUT = new Set(["Link", "Popup", "Widget"]);

/** The text under a highlight: the letters whose middle is inside it. */
function passage(text: mupdf.StructuredText, quads: mupdf.Quad[]): string {
  const boxes = quads.map((quad) => [Math.min(quad[0], quad[4]), Math.min(quad[1], quad[3]), Math.max(quad[2], quad[6]), Math.max(quad[5], quad[7])] as const);
  let found = "";
  text.walk({
    onChar(letter, _origin, _font, _size, quad) {
      const [x, y] = [(quad[0] + quad[2] + quad[4] + quad[6]) / 4, (quad[1] + quad[3] + quad[5] + quad[7]) / 4];
      if (boxes.some(([left, top, right, bottom]) => x >= left && x <= right && y >= top && y <= bottom)) found += letter;
    },
    endLine() { if (found && !found.endsWith(" ")) found += " "; },
  });
  return found.trim();
}

export const commentsToCsv: Op = async (files, options, { progress }) => {
  const rows: string[][] = [];
  for (const [index, file] of files.entries()) {
    const pdf = openPdf(file.bytes);
    for (let number = 0; number < pdf.countPages(); number++) {
      const page = pdf.loadPage(number);
      const annotations = page.getAnnotations().filter((one) => !LEFT_OUT.has(one.getType()));
      if (!annotations.length) continue;
      const text = page.toStructuredText("preserve-whitespace");
      for (const one of annotations) {
        const dated = !one.getObject().get("M").isNull();
        rows.push([file.name, String(number + 1), one.getType(), one.hasAuthor() ? one.getAuthor() : "", dated ? one.getModificationDate().toISOString().slice(0, 10) : "", one.hasQuadPoints() ? passage(text, one.getQuadPoints()) : "", one.getContents()]);
      }
    }
    pdf.destroy();
    progress((index + 1) / files.length);
  }
  if (!rows.length) throw new UserError(files.length > 1 ? "These PDFs have no comments." : "This PDF has no comments.");
  return { files: [{ name: "comments.csv", type: "text/csv", bytes: writeCsv([["File", "Page", "Kind", "Author", "Date", "Passage", "Comment"], ...rows], options.separator as string) }] };
};
