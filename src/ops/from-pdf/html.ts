import { safeAddress } from "../../engine/address";
import { paragraphsOf, width, type Block, type DocumentLayout, type Paragraph, type Picture, type Table } from "../../engine/layout";
import { mupdf, openPdf, type Pdf } from "../../engine/pdf";
import type { Op } from "../../types";
import { pageSvg } from "./images";
import { base64, cellText, documentOp, encode, escapeXml, flowOf, isCode, isRtl } from "./shared";

interface Target {
  source: (picture: Picture) => string; // the attributes that say where a picture is
  simple?: boolean; // for old readers, without colors and boxes
}

/** Blocks as HTML that is XML too, so that books can use it. */
export class HtmlWriter {
  constructor(private readonly layout: DocumentLayout, private readonly target: Target) {}

  /** `fill` is the color behind the text, if it has one. */
  private inline(paragraph: Paragraph, heading = false, fill = ""): string {
    const { color } = this.body;
    return paragraph.runs.map(({ text, style }) => {
      let content = escapeXml(text).replaceAll("\n", "<br/>").replaceAll("\t", " &#8195;".repeat(style.underline ? 8 : 1));
      if (!text.trim() && !style.underline) return content;
      if (style.mono && !isCode(paragraph)) content = `<code>${content}</code>`;
      if (style.rise) content = style.rise > 0 ? `<sup>${content}</sup>` : `<sub>${content}</sub>`;
      if (style.italic) content = `<em>${content}</em>`;
      if (style.bold && !heading) content = `<strong>${content}</strong>`;
      if (style.strike) content = `<s>${content}</s>`;
      if (style.highlight && !this.target.simple) content = `<span style="background:${style.highlight}">${content}</span>`;
      if (style.spacing && !this.target.simple) content = `<span style="letter-spacing:${style.spacing}pt">${content}</span>`;
      if (style.link) return `<a href="${escapeXml(style.link)}">${content}</a>`;
      if (style.underline) content = `<u>${content}</u>`;
      return style.color === color || this.target.simple || (!fill && isLight(style.color)) ? content : `<span style="color:${style.color}">${content}</span>`;
    }).join("");
  }
  private get body(): { color: string } {
    this.color ??= mostUsed(paragraphsOf(this.layout.pages.flatMap((page) => page.blocks)).flatMap((paragraph) => paragraph.runs.map(({ text, style }) => [style.color, text.length] as const)));
    return { color: this.color };
  }
  private color?: string;

  private look(paragraph: Paragraph): string {
    const align = paragraph.align === "center" || paragraph.align === (paragraph.rtl ? "left" : "right") ? paragraph.align : "";
    return `${paragraph.rtl ? ' dir="rtl"' : ""}${align && (this.target.simple ? ` align="${align}"` : ` style="text-align:${align}"`)}`;
  }

  blocks(blocks: Block[], fill = ""): string {
    const written: string[] = [];
    for (let at = 0; at < blocks.length; at++) {
      const block = blocks[at]!;
      if (block.kind === "paragraph" && block.list) {
        const items: Paragraph[] = [];
        for (let next = blocks[at]; next?.kind === "paragraph" && next.list; next = blocks[++at]) items.push(next);
        at--;
        written.push(this.list(items, fill));
      } else written.push(this.block(block, fill));
    }
    return written.join("\n");
  }

  private block(block: Block, fill: string): string {
    const { source, simple } = this.target;
    if (block.kind === "paragraph") {
      if (isCode(block) && block.lines.length > 1) return `<pre>${this.inline(block).replaceAll("<br/>", "\n")}</pre>`;
      const name = block.level ? `h${block.level}` : "p";
      return `<${name}${this.look(block)}>${this.inline(block, block.level > 0, fill)}</${name}>`;
    }
    if (block.kind === "separator") return "<hr/>";
    if (block.kind === "picture") return `<p><img ${source(block)} alt="${escapeXml(block.words ?? "")}"${simple ? "" : ` style="width:${Math.round(width(block.box) * 4 / 3)}px"`}/></p>`;
    if (block.kind === "columns") return simple ? block.columns.map((column) => this.blocks(column.blocks)).join("\n") : `<div class="side">${block.columns.map((column) => `<div style="flex:${Math.round(width(column.box))}">${this.blocks(column.blocks, fill)}</div>`).join("")}</div>`;
    if (!block.frame) return this.table(block, fill);
    const [cell] = block.cells;
    return simple ? this.blocks(cell!.blocks) : `<div class="box" style="${cell!.fill ? `background:${cell!.fill};` : ""}${cell!.borders.left && !cell!.borders.top ? `border-left:${Math.round(cell!.borders.left.width)}px solid ${cell!.borders.left.color};` : ""}${cell!.borders.top ? `border:1px solid ${cell!.borders.top.color}` : ""}">${this.blocks(cell!.blocks, cell!.fill ?? fill)}</div>`;
  }

