import { paragraphsOf, plain, tablesOf, type Paragraph, type Run, type Table } from "../../engine/layout";
import { rename } from "../../engine/pdf";
import { UserError, type Op } from "../../types";
import { cellText, documentOp, encode, flowOf, isCode, readText, sayMissing, unboxed } from "./shared";

/** The rows of a table. The places that a merged cell covers are empty. */
function gridOf(table: Table, write: (cell: Table["cells"][number]) => string): string[][] {
  const grid = table.rows.slice(1).map(() => table.columns.slice(1).map(() => ""));
  for (const cell of table.cells) grid[cell.row]![cell.column] = write(cell);
  return grid;
}

const indent = ({ list }: Paragraph): string => "  ".repeat(list?.level ?? 0);

export const text = documentOp({ extension: "txt", type: "text/plain", pictures: false, flowing: true, words: true }, (layout, _options, file, notes) => {
  let written = "";
  let inList = false;
  const add = (content: string, isItem = false): void => {
    written += `${written && (inList && isItem ? "\n" : "\n\n")}${content}`;
    inList = isItem;
  };
  for (const block of unboxed(flowOf(layout.pages, file, notes))) {
    if (block.kind === "paragraph") add(block.list ? `${indent(block)}${block.list.marker} ${plain(block)}` : plain(block), !!block.list);
    if (block.kind === "picture" && block.words) add(block.words);
    if (block.kind === "table") add(gridOf(block, (cell) => cellText(cell).replace(/\s*\n\s*/g, " ")).map((row) => row.join("\t")).join("\n"));
  }
  for (const { paragraph } of layout.pages.flatMap((page) => page.turned)) add(plain(paragraph));
  return encode(`${written}\n`);
});

const escapeMarkdown = (content: string): string => content.replace(/[\\`*_[\]<>|]/g, "\\$&");

/** The text with the marks of its style around it. The spaces stay outside of the marks. */
function inline(runs: Run[], { bold }: { bold: boolean }): string {
  type Mark = Pick<Run["style"], "bold" | "italic" | "mono" | "strike" | "link" | "rise">;
  const joined: { content: string; mark: Mark }[] = [];
  const same = (a: Mark, b: Mark): boolean => a.bold === b.bold && a.italic === b.italic && a.mono === b.mono && a.strike === b.strike && a.link === b.link && a.rise === b.rise;
  for (const run of runs) {
    const last = joined.at(-1);
    if (last && (same(last.mark, run.style) || !run.text.trim())) last.content += run.text;
    else joined.push({ content: run.text, mark: run.style });
  }
  return joined.map(({ content, mark }) => {
    const [, before, middle, after] = /^(\s*)([^]*?)(\s*)$/.exec(content)!;
    if (!middle) return content;
    let marked = mark.mono ? `\`${middle}\`` : escapeMarkdown(middle!);
    if (mark.rise) marked = mark.rise > 0 ? `<sup>${marked}</sup>` : `<sub>${marked}</sub>`;
    if (mark.italic) marked = `*${marked}*`;
    // Bold signs alone would only break the marks around them.
    if (mark.bold && bold && !mark.rise && /[\p{L}\p{N}]/u.test(middle)) marked = `**${marked}**`;
    if (mark.strike) marked = `~~${marked}~~`;
    if (mark.link) marked = `[${marked}](${mark.link.replace(/[ ()<>]/g, encodeURIComponent)})`;
    return before + marked + after;
  }).join("").replace(/\t/g, " ");
}

