import { height, width, type Block, type Border, type Box, type Cell, type DocumentLayout, type PageLayout, type Paragraph, type Picture, type Run, type Style } from "../../engine/layout";
import { drawnOn, edgesBeside, edgesOf, labelOf, lineBefore, Lists, numbering, partsOf, settle, stylesOf, tabPlace, withoutEdges, type Place } from "./document";
import { documentOp, encode, localeOf, sizeOf, withPageNumber } from "./shared";

const twips = (points: number): number => Math.round(points * 20);
/** RTF is written with plain letters. The others are their code in Windows, or a number of 16 bits with its sign. */
const escape = (text: string): string => text.replace(/[\\{}]/g, "\\$&").replace(/[^\u0020-\u007e]/g, (letter) => {
  const code = letter.charCodeAt(0);
  return code >= 0xa0 && code <= 0xff ? `\\'${code.toString(16)}` : `\\u${(code << 16) >> 16}\\'3f`;
});
const ALIGN = { left: "\\ql", right: "\\qr", center: "\\qc", justify: "\\qj" };
const LANGUAGES: Record<string, number> = { "en-US": 1033, "en-GB": 2057, "fr-FR": 1036, "es-ES": 3082, "de-DE": 1031, "it-IT": 1040, "pt-PT": 2070, "pt-BR": 1046, "nl-NL": 1043 };

const start = ({ depth, newPage }: More): string => `\\pard${depth ? "\\intbl" : ""}${depth && depth > 1 ? `\\itap${depth}` : ""}${newPage ? "\\pagebb" : ""}`;

interface More {
  before?: string; // written at the start of the first paragraph
  page?: PageLayout; // whose numbers are written by the program
  newPage?: boolean;
  depth?: number; // how many tables it is in
}

class Writer {
  readonly fonts: string[] = [];
  readonly colors: string[] = [];
  readonly lists = new Lists();
  readonly body: Style;
  readonly titles: Map<number, Style>;

  constructor(readonly layout: DocumentLayout) {
    ({ body: this.body, titles: this.titles } = stylesOf(layout));
    this.font(this.body.font);
  }

  font(name: string): number {
    if (!this.fonts.includes(name)) this.fonts.push(name);
    return this.fonts.indexOf(name);
  }
  color(code: string): number {
    if (!this.colors.includes(code)) this.colors.push(code);
    return this.colors.indexOf(code) + 1;
  }

  look(style: Style, size: number): string {
    return `\\f${this.font(style.font)}\\fs${Math.round(size * 2)}\\cf${this.color(style.color)}${style.bold ? "\\b" : ""}${style.italic ? "\\i" : ""}${style.underline === "dotted" ? "\\uld" : style.underline ? "\\ul" : ""}${style.strike ? "\\strike" : ""}${style.spacing ? `\\expndtw${Math.round(20 * style.spacing)}` : ""}${style.rise > 0 ? "\\super" : style.rise < 0 ? "\\sub" : ""}${style.highlight ? `\\chcbpat${this.color(style.highlight)}` : ""}`;
  }

  private run(paragraph: Paragraph, run: Run, page?: PageLayout): string {
    const parts = page ? withPageNumber(run.text, labelOf(this.layout.pages, page), this.layout.pages.length) : [{ text: run.text }];
    const content = parts.map((part) => ("text" in part ? part.text.split(/([\n\t])/).map((piece) => (piece === "\n" ? "\\line " : piece === "\t" ? "\\tab " : escape(piece))).join("") : `{\\field{\\*\\fldinst ${part.field === "page" ? "PAGE" : "NUMPAGES"}}{\\fldrslt 1}}`)).join("");
    const written = `{${this.look(run.style, sizeOf(paragraph, run))} ${content}}`;
    return run.style.link ? `{\\field{\\*\\fldinst HYPERLINK "${escape(run.style.link.replaceAll('"', "%22"))}"}{\\fldrslt ${written}}}` : written;
  }