  private list(items: Paragraph[], fill: string, level = Math.min(...items.map((item) => item.list!.level))): string {
    const lists: string[] = [];
    for (let at = 0; at < items.length; ) {
      const { ordered, marker } = items[at]!.list!;
      const entries: string[] = [];
      while (at < items.length && (items[at]!.list!.ordered === ordered || items[at]!.list!.level > level)) {
        const item = items[at]!;
        const deeper = items.slice(at + 1).findIndex((other) => other.list!.level <= level);
        const end = deeper < 0 ? items.length : at + 1 + deeper;
        entries.push(`<li${this.look(item)}>${this.inline(item, false, fill)}${end > at + 1 ? this.list(items.slice(at + 1, end), fill) : ""}</li>`);
        at = end;
      }
      const first = Number(/\d+/.exec(marker)?.[0] ?? 1);
      lists.push(ordered ? `<ol${first === 1 ? "" : ` start="${first}"`}>${entries.join("")}</ol>` : `<ul>${entries.join("")}</ul>`);
    }
    return lists.join("\n");
  }

  private table(table: Table, fill: string): string {
    const { simple } = this.target;
    const isTitle = (cell: Table["cells"][number]): boolean => paragraphsOf(cell.blocks).every((paragraph) => paragraph.runs.every((run) => run.style.bold || !run.text.trim()));
    const titles = table.cells.filter((cell) => cell.row === 0).every(isTitle);
    const lined = table.cells.some((cell) => cell.borders.left ?? cell.borders.right);
    const rows = table.rows.slice(1).map((_, row) => {
      const cells = table.cells.filter((cell) => cell.row === row).map((cell) => {
        const name = titles && (row === 0 || (cell.fill && cell.fill === table.cells[0]!.fill && isTitle(cell))) ? "th" : "td";
        const paragraphs = paragraphsOf(cell.blocks);
        const align = paragraphs[0]?.align ?? "left";
        const styles = simple ? "" : [align === "right" || align === "center" ? `text-align:${align}` : "", cell.fill ? `background:${cell.fill}` : "", /^[\d.,:/%$€£¥+\-\s]+$/.test(cellText(cell)) ? "white-space:nowrap" : ""].filter(Boolean).join(";");
        const content = cell.blocks.every((block) => block.kind === "paragraph" && !block.list) ? paragraphs.map((paragraph) => this.inline(paragraph, name === "th", cell.fill ?? fill)).join("<br/>") : this.blocks(cell.blocks, cell.fill ?? fill);
        return `<${name}${cell.columnSpan > 1 ? ` colspan="${cell.columnSpan}"` : ""}${cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : ""}${simple && align !== "left" ? ` align="${align}"` : ""}${styles && ` style="${styles}"`}>${content}</${name}>`;
      });
      return `<tr>${cells.join("")}</tr>`;
    });
    const written = `<table${isRtl([table]) ? ' dir="rtl"' : ""}${simple ? ' border="1" cellpadding="4"' : lined ? ' class="lined"' : ""}>${rows.join("\n")}</table>`;
    return simple ? written : `<div class="wide">${written}</div>`;
  }
}

/** Too light to be read on white. */
const isLight = (color: string): boolean => 0.299 * parseInt(color.slice(1, 3), 16) + 0.587 * parseInt(color.slice(3, 5), 16) + 0.114 * parseInt(color.slice(5), 16) > 160;

function mostUsed(uses: (readonly [string, number])[]): string {
  const counts = new Map<string, number>();
  for (const [value, count] of uses) counts.set(value, (counts.get(value) ?? 0) + count);
  return [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best), ["#000000", 0])[0];
}

export const STYLE = `table{border-collapse:collapse;margin:1em 0}th,td{padding:.35em .7em;text-align:left;vertical-align:top;border-bottom:1px solid #ccc}.lined th,.lined td{border:1px solid #bbb}img{max-width:100%;height:auto}pre{white-space:pre-wrap;background:#f4f4f4;padding:.8em}.box{padding:.1em 1em;margin:1em 0}`;

const isSerif = (layout: DocumentLayout): boolean => paragraphsOf(layout.pages.flatMap((page) => page.blocks)).flatMap((paragraph) => paragraph.runs).some(({ style }) => style.font === layout.bodyFont && style.serif);
const page = (language: string, title: string, style: string, body: string): Uint8Array => encode(`<!doctype html>
<html${language && ` lang="${escapeXml(language)}"`}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeXml(title)}</title>
<style>${style}</style>
</head>
<body>
${body}
</body>
</html>
`);

