import { height, paragraphsOf, union, width, type Box, type Paragraph, type Table } from "../../engine/layout";
import { ALIGN, borderProperties, Package, pt, rowCells, xml } from "./opendocument";
import { alignOf } from "./document";
import { documentOp } from "./shared";
import { numbersOf, slidesOf, spaceAbove, textBox, type Slide } from "./slides";

export const odp = documentOp({ extension: "odp", type: "application/vnd.oasis.opendocument.presentation" }, (layout) => {
  const file = new Package();
  const { width: wide, height: tall, slides } = slidesOf(layout);
  const pages = slides.map((slide, index) => {
    const { background } = slide.page;
    const style = file.style("drawing-page", xml("style:drawing-page-properties", background ? { "draw:fill": "solid", "draw:fill-color": background, "presentation:background-visible": "true" } : { "draw:fill": "none" }));
    const items = slide.items.map((item) => {
      if (item.kind === "shape") {
        const { fill, border, radius } = item;
        const look = file.style("graphic", xml("style:graphic-properties", { ...(fill ? { "draw:fill": "solid", "draw:fill-color": fill } : { "draw:fill": "none" }), ...(border ? { ...(border.dotted ? { "draw:stroke": "dash", "draw:stroke-dash": "Dots" } : { "draw:stroke": "solid" }), "svg:stroke-width": pt(border.width * slide.scale), "svg:stroke-color": border.color } : { "draw:stroke": "none" }) }));
        return xml("draw:rect", { "draw:style-name": look, ...placeOf(slide, item.box), "draw:corner-radius": radius ? pt(radius * slide.scale) : undefined });
      }
      if (item.kind === "picture") return xml("draw:frame", placeOf(slide, item.box), xml("draw:image", { "xlink:href": file.picture(item.picture), "xlink:type": "simple", "xlink:show": "embed", "xlink:actuate": "onLoad" }));
      if (item.kind === "table") return xml("draw:frame", placeOf(slide, item.box), tableOf(file, item.table, slide.scale));
      const { box, wraps } = item.angle ? { box: item.box, wraps: false } : textBox(item);
      const look = file.style("graphic", xml("style:graphic-properties", { "draw:fill": "none", "draw:stroke": "none", "fo:padding-top": "0pt", "fo:padding-right": "0pt", "fo:padding-bottom": "0pt", "fo:padding-left": "0pt", "draw:auto-grow-height": "false", "draw:auto-grow-width": "false", "fo:wrap-option": wraps ? "wrap" : "no-wrap", "draw:textarea-vertical-align": "top" }));
      const content = xml("draw:text-box", {}, texts(file, item.paragraphs, slide.scale));
      const place = placeOf(slide, box);
      if (!item.angle) return xml("draw:frame", { "draw:style-name": look, ...place }, content);
      // Turned around its top left corner, then put where that corner goes.
      const up = item.angle < 0;
      const [across, down] = [1.08 * height(box) * slide.scale, width(box) * slide.scale];
      const corner = [slide.left + (up ? box[0] : box[2]) * slide.scale, slide.top + (up ? box[3] : box[1]) * slide.scale] as const;
      return xml("draw:frame", { "draw:style-name": look, "svg:width": pt(across), "svg:height": pt(down), "draw:transform": `rotate(${((-item.angle * Math.PI) / 180).toFixed(4)}) translate(${pt(corner[0])} ${pt(corner[1])})` }, content);
    });
    return xml("draw:page", { "draw:name": `Page ${index + 1}`, "draw:style-name": style, "draw:master-page-name": "Default" }, items.join(""));
  });
  return file.zip("presentation", pages.join(""), {
    styles: xml("draw:stroke-dash", { "draw:name": "Dots", "draw:style": "round", "draw:dots1": 1, "draw:dots1-length": "1pt", "draw:distance": "2pt" }),
    automatic: xml("style:page-layout", { "style:name": "Slide" }, xml("style:page-layout-properties", { "fo:page-width": pt(wide), "fo:page-height": pt(tall), "fo:margin": "0pt", "style:print-orientation": wide > tall ? "landscape" : "portrait" })) + xml("style:style", { "style:name": "Paper", "style:family": "drawing-page" }),
    master: xml("style:master-page", { "style:name": "Default", "style:page-layout-name": "Slide", "draw:style-name": "Paper" }),
  }, layout.title);
});

