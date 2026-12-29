import type { Item } from "./html";

/** A slice of the laid out document and its place on a page: `at` from the top of the content, `left` from its side. Loose `items` are not cut. */
export interface Part { from: number; to: number; at: number; left: number; items?: Item[] }
export interface Note { at: number; from: number; to: number } // a footnote: where the text calls it, and where it was laid out
export interface Layout {
  end: number; // where the text stops, before the footnotes
  whole: [top: number, bottom: number][]; // better on one page
  lines: [top: number, bottom: number][]; // never cut
  forced: number[]; // a page starts here
  heads: { from: number; to: number; end: number }[]; // the rows that a table shows again on each page, and where the table ends
  notes: Note[];
  columns: { from: number; to: number; lefts: number[] }[]; // the text in columns, and where each of them starts from the side
}

/** The place of the text on a page: how far it starts below the margin, and how high it is. */
export interface Room { above: number; height: number }

const RULE = 8; // above the footnotes

/** Put the document on pages, each with its own room, cutting at the lowest place that cuts nothing. */
export function paginate({ end, whole, lines, forced, heads, notes, columns }: Layout, roomOf: (page: number) => Room): Part[][] {
  let { above, height: sheet } = roomOf(0);
  const pages: Part[][] = [];
  let page: Part[] = [];
  let used = 0;
  let below: Note[] = [];
  const height = (list: Note[]): number => list.reduce((sum, { from, to }) => sum + to - from, 0);
  const room = (): number => sheet - used - (below.length ? height(below) + RULE : 0);
  const close = (): void => {
    let at = above + sheet - height(below);
    for (const { from, to } of below) {
      page.push({ from, to, at, left: 0 });
      at += to - from;
    }
    pages.push(page);
    [page, used, below] = [[], 0, []];
    ({ above, height: sheet } = roomOf(pages.length));
  };
  const clear = (top: number, bottom: number, spans: [number, number][]): number => {
    let at = bottom;
    for (;;) {
      const cut = spans.filter(([start, stop]) => start < at && stop > at).map(([start]) => start);
      if (!cut.length) return at;
      at = Math.min(...cut);
      if (at <= top + 1) return top;
    }
  };
  /** Where to stop, going down from `top` over at most `space`. Gives `top` when nothing fits. */
  const cutAt = (top: number, stop: number, space: number, empty: boolean): number => {
    const place = (bottom: number): number => {
      const next = forced.filter((one) => one > top + 1 && one <= bottom && one < stop - 1);
      if (next.length) return Math.min(...next);
      if (bottom >= stop) return stop;
      const near = ([start, last]: [number, number]) => last > top && start < bottom;
      const nearLines = lines.filter(near);
      const best = clear(top, bottom, [...whole.filter((one) => near(one) && one[1] - one[0] < 0.6 * sheet), ...nearLines]);
      if (best > top + 1) return best;
      if (!empty) return top;
      const cut = clear(top, bottom, nearLines);
      return cut > top + 1 ? cut : bottom;
    };
    for (let bottom = top + space; ;) {
      const cut = place(bottom);
      const called = notes.filter(({ at }) => at >= top && at < cut);
      const needed = called.length ? height(called) + (below.length ? 0 : RULE) : 0;
      if (cut - top + needed <= space + 1 || !called.length) return cut;
      const less = Math.min(cut - 1, top + space - needed);
      if (less <= top + 20) return empty ? cut : top; // the note is higher than the page
      bottom = less;
    }
  };
  const call = (top: number, cut: number): void => void below.push(...notes.filter(({ at }) => at >= top && at < cut));

  const segments: Layout["columns"] = [];
  let from = 0;
  for (const one of columns) {
    if (one.from > from) segments.push({ from, to: one.from, lefts: [0] });
    segments.push(one);
    from = one.to;
  }
  if (from < end) segments.push({ from, to: end, lefts: [0] });

  for (const { from: start, to: stop, lefts } of segments) {
    const count = lefts.length;
    let top = start;
    if (page.length && forced.some((one) => Math.abs(one - top) <= 1)) close();
    while (top < stop - 0.5) {
      if (!used) {
        const head = heads.find((one) => top >= one.to - 1 && top < one.end - 1);
        if (head && head.to - head.from < sheet / 3) {
          page.push({ from: head.from, to: head.to, at: above, left: 0 });
          used = head.to - head.from;
        }
      }
      const empty = page.length === 0 || (page.length === 1 && page[0]!.from < start);
      if (count === 1) {
        const cut = cutAt(top, stop, room(), empty);
        if (cut > top) {
          page.push({ from: top, to: cut, at: above + used, left: 0 });
          call(top, cut);
          used += cut - top;
          top = cut;
        }
        if (top < stop - 0.5) close();
        continue;
      }
      const fill = (space: number): number[] => {
        const cuts = [top];
        while (cuts.length <= count && cuts.at(-1)! < stop - 0.5) {
          const cut = cutAt(cuts.at(-1)!, stop, space, empty);
          if (cut <= cuts.at(-1)!) break;
          cuts.push(cut);
        }
        return cuts;
      };
      const space = room();
      let cuts = fill(space);
      if (cuts.at(-1)! >= stop - 0.5) for (let less = (stop - top) / count; less < space; less += 6) {
        const level = fill(less);
        if (level.at(-1)! >= stop - 0.5) { cuts = level; break; }
      }
      cuts.slice(1).forEach((cut, index) => page.push({ from: cuts[index]!, to: cut, at: above + used, left: lefts[index]! }));
      call(top, cuts.at(-1)!);
      used += Math.max(0, ...cuts.slice(1).map((cut, index) => cut - cuts[index]!));
      top = cuts.at(-1)!;
      if (top < stop - 0.5) close();
    }
  }
  if (page.length || !pages.length) close();
  return pages;
}

/** The page that shows a height of the document, and where on it. */
export function locate(pages: Part[][], y: number): { page: number; part: Part } {
  for (const loose of [false, true]) {
    const page = pages.findLastIndex((parts) => parts.some((part) => !part.items === !loose && part.from <= y + 1 && part.to > y + 1));
    if (page >= 0) return { page, part: pages[page]!.find((part) => part.from <= y + 1 && part.to > y + 1)! };
  }
  return { page: pages.length - 1, part: pages.at(-1)![0] ?? { from: 0, to: 0, at: 0, left: 0 } };
}