const flowing = documentOp({ extension: "html", type: "text/html", flowing: true }, (layout, _options, file, notes) => {
  const writer = new HtmlWriter(layout, { source: ({ bytes, type }) => `src="data:${type};base64,${base64(bytes)}"` });
  const style = `body{max-width:46rem;margin:2rem auto;padding:0 1rem;font:1.05rem/1.6 "${layout.bodyFont}",${isSerif(layout) ? "Georgia,serif" : "system-ui,sans-serif"};color:#222;background:#fff}h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.6em 0 .5em}${STYLE}.wide{overflow-x:auto}.side{display:flex;flex-wrap:wrap;gap:0 2rem}.side>div{min-width:min(14rem,100%)}`;
  return page(layout.language, layout.title || file.name.replace(/\.pdf$/i, ""), style, writer.blocks(flowOf(layout.pages, file, notes)));
});

/** A page as a picture, with its text over it, invisible, to be selected and searched. */
function exactPage(document: Pdf, index: number): string {
  const loaded = document.loadPage(index);
  const [left, top, right, bottom] = loaded.getBounds() as [number, number, number, number];
  const round = (value: number): number => Math.round(value * 100) / 100;
  const texts: string[] = [];
  let piece: { text: string; start: [number, number]; end: number; size: number; direction: [number, number] } | undefined;
  const close = (): void => {
    if (!piece?.text.trim()) return;
    const { text, start: [x, y], end, size, direction } = piece;
    const angle = round((Math.atan2(direction[1], direction[0]) * 180) / Math.PI);
    texts.push(`<text x="${round(x)}" y="${round(y)}" font-size="${round(size)}" textLength="${round(Math.max(1, end))}" lengthAdjust="spacingAndGlyphs"${angle ? ` transform="rotate(${angle} ${round(x)} ${round(y)})"` : ""}>${escapeXml(text)}</text>`);
  };
  loaded.toStructuredText("preserve-whitespace").walk({
    beginLine(_box, _mode, direction) { piece = { text: "", start: [0, 0], end: 0, size: 0, direction: direction as [number, number] }; },
    onChar(letter, origin, _font, size, quad) {
      if (!piece) return;
      if (!piece.text) piece.start = [origin[0]!, origin[1]!];
      piece.text += letter;
      piece.size = Math.max(piece.size, size);
      const [far, low] = [(quad[2]! + quad[6]!) / 2, (quad[3]! + quad[7]!) / 2];
      if (letter.trim()) piece.end = (far - piece.start[0]) * piece.direction[0] + (low - piece.start[1]) * piece.direction[1];
    },
    endLine() { close(); piece = undefined; },
  });
  const links = loaded.getLinks().flatMap((link) => {
    const [x0, y0, x1, y1] = link.getBounds() as [number, number, number, number];
    const target = link.isExternal() ? safeAddress(link.getURI()) : `#page${document.resolveLink(link) + 1}`;
    if (!target) return [];
    return `<a href="${escapeXml(target)}"><rect x="${round(x0)}" y="${round(y0)}" width="${round(x1 - x0)}" height="${round(y1 - y0)}"/></a>`;
  });
  loaded.destroy();
  const picture = base64(encode(pageSvg(document, index)));
  const [wide, tall] = [round(right - left), round(bottom - top)];
  return `<div class="page" id="page${index + 1}" style="max-width:${round((wide * 4) / 3)}px"><img src="data:image/svg+xml;base64,${picture}" alt="" width="${wide}" height="${tall}"><svg viewBox="${round(left)} ${round(top)} ${wide} ${tall}">${texts.join("")}${links.join("")}</svg></div>`;
}

const EXACT = "body{margin:0;padding:1rem;background:#ddd}.page{position:relative;margin:0 auto 1rem;background:#fff;box-shadow:0 1px 4px #0004}.page img{display:block;width:100%;height:auto}.page svg{position:absolute;inset:0;width:100%;height:100%}.page text{fill:transparent;white-space:pre;font-family:sans-serif}.page rect{fill:transparent;cursor:pointer}@media print{body{padding:0;background:none}.page{margin:0;box-shadow:none;break-after:page}}";

const exact: Op = async (files, _options, { progress }) => {
  const made = files.map((file, index) => {
    const document = openPdf(file.bytes);
    const count = document.countPages();
    const pages = Array.from({ length: count }, (_, number) => {
      progress((index + number / count) / files.length);
      return exactPage(document, number);
    });
    const title = document.getMetaData(mupdf.Document.META_INFO_TITLE) || file.name.replace(/\.pdf$/i, "");
    document.destroy();
    return { name: file.name.replace(/\.[^.]+$/, ".html"), bytes: page("", title, EXACT, pages.join("\n")), type: "text/html" };
  });
  return { files: made };
};

export const html: Op = (files, options, context) => (options.style === "exact" ? exact : flowing)(files, options, context);
