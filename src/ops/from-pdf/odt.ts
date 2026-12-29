import { height, width, type Block, type Box, type Cell, type Columns, type DocumentLayout, type PageLayout, type Paragraph, type Picture, type Style, type Table } from "../../engine/layout";
import { drawnOn, alignOf, edgesBeside, edgesOf, labelOf, lineBefore, Lists, numbering, partsOf, settle, stylesOf, tabPlace, withoutEdges, type Part, type Place } from "./document";
import { ALIGN, borderProperties, fontProperties, Package, pt, rowCells, xml } from "./opendocument";
import { documentOp, escapeXml, localeOf, withPageNumber } from "./shared";

interface More {
  before?: string; // written at the start of the first paragraph
  cut?: "page" | "column";
  master?: { name: string; start: number | undefined }; // the kind of page that starts here, and its number when it is not the next one
  page?: PageLayout; // whose numbers are written by the program
}

interface Item {
  list: number;
  level: number;
  content: string;
}

class Writer {
  readonly file = new Package();
  readonly body: Style;
  readonly titles: Map<number, Style>;
  private readonly lists = new Lists();
  private readonly last = new Map<number, string>(); // the last part of each list

  constructor(readonly layout: DocumentLayout) {
    ({ body: this.body, titles: this.titles } = stylesOf(layout));
  }

  private style(properties: Record<string, string | undefined>, { cut, master }: More, parent = "Standard", tabs = ""): string {
    return this.file.style("paragraph", xml("style:paragraph-properties", { "fo:margin-bottom": "0pt", "fo:break-before": cut, "style:page-number": master?.start === undefined ? undefined : String(master.start), ...properties }, tabs), { "style:parent-style-name": parent, "style:master-page-name": master?.name });
  }

  private paragraph(paragraph: Paragraph, place: Place, more: More): string | Item {
    const { tabs, level, list } = paragraph;
    const { before, left, right, first, line, exact } = settle(paragraph, place);
    const { page } = more;
    const numbered = (text: string): string => withPageNumber(text, labelOf(this.layout.pages, page!), this.layout.pages.length).map((part) => ("text" in part ? escapeXml(part.text) : `<text:page-${part.field === "page" ? "number" : "count"}/>`)).join("");
    const content = (more.before ?? "") + this.file.runs(paragraph, 1, page && numbered);
    const stops = tabs.length ? xml("style:tab-stops", {}, tabs.map((tab) => xml("style:tab-stop", { "style:position": pt(tabPlace(paragraph, tab.at, place) - (paragraph.rtl ? right : left)), "style:type": tab.align === "right" ? "right" : undefined })).join("")) : "";
    const style = this.style({
      "fo:text-align": ALIGN[alignOf(paragraph)], "fo:margin-top": pt(before), "fo:margin-left": list ? undefined : pt(left), "fo:margin-right": pt(right), "fo:text-indent": list ? undefined : pt(first),
      [exact ? "fo:line-height" : "style:line-height-at-least"]: pt(line), "style:writing-mode": paragraph.rtl ? "rl-tb" : undefined,
    }, more, level ? `Heading_20_${level}` : undefined, stops);
    if (level) return xml("text:h", { "text:style-name": style, "text:outline-level": level }, content);
    const written = xml("text:p", { "text:style-name": style }, content);
    if (!list) return written;
    const item = this.lists.use(paragraph, place);
    const { found } = this.lists;
    const levels = found[item.list]!.map((one) => {
      const color = xml("style:text-properties", { "fo:color": one.color });
      const position = xml("style:list-level-properties", { "text:list-level-position-and-space-mode": "label-alignment" }, xml("style:list-level-label-alignment", { "text:label-followed-by": "listtab", "text:list-tab-stop-position": pt(one.left), "fo:text-indent": pt(-one.hanging), "fo:margin-left": pt(one.left) }));
      const shared = { "text:level": one.level + 1 };
      return one.format === "bullet" ? xml("text:list-level-style-bullet", { ...shared, "text:bullet-char": one.marker }, position + color)
        : xml("text:list-level-style-number", { ...shared, "style:num-format": { decimal: "1", letter: "a", roman: "i" }[one.format], "style:num-prefix": one.before || undefined, "style:num-suffix": one.after, "text:start-value": one.start }, position + color);
    });
    this.definitions.set(item.list, xml("text:list-style", { "style:name": `List_${item.list}` }, levels.join("")));
    return { ...item, content: written };
  }

