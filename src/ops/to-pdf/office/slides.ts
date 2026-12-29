import { buildPresentation, parseZip, RECOMMENDED_ZIP_LIMITS, renderSlide } from "@aiden0z/pptx-renderer";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { strFromU8 } from "fflate";
import { layOut, type Scene } from "../../../engine/html";
import { UserError, type InputFile } from "../../../types";
import { inside, kids, Package, parse } from "./dom";
import { pageOf } from "./flow";

const LARGEST = 300_000_000; // the side of a shape, about 8 meters in the units of PowerPoint: it makes none over 4 meters

/** The part of a chart that its legend leaves free, from its own corner. */
function besideLegend(chart: HTMLElement): { left: number; right: number; top: number; bottom: number } {
  const all = chart.getBoundingClientRect();
  const free = { left: 0, right: all.width, top: 0, bottom: all.height };
  const legend = chart.parentElement!.querySelector<HTMLElement>(".pptx-chart-custom-legend");
  if (!legend) return free;
  const { left, right, top, bottom } = legend.getBoundingClientRect();
  if (legend.style.flexDirection === "column") {
    if (left + right > all.left + all.right) free.right = left - all.left; else free.left = right - all.left;
  } else if (top + bottom > all.top + all.bottom) free.bottom = top - all.top; else free.top = bottom - all.top;
  return free;
}

/** Invisible signs before a justified text with tabs. */
const JUSTIFIED = "\u2060\u2061\u2060";
/** The library only sets the tabs of paragraphs that start at the left and say where the tabs stop: the others are written so, and justified afterwards. A hanging indent is a stop too. */
const withTabs = (xml: string): string => xml.replace(/<a:p>(?:(?!<\/a:p>)[^])*?\t(?:(?!<\/a:p>)[^])*<\/a:p>/g, (paragraph) => {
  const own = /<a:pPr[^>]*>/.exec(paragraph)?.[0] ?? "";
  const hanging = /\bindent="-/.test(own) && !paragraph.includes("<a:tabLst>") && /\bmarL="(\d+)"/.exec(own)?.[1];
  let made = paragraph;
  if (hanging) made = made.replace(own, `${own.replace(/\/?>$/, ">")}<a:tabLst><a:tab pos="${hanging}" algn="l"/></a:tabLst>${own.endsWith("/>") ? "</a:pPr>" : ""}`);
  return /\balgn="just"/.test(own) ? made.replace(/\balgn="just"/, 'algn="l"').replace(/<a:t>/, `<a:t>${JUSTIFIED}`) : made;
});

/** Lay out a PowerPoint presentation, a page for each slide. */
export async function slides(file: InputFile): Promise<{ scenes: Scene[]; notes: string[] }> {
  const pack = new Package(file); // says when the file is protected or damaged
  const parts = await parseZip(file.bytes.slice().buffer, RECOMMENDED_ZIP_LIMITS);
  for (const [name, xml] of parts.slides) parts.slides.set(name, withTabs(xml));
  const presentation = buildPresentation(parts);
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
  if (pack.has(/media\/[^/]+\.(emf|wmf)$/)) notes.add("Some pictures in an old Windows format (WMF or EMF) may be missing.");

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
    const handle = renderSlide(presentation, slide, { externalMedia: "block", pdfjs: false, chartInstances: charts, onNodeError: () => notes.add(`Something on slide ${slide.index + 1} could not be shown.`) });
    handles.push(handle);
    stage.replaceChildren(handle.element);
    await handle.ready;
    for (const chart of charts) {
      // Drawn anew as lines and letters instead of dots.
      const holder = document.createElement("div");
      const drawing = echarts.init(holder, null, { renderer: "svg", width: chart.getWidth(), height: chart.getHeight() });
      const option = chart.getOption() as { series?: { type?: string; center?: string[]; radius?: string | string[]; data?: { name?: string; itemStyle?: { color?: string } }[]; label?: { position?: string } }[]; title?: { text?: string }[] };
      // Pies stay inside their frame, and below their title.
      for (const pie of option.series?.filter(({ type }) => type === "pie") ?? []) {
        const [x, y] = (pie.center ?? ["50%", "50%"]).map(Number.parseFloat) as [number, number];
        const [wide, high] = [chart.getWidth(), chart.getHeight()];
        const free = besideLegend(chart.getDom());
        const [left, right, top, bottom] = [free.left + 4, free.right - 4, Math.max(free.top + 4, option.title?.some(({ text }) => text) ? 26 : 4), free.bottom - 4];
        // The legend takes the usual colors, even when the parts have their own.
        for (const entry of chart.getDom().parentElement!.querySelectorAll(".pptx-chart-custom-legend > div")) {
          const own = pie.data?.find(({ name }) => name === entry.textContent)?.itemStyle?.color;
          if (own) for (const mark of entry.querySelectorAll("svg [fill]")) mark.setAttribute("fill", own);
        }
        const rings = [pie.radius ?? "75%"].flat().map((radius) => Number.parseFloat(radius));
        if (rings.length > 1 && pie.label) pie.label.position = "inside"; // on the ring, where PowerPoint writes them
        const unit = Math.min(wide, high) / 200; // the pixels of one percent
        const most = Math.min(right - left, bottom - top) / 2;
        const part = Math.min(1, most / (Math.max(...rings) * unit));
        const round = Math.max(...rings) * unit * part;
        const kept = (at: number, from: number, to: number): number => Math.max(from + round, Math.min(to - round, at));
        pie.center = [`${(100 * kept((x / 100) * wide, left, right)) / wide}%`, `${(100 * kept((y / 100) * high, top, bottom)) / high}%`];
        pie.radius = [...(rings.length < 2 ? [0] : []), ...rings].map((ring) => `${ring * part}%`);
      }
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
    for (const text of handle.element.querySelectorAll<HTMLElement>("span")) {
      if (text.style.whiteSpace === "pre") text.style.whiteSpace = "pre-wrap"; // with tabs, the library keeps it on one line
      if (!text.childElementCount || !text.textContent!.startsWith(JUSTIFIED)) continue;
      text.firstChild!.textContent = text.firstChild!.textContent!.slice(JUSTIFIED.length);
      text.parentElement!.style.textAlign = "justify";
    }
    // Rows grow with their text, and a text can go past its box: PowerPoint shows all of it.
    for (const box of handle.element.querySelectorAll<HTMLElement>("div, td")) {
      if (/hidden/.test(box.style.overflow) && box.textContent!.trim() && !box.querySelector("img, svg")) box.style.overflow = "visible";
    }
    const low = [...handle.element.querySelectorAll("table")].some((table) => table.getBoundingClientRect().bottom > handle.element.getBoundingClientRect().bottom + 1);
    if (low) notes.add(`A table on slide ${slide.index + 1} is longer than the slide, so its last rows are cut.`);
    bodies.push(`<div style="position:relative;width:${width}px;height:${height}px;overflow:hidden;${index ? "break-before:page" : ""}">${handle.element.outerHTML}</div>`);
    const title = slide.nodes.find((node) => /^(title|ctrTitle)$/.test(node.placeholder?.type ?? ""));
    const words = title && "textBody" in title ? title.textBody?.paragraphs.map(({ runs }) => runs.map(({ text }) => text).join("")).join(" ").trim() : "";
    headings.push({ title: words || `Slide ${slide.index + 1}`, level: 1, y: index * height });
  }
  const scene = await layOut(pageOf(bodies.join("")), { width: width * 0.75, height: height * 0.75, margin: 0, exact: true });
  for (const handle of handles) handle.dispose();
  stage.remove();
  return { scenes: [{ ...scene, headings }], notes: [...notes] };
}
