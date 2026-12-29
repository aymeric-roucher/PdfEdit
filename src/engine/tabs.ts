/** Widen each tab of a paragraph to its next stop. A stop is told in points from the side of the text, with its alignment and what fills it. */
export function setTabs(page: Document): void {
  const tabs = [...page.querySelectorAll<HTMLElement>(".pdf-tab")];
  const range = page.createRange();
  const view = page.defaultView!;
  for (const tab of tabs) { tab.textContent = ""; tab.style.width = ""; } // set before, for another width of the text
  for (const tab of tabs) {
    const paragraph = tab.closest<HTMLElement>("[data-stops]");
    if (!paragraph) continue;
    const css = view.getComputedStyle(paragraph);
    const right = css.direction === "rtl";
    const box = paragraph.getBoundingClientRect();
    const indent = Number.parseFloat(right ? css.marginRight : css.marginLeft);
    // Stops are measured from the edge of the text, and the paragraph starts at its indent.
    const edge = right ? box.right + indent : box.left - indent;
    const place = tab.getBoundingClientRect();
    const at = ((right ? edge - place.right : place.left - edge) * 72) / 96;
    const [own, step] = paragraph.dataset.stops!.split("|") as [string, string];
    const stops = own.split(";").filter(Boolean).map((stop) => { const [where, side, fill] = stop.split(","); return { where: Number(where), side, fill }; });
    const last = ((right ? edge - box.left : box.right - edge) * 72) / 96;
    const next = stops.find(({ where }) => where > at + 0.5) ?? { where: (Math.floor((at + 0.5) / Number(step)) + 1) * Number(step), side: "left", fill: "" };
    let width = Math.min(next.where, Math.max(last, at)) - at;
    if (next.side !== "left") {
      range.setStartAfter(tab);
      const following = tabs.find((other) => other !== tab && paragraph.contains(other) && tab.compareDocumentPosition(other) & 4);
      const end = tab.closest("p, td, div")!.querySelector("br");
      if (following) range.setEndBefore(following);
      else if (end && tab.compareDocumentPosition(end) & 4) range.setEndBefore(end);
      else range.setEnd(paragraph, paragraph.childNodes.length);
      const rects = [...range.getClientRects()].filter((rect) => rect.width);
      let text = rects.reduce((sum, rect) => Math.max(sum, right ? place.left - rect.left : rect.right - place.right), 0) * 0.75;
      if (next.side === "decimal") {
        const mark = /[.,]\d*\D*$/.exec(range.toString())?.[0].length ?? 0;
        text *= 1 - mark / Math.max(1, range.toString().length);
      }
      width = Math.max(0, width - (next.side === "center" ? text / 2 : text) - 0.3); // without filling the line, or it would wrap
    }
    if (next.fill && width > 4) {
      tab.textContent = next.fill.repeat(100);
      tab.textContent = next.fill.repeat(Math.floor(width / (tab.getBoundingClientRect().width * 0.75 / 100)));
      tab.style.textAlign = "right";
      tab.style.textIndent = "0";
    }
    tab.style.width = `${width}pt`;
  }
}