  private paragraph(paragraph: Paragraph, place: Place, more: More): string {
    const { align, tabs, level, list } = paragraph;
    const { before, left, right, first, line, exact } = settle(paragraph, place);
    const item = list && this.lists.use(paragraph, place);
    const own = item && this.lists.found[item.list]!.find((one) => one.level === item.level)!;
    return [
      own ? `{\\listtext\\pard\\plain ${escape(list.marker)}\\tab}` : "", start(more), level ? `\\s${level}\\outlinelevel${level - 1}\\keepn` : "", ALIGN[align], paragraph.rtl ? "\\rtlpar" : "",
      `\\sb${twips(before)}\\sa0`, `\\sl${exact ? -twips(line) : twips(line)}\\slmult0`,
      own ? `\\ls${item.list + 1}\\ilvl${item.level}\\li${twips(own.left)}\\fi${-twips(own.hanging)}` : `\\li${twips(left)}\\fi${twips(first)}`, `\\ri${twips(right)}`,
      ...tabs.map((tab) => `${tab.align === "right" ? "\\tqr" : ""}\\tx${twips(tabPlace(paragraph, tab.at, place))}`), " ",
      more.before ?? "", ...paragraph.runs.map((run) => this.run(paragraph, run, more.page)), "\\par\n",
    ].join("");
  }

  image({ bytes, type, box }: Picture): string {
    let hex = "";
    for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
    return `{\\pict\\${type === "image/png" ? "pngblip" : "jpegblip"}\\picwgoal${twips(width(box))}\\pichgoal${twips(height(box))} ${hex}}`;
  }

  /** A shape behind the text or over it, at its place on the page. */
  private shape(box: Box, behind: boolean, properties: Record<string, string | number>): string {
    const [left, top, right, bottom] = box.map(twips) as [number, number, number, number];
    const written = Object.entries({ ...properties, fBehindDocument: Number(behind) }).map(([name, value]) => `{\\sp{\\sn ${name}}{\\sv ${value}}}`);
    return `{\\shp{\\*\\shpinst\\shpleft${left}\\shptop${top}\\shpright${right}\\shpbottom${bottom}\\shpbxpage\\shpbypage\\shpwr3\\shpfblwtxt${Number(behind)}${written.join("")}}}`;
  }
  drawing = (picture: Picture, behind: boolean): string => this.shape(picture.box, behind, { shapeType: 75, pib: this.image(picture) });
  paper({ width: wide, height: tall, background }: PageLayout): string {
    const [red, green, blue] = [1, 3, 5].map((at) => parseInt(background.slice(at, at + 2), 16)) as [number, number, number];
    return this.shape([0, 0, wide, tall], true, { shapeType: 1, fillColor: red + 256 * green + 65536 * blue, fFilled: 1, fLine: 0 });
  }

  private border = (side: string, border: Border | undefined): string => (border ? `${side}${border.dotted ? "\\brdrdot" : "\\brdrs"}\\brdrw${Math.max(5, twips(border.width))}\\brdrcf${this.color(border.color)}` : "");

  blocks(blocks: Block[], place: Place, more: More = {}): string {
    return blocks.map((block, index) => {
      const own: More = index ? { page: more.page, depth: more.depth } : more;
      if (block.kind === "paragraph") return this.paragraph(block, place, own);
      const before = place.tight * Math.max(0, block.box[1] - place.y);
      place.y = Math.max(place.y, block.box[1]) + height(block.box);
      if (block.kind === "picture") return `${start(own)}\\sb${twips(before)}\\li${twips(block.box[0] - place.left)} ${own.before ?? ""}${this.image(block)}\\par\n`;
      if (block.kind === "separator") {
        place.y = block.box[3] + 1;
        const between = index && blocks[index - 1]!.kind === "separator" ? `${start({ depth: own.depth })}\\sl-20\\slmult0\\fs2 \\par\n` : ""; // two lines with nothing between them are drawn as one
        return `${between}${start(own)}\\sb${twips(before)}\\sl-20\\slmult0\\li${twips(Math.max(0, block.box[0] - place.left))}\\ri${twips(Math.max(0, place.right - block.box[2]))}${this.border("\\brdrb", block.border)}\\fs2 ${own.before ?? ""}\\par\n`;
      }
      const spacer = `${start(own)}\\sl${-twips(Math.max(1, before))}\\slmult0\\fs2 ${own.before ?? ""}\\par\n`;
      const depth = (more.depth ?? 0) + 1;
      if (block.kind === "table") return spacer + this.table(edgesOf(block, place), block.rows, block.cells, place.left, depth, false, more.page);
      const edges = edgesBeside(block, place);
      const [, top, , bottom] = block.box;
      return spacer + this.table(edges, [top, bottom], block.columns.map((column, at) => ({ row: 0, column: at, rowSpan: 1, columnSpan: 1, box: [edges[at]!, top, edges[at + 1]!, bottom], blocks: column.blocks, borders: { left: lineBefore(block, at)?.border } })), place.left, depth, true);
    }).join("");
  }

