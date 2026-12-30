import {
  AlignmentType, BorderStyle, Column, ColumnBreak, Document, ExternalHyperlink, Footer, Header, HeadingLevel, HeightRule, HorizontalPositionRelativeFrom, ImageRun, LevelFormat, LineRuleType, Packer, PageNumber,
  Paragraph as Text, SectionType, ShadingType, Tab, Table as Grid, TableCell, TableLayoutType, TableRow, TabStopType, TextRun, UnderlineType, VerticalAlignTable, VerticalPositionRelativeFrom, WidthType,
  type ILevelsOptions, type IRunOptions, type ISectionOptions, type ParagraphChild,
} from "docx";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { height, width, type Block, type Border, type Box, type Columns, type DocumentLayout, type PageLayout, type Paragraph, type Picture, type Style, type Table } from "../../engine/layout";
import { colorPicture, drawnOn, edgesBeside, edgesOf, labelOf, lineBefore, Lists, numbering, partsOf, settle, stylesOf, tabPlace, withoutEdges, type Place } from "./document";
import { documentOp, fromRight, hasTitles, isRtl, localeOf, RTL, sizeOf, withPageNumber } from "./shared";

const twips = (points: number): number => Math.round(points * 20);
const hex = (color: string): string => color.slice(1);
const ALIGN = { left: AlignmentType.LEFT, right: AlignmentType.RIGHT, center: AlignmentType.CENTER, justify: AlignmentType.JUSTIFIED };
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
const NONE = { style: BorderStyle.NONE, size: 0, color: "auto" };

type Child = Text | Grid;

class Writer {
  private readonly lists = new Lists();
  readonly body: Style;
  readonly titles: Map<number, Style>;

  constructor(readonly layout: DocumentLayout) {
    ({ body: this.body, titles: this.titles } = stylesOf(layout));
  }

  /** A run says only what its paragraph style does not. */
  private format(paragraph: Paragraph, run: Paragraph["runs"][number]): IRunOptions {
    const base = this.titles.get(paragraph.level) ?? { ...this.body, bold: false, italic: false };
    const { style } = run;
    const size = sizeOf(paragraph, run);
    return {
      font: style.font === base.font ? undefined : style.font,
      size: size === base.size ? undefined : Math.round(size * 2),
      color: style.color === base.color ? undefined : hex(style.color),
      bold: style.bold === base.bold ? undefined : style.bold,
      italics: style.italic === base.italic ? undefined : style.italic,
      underline: style.underline ? { type: style.underline === "dotted" ? UnderlineType.DOTTED : UnderlineType.SINGLE } : undefined,
      strike: style.strike || undefined,
      characterSpacing: twips(style.spacing) || undefined,
      superScript: style.rise > 0 || undefined,
      subScript: style.rise < 0 || undefined,
      shading: style.highlight ? { type: ShadingType.CLEAR, fill: hex(style.highlight), color: "auto" } : undefined,
      rightToLeft: RTL.test(run.text) || (paragraph.rtl && !/\p{L}/u.test(run.text)) || undefined,
    };
  }

  private children(paragraph: Paragraph, page?: PageLayout): ParagraphChild[] {
    return paragraph.runs.flatMap((run): ParagraphChild[] => {
      const format = this.format(paragraph, run);
      const pieces = run.text.split(/([\n\t])/).filter(Boolean).flatMap((piece): TextRun[] => {
        if (piece === "\n") return [new TextRun({ ...format, break: 1 })];
        if (piece === "\t") return [new TextRun({ ...format, children: [new Tab()] })];
        if (!page) return [new TextRun({ ...format, text: piece })];
        return withPageNumber(piece, labelOf(this.layout.pages, page), this.layout.pages.length).map((part) => new TextRun({ ...format, children: ["text" in part ? part.text : part.field === "page" ? PageNumber.CURRENT : PageNumber.TOTAL_PAGES] }));
      });
      return run.style.link ? [new ExternalHyperlink({ link: run.style.link, children: pieces })] : pieces;
    });
  }

