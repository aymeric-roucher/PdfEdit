import { buildPresentation, parseZip, RECOMMENDED_ZIP_LIMITS, renderSlide, type TableNodeData } from "@aiden0z/pptx-renderer";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { strFromU8 } from "fflate";
import { layOut, type Scene } from "../../../engine/html";
import { UserError, type InputFile } from "../../../types";
import { inside, kids, Package, parse } from "./dom";
import { mathEquation } from "./equations";
import { emfToSvg } from "./emf";
import { numbered, pageOf, signs } from "./flow";
import { settle, type Option } from "./slide-charts";
import { DOUBLE, doubled, withKnownStyles } from "./slide-tables";

const LARGEST = 300_000_000; // the side of a shape, about 8 meters in the units of PowerPoint: it makes none over 4 meters
const EMPTY = 200; // the bytes of an old drawing that holds nothing

/** What the library does not read in a paragraph. It goes with its text under a mark of invisible signs, and is asked again once it is laid out. */
interface Asked { justified: boolean; right: number; columns?: { count: number; gap: number } }
/** A mark drawn by lot, so that no text of the file can hold it. */
const newMark = (): string => Array.from({ length: 48 }, () => (Math.random() < 0.5 ? "\u2061" : "\u2062")).join("");
const INVISIBLE = /\u2060([\u2061\u2062]+)\u2060/;
/** The library only sets the tabs of paragraphs that start at the left and say where the tabs stop: the others are written so, and justified afterwards. A hanging indent is a stop too. The first paragraph with a text asks for the columns of its box. */
const askedOf = (xml: string, asked: Map<string, Asked>): string => xml.replace(/<(p:txBody|a:txBody)>[^]*?<\/\1>/g, (body) => {
  const frame = /<a:bodyPr\b[^>]*>/.exec(body)?.[0] ?? "";
  const count = Number(/\bnumCol="(\d+)"/.exec(frame)?.[1] ?? 1);
  let columns = count > 1 ? { count, gap: Number(/\bspcCol="(\d+)"/.exec(frame)?.[1] ?? 0) / 9525 } : undefined;
  return body.replace(/<a:p>(?:(?!<\/?a:p>)[^])*<\/a:p>/g, (paragraph) => {
    const made = askedOfParagraph(paragraph, asked, columns);
    if (/<a:t>[^<]/.test(paragraph)) columns = undefined;
    return made;
  });
});
function askedOfParagraph(paragraph: string, asked: Map<string, Asked>, columns: Asked["columns"]): string {
  const own = /<a:pPr[^>]*>/.exec(paragraph)?.[0] ?? "";
  const hasTabs = paragraph.includes("\t");
  const hanging = hasTabs && /\bindent="-/.test(own) && !paragraph.includes("<a:tabLst>") && /\bmarL="(\d+)"/.exec(own)?.[1];
  const justified = hasTabs && /\balgn="just"/.test(own);
  const right = Number(/\bmarR="(\d+)"/.exec(own)?.[1] ?? 0) / 9525; // in pixels
  let made = paragraph;
  if (hanging) made = made.replace(own, `${own.replace(/\/?>$/, ">")}<a:tabLst><a:tab pos="${hanging}" algn="l"/></a:tabLst>${own.endsWith("/>") ? "</a:pPr>" : ""}`);
  if (justified) made = made.replace(/\balgn="just"/, 'algn="l"');
  // The library leaves out a line that only holds an underlined tab: the mark makes it a text.
  const isLine = /<a:rPr\b[^>]*\bu="(?!none)/.test(paragraph) && !/<a:t>[^<]*[^\s<]/.test(paragraph);
  if (!justified && !right && !columns && !(hasTabs && isLine)) return made;
  const mark = newMark();
  asked.set(mark, { justified, right, columns });
  return made.replace(/<a:t>(?=[^<])/, `<a:t>\u2060${mark}\u2060`);
}

