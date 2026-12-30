import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type PptxGenJS from "pptxgenjs";
import { height, paragraphsOf, union, width, type Border, type Box, type Paragraph, type Table } from "../../engine/layout";
import { base64, documentOp, sizeOf } from "./shared";
import { numbersOf, slidesOf, spaceAbove, textBox, type Item, type Slide } from "./slides";

const hex = (color: string): string => color.slice(1).toUpperCase();
const inches = (points: number): number => points / 72;

export const powerpoint = documentOp({ extension: "pptx", type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" }, async (layout) => {
  const { default: Pptx } = await import("pptxgenjs");
  const deck = new Pptx();
  const { width: wide, height: tall, slides } = slidesOf(layout);
  deck.defineLayout({ name: "PDF", width: inches(wide), height: inches(tall) });
  deck.layout = "PDF";
  deck.title = layout.title;
  deck.author = layout.author;
  const master = "Title and text", named = "PDF title";
  deck.defineSlideMaster({ title: master, objects: [{ placeholder: { options: { name: "title", type: "title", x: 0.5, y: 0.4, w: inches(wide) - 1, h: 1 }, text: "" } }] });
  for (const slide of slides) {
    const title = titleOf(slide);
    const target = title ? deck.addSlide({ masterName: master }) : deck.addSlide();
    if (slide.page.background) target.background = { color: hex(slide.page.background) };
    for (const item of slide.items) {
      const place = placeOf(slide, item.box);
      if (item.kind === "shape") {
        const { fill, border, radius } = item;
        target.addShape(radius ? "roundRect" : height(item.box) ? "rect" : "line", { ...place, fill: fill ? { color: hex(fill) } : { type: "none" }, line: border ? { color: hex(border.color), width: border.width * slide.scale, dashType: border.dotted ? "sysDot" : "solid" } : { type: "none" }, rectRadius: radius ? inches(radius * slide.scale) : undefined });
      } else if (item.kind === "picture") {
        target.addImage({ ...place, data: `${item.picture.type};base64,${base64(item.picture.bytes)}`, altText: item.picture.words });
      } else if (item.kind === "table") {
        target.addTable(tableRows(item.table, slide.scale), { ...place, colW: steps(item.table.columns, slide.scale), rowH: steps(item.table.rows, slide.scale) });
      } else if (item.angle) {
        // A turned text box is placed as if it was not turned, around the same middle.
        const upright = Math.abs(item.angle) === 90;
        const [w, h] = upright ? [place.h * 1.05, place.w] : [place.w, place.h];
        target.addText(runsOf(item.paragraphs, slide.scale, item.box[0]), { x: place.x + (place.w - w) / 2, y: place.y + (place.h - h) / 2, w, h, rotate: (item.angle + 360) % 360, margin: 0, wrap: false, valign: "middle", align: "center" });
      } else {
        const { box, wraps } = textBox(item);
        target.addText(runsOf(item.paragraphs, slide.scale, box[0]), { ...placeOf(slide, box), margin: 0, wrap: wraps, valign: "top", fit: "none", objectName: item === title ? named : undefined });
      }
    }
  }
  const parts = unzipSync(new Uint8Array((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer));
  // The library moves a title to the place of its layout, so the title is named here and becomes one after, instead of the empty one that the library adds.
  const title = new RegExp(`(<p:cNvPr id="\\d+" name=")${named}(".*?<p:nvPr>)(</p:nvPr>)`, "s");
  const change = (name: string, work: (content: string) => string): void => { parts[name] = strToU8(work(strFromU8(parts[name]!))); };
  // It says of every font that its letters have no serifs, so one that a computer does not have was replaced by such a one.
  const serifs = new Set(slides.flatMap(({ items }) => items.flatMap((item) => (item.kind === "text" ? item.paragraphs : item.kind === "table" ? paragraphsOf([item.table]) : []))).flatMap(({ runs }) => runs.flatMap(({ style }) => (style.serif ? [style.font] : []))));
  for (const [index, { items, scale }] of slides.entries()) {
    const paragraphs = items.flatMap((item) => (item.kind === "text" ? item.paragraphs.map((paragraph) => ({ paragraph, within: textBox(item).box })) : item.kind === "table" ? item.table.cells.flatMap((cell) => paragraphsOf(cell.blocks).map((paragraph, _, all) => ({ paragraph, within: union(all.map(({ box }) => box)) }))) : []));
    change(`ppt/slides/slide${index + 1}.xml`, (slide) => slide
      .replace(/<p:sp>(?:(?!<\/p:sp>)[^])*?hasCustomPrompt(?:(?!<\/p:sp>)[^])*<\/p:sp>/, "").replace(title, '$1Title$2<p:ph type="title"/>$3')
      .replaceAll('<a:buFont typeface="+mj-lt"/>', "<a:buFontTx/>")
      .replace(/typeface="([^"]+)" pitchFamily="34"/g, (font, name: string) => (serifs.has(name) ? `typeface="${name}" pitchFamily="18"` : font))
      .replace(/<a:p>[^]*?<\/a:p>/g, (written) => {
        const own = describedOnce(written);
        return written.includes("<a:r>") ? indented(own, paragraphs.shift()!, scale) : own;
      })
      .replace(/<a:tr h="(\d+)">[^]*?<\/a:tr>/g, (row, tall: string) => ended(row, Number(tall) / 127)));
  }
  // It also announces a master for each slide, though there is one, and puts the master of the notes after the slides.
  change("[Content_Types].xml", (types) => types.replace(/<Override PartName="\/([^"]+)"[^>]*>/g, (part, name: string) => (parts[name] ? part : "")));
  change("ppt/presentation.xml", (deck) => deck.replace(/(<p:sldIdLst>.*?<\/p:sldIdLst>)(<p:notesMasterIdLst>.*?<\/p:notesMasterIdLst>)/s, "$2$1"));
  return zipSync(parts);
});