  private table(columns: number[], rows: number[], cells: Cell[], left: number, depth: number, invisible = false, page?: PageLayout): string {
    const padding = invisible ? 0 : Math.max(0, Math.min(5.4, ...cells.flatMap((cell) => cell.blocks.map((block) => block.box[0] - cell.box[0]))));
    const cellEnd = depth > 1 ? "\\nestcell{\\nonesttables\\par}\n" : "\\cell\n";
    return rows.slice(1).map((edge, row) => {
      const own = cells.filter((cell) => cell.row <= row && cell.row + cell.rowSpan > row).toSorted((a, b) => a.column - b.column).map((cell) => {
        const [first, last] = [Math.min(...cell.blocks.map((block) => block.box[1])), Math.max(...cell.blocks.map((block) => block.box[3]))];
        return { cell, first, continued: cell.row < row, centered: !invisible && Math.abs(first - cell.box[1] - cell.box[3] + last) < 4 };
      });
      const definitions = own.map(({ cell, continued, centered }) => {
        const { top, right, bottom, left: side } = cell.borders;
        return [cell.rowSpan > 1 ? (continued ? "\\clvmrg" : "\\clvmgf") : "", centered ? "\\clvertalc" : "\\clvertalt", this.border("\\clbrdrt", top), this.border("\\clbrdrl", side), this.border("\\clbrdrb", bottom), this.border("\\clbrdrr", right),
          cell.fill ? `\\clcbpat${this.color(cell.fill)}` : "", `\\cellx${twips(columns[cell.column + cell.columnSpan]! - left)}`].join("");
      });
      const contents = own.map(({ cell, first, continued, centered }) => {
        const last = cell.blocks.at(-1);
        const empty = `${start({ depth })} `;
        if (continued || !last) return empty + cellEnd;
        const content = this.blocks(cell.blocks, { left: cell.box[0] + padding, right: cell.box[2] - padding, y: centered ? first - 2 : cell.box[1], tight: 1, spare: 0 }, { depth, page });
        // The end of the cell is the end of its last paragraph, and a table cannot be last.
        return (last.kind === "table" || last.kind === "columns" ? content + empty : content.slice(0, -"\\par\n".length)) + cellEnd;
      });
      const definition = `\\trowd\\trgaph${twips(padding)}\\trleft${twips(columns[0]! - left)}\\trrh${twips(edge - rows[row]! - 0.5)}\\trpaddl${twips(padding)}\\trpaddr${twips(padding)}\\trpaddfl3\\trpaddfr3${definitions.join("")}`;
      return depth > 1 ? `${contents.join("")}{\\*\\nesttableprops${definition}\\nestrow}{\\nonesttables\\par}\n` : `${definition}\n${contents.join("")}${definition}\\row\n`;
    }).join("");
  }

  /** The table of the lists, once they are all known. */
  listTables(): string {
    const kinds = { decimal: 0, roman: 2, letter: 4, bullet: 23 };
    const tables = this.lists.found.map((levels, index) => {
      const nine = Array.from({ length: 9 }, (_, level) => {
        const own = levels.find((one) => one.level === level) ?? { ...levels[0]!, level };
        const text = own.format === "bullet" ? `\\'01${escape(own.marker)}` : `\\'${(own.before.length + 1 + own.after.length).toString(16).padStart(2, "0")}${escape(own.before)}\\'0${level}${escape(own.after)}`;
        return `{\\listlevel\\levelnfc${kinds[own.format]}\\levelnfcn${kinds[own.format]}\\leveljc0\\levelfollow0\\levelstartat${own.start}{\\leveltext ${text};}{\\levelnumbers ${own.format === "bullet" ? "" : `\\'0${own.before.length + 1}`};}\\li${twips(own.left)}\\fi${-twips(own.hanging)}\\cf${this.color(own.color)}}`;
      });
      return `{\\list\\listtemplateid${index + 1}${nine.join("")}\\listid${index + 1}}`;
    });
    if (!tables.length) return "";
    return `{\\*\\listtable${tables.join("\n")}}\n{\\*\\listoverridetable${tables.map((_, index) => `{\\listoverride\\listid${index + 1}\\listoverridecount0\\ls${index + 1}}`).join("")}}\n`;
  }
}