/** The numbers of a list go on from a paragraph to the next, even when each says again where the list starts: the library would start again. */
const counted = (xml: string): string => xml.replace(/<(p:txBody|a:txBody)>[^]*?<\/\1>/g, (body) => {
  const lists: { kind: string; count: number }[] = []; // the one under way at each level
  return body.replace(/<a:p>(?:(?!<\/?a:p>)[^])*<\/a:p>/g, (paragraph) => {
    if (!paragraph.includes("<a:t>")) return paragraph;
    const level = Number(/<a:pPr[^>]*\blvl="(\d)"/.exec(paragraph)?.[1] ?? 0);
    lists.length = Math.min(lists.length, level + 1);
    const list = /<a:buAutoNum\b[^>]*\bstartAt="(\d+)"[^>]*>/.exec(paragraph);
    if (!list) { delete lists[level]; return paragraph; }
    const count = lists[level]?.kind === list[0] ? lists[level].count + 1 : 0;
    lists[level] = { kind: list[0], count };
    return paragraph.replace(list[0], list[0].replace(/startAt="\d+"/, `startAt="${Number(list[1]) + count}"`));
  });
});

/** The library only writes some kinds of numbers, and the others as 1, 2, 3. Each list says its kind in the name of the font of its numbers, and they are written anew once they are laid out. */
const NUMBERS = "numbers-";
const withKind = (xml: string): string => xml.replace(/(?:<a:buFont\b[^>]*?(?:\/>|>\s*<\/a:buFont>)\s*)?<a:buAutoNum\b[^>]*?\btype="(?!arabic(?:Plain|Period|Paren))(\w+)"/g, (list, kind: string) => {
  const font = /<a:buFont\b[^>]*\btypeface="([^"+]*)"/.exec(list)?.[1] ?? "";
  return `<a:buFont typeface="${NUMBERS}${kind}-${font}"/>${list.slice(list.indexOf("<a:buAutoNum")).replace(`"${kind}"`, `"${NUMBERS}${kind}"`)}`; // under a name that the library does not know, it counts and writes 1. 2. 3.
});
/** The formats of numbers of PowerPoint, by the names that Word gives them. */
const FORMATS: [RegExp, string][] = [
  [/^alphaLc/, "lowerLetter"], [/^alphaUc/, "upperLetter"], [/^romanLc/, "lowerRoman"], [/^romanUc/, "upperRoman"], [/^circleNumWdBlack/, "decimalEnclosedCircleBlack"], [/^circleNum/, "decimalEnclosedCircle"],
  [/^arabicDb/, "decimalFullWidth"], [/^ea1JpnKor/, "japaneseCounting"], [/^ea1/, "chineseCounting"], [/^thaiAlpha/, "thaiLetters"], [/^thaiNum/, "thaiNumbers"], [/^hindiNum/, "hindiNumbers"], [/^hebrew/, "hebrew2"], [/^arabic1/, "arabicAlpha"], [/^arabic2/, "arabicAbjad"],
];
/** A number as PowerPoint names its kind, such as alphaLcParenBoth for (a), or nothing for the kinds not known here. */
function numberIn(kind: string, number: number): string | undefined {
  const format = FORMATS.find(([name]) => name.test(kind))?.[1];
  if (!format) return undefined;
  const sign = numbered(number, format);
  return kind.endsWith("ParenBoth") ? `(${sign})` : kind.endsWith("ParenR") ? `${sign})` : kind.endsWith("Period") ? `${sign}.` : kind.endsWith("Minus") ? `${sign}-` : sign;
}

/** PowerPoint only makes a text smaller when the file says by how much. The library also does it for boxes that grow with their text, and for those that say nothing. */
const asLarge = (xml: string): string => xml.replace(/<a:spAutoFit\s*(\/>|>\s*<\/a:spAutoFit>)/g, "<a:noAutofit/>")
  .replace(/<p:sp\b(?:(?!<\/?p:sp\b)[^])*<\/p:sp>/g, (shape) => (/<p:ph\b|<a:(no|norm)Autofit\b/.test(shape) ? shape : shape.replace(/<a:bodyPr\b([^>]*?)(\/?)>/, (_, looks: string, isEmpty: string) => `<a:bodyPr${looks}>${isEmpty ? "<a:noAutofit/></a:bodyPr>" : "<a:noAutofit/>"}`)));

/** A shape lower or narrower than a pixel is a line for the library, that it does not fill: it takes a whole pixel. */
const asThick = (xml: string): string => xml.replace(/<p:spPr\b(?:(?!<\/p:spPr>)[^])*<\/p:spPr>/g, (looks) => (/<\/a:xfrm>\s*<a:prstGeom prst="(line|\w*Connector\d)"/.test(looks) ? looks : looks.replace(/<a:ext\b[^>]*\/>/, (size) => size.replace(/\b(c[xy])="(\d{1,4})"/g, (whole, side: string, length: string) => (Number(length) > 0 && Number(length) < 9525 ? `${side}="9525"` : whole)))));