  /** Items that follow each other, where deeper ones are in lists of their own. */
  private items(items: Item[], level = 0): string {
    const entries: string[] = [];
    for (let at = 0; at < items.length; ) {
      const own = items[at]!.level <= level ? items[at++]!.content : "";
      const deeper = items.slice(at).findIndex((item) => item.level <= level);
      const end = deeper < 0 ? items.length : at + deeper;
      entries.push(xml("text:list-item", {}, own + (end > at ? this.items(items.slice(at, end), level + 1) : "")));
      at = end;
    }
    if (level) return xml("text:list", {}, entries.join(""));
    const { list } = items[0]!;
    const id = `list${this.count++}`;
    const goesOn = this.last.get(list);
    this.last.set(list, id);
    return xml("text:list", { "xml:id": id, "text:style-name": `List_${list}`, "text:continue-list": goesOn }, entries.join(""));
  }
  readonly definitions = new Map<number, string>();
  private count = 0;

  image(picture: Picture, layer: "inline" | "behind" | "over"): string {
    const [across, down] = [width(picture.box), height(picture.box)];
    const look = this.file.style("graphic", xml("style:graphic-properties", layer !== "inline"
      ? { "style:wrap": "run-through", "style:run-through": layer === "behind" ? "background" : "foreground", "style:horizontal-pos": "from-left", "style:horizontal-rel": "page", "style:vertical-pos": "from-top", "style:vertical-rel": "page" }
      : { "style:vertical-pos": "top", "style:vertical-rel": "baseline" }));
    const place = layer !== "inline" ? { "text:anchor-type": "char", "svg:x": pt(picture.box[0]), "svg:y": pt(picture.box[1]) } : { "text:anchor-type": "as-char" };
    return xml("draw:frame", { "draw:style-name": look, ...place, "svg:width": pt(across), "svg:height": pt(down) }, xml("draw:image", { "xlink:href": this.file.picture(picture), "xlink:type": "simple", "xlink:show": "embed", "xlink:actuate": "onLoad" }));
  }

  /** A line of no height, where only its space or its border counts. */
  thin(before: number, more: More, properties: Record<string, string> = {}): string {
    return xml("text:p", { "text:style-name": this.style({ "fo:margin-top": pt(Math.max(0, before)), "fo:line-height": "1pt", ...properties }, more) }, more.before ?? "");
  }

  blocks(blocks: Block[], place: Place, more: More = {}): string {
    const written = blocks.map((block, index) => {
      const first: More = index ? { page: more.page } : more;
      if (block.kind === "paragraph") return this.paragraph(block, place, first);
      const before = place.tight * Math.max(0, block.box[1] - place.y);
      place.y = Math.max(place.y, block.box[1]) + height(block.box);
      if (block.kind === "picture") {
        const centered = Math.abs(block.box[0] + block.box[2] - place.left - place.right) < 4;
        return xml("text:p", { "text:style-name": this.style({ "fo:margin-top": pt(before), "fo:text-align": centered ? "center" : "start", "fo:margin-left": centered ? undefined : pt(block.box[0] - place.left) }, first) }, (first.before ?? "") + this.image(block, "inline"));
      }
      if (block.kind === "separator") {
        place.y = block.box[3] + 1;
        return this.thin(before - 1, first, { "fo:margin-left": pt(Math.max(0, block.box[0] - place.left)), "fo:margin-right": pt(Math.max(0, place.right - block.box[2])), "style:join-border": "false", "fo:border-bottom": `${pt(Math.max(0.25, block.border.width))} solid ${block.border.color}` });
      }
      const needed = before > 1 || first.cut || first.master || first.before || (index > 0 && blocks[index - 1]!.kind !== "paragraph");
      return (needed ? this.thin(before - 1, first) : "") + (block.kind === "table" ? this.table(block, place, more.page) : this.sideBySide(block, place));
    });
    const parts: (string | Item[])[] = [];
    for (const part of written) {
      const last = parts.at(-1);
      if (typeof part === "string") parts.push(part);
      else if (Array.isArray(last) && last[0]!.list === part.list) last.push(part);
      else parts.push([part]);
    }
    return parts.map((part) => (typeof part === "string" ? part : this.items(part))).join("");
  }