  /** The numbering as Word describes it. */
  numbering(): { reference: string; levels: ILevelsOptions[] }[] {
    const formats = { bullet: LevelFormat.BULLET, decimal: LevelFormat.DECIMAL, letter: LevelFormat.LOWER_LETTER, roman: LevelFormat.LOWER_ROMAN };
    return this.lists.found.map((levels, index) => ({
      reference: `list-${index}`,
      levels: levels.map(({ level, start, format, before, after, marker, left, hanging, color }) => ({
        level, start, alignment: AlignmentType.LEFT, format: formats[format], text: format === "bullet" ? marker : `${before}%${level + 1}${after}`,
        style: { run: { color: hex(color) }, paragraph: { indent: { left: twips(left), hanging: twips(hanging) } } },
      })),
    }));
  }

  paragraph(paragraph: Paragraph, place: Place, more: { before?: ParagraphChild[]; pageBreakBefore?: boolean; page?: PageLayout } = {}): Text {
    const { tabs, level, rtl } = paragraph;
    const { before, first, line, exact, ...sides } = settle(paragraph, place);
    // Word counts from the side where the lines start.
    const [left, right] = rtl ? [sides.right, sides.left] : [sides.left, sides.right];
    const item = paragraph.list && this.lists.use(paragraph, place);
    // Some programs take the two sides from one place only.
    const own = item && right ? this.lists.found[item.list]!.find((other) => other.level === item.level)! : undefined;
    return new Text({
      heading: level ? HEADINGS[level - 1] : undefined,
      alignment: ALIGN[paragraph.align], // the library turns the sides of a text that is read from the right
      pageBreakBefore: more.pageBreakBefore,
      bidirectional: rtl,
      numbering: item && { reference: `list-${item.list}`, level: item.level },
      spacing: { before: twips(before), after: 0, line: twips(line), lineRule: exact ? LineRuleType.EXACT : LineRuleType.AT_LEAST },
      indent: { ...(own ? { left: twips(own.left), hanging: twips(own.hanging) } : left && !item ? { left: twips(left) } : {}), ...(right ? { right: twips(right) } : {}), ...(first ? { [first > 0 ? "firstLine" : "hanging"]: twips(Math.abs(first)) } : {}) },
      tabStops: tabs.map((tab) => ({ type: tab.align === "right" ? TabStopType.RIGHT : TabStopType.LEFT, position: twips(tabPlace(paragraph, tab.at, place)) })),
      children: [...(more.before ?? []), ...this.children(paragraph, more.page)],
    });
  }

