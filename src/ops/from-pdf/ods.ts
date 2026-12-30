import { ALIGN, borderProperties, fontProperties, Package, pt, rowCells, xml } from "./opendocument";
import { documentOp, escapeXml } from "./shared";
import { isLong, sheetsOf, type SheetCell } from "./sheets";

const paragraphs = (text: string): string => text.split("\n").map((line) => xml("text:p", {}, escapeXml(line))).join("");
const literal = (text: string): string => (text ? xml("number:text", {}, escapeXml(text)) : "");

function dataStyle(file: Package, { value, date }: SheetCell): string | undefined {
  if (date) {
    const parts = date.format.split(/([^a-z])/).map((part) => (part.startsWith("d") ? xml("number:day", part.length === 2 ? { "number:style": "long" } : {}) : part.startsWith("m") ? xml("number:month", { "number:textual": part.length > 2 ? "true" : undefined, "number:style": part.length === 3 ? undefined : "long" }) : part.startsWith("y") ? xml("number:year", part.length === 4 ? { "number:style": "long" } : {}) : literal(part)));
    return file.named((name) => xml("number:date-style", { "style:name": name, "number:language": date.language }, parts.join("")));
  }
  if (!value) return undefined;
  const digits = xml("number:number", { "number:decimal-places": value.decimals, "number:min-decimal-places": value.decimals, "number:min-integer-digits": 1, "number:grouping": value.grouped ? "true" : undefined });
  return file.named((name) => xml(value.kind === "percent" ? "number:percentage-style" : "number:number-style", { "style:name": name }, literal(value.before) + digits + literal(value.kind === "percent" ? "%" : value.after && ` ${value.after}`)));
}

export const ods = documentOp({ extension: "ods", type: "application/vnd.oasis.opendocument.spreadsheet", pictures: false, flowing: true }, (layout, options, source, notes) => {
  const file = new Package();
  const tables = sheetsOf(layout, options, source, notes).map(({ name, widths, rows, rtl }) => {
    const paper = file.style("table", xml("style:table-properties", { "table:display": "true", "style:writing-mode": rtl ? "rl-tb" : "lr-tb" }), { "style:master-page-name": "Default" });
    const count = Math.max(1, widths.length, ...rows.flatMap((row) => row.cells.map((cell) => cell.column + cell.columnSpan)));
    const columns = Array.from({ length: count }, (_, index) => xml("table:table-column", { "table:style-name": file.style("table-column", xml("style:table-column-properties", { "style:column-width": pt((widths[index] ?? 72) * 1.05) })) }));
    const written = rows.map((row, index) => {
      const cells = rowCells(rows, index, count).map((cell) => {
        if (cell === "covered") return "<table:covered-table-cell/>";
        if (!cell) return "<table:table-cell/>";
        const { value, date } = cell;
        const style = file.style("table-cell",
          xml("style:table-cell-properties", { ...borderProperties(cell.borders), "fo:background-color": cell.fill, "style:vertical-align": "middle", "fo:wrap-option": isLong(cell) ? "wrap" : undefined }) +
          xml("style:paragraph-properties", { "fo:text-align": ALIGN[cell.align === "justify" ? "left" : cell.align] }) + xml("style:text-properties", fontProperties(cell, cell.size)),
          { "style:data-style-name": dataStyle(file, cell) });
        return xml("table:table-cell", {
          "table:style-name": style, "table:number-columns-spanned": cell.columnSpan > 1 ? cell.columnSpan : undefined, "table:number-rows-spanned": cell.rowSpan > 1 ? cell.rowSpan : undefined,
          ...(value ? { "office:value-type": value.kind === "percent" ? "percentage" : "float", "office:value": value.number } : date ? { "office:value-type": "date", "office:date-value": date.date.toISOString().slice(0, 10) } : cell.text ? { "office:value-type": "string" } : {}),
        }, cell.state ? xml("text:p", {}, xml("text:span", { "text:style-name": file.style("text", xml("style:text-properties", { "fo:color": cell.state })) }, "● ") + escapeXml(cell.text.slice(2))) : cell.text ? paragraphs(cell.text) : "");
      });
      return xml("table:table-row", { "table:style-name": file.style("table-row", xml("style:table-row-properties", { "style:row-height": pt(Math.max(12, row.height)), "style:use-optimal-row-height": "false" })) }, cells.join(""));
    });
    return xml("table:table", { "table:name": name, "table:style-name": paper }, columns.join("") + written.join(""));
  });
  return file.zip("spreadsheet", tables.join(""), {
    automatic: xml("style:page-layout", { "style:name": "Paper" }, xml("style:page-layout-properties", { "style:scale-to-X": 1, "style:scale-to-Y": 0 })),
    master: xml("style:master-page", { "style:name": "Default", "style:page-layout-name": "Paper" }),
  }, layout.title);
});