  private cell(blocks: Block[], box: Box, centered: boolean, page?: PageLayout): string {
    const y = centered && blocks.length ? Math.min(...blocks.map((block) => block.box[1])) - 2 : box[1];
    const content = this.blocks(blocks, { left: box[0], right: box[2], y, tight: 1, spare: 0 }, { page });
    return !blocks.length || blocks.at(-1)!.kind === "table" || blocks.at(-1)!.kind === "columns" ? content + this.thin(0, {}) : content;
  }

  private grid(columns: number[], left: number, heights: number[], cells: (Pick<Cell, "row" | "column" | "rowSpan" | "columnSpan" | "borders" | "fill"> & { centered: boolean; padding: [number, number]; content: string })[]): string {
    const count = columns.length - 1;
    const look = this.file.style("table", xml("style:table-properties", { "style:width": pt(columns.at(-1)! - columns[0]!), "table:align": "left", "fo:margin-left": pt(left), "table:border-model": "collapsing" }));
    const rows = heights.map((_, row) => ({ cells: cells.filter((cell) => cell.row === row) }));
    return xml("table:table", { "table:style-name": look }, columns.slice(1).map((edge, index) => xml("table:table-column", { "table:style-name": this.file.style("table-column", xml("style:table-column-properties", { "style:column-width": pt(edge - columns[index]!) })) })).join("") +
      heights.map((tall, row) => xml("table:table-row", { "table:style-name": this.file.style("table-row", xml("style:table-row-properties", { "style:min-row-height": pt(tall - 0.5), "fo:keep-together": "always" })) }, rowCells(rows, row, count).map((cell) => {
        if (cell === "covered") return "<table:covered-table-cell/>";
        if (!cell) return "<table:table-cell/>";
        const own = this.file.style("table-cell", xml("style:table-cell-properties", { ...borderProperties(cell.borders), "fo:background-color": cell.fill, "style:vertical-align": cell.centered ? "middle" : "top", "fo:padding-top": "0pt", "fo:padding-bottom": "0pt", "fo:padding-left": pt(cell.padding[0]), "fo:padding-right": pt(cell.padding[1]) }));
        return xml("table:table-cell", { "table:style-name": own, "office:value-type": "string", "table:number-columns-spanned": cell.columnSpan > 1 ? cell.columnSpan : undefined, "table:number-rows-spanned": cell.rowSpan > 1 ? cell.rowSpan : undefined }, cell.content);
      }).join(""))).join(""));
  }

  private table(table: Table, place: Place, page?: PageLayout): string {
    const { rows, cells } = table, edges = edgesOf(table, place);
    const offsets = (space: (cell: Cell, block: Block) => number): number => Math.max(0, Math.min(5.4, ...cells.flatMap((cell) => cell.blocks.map((block) => space(cell, block)))));
    const padding: [number, number] = [offsets((cell, block) => block.box[0] - cell.box[0]), offsets((cell, block) => cell.box[2] - block.box[2] - 0.5)];
    return this.grid(edges, edges[0]! - place.left, rows.slice(1).map((edge, row) => edge - rows[row]!), cells.map((cell) => {
      const [top, bottom] = [Math.min(...cell.blocks.map((block) => block.box[1])) - cell.box[1], cell.box[3] - Math.max(...cell.blocks.map((block) => block.box[3]))];
      const centered = Math.abs(top - bottom) < 4;
      return { ...cell, centered, padding, content: this.cell(cell.blocks, [cell.box[0] + padding[0], cell.box[1], cell.box[2] - padding[1], cell.box[3]], centered, page) };
    }));
  }