  image(picture: Picture, place: "inline" | "behind" | "over", order = 0): ImageRun {
    const [across, down] = [width(picture.box), height(picture.box)];
    const emu = (points: number): number => Math.round(points * 12700);
    return new ImageRun({
      type: picture.type === "image/png" ? "png" : "jpg", data: picture.bytes,
      altText: picture.words ? { name: "Drawing", description: picture.words } : undefined,
      transformation: { width: across * (4 / 3), height: down * (4 / 3) },
      floating: place !== "inline" ? {
        behindDocument: place === "behind", allowOverlap: true, zIndex: order,
        horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, offset: emu(picture.box[0]) },
        verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, offset: emu(picture.box[1]) },
      } : undefined,
    });
  }

  /** The blocks of a place, from top to bottom. */
  blocks(blocks: Block[], place: Place, more: Parameters<Writer["paragraph"]>[2] = {}): Child[] {
    return blocks.flatMap((block, index): Child[] => {
      const first = index === 0 ? more : {};
      if (block.kind === "paragraph") return [this.paragraph(block, place, { page: more.page, ...first })];
      const before = place.tight * Math.max(0, block.box[1] - place.y);
      place.y = Math.max(place.y, block.box[1]) + height(block.box);
      if (block.kind === "picture") {
        const centered = Math.abs(block.box[0] + block.box[2] - place.left - place.right) < 4;
        return [new Text({
          spacing: { before: twips(before), after: 0 }, alignment: centered ? AlignmentType.CENTER : AlignmentType.LEFT, pageBreakBefore: first.pageBreakBefore,
          indent: centered ? undefined : { left: twips(block.box[0] - place.left) }, children: [...(first.before ?? []), this.image(block, "inline")],
        })];
      }
      if (block.kind === "separator") {
        place.y = block.box[3] + 1;
        const isNext = index > 0 && blocks[index - 1]!.kind === "separator";
        const thin = { after: 0, line: 20, lineRule: LineRuleType.EXACT };
        // Neighbors with the same line and the same sides are drawn as one: an empty paragraph stands between them.
        return [...(isNext ? [new Text({ spacing: { before: 0, ...thin } })] : []), new Text({
          pageBreakBefore: first.pageBreakBefore, children: first.before ?? [], spacing: { before: twips(Math.max(0, before - (isNext ? 2 : 1))), ...thin },
          indent: { left: twips(Math.max(0, block.box[0] - place.left)), right: twips(Math.max(0, place.right - block.box[2])) }, border: { bottom: borderOf(block.border) },
        })];
      }
      // Tables cannot have a space above them: a small paragraph makes it, and keeps two tables apart.
      const spacer = new Text({ pageBreakBefore: first.pageBreakBefore, children: first.before ?? [], spacing: { before: 0, after: 0, line: Math.max(20, twips(before)), lineRule: LineRuleType.EXACT } });
      const needed = before > 1 || first.pageBreakBefore || first.before?.length || (index > 0 && blocks[index - 1]!.kind !== "paragraph");
      const grid = block.kind === "table" ? this.table(block, place, more.page) : this.sideBySide(block, place);
      return needed ? [spacer, grid] : [grid];
    });
  }

  private cellChildren(blocks: Block[], box: Box, { tight, spare }: Pick<Place, "tight" | "spare">, centered: boolean, page?: PageLayout): Child[] {
    const place: Place = { left: box[0], right: box[2], y: centered && blocks.length ? Math.min(...blocks.map((block) => block.box[1])) - 2 : box[1], tight, spare };
    return this.ended(this.blocks(blocks, place, { page }));
  }

  /** A cell, a header and a footer have to end with a paragraph. */
  ended(children: Child[]): Child[] {
    return !children.length || children.at(-1) instanceof Grid ? [...children, new Text({ spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT } })] : children;
  }

  private table(drawn: Table, place: Place, page?: PageLayout): Grid {
    const rtl = isRtl([drawn]), table = rtl ? fromRight(drawn) : drawn;
    const offsets = table.cells.filter((cell) => cell.blocks.length).map((cell) => Math.min(...cell.blocks.map((block) => block.box[0])) - cell.box[0]);
    const padding = Math.min(Math.max(0, Math.min(5.4, ...offsets)), 20);
    const edges = edgesOf(table, place), total = edges.at(-1)! - edges[0]!;
    const after = Math.max(0, Math.min(padding, ...table.cells.flatMap((cell) => cell.blocks.map((block) => cell.box[2] - block.box[2] - 0.5))));
    // The lines around the rows take some of their height. Colors without lines are as high as they are drawn, for what is drawn below them.
    const lined = table.cells.every((cell) => !cell.fill) || table.cells.some(({ borders }) => borders.top || borders.bottom), slack = lined ? 0.5 : 0;
    const rows = table.rows.slice(1).map((edge, row) => new TableRow({
      height: { value: twips((table.frame ? place.tight : 1) * (edge - table.rows[row]! - slack)), rule: HeightRule.ATLEAST },
      cantSplit: !table.frame || undefined,
      tableHeader: (!table.frame && row === 0 && table.rows.length > 3 && hasTitles(table)) || undefined,
      children: table.cells.filter((cell) => cell.row === row).map((cell) => {
        const [top, bottom] = [Math.min(...cell.blocks.map((block) => block.box[1])) - cell.box[1], cell.box[3] - Math.max(...cell.blocks.map((block) => block.box[3]))];
        const centered = Math.abs(top - bottom) < 4;
        // A text in the middle that nearly fills its cell, like a mark out of 20, would be cut in two by wider letters.
        const isTight = cell.blocks.length > 0 && cell.blocks.every((block) => block.kind === "paragraph" && block.align === "center" && !block.wraps && 1.1 * width(block.box) > width(cell.box) - padding - after);
        return new TableCell({
          margins: isTight ? { left: 0, right: 0, marginUnitType: WidthType.DXA } : undefined,
          rowSpan: cell.rowSpan, columnSpan: cell.columnSpan,
          width: { size: twips(edges[cell.column + cell.columnSpan]! - edges[cell.column]!), type: WidthType.DXA },
          shading: cell.fill ? { type: ShadingType.CLEAR, fill: hex(cell.fill), color: "auto" } : undefined,
          verticalAlign: centered ? VerticalAlignTable.CENTER : VerticalAlignTable.TOP,
          borders: { top: borderOf(cell.borders.top), bottom: borderOf(cell.borders.bottom), left: borderOf(cell.borders.left), right: borderOf(cell.borders.right) },
          children: this.cellChildren(cell.blocks, [cell.box[0] + padding, cell.box[1], cell.box[2] - after, cell.box[3]], { tight: table.frame ? place.tight : 1, spare: after }, centered, page),
        });
      }),
    }));
    return new Grid({
      visuallyRightToLeft: rtl || undefined,
      layout: TableLayoutType.FIXED, rows, indent: { size: twips(rtl ? Math.min(place.right - table.box[2], Math.max(0, place.right - place.left - total)) : edges[0]! - place.left), type: WidthType.DXA },
      width: { size: twips(total), type: WidthType.DXA },
      columnWidths: edges.slice(1).map((edge, index) => twips(edge - edges[index]!)),
      margins: { left: twips(padding), right: twips(after), top: 0, bottom: 0, marginUnitType: WidthType.DXA },
    });
  }

  /** Short texts side by side are a table without lines. */
  private sideBySide(block: Columns, place: Place): Grid {
    const { columns, box } = block;
    const edges = edgesBeside(block, place);
    const widths = edges.slice(1).map((edge, index) => edge - edges[index]!);
    return new Grid({
      layout: TableLayoutType.FIXED, columnWidths: widths.map(twips), width: { size: twips(edges.at(-1)! - edges[0]!), type: WidthType.DXA },
      indent: { size: twips(edges[0]! - place.left), type: WidthType.DXA }, margins: { left: 0, right: 0, top: 0, bottom: 0, marginUnitType: WidthType.DXA },
      rows: [new TableRow({
        height: { value: twips(place.tight * height(box)), rule: HeightRule.ATLEAST },
        children: columns.map((column, index) => new TableCell({
          borders: { top: NONE, bottom: NONE, left: borderOf(lineBefore(block, index)?.border), right: borderOf(lineBefore(block, index + 1)?.border) }, width: { size: twips(widths[index]!), type: WidthType.DXA },
          children: this.cellChildren(column.blocks, [edges[index]!, box[1], edges[index + 1]!, box[3]], { tight: place.tight, spare: 0 }, false),
        })),
      })],
    });
  }
}