export const markdown = documentOp({ extension: "md", type: "text/markdown", pictures: false, flowing: true, words: true }, (layout, _options, file, notes) => {
  const parts: string[] = [];
  let last: Paragraph | undefined;
  for (const block of unboxed(flowOf(layout.pages, file, notes))) {
    const before = last;
    last = block.kind === "paragraph" ? block : undefined;
    if (block.kind === "separator") parts.push("\n---\n");
    if (block.kind === "picture" && block.words) parts.push(`\n${escapeMarkdown(block.words)}\n`);
    if (block.kind === "table") {
      const rows = gridOf(block, (cell) => paragraphsOf(cell.blocks).map((paragraph) => (paragraph.list ? `${escapeMarkdown(paragraph.list.marker)} ` : "") + inline(paragraph.runs, { bold: cell.row > 0 })).join("<br>").replace(/\s*\n\s*/g, "<br>"));
      const line = (cells: string[]): string => `| ${cells.join(" | ")} |`;
      const right = block.columns.slice(1).map((_, column) => block.cells.some((cell) => cell.row > 0 && cell.column === column) && block.cells.every((cell) => cell.row === 0 || cell.column !== column || paragraphsOf(cell.blocks).every((paragraph) => paragraph.align === "right")));
      parts.push(`\n${[line(rows[0]!), line(right.map((is) => (is ? "---:" : "---"))), ...rows.slice(1).map(line)].join("\n")}\n`);
    }
    if (block.kind !== "paragraph") continue;
    if (isCode(block)) {
      parts.push(`\n\`\`\`\n${plain(block)}\n\`\`\`\n`);
      continue;
    }
    const content = inline(block.runs, { bold: !block.level });
    if (block.level) parts.push(`\n${"#".repeat(block.level)} ${content.replace(/\s*\n\s*/g, " ")}\n`);
    else if (block.list) {
      const number = /\d+/.exec(block.list.marker)?.[0];
      const step = "   ".repeat(block.list.level);
      parts.push(`${before?.list ? "" : "\n"}${step}${block.list.ordered && number ? `${number}.` : "-"} ${content.replace(/\s*\n\s*/g, `  \n${step}   `)}\n`);
    } else {
      // Signs that would start a list or a title.
      parts.push(`\n${content.replace(/^(\s*)([#+-]|\d+(?=[.)]\s))/, (_, space: string, sign: string) => (/\d/.test(sign) ? `${space}${sign}\\` : `${space}\\${sign}`)).replace(/ *\n */g, "  \n")}\n`);
    }
  }
  for (const { paragraph } of layout.pages.flatMap((page) => page.turned)) parts.push(`\n${escapeMarkdown(plain(paragraph))}\n`);
  return encode(parts.join("").trimStart());
});

const quoted = (value: string, separator: string): string => (/["\n]/.test(value) || value.includes(separator) ? `"${value.replaceAll('"', '""')}"` : value);

/** A file for each table. One cut by the end of a page is whole again. */
export const csv: Op = async (files, options, { progress }) => {
  const separator = options.separator === "semicolon" ? ";" : ",";
  const made = [];
  const notes: string[] = [];
  for (const [index, file] of files.entries()) {
    const layout = readText(file, false, (fraction) => progress((index + fraction) / files.length), notes);
    const flow = flowOf(layout.pages, file, notes), tables = tablesOf(flow);
    if (!tables.length) throw new UserError(`No table was found in ${file.name}. Use "PDF to text" to get its text.`);
    sayMissing(layout, file, notes, { margins: true, words: true });
    const written = new Set(tables.flatMap((table) => paragraphsOf([table])));
    if (paragraphsOf(flow).some((paragraph) => !written.has(paragraph)) || layout.pages.some((page) => page.turned.length)) notes.push(`${file.name}: only the tables are in the result. "PDF to Excel" and "PDF to text" also keep the texts around them.`);
    for (const [number, table] of tables.entries()) {
      const rows = gridOf(table, (cell) => quoted(cellText(cell).replace(/\u00a0|\u202f/g, " "), separator));
      // The first character tells Excel how the letters are written.
      made.push({ name: rename(file.name, tables.length > 1 ? `-table-${number + 1}` : "", "csv"), bytes: encode(`\ufeff${rows.map((row) => row.join(separator)).join("\r\n")}\r\n`), type: "text/csv" });
    }
  }
  return { files: made, notes };
};