const placeOf = ({ scale, left, top }: Slide, box: Box) => ({ "svg:x": pt(left + box[0] * scale), "svg:y": pt(top + box[1] * scale), "svg:width": pt(width(box) * scale), "svg:height": pt(height(box) * scale) });

function texts(file: Package, paragraphs: Paragraph[], scale: number): string {
  const numbers = numbersOf(paragraphs), within = union(paragraphs.map((paragraph) => paragraph.box));
  return paragraphs.map((paragraph, index) => {
    const { list, lines, leading, indent, rtl, box } = paragraph;
    const hanging = list ? Math.max(9, -indent) * scale : 0;
    const left = hanging + (rtl ? within[2] - box[2] : box[0] - within[0]) * scale;
    const style = file.style("paragraph", xml("style:paragraph-properties", {
      "fo:text-align": ALIGN[alignOf(paragraph)], "fo:margin-top": pt(index ? spaceAbove(paragraphs[index - 1]!, paragraph) * scale : 0), "fo:margin-bottom": "0pt", "fo:line-height": lines.length > 1 ? pt(leading * scale) : undefined,
      "fo:margin-left": list ? undefined : "0pt", "fo:text-indent": list ? undefined : pt(Math.max(0, indent) * scale), "style:writing-mode": paragraph.rtl ? "rl-tb" : undefined,
    }));
    const content = xml("text:p", { "text:style-name": style }, file.runs(paragraph, scale));
    if (!list) return content;
    const { font, color } = paragraph.runs[0]!.style;
    const number = numbers[index];
    const properties = xml("style:list-level-properties", { "text:space-before": pt(left - hanging), "text:min-label-width": pt(hanging) }) + xml("style:text-properties", { "fo:font-family": `'${font}'`, "fo:color": color, "fo:font-size": "100%" });
    const bullets = file.named((name) => xml("text:list-style", { "style:name": name }, number
      ? xml("text:list-level-style-number", { "text:level": 1, "style:num-format": number.kind, "style:num-prefix": number.before, "style:num-suffix": number.after }, properties)
      : xml("text:list-level-style-bullet", { "text:level": 1, "text:bullet-char": list.marker }, properties)));
    return xml("text:list", { "text:style-name": bullets }, xml("text:list-item", { "text:start-value": number?.value }, content));
  }).join("");
}

function tableOf(file: Package, table: Table, scale: number): string {
  const count = table.columns.length - 1;
  const rows = table.rows.slice(1).map((edge, row) => ({ tall: (edge - table.rows[row]!) * scale, cells: table.cells.filter((cell) => cell.row === row) }));
  const columns = table.columns.slice(1).map((edge, index) => xml("table:table-column", { "table:style-name": file.style("table-column", xml("style:table-column-properties", { "style:column-width": pt((edge - table.columns[index]!) * scale) })) }));
  return xml("table:table", {}, columns.join("") + rows.map((row, index) => {
    const cells = rowCells(rows, index, count).map((cell) => {
      if (cell === "covered") return "<table:covered-table-cell/>";
      if (!cell) return "<table:table-cell/>";
      const paragraphs = paragraphsOf(cell.blocks);
      const side = (space: number): string => pt(Math.max(0, Math.min(8, space - 1)) * scale);
      const [left, right] = [Math.min(...paragraphs.map((own) => own.box[0])) - cell.box[0], cell.box[2] - Math.max(...paragraphs.map((own) => own.box[2]))];
      const align = paragraphs[0]?.align ?? "left";
      const look = file.style("table-cell", xml("loext:graphic-properties", { ...(cell.fill ? { "draw:fill": "solid", "draw:fill-color": cell.fill } : { "draw:fill": "none" }), "draw:textarea-vertical-align": "middle", "fo:padding-top": "0pt", "fo:padding-bottom": "0pt", "fo:padding-left": align === "left" ? side(left) : "0pt", "fo:padding-right": align === "right" ? side(right) : "0pt" }) + xml("style:table-cell-properties", { "fo:background-color": cell.fill, "style:vertical-align": "middle" }) + xml("style:paragraph-properties", borderProperties(cell.borders)));
      return xml("table:table-cell", { "table:style-name": look, "table:number-columns-spanned": cell.columnSpan > 1 ? cell.columnSpan : undefined, "table:number-rows-spanned": cell.rowSpan > 1 ? cell.rowSpan : undefined }, texts(file, paragraphs, scale));
    });
    return xml("table:table-row", { "table:style-name": file.style("table-row", xml("style:table-row-properties", { "style:row-height": pt(row.tall) })) }, cells.join(""));
  }).join(""));
}