/** A color that no slide has, for shapes that take the color of the page behind them. */
const BEHIND = "FE01FD";
const withPageColor = (xml: string): string => xml.replace(/(<p:sp )useBgFill="1"((?:(?!<\/?p:sp\b)[^])*?<\/a:(?:prst|cust)Geom>)/g, `$1$2<a:solidFill><a:srgbClr val="${BEHIND}"/></a:solidFill>`);

/** Boxes of text take the style of the presentation, not this one of the master. */
function withoutOtherStyle(xml: string): string {
  const [from, to] = [xml.indexOf("<p:otherStyle>"), xml.lastIndexOf("</p:otherStyle>")];
  return from >= 0 && to > from ? xml.slice(0, from) + xml.slice(to + "</p:otherStyle>".length) : xml;
}

type Parts = Awaited<ReturnType<typeof parseZip>>;
/** Where the library keeps each kind of part, and what it points to. It only looks for them in the folders where PowerPoint puts them. */
const SHELVES: Record<string, (parts: Parts) => (Map<string, string> | undefined)[]> = {
  slide: ({ slides, slideRels }) => [slides, slideRels], slideLayout: ({ slideLayouts, slideLayoutRels }) => [slideLayouts, slideLayoutRels], slideMaster: ({ slideMasters, slideMasterRels }) => [slideMasters, slideMasterRels],
  theme: ({ themes }) => [themes], themeOverride: ({ themeOverrides }) => [themeOverrides], chart: ({ charts, chartRels }) => [charts, chartRels], chartStyle: ({ chartStyles }) => [chartStyles], chartColorStyle: ({ chartColors }) => [chartColors],
  diagramData: ({ diagramDrawings }) => [diagramDrawings], diagramLayout: ({ diagramDrawings }) => [diagramDrawings], diagramDrawing: ({ diagramDrawings }) => [diagramDrawings],
};
/** Give the library the parts that other programs put in other folders, from those that point to them. */
function gather(pack: Package, parts: Parts, from: string, seen: Set<string>): void {
  const linksOf = (name: string): string => name.replace(/[^/]*$/, "_rels/$&.rels");
  for (const { target, type } of pack.links(from).values()) {
    const bytes = pack.bytes(target);
    if (!bytes || seen.has(target)) continue;
    seen.add(target);
    if (type === "image" && !target.startsWith("ppt/media/")) parts.media.set(`ppt/media/${target.replaceAll("/", "-")}`, bytes);
    const [shelf, links] = SHELVES[type]?.(parts) ?? [];
    if (!shelf) continue;
    const read = new TextDecoder();
    if (!shelf.has(target)) shelf.set(target, read.decode(bytes));
    const list = pack.bytes(linksOf(target));
    if (links && list) links.set(linksOf(target), read.decode(list).replace(/(<Relationship\b[^>]*?\bTarget=")([^"]*)"/g, (whole, start: string, to: string) => {
      const path = decodeURIComponent(new URL(to, `file:///${target}`).pathname.slice(1));
      return whole.includes("/image\"") && !path.startsWith("ppt/media/") && pack.bytes(path) ? `${start}/ppt/media/${path.replaceAll("/", "-")}"` : whole;
    }));
    gather(pack, parts, target, seen);
  }
}

/** The library does not read names in several levels: the first level is the nearest to the axis. */
const withNames = (xml: string): string => xml.replace(/<c:multiLvlStrRef>[^]*?<\/c:multiLvlStrRef>/g, (names) => `<c:strRef><c:strCache>${/<c:ptCount\b[^>]*>/.exec(names)?.[0] ?? ""}${/<c:lvl>([^]*?)<\/c:lvl>/.exec(names)?.[1] ?? ""}</c:strCache></c:strRef>`);

/** Letters of no size measure 18 points. */
const withSize = (xml: string): string => (xml.includes("<p:defaultTextStyle>") ? xml : xml.replace("</p:presentation>", `<p:defaultTextStyle>${Array.from({ length: 9 }, (_, level) => `<a:lvl${level + 1}pPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:defRPr sz="1800"/></a:lvl${level + 1}pPr>`).join("")}</p:defaultTextStyle></p:presentation>`));

