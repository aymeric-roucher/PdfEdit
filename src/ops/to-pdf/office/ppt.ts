import { parsePpt, renderSlideSvg } from "@file-viewer/ppt";
import { layOut, type Scene } from "../../../engine/html";
import { UserError, type InputFile } from "../../../types";
import { pageOf, signs } from "./flow";

/** Lay out an old PowerPoint presentation, .ppt or .pps, a page for each slide. */
export async function ppt(file: InputFile): Promise<{ scenes: Scene[]; notes: string[] }> {
  let deck;
  try {
    deck = await parsePpt(file.bytes);
  } catch (error) {
    if (error instanceof Error && /password|encrypt/i.test(error.message)) throw new UserError(`${file.name} is protected with a password. Open it, take the password off, then save it again.`);
    throw error;
  }
  const { width, height } = deck.size;
  const shown = [...deck.slides.keys()].filter((index) => !deck.slides[index]!.hidden);
  if (!shown.length) throw new UserError(`${file.name} has no slide to show.`);
  const notes = new Set<string>();
  if (shown.length < deck.slides.length) notes.add("Hidden slides are left out.");
  if (shown.some((index) => deck.slides[index]!.notes?.some(({ paragraphs }) => paragraphs.some(({ runs }) => runs.some(({ text }) => text.trim()))))) notes.add("The speaker notes are left out.");
  if (deck.diagnostics.some(({ code }) => /METAFILE|OLE/.test(code))) notes.add("A chart, an embedded object or a picture in an old Windows format is shown in part only.");

  const stage = document.createElement("div");
  stage.style.cssText = `position:fixed;left:-20000px;top:0;width:${width}px;height:${height}px`;
  stage.setAttribute("aria-hidden", "true");
  document.body.append(stage);
  const headings: Scene["headings"] = [];
  const bodies = shown.map((index, page) => {
    stage.innerHTML = renderSlideSvg(deck, index);
    const drawing = stage.querySelector("svg")!;
    // Pictures all have a filter for their brightness, even when it changes nothing. It would turn them into huge pictures.
    if ([...drawing.querySelectorAll("feComponentTransfer > *")].some((part) => Number(part.getAttribute("slope") ?? 1) !== 1 || Number(part.getAttribute("intercept") ?? 0) !== 0)) notes.add("The brightness and contrast settings of pictures are not applied.");
    for (const filtered of drawing.querySelectorAll("[filter]")) filtered.removeAttribute("filter");
    for (const filter of drawing.querySelectorAll("filter")) filter.remove();
    for (const text of stage.querySelectorAll<HTMLElement>('span[style*="dings"], span[style*="Symbol"]')) for (const node of text.childNodes) if (node.nodeType === Node.TEXT_NODE) node.textContent = signs(node.textContent!, text.style.fontFamily.replace(/^["']/, ""));
    const definitions = drawing.querySelector("defs")?.outerHTML ?? "";
    // The text of each shape is a piece of web page inside the drawing: it is taken out, and put over its shape.
    const layers = [...drawing.children].filter(({ localName }) => localName !== "defs").map((shape) => {
      const texts = [...shape.querySelectorAll("foreignObject")].map((holder) => {
        const { a, b, c, d, e, f } = holder.getCTM()!;
        const [x, y] = [Number(holder.getAttribute("x")), Number(holder.getAttribute("y"))];
        const straight = a === 1 && b === 0 && c === 0 && d === 1;
        const html = straight
          ? `<div style="position:absolute;left:${x + e}px;top:${y + f}px">${holder.innerHTML}</div>`
          : `<div style="position:absolute;left:0;top:0;transform-origin:0 0;transform:matrix(${[a, b, c, d, a * x + c * y + e, b * x + d * y + f].join(",")})">${holder.innerHTML}</div>`;
        holder.remove();
        return html;
      });
      const svg = shape.outerHTML;
      return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" style="position:absolute;left:0;top:0" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${svg.includes("url(#") || svg.includes('href="#') ? definitions : ""}${svg}</svg>${texts.join("")}`;
    });
    const words = /<span[^>]*>([^<]+)/.exec(layers.join(""))?.[1]?.trim();
    headings.push({ title: words ? new DOMParser().parseFromString(words, "text/html").body.textContent! : `Slide ${index + 1}`, level: 1, y: page * height });
    return `<div style="position:relative;width:${width}px;height:${height}px;overflow:hidden;${page ? "break-before:page" : ""}">${layers.join("")}</div>`;
  });
  stage.remove();
  const scene = await layOut(pageOf(bodies.join("")), { width: width * 0.75, height: height * 0.75, margin: 0, exact: true });
  return { scenes: [{ ...scene, headings }], notes: [...notes] };
}