  private sideBySide(block: Columns, place: Place): string {
    const { columns, box } = block;
    const edges = edgesBeside(block, place);
    return this.grid(edges, edges[0]! - place.left, [height(box)], columns.map((column, index) => ({
      row: 0, column: index, rowSpan: 1, columnSpan: 1, borders: { left: lineBefore(block, index)?.border }, centered: false, padding: [0, 0],
      content: this.cell(column.blocks, [edges[index]!, box[1], edges[index + 1]!, box[3]], false),
    })));
  }

  /** A kind of page: its size, its margins, its header and its footer. */
  master({ page, frame }: Part, index: number): { layout: string; master: string } {
    const edge = (blocks: Block[], y: number): string => this.blocks(blocks, { left: frame.left, right: frame.right, y, tight: 1, spare: 0 }, { page });
    const [head, foot] = [page.header.map((block) => block.box), page.footer.map((block) => block.box)];
    const [headTop, headBottom] = [Math.min(frame.top, ...head.map((box) => box[1])), Math.max(0, ...head.map((box) => box[3]))];
    const footTop = Math.min(page.height, ...foot.map((box) => box[1]));
    // The texts end above the footer, though those of a page without one may go lower.
    const end = page.blocks.every((block) => block.box[3] < footTop) ? Math.min(frame.bottom, footTop - 2) : frame.bottom;
    const footBottom = Math.max(end, ...foot.map((box) => box[3]));
    const name = `Page_${index}`;
    return {
      layout: xml("style:page-layout", { "style:name": name }, xml("style:page-layout-properties", {
        "fo:page-width": pt(page.width), "fo:page-height": pt(page.height), "style:print-orientation": page.width > page.height ? "landscape" : "portrait", "fo:background-color": page.background || undefined,
        "fo:margin-left": pt(frame.left), "fo:margin-right": pt(page.width - frame.right), "fo:margin-top": pt(headTop), "fo:margin-bottom": pt(page.height - (foot.length ? footBottom : frame.bottom)),
      }) + (head.length ? xml("style:header-style", {}, xml("style:header-footer-properties", { "fo:min-height": pt(frame.top - headTop), "fo:margin-bottom": pt(Math.max(0, frame.top - headBottom - 2)) })) : "")
        + (foot.length ? xml("style:footer-style", {}, xml("style:header-footer-properties", { "fo:min-height": pt(footBottom - end), "fo:margin-top": pt(Math.max(0, footTop - end - 2)) })) : "")),
      master: xml("style:master-page", { "style:name": name, "style:page-layout-name": name }, (head.length ? xml("style:header", {}, edge(page.header, headTop)) : "") + (foot.length ? xml("style:footer", {}, edge(page.footer, footTop)) : "")),
    };
  }
}