/** The library describes a paragraph again before each of its texts. The standard allows it once, before all of them. */
function describedOnce(paragraph: string): string {
  let described = false;
  return paragraph.replace(/<a:pPr\b(?:[^>]*\/>|[^]*?<\/a:pPr>)/g, (description) => {
    if (described) return "";
    described = true;
    return description;
  });
}

/** An empty cell has the size of the texts of its row, and never makes it taller: without a size it would take 18 points. All in hundredths of a point. */
function ended(row: string, tall: number): string {
  const sizes = Array.from(row.matchAll(/<a:rPr[^>]* sz="(\d+)"/g), ([, size]) => Number(size));
  const size = Math.max(100, Math.floor(Math.min(tall / 1.25, ...(sizes.length ? [Math.max(...sizes)] : [1200]))));
  const end = `<a:endParaRPr lang="en-US" sz="${size}" dirty="0"/>`;
  return row.replace(/<a:endParaRPr\b[^>]*\/>/g, end).replaceAll(`<a:p>${end}`, `<a:p><a:pPr><a:lnSpc><a:spcPts val="${Math.round(1.2 * size)}"/></a:lnSpc></a:pPr>${end}`);
}

/** The library knows no first line that starts further than the others, or before them, nor a list that starts further than another in its text. */
function indented(written: string, { paragraph: { list, indent, box, rtl }, within }: { paragraph: Paragraph; within: Box }, scale: number): string {
  const first = Math.round(12700 * indent * scale), before = rtl ? within[2] - box[2] : box[0] - within[0], start = before > 1 ? before : 0;
  if (list) return written.replace(/marL="\d+" indent="-/, `marL="${Math.round(12700 * (start + Math.max(9, -indent)) * scale)}" indent="-`);
  return !first ? written : written.replace('indent="0" marL="0"', `marL="${Math.max(0, -first)}" indent="${first}"`);
}

/** The largest title of a slide, which PowerPoint shows in its list of slides. */
function titleOf({ items }: Slide): Item | undefined {
  const titles = items.flatMap((item) => (item.kind === "text" && !item.angle && item.paragraphs.every((paragraph) => paragraph.level) ? [{ item, level: item.paragraphs[0]!.level }] : []));
  return titles.toSorted((a, b) => a.level - b.level)[0]?.item;
}

const placeOf = ({ scale, left, top }: Slide, box: Box) => ({ x: inches(left + box[0] * scale), y: inches(top + box[1] * scale), w: inches(width(box) * scale), h: inches(height(box) * scale) });
const steps = (edges: number[], scale: number): number[] => edges.slice(1).map((edge, index) => inches((edge - edges[index]!) * scale));

function runsOf(paragraphs: Paragraph[], scale: number, left: number): PptxGenJS.TextProps[] {
  const numbers = numbersOf(paragraphs);
  return paragraphs.flatMap((paragraph, index) => {
    const { list, leading, lines, indent, tabs } = paragraph;
    const ordered = numbers[index];
    const bullet: PptxGenJS.TextPropsOptions["bullet"] = !list ? undefined : ordered
      ? { type: "number", style: `${{ 1: "arabic", a: "alphaLc", A: "alphaUc", i: "romanLc" }[ordered.kind]}${ordered.after !== ")" ? "Period" : ordered.before ? "ParenBoth" : "ParenR"}`, numberStartAt: ordered.start, indent: Math.max(9, -indent * scale) }
      : list.ordered ? undefined : { characterCode: list.marker.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0"), indent: Math.max(9, -indent * scale) };
    const shared: PptxGenJS.TextPropsOptions = {
      align: paragraph.align, rtlMode: paragraph.rtl, bullet, indentLevel: list?.level || undefined,
      paraSpaceBefore: index ? spaceAbove(paragraphs[index - 1]!, paragraph) * scale : undefined,
      lineSpacing: lines.length > 1 ? leading * scale : undefined,
      tabStops: tabs.length ? tabs.map(({ at, align }) => ({ position: inches((at - left) * scale), alignment: align === "right" ? "r" : "l" })) : undefined,
    };
    const parts = paragraph.runs.flatMap((run) => run.text.split(/(\n)/).filter(Boolean).map((text) => ({ text, run })));
    if (list?.ordered && !ordered) parts.unshift({ text: `${list.marker} `, run: paragraph.runs[0]! });
    const texts: PptxGenJS.TextProps[] = [];
    let broken = false;
    for (const { text, run } of parts) {
      if (text === "\n") { broken = true; continue; }
      const { style } = run;
      texts.push({ text, options: {
        ...shared, softBreakBefore: broken || undefined, fontFace: style.font, fontSize: Math.round(sizeOf(paragraph, run) * scale * 10) / 10, color: hex(style.color), bold: style.bold, italic: style.italic,
        underline: style.underline ? { style: "sng" } : undefined, strike: style.strike ? "sngStrike" : undefined, superscript: style.rise > 0 || undefined, subscript: style.rise < 0 || undefined,
        charSpacing: style.spacing * scale || undefined, highlight: style.highlight ? hex(style.highlight) : undefined, hyperlink: style.link ? { url: style.link } : undefined,
      } });
      broken = false;
    }
    if (index < paragraphs.length - 1) texts.at(-1)!.options!.breakLine = true;
    return texts;
  });
}

function tableRows(table: Table, scale: number): PptxGenJS.TableRow[] {
  const line = (border: Border | undefined): PptxGenJS.BorderProps => (border ? { type: border.dotted ? "dash" : "solid", color: hex(border.color), pt: Math.max(0.25, border.width * scale) } : { type: "none" });
  return table.rows.slice(1).map((_, row) => table.cells.filter((cell) => cell.row === row).map((cell) => {
    const paragraphs = paragraphsOf(cell.blocks);
    const box = cell.blocks.length ? cell.blocks.map((block) => block.box) : [cell.box];
    const [left, right] = [Math.min(...box.map((own) => own[0])) - cell.box[0], cell.box[2] - Math.max(...box.map((own) => own[2]))];
    const align = paragraphs[0]?.align ?? "left";
    const side = (space: number): number => inches(Math.max(1, Math.min(8, space - 1)) * scale);
    return {
      text: runsOf(paragraphs, scale, cell.box[0]) as PptxGenJS.TableCell[],
      options: {
        fill: cell.fill ? { color: hex(cell.fill) } : undefined, rowspan: cell.rowSpan > 1 ? cell.rowSpan : undefined, colspan: cell.columnSpan > 1 ? cell.columnSpan : undefined, valign: "middle", align,
        margin: [0, align === "right" ? side(right) : 0.01, 0, align === "left" || align === "justify" ? side(left) : 0.01], border: [line(cell.borders.top), line(cell.borders.right), line(cell.borders.bottom), line(cell.borders.left)],
      },
    } as PptxGenJS.TableCell;
  }));
}