export const rtf = documentOp({ extension: "rtf", type: "application/rtf", drawsTurned: true }, (read, _options, file, notes) => {
  const layout = withoutEdges(read), writer = new Writer(layout);
  const { pages } = layout;
  const [hasHeader, hasFooter] = [pages.some((page) => page.header.length), pages.some((page) => page.footer.length)];
  const written: string[] = [], startOf = numbering(pages);
  let last = "";
  for (const { page, frame, columns, key, first, gap, groups } of partsOf(pages, file, notes)) {
    if (gap) written.push(`\\pard\\sl${-twips(Math.max(1, gap))}\\slmult0\\fs2\\par\n`);
    if (last !== key || !first) {
      const [left, right] = columns ? [columns.columns[0]!.box[0], columns.columns.at(-1)!.box[2]] : [frame.left, frame.right];
      const edge = (name: string, blocks: Block[]): string => `{\\${name} ${blocks.length ? writer.blocks(blocks, { left: frame.left, right: frame.right, y: blocks[0]!.box[1] - 2, tight: 1, spare: 0 }, { page }) + (blocks.at(-1)!.kind === "table" ? "\\pard\\sl-20\\slmult0\\par" : "") : "\\pard\\par"}}`;
      const start = first ? startOf(page) : undefined;
      const footer = page.footer.length ? Math.min(page.height, Math.max(...page.footer.map((block) => block.box[3])) + 2) : (page.height + frame.bottom) / 2;
      const widths = columns?.columns.map(({ box }, at, all) => `\\colno${at + 1}\\colw${twips(width(box))}${at < all.length - 1 ? `\\colsr${twips(all[at + 1]!.box[0] - box[2])}` : ""}`).join("") ?? "";
      written.push(`${last ? "\\sect" : ""}\\sectd${first ? "\\sbkpage" : "\\sbknone"}\\pgwsxn${twips(page.width)}\\pghsxn${twips(page.height)}${page.width > page.height ? "\\lndscpsxn" : ""}\\marglsxn${twips(left)}\\margrsxn${twips(page.width - right)}\\margtsxn${twips(frame.top)}\\margbsxn${twips(page.height - frame.bottom)}`
        + `\\headery${twips(page.header.length ? Math.max(0, page.header[0]!.box[1] - 2) : frame.top / 2)}\\footery${twips(page.height - footer)}${columns ? `\\cols${columns.columns.length}${columns.lines.length ? "\\linebetcol" : ""}${widths}` : ""}${start === undefined ? "" : `\\pgnrestart\\pgnstarts${start}`}\n${hasHeader ? edge("header", page.header) : ""}${hasFooter ? edge("footer", page.footer) : ""}\n`);
    }
    last = key;
    let anchors = first ? drawnOn(page).map(({ picture, behind }) => writer.drawing(picture, behind)).join("") : "";
    if (first && page.background) anchors = writer.paper(page) + anchors;
    if (anchors && !groups.some((group) => group.blocks.length)) written.push(`\\pard ${anchors}\\par\n`);
    for (const { blocks, place, break: cut } of groups) {
      if (!blocks.length) continue;
      written.push(writer.blocks(blocks, place, { before: (cut === "column" ? "\\column " : "") + anchors, newPage: cut === "page" }));
      anchors = "";
    }
  }
  const locale = localeOf(layout.language)?.join("-") ?? "";
  const titles = [...writer.titles].map(([level, style]) => `{\\s${level}\\keepn${writer.look(style, style.size)}\\snext0 heading ${level};}`).join("");
  const normal = `{\\s0${writer.look(writer.body, writer.body.size)} Normal;}`;
  const head = [
    "{\\rtf1\\ansi\\ansicpg1252\\uc1\\deff0", LANGUAGES[locale] ? `\\deflang${LANGUAGES[locale]}` : "", `{\\fonttbl${writer.fonts.map((font, index) => `{\\f${index}\\fnil\\fcharset0 ${escape(font)};}`).join("")}}\n`,
    `{\\colortbl;${writer.colors.map((color) => `\\red${parseInt(color.slice(1, 3), 16)}\\green${parseInt(color.slice(3, 5), 16)}\\blue${parseInt(color.slice(5), 16)};`).join("")}}\n`,
    `{\\stylesheet${normal}${titles}}\n`, writer.listTables(), layout.title ? `{\\info{\\title ${escape(layout.title)}}}\n` : "",
    `\\paperw${twips(pages[0]!.width)}\\paperh${twips(pages[0]!.height)}${layout.hyphenated ? "\\hyphauto1" : ""}\\viewkind1\n`,
  ];
  return encode(`${head.join("")}${written.join("")}}`);
});