const borderOf = (border: Border | undefined) => (border ? { style: border.dotted ? BorderStyle.DOTTED : BorderStyle.SINGLE, size: Math.max(2, Math.round(border.width * 8)), color: hex(border.color) } : NONE);

export const word = documentOp({ extension: "docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", drawsTurned: true }, async (read, _options, file, notes) => {
  const layout = withoutEdges(read), writer = new Writer(layout);
  const { pages } = layout;
  const background = pages.every((page) => page.background === pages[0]!.background) ? pages[0]!.background : "";
  const [hasHeader, hasFooter] = [pages.some((page) => page.header.length), pages.some((page) => page.footer.length)];
  const startOf = numbering(pages);
  const sections: { options: Omit<ISectionOptions, "children">; children: Child[]; key: string }[] = [];
  for (const { page, frame, columns, key, first, gap, groups } of partsOf(pages, file, notes)) {
    if (gap) sections.at(-1)!.children.push(new Text({ spacing: { before: 0, after: 0, line: Math.max(20, twips(gap)), lineRule: LineRuleType.EXACT } }));
    if (!first || sections.at(-1)?.key !== key) {
      // A section without a header would take the one before it, so it has an empty one.
      const edge = (blocks: Block[]): { children: Child[] } => ({ children: blocks.length ? writer.ended(writer.blocks(blocks, { left: frame.left, right: frame.right, y: blocks[0]!.box[1] - 2, tight: 1, spare: 0 }, { page })) : [new Text({})] });
      const [left, right] = columns ? [columns.columns[0]!.box[0], columns.columns.at(-1)!.box[2]] : [frame.left, frame.right];
      const start = first ? startOf(page) : undefined;
      sections.push({
        key, children: [],
        options: {
          headers: hasHeader ? { default: new Header(edge(page.header)) } : undefined,
          footers: hasFooter ? { default: new Footer(edge(page.footer)) } : undefined,
          properties: {
            type: first ? SectionType.NEXT_PAGE : SectionType.CONTINUOUS,
            page: {
              pageNumbers: start === undefined ? undefined : { start },
              size: { width: twips(page.width), height: twips(page.height) },
              margin: {
                left: twips(left), right: twips(page.width - right), top: twips(frame.top), bottom: twips(page.height - frame.bottom),
                header: twips(page.header.length ? Math.max(0, page.header[0]!.box[1] - 2) : frame.top / 2), footer: twips(page.height - (page.footer.length ? Math.min(page.height, Math.max(...page.footer.map((block) => block.box[3])) + 2) : (page.height + frame.bottom) / 2)),
              },
            },
            column: columns && {
              count: columns.columns.length, equalWidth: false, separate: columns.lines.length > 0, space: twips(columns.columns[1]!.box[0] - columns.columns[0]!.box[2]), // for readers that make all columns equal
              children: columns.columns.map(({ box }, at) => new Column({ width: twips(width(box)), space: at < columns.columns.length - 1 ? twips(columns.columns[at + 1]!.box[0] - box[2]) : 0 })),
            },
          },
        },
      });
    }
    const drawn = first ? drawnOn(page) : [];
    if (first && page.background && !background) drawn.unshift({ picture: { kind: "picture", box: [0, 0, page.width, page.height], bytes: colorPicture(page.background), type: "image/png" }, behind: true });
    const anchors: ParagraphChild[] = drawn.map(({ picture, behind }, order) => writer.image(picture, behind ? "behind" : "over", order + 1));
    if (anchors.length && !groups.some((group) => group.blocks.length)) sections.at(-1)!.children.push(new Text({ children: anchors }));
    for (const { blocks, place, break: cut } of groups) {
      if (!blocks.length) continue;
      sections.at(-1)!.children.push(...writer.blocks(blocks, place, { before: [...(cut === "column" ? [new ColumnBreak()] : []), ...anchors.splice(0)], pageBreakBefore: cut === "page" }));
    }
  }
  const titles = [...writer.titles].map(([level, { font, size, bold, italic, color }]) => {
    return [`heading${level}`, { run: { font, size: Math.round(2 * size), bold, italics: italic, color: hex(color) }, paragraph: { keepNext: true } }];
  });
  const locale = localeOf(layout.language);
  const document = new Document({
    title: layout.title || undefined, creator: layout.author || undefined,
    background: background ? { color: hex(background) } : undefined,
    hyphenation: { autoHyphenation: layout.hyphenated },
    styles: { default: { document: { run: { language: locale && { value: locale.join("-") }, font: writer.body.font, size: Math.round(writer.body.size * 2), color: hex(writer.body.color) } }, ...Object.fromEntries(titles) } },
    numbering: { config: writer.numbering() },
    sections: sections.map(({ options, children }) => ({ ...options, children })),
  });
  const parts = unzipSync(new Uint8Array(await Packer.toArrayBuffer(document))), main = "word/document.xml";
  // The library ends a section with an empty line when its last block is a table. It has no room on a full page.
  parts[main] = strToU8(strFromU8(parts[main]!).replaceAll("<w:p><w:pPr><w:sectPr>", '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:sectPr>'));
  return zipSync(parts);
});