/** The place of the words before and after a tab. */
function besideTab(paragraph: HTMLElement, tab: HTMLElement): [before: DOMRect, after: DOMRect] | undefined {
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  let [before, after]: (DOMRect | undefined)[] = [];
  for (let text = walker.nextNode() as Text | null; text && !after; text = walker.nextNode() as Text | null) {
    const isBefore = Boolean(tab.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_PRECEDING);
    const at = isBefore ? text.data.trimEnd().length - 1 : text.data.search(/\S/);
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + 1);
    if (isBefore) before = range.getBoundingClientRect(); else after = range.getBoundingClientRect();
  }
  return before && after && [before, after];
}

/** Correct how the library set the texts of a slide. */
function settleTexts(slide: HTMLElement, asked: Map<string, Asked>, notes: Set<string>): void {
  for (const bullet of slide.querySelectorAll<HTMLElement>(`span[style*="${NUMBERS}"]`)) {
    const [, kind, font] = new RegExp(`${NUMBERS}(\\w+)-([^"',]*)`).exec(bullet.style.fontFamily)!;
    bullet.style.fontFamily = font ? `"${font}"` : "";
    const number = /^(\d+)\. $/.exec(bullet.textContent!)?.[1] ?? "";
    if (!number) continue; // a sign that takes the font of the list above
    const sign = numberIn(kind!, Number(number));
    if (sign) bullet.textContent = `${sign} `;
    else notes.add("The numbers of a list are of a kind that is not known here, and are shown as 1, 2, 3.");
  }
  const walker = document.createTreeWalker(slide, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    const number = INVISIBLE.exec(text.data);
    const own = number && asked.get(number[1]!);
    if (!own) continue; // signs of the file itself
    const { justified, right, columns } = own;
    text.data = text.data.replace(number[0], "");
    let paragraph = text.parentElement!;
    while (paragraph.style.overflowWrap !== "anywhere") paragraph = paragraph.parentElement!;
    if (justified) paragraph.style.textAlign = "justify";
    if (right) paragraph.style.paddingRight = `${right}px`;
    if (columns) {
      const box = paragraph.parentElement!;
      Object.assign(box.style, { display: "block", columnCount: String(columns.count), columnGap: `${columns.gap}px`, columnFill: "auto" });
      // A text that fills its columns to the end is shared between them, so that none of it goes in one more column beside the box.
      const words = document.createRange();
      words.selectNodeContents(box);
      const { height } = box.style;
      box.style.height = "90%";
      const isFull = words.getBoundingClientRect().right > box.getBoundingClientRect().right + 1;
      Object.assign(box.style, isFull ? { height: "auto", columnFill: "balance" } : { height });
    }
  }
  for (const text of slide.querySelectorAll<HTMLElement>("span")) {
    if (text.style.whiteSpace === "pre" && !text.style.width) text.style.whiteSpace = "pre-wrap"; // with tabs, the library keeps it on one line
    // The browser drops the space that starts a line, as those of a program.
    if (text.firstChild instanceof Text && (/^ \u00a0/.test(text.firstChild.data) || text.previousElementSibling?.lastChild instanceof HTMLBRElement)) text.firstChild.data = text.firstChild.data.replace(/^ /, "\u00a0");
    if (/^\u200b\s*$/.test(text.textContent!)) text.textContent = ""; // a bullet that is not seen
    const font = text.style.fontFamily.replace(/^["']/, "");
    if (/^(symbol|wingdings|webdings)/i.test(font)) for (const node of text.childNodes) if (node.nodeType === Node.TEXT_NODE) node.textContent = signs(node.textContent!, font);
  }
  for (const math of slide.querySelectorAll("math")) {
    const equation = document.createElement("span");
    equation.style.fontFamily = "Cambria";
    equation.innerHTML = mathEquation(math);
    Object.assign(math.parentElement!.style, { display: "inline", verticalAlign: "baseline" });
    math.replaceWith(equation);
  }
  for (const paragraph of slide.querySelectorAll<HTMLElement>('div[style*="overflow-wrap"]')) {
    const { paddingLeft, textAlign } = paragraph.style;
    // Each line is as high as its own letters, not as those of the first line.
    const spans = [...paragraph.querySelectorAll<HTMLElement>("span")];
    const texts = spans.filter(({ textContent, style }) => textContent!.trim() && style.fontSize);
    const sizes = texts.map(({ style }) => Number.parseFloat(style.fontSize));
    if (sizes.length) paragraph.style.fontSize = `${Math.min(...sizes)}pt`;
    // Lines of a given height take it whatever they hold, and stand where most of their letters do.
    if (texts.length && paragraph.style.lineHeight.endsWith("pt")) {
      const { fontFamily, fontSize } = texts.reduce((most, one) => (one.textContent!.length > most.textContent!.length ? one : most)).style;
      Object.assign(paragraph.style, { fontFamily, fontSize });
      for (const span of spans) {
        const raised = /^(-?[\d.]+)%$/.exec(span.style.verticalAlign)?.[1]; // a share of its line, which has no height any more
        span.style.lineHeight = "0";
        if (raised) span.style.verticalAlign = `${(Number(raised) / 100) * Number.parseFloat(fontSize)}pt`;
      }
    }
    for (const line of paragraph.children) if (line instanceof HTMLDivElement) Object.assign(line.style, { minHeight: line.style.height, height: "auto" }); // it may go over several lines
    // A number stands on the line of its text, and pushes it when it is wider than the indent.
    const [bullet, words] = paragraph.children;
    if (bullet instanceof HTMLSpanElement && words instanceof HTMLElement) bullet.style.fontFamily ||= words.style.fontFamily; // the font of its text, when it says none
    if (bullet instanceof HTMLSpanElement && bullet.style.position === "absolute" && paragraph.style.direction !== "rtl") {
      const { left, width } = bullet.style;
      Object.assign(bullet.style, { position: "static", display: "inline-block", width: "auto", minWidth: width, textIndent: "0px" });
      paragraph.style.textIndent = `${Number.parseFloat(left) - Number.parseFloat(paddingLeft)}px`;
    }
    // A tab where the line ends takes no place.
    const tabs = [...paragraph.querySelectorAll<HTMLElement>("[data-pptx-tab-stop]")].map((tab) => ({ tab, width: tab.style.width }));
    for (const { tab } of tabs) tab.style.width = "0px";
    for (const { tab, width } of tabs) {
      const beside = besideTab(paragraph, tab);
      if (!beside || beside[1].top < beside[0].bottom - 2) tab.style.width = width;
    }
    if (Number.parseFloat(paragraph.style.textIndent) < -(Number.parseFloat(paddingLeft) || 0)) paragraph.style.textIndent = `-${paddingLeft || "0px"}`; // no line starts before its box
    // A text on one line that is wider than its box goes out of it on both sides, or on the left.
    if (paragraph.parentElement!.style.whiteSpace === "nowrap" && /center|right/.test(textAlign)) Object.assign(paragraph.style, { width: "max-content", maxWidth: "none", alignSelf: textAlign === "center" ? "center" : "flex-end" });
  }
}

/** Lay out a PowerPoint presentation, a page for each slide. */
export async function slides(file: InputFile): Promise<{ scenes: Scene[]; notes: string[] }> {
  const pack = new Package(file); // says when the file is protected or damaged
  const parts = await parseZip(file.bytes.slice().buffer, RECOMMENDED_ZIP_LIMITS);
  gather(pack, parts, "ppt/presentation.xml", new Set());
  parts.presentation = withSize(parts.presentation);
  const asked = new Map<string, Asked>();
  for (const [name, xml] of parts.slides) parts.slides.set(name, askedOf(withPageColor(asLarge(asThick(withKind(counted(doubled(xml)))))), asked));
  for (const files of [parts.slideLayouts, parts.slideMasters]) for (const [name, xml] of files) files.set(name, withoutOtherStyle(asLarge(withKind(xml))));
  for (const [name, xml] of parts.charts) parts.charts.set(name, withNames(xml).replace(/formatCode(="[^"]*"|>[^<]*)/g, (format) => format.replace(/(&quot;|(?<=>.*)")-\1/g, "-"))); // the library drops the signs that stand in quotes
  // Drawings of Windows become drawings that the browser knows.
  let isOld = false;
  for (const [name, bytes] of parts.media) {
    if (!/\.(emf|wmf)$/i.test(name)) continue;
    const drawing = emfToSvg(bytes);
    if (!drawing) { isOld ||= bytes.length > EMPTY; continue; }
    const file = name.split("/").at(-1)!;
    parts.media.set(name.replace(/\w+$/, "svg"), new TextEncoder().encode(drawing));
    for (const links of [parts.slideRels, parts.slideLayoutRels, parts.slideMasterRels]) for (const [from, xml] of links) links.set(from, xml.replaceAll(`/${file}"`, `/${file.replace(/\w+$/, "svg")}"`));
  }
  parts.tableStyles = withKnownStyles(parts.tableStyles);
  const presentation = buildPresentation(parts);
  const usualFont = `"${/<a:minorFont>\s*<a:latin typeface="([^"]+)"/.exec([...parts.themes.values()][0] ?? "")?.[1] ?? "Calibri"}", sans-serif`;
  const drawn: string[] = []; // the files of the charts of a slide, in the order that the library asks for them
  const { charts: known } = presentation;
  if (known) {
    const get = known.get.bind(known);
    known.get = (path) => { const chart = get(path); if (chart) drawn.push(path); return chart; };
  }
  const shown = presentation.slides.filter(({ hidden }) => !hidden);
  if (!shown.length) throw new UserError(`${file.name} has no slide to show.`);
  for (const name of pack.names(/^ppt\/slide(s|layouts|masters)\/[^/]+\.xml$/)) {
    for (const [, wide, high] of strFromU8(pack.bytes(name)!).matchAll(/<a:ext cx="(\d+)" cy="(\d+)"/g)) if (Math.max(Number(wide), Number(high)) > LARGEST) throw new UserError(`${file.name} is damaged: a shape in it measures ${Math.round(Math.max(Number(wide), Number(high)) / 36e6).toLocaleString("en")} meters.`);
  }
  const { width, height } = presentation;
  const notes = new Set<string>();
  if (shown.length < presentation.slides.length) notes.add("Hidden slides are left out.");
  const hasNotes = (name: string): boolean => kids(inside(parse(pack.bytes(name)!), "spTree"), "sp").some((shape) => inside(shape, "ph")?.getAttribute("type") === "body" && Boolean(inside(shape, "txBody")?.textContent?.trim()));
  if (pack.names(/^ppt\/notesslides\/[^/]+\.xml$/).some(hasNotes)) notes.add("The speaker notes are left out.");
  if (pack.has(/vbaproject\.bin$/)) notes.add("The macros are left out.");
  if (pack.has(/media\/[^/]+\.(mp4|m4v|mov|avi|wmv|mp3|wav|m4a|wma)$/)) notes.add("Films and sounds are shown as their picture.");
  if (isOld) notes.add("Some pictures in an old Windows format (WMF or EMF) may be missing.");

  echarts.use([SVGRenderer]);
  const stage = document.createElement("div");
  stage.style.cssText = `position:fixed;left:-20000px;top:0;width:${width}px;height:${height}px`;
  stage.setAttribute("aria-hidden", "true");
  document.body.append(stage);
  const handles = [];
  const bodies: string[] = [];
  const headings: Scene["headings"] = [];
  for (const [index, slide] of shown.entries()) {
    const charts = new Set<echarts.EChartsType>();
    drawn.length = 0;
    const handle = renderSlide(presentation, slide, { externalMedia: "block", pdfjs: false, chartInstances: charts, onNodeError: () => notes.add(`Something on slide ${slide.index + 1} could not be shown.`) });
    handles.push(handle);
    stage.replaceChildren(handle.element);
    await handle.ready;
    for (const [index, chart] of [...charts].entries()) {
      // Drawn anew as lines and letters instead of dots.
      const holder = document.createElement("div");
      const drawing = echarts.init(holder, null, { renderer: "svg", width: chart.getWidth(), height: chart.getHeight() });
      const option = chart.getOption() as Option;
      settle(option, chart.getDom(), new DOMParser().parseFromString(parts.charts.get(drawn[index]!)!, "text/xml"), usualFont);
      drawing.setOption({ ...option, animation: false });
      drawing.getZr().flush();
      chart.getDom().replaceChildren(holder.querySelector("svg")!.cloneNode(true));
      drawing.dispose();
    }
    for (const canvas of handle.element.querySelectorAll("canvas")) {
      const image = document.createElement("img");
      image.src = canvas.toDataURL();
      image.style.cssText = canvas.style.cssText;
      image.style.width ||= `${canvas.width}px`;
      image.style.height ||= `${canvas.height}px`;
      canvas.replaceWith(image);
    }
    // A drawing stays made of lines.
    for (const image of handle.element.querySelectorAll<HTMLImageElement>('img[src^="blob:"]')) {
      const picture = await (await fetch(image.src)).blob();
      if (picture.type === "image/svg+xml") image.src = `data:image/svg+xml,${encodeURIComponent(await picture.text())}`;
    }
    settleTexts(handle.element, asked, notes);
    // A table read from the right is drawn as in a mirror, with its lines, and its paragraphs still say themselves how they are read.
    const tables = slide.nodes.filter((node): node is TableNodeData => node.nodeType === "table");
    const shownTables = [...handle.element.querySelectorAll("table")].slice(handle.element.querySelectorAll("table").length - tables.length);
    for (const [index, table] of shownTables.entries()) if (/^(1|true)$/.test(tables[index]!.properties?.attr("rtl") ?? "")) {
      table.style.direction = "rtl";
      for (const cell of table.querySelectorAll<HTMLElement>("td")) [cell.style.borderLeft, cell.style.borderRight] = [cell.style.borderRight, cell.style.borderLeft];
      for (const paragraph of table.querySelectorAll<HTMLElement>("td > div")) paragraph.style.direction ||= "ltr";
    }
    for (const cell of handle.element.querySelectorAll<HTMLElement>("td")) for (const side of ["borderTop", "borderBottom", "borderLeft", "borderRight"] as const) cell.style[side] = cell.style[side].replace(DOUBLE, "$1 double");
    for (const cell of handle.element.querySelectorAll<HTMLElement>("td")) if (cell.style.borderTopStyle === "double") for (const above of cell.parentElement!.previousElementSibling?.querySelectorAll("td") ?? []) above.style.borderBottom = "none"; // it would show between the two lines
    // The library frames what it does not find, with words of its own.
    for (const box of handle.element.querySelectorAll<HTMLElement>("div")) if (/^1px dashed rgb\((204, 204, 204|221, 221, 221)\)/.test(box.style.border) || (!box.children.length && box.textContent === "Chart render error")) {
      box.textContent = "";
      notes.add(`Something on slide ${slide.index + 1} could not be shown.`);
    }
    for (const shape of handle.element.querySelectorAll(`[fill="#${BEHIND}"]`)) shape.setAttribute("fill", handle.element.style.backgroundColor);
    // Rows grow with their text, and a text can go past its box: PowerPoint shows all of it.
    for (const box of handle.element.querySelectorAll<HTMLElement>("div, td")) {
      if (/hidden/.test(box.style.overflow) && box.textContent!.trim() && !box.querySelector("img, svg")) box.style.overflow = "visible";
    }
    const low = [...handle.element.querySelectorAll("table")].some((table) => table.getBoundingClientRect().bottom > handle.element.getBoundingClientRect().bottom + 1);
    if (low) notes.add(`A table on slide ${slide.index + 1} is longer than the slide, so its last rows are cut.`);
    bodies.push(`<div style="position:relative;width:${width}px;height:${height}px;overflow:hidden;background:${handle.element.style.backgroundColor || "#fff"};${index ? "break-before:page" : ""}"><div data-page-top="0" data-order="0">${handle.element.outerHTML}</div></div>`); // what goes past the slide does not make a page
    const title = slide.nodes.find((node) => /^(title|ctrTitle)$/.test(node.placeholder?.type ?? ""));
    const words = title && "textBody" in title ? title.textBody?.paragraphs.map(({ runs }) => runs.map(({ text }) => text).join("").replace(INVISIBLE, "")).join(" ").trim() : "";
    headings.push({ title: words || `Slide ${slide.index + 1}`, level: 1, y: index * height });
  }
  const scene = await layOut(pageOf(bodies.join("")), { width: width * 0.75, height: height * 0.75, margin: 0, exact: true });
  for (const handle of handles) handle.dispose();
  stage.remove();
  return { scenes: [{ ...scene, headings }], notes: [...notes] };
}