export const odt = documentOp({ extension: "odt", type: "application/vnd.oasis.opendocument.text", drawsTurned: true }, (read, _options, source, notes) => {
  const layout = withoutEdges(read), writer = new Writer(layout);
  const { file, body, titles } = writer;
  const kinds: { layout: string; master: string }[] = [];
  const written: string[] = [], startOf = numbering(layout.pages);
  let last: { kind: string; key: string; name: string } | undefined;
  let open: { style: string; content: string } | undefined; // the texts in columns
  const close = () => {
    if (open) written.push(xml("text:section", { "text:style-name": open.style, "text:name": `Columns ${written.length + 1}` }, open.content));
    open = undefined;
  };
  for (const part of partsOf(layout.pages, source, notes)) {
    const { page, frame, columns, key, sides, first, gap, groups } = part;
    const kind = [page.width, page.height, page.background, frame.top, frame.left, sides].map((value) => (typeof value === "number" ? Math.round(value) : value)).join(" ");
    const starts = first && last?.kind !== kind;
    if (starts) kinds.push(writer.master(part, kinds.length + 1));
    const name = `Page_${kinds.length}`;
    if (starts || last?.key !== key || !first) close();
    if (gap) written.push(writer.thin(gap - 1, {}));
    let anchors = first ? drawnOn(page).map(({ picture, behind }) => writer.image(picture, behind ? "behind" : "over")).join("") : "";
    if (anchors && !groups.some((group) => group.blocks.length)) groups[0]!.blocks.push({ kind: "separator", box: [frame.left, frame.top, frame.left, frame.top], border: { color: "#ffffff", width: 0, dotted: false } });
    let master = starts ? { name, start: startOf(page) } : undefined;
    if (columns && master) {
      // The section cannot say which kind of page it needs.
      written.push(xml("text:p", { "text:style-name": file.style("paragraph", xml("style:paragraph-properties", { "fo:line-height": "1pt", "style:page-number": master.start === undefined ? undefined : String(master.start) }), { "style:parent-style-name": "Standard", "style:master-page-name": master.name }) }, anchors));
      [anchors, master] = ["", undefined];
    }
    for (const { blocks, place, break: cut } of groups) {
      if (!blocks.length) continue;
      const content = writer.blocks(blocks, place, { before: anchors, master, cut: master ? undefined : cut });
      [anchors, master] = ["", undefined];
      if (!columns) {
        written.push(content);
        continue;
      }
      open ??= {
        content: "",
        style: file.style("section", xml("style:section-properties", { "text:dont-balance-text-columns": "true", "fo:margin-left": pt(columns.columns[0]!.box[0] - frame.left), "fo:margin-right": pt(Math.max(0, frame.right - columns.columns.at(-1)!.box[2])) }, columnsOf(columns))),
      };
      open.content += content;
    }
    last = { kind, key, name };
  }
  close();
  const locale = localeOf(layout.language);
  const language = { ...(locale && { "fo:language": locale[0], "fo:country": locale[1] }), "fo:hyphenate": layout.hyphenated ? "true" : "false", "fo:hyphenation-remain-char-count": "2", "fo:hyphenation-push-char-count": "2" };
  const standard = xml("style:style", { "style:name": "Standard", "style:family": "paragraph" }, xml("style:text-properties", { ...fontProperties(body, body.size), ...language }));
  const headings = [...titles].map(([level, title]) => xml("style:style", { "style:name": `Heading_20_${level}`, "style:display-name": `Heading ${level}`, "style:family": "paragraph", "style:parent-style-name": "Standard", "style:default-outline-level": level }, xml("style:paragraph-properties", { "fo:keep-with-next": "always" }) + xml("style:text-properties", fontProperties(title, title.size))));
  return file.zip("text", written.join(""), { styles: standard + headings.join(""), automatic: kinds.map((kind) => kind.layout).join(""), master: kinds.map((kind) => kind.master).join("") }, layout.title, [...writer.definitions.values()].join(""));
});

function columnsOf({ columns, lines: [line] }: Columns): string {
  return xml("style:columns", { "fo:column-count": columns.length, "fo:column-gap": pt(columns[1]!.box[0] - columns[0]!.box[2]) }, (line ? xml("style:column-sep", { "style:width": pt(line.border.width), "style:color": line.border.color, "style:height": "100%", "style:style": line.border.dotted ? "dotted" : "solid" }) : "") + columns.map(({ box }, index) => {
    const before = index ? (box[0] - columns[index - 1]!.box[2]) / 2 : 0, after = index < columns.length - 1 ? (columns[index + 1]!.box[0] - box[2]) / 2 : 0;
    return xml("style:column", { "style:rel-width": `${Math.round((width(box) + before + after) * 20)}*`, "fo:start-indent": pt(before), "fo:end-indent": pt(after) });
  }).join(""));
}
