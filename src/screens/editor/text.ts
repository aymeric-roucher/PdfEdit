import type * as Comlink from "comlink";
import type { EngineApi } from "../../engine/api";
import type { BrowserFont } from "../../engine/edit-fonts";
import { ASCENT, countLines, SOFT_HYPHEN, type Fragment, type Span, type Style, type TextBlock } from "../../engine/edit-types";

/** The browser lays out the text of a paragraph with the fonts of the PDF, and the engine draws each letter at the same place. */

export type LoadedFont = Omit<BrowserFont, "bytes"> & { asked: string };

export class FontShelf {
  private readonly loading = new Map<string, Promise<LoadedFont>>();
  private readonly faces = new Map<string, FontFace>();
  readonly ready = new Map<string, LoadedFont>();

  constructor(private readonly key: string, private readonly engine: Comlink.Remote<EngineApi>) {}

  css(id: string): string {
    return `pdf-${this.key.slice(0, 8)}-${id.replace(/\W/g, "-")}`;
  }

  /** The letters that a font was not asked for yet. */
  private missing(id: string, letters: string): string {
    const known = this.ready.get(id);
    return [...new Set(letters)].filter((letter) => letter.trim() && letter !== SOFT_HYPHEN && !known?.asked.includes(letter) && !known?.all.includes(letter)).join("");
  }

  /** A font with at least these letters, if any font has them. The ones whose font did not arrive are asked for again. */
  load(id: string, letters = ""): Promise<LoadedFont> {
    const extend = async (): Promise<LoadedFont> => {
      const known = this.ready.get(id), missing = this.missing(id, letters);
      if (known && !missing && ![...known.late].some((letter) => letters.includes(letter))) return known;
      const asked = (known?.asked ?? "") + missing, { bytes, ...info } = await this.engine.editFont(this.key, id, asked);
      const face = await new FontFace(this.css(id), bytes as Uint8Array<ArrayBuffer>).load(), before = this.faces.get(id);
      document.fonts.add(face);
      if (before) document.fonts.delete(before);
      this.faces.set(id, face);
      const loaded = { ...info, asked };
      this.ready.set(id, loaded);
      return loaded;
    };
    const next = (this.loading.get(id) ?? Promise.resolve()).then(extend, extend); // the last one may have failed
    this.loading.set(id, next);
    return next;
  }

  private lettersOf(blocks: TextBlock[]): [font: string, letters: string][] {
    const letters = new Map<string, Set<string>>();
    for (const block of blocks) for (const { text, style } of block.spans ?? block.fragments) {
      if (!letters.has(style.font)) letters.set(style.font, new Set());
      for (const letter of text) letters.get(style.font)!.add(letter);
    }
    return [...letters].map(([id, used]) => [id, [...used].join("")]);
  }

  async loadFor(blocks: TextBlock[]): Promise<void> {
    await Promise.all(this.lettersOf(blocks).map(([id, letters]) => this.load(id, letters)));
  }

  /** Whether these texts can be laid out without a wait. */
  hasAll(blocks: TextBlock[]): boolean {
    return this.lettersOf(blocks).every(([id, letters]) => this.ready.has(id) && !this.missing(id, letters));
  }

  close(): void {
    for (const face of this.faces.values()) document.fonts.delete(face);
  }
}

const ruler = document.createElement("canvas").getContext("2d")!;

export function naturalWidth(shelf: FontShelf, text: string, style: Style): number {
  ruler.font = `100px "${shelf.css(style.font)}"`;
  return (ruler.measureText(text).width * style.size) / 100 + text.length * style.spacing;
}

/** The text of a paragraph as it is typed. The spaces of a justified line are wider than those of its font: with them the line is
full, so it breaks at the same place as in the PDF. It falls short by a hair, to be sure that its last word fits. */
export function spansOf(shelf: FontShelf, block: TextBlock): Span[] {
  if (block.spans) return block.spans;
  return Array.from({ length: countLines(block) }, (_, line) => line).flatMap((line) => {
    const fragments = block.fragments.filter((fragment) => fragment.line === line), ending = block.endings[line] ?? "";
    const width = Math.min(fragments.at(-1)!.right - fragments[0]!.xs[0]!, block.right - block.left - (line ? 0 : block.indent) - 0.3);
    const natural = fragments.reduce((sum, { text, style }) => sum + naturalWidth(shelf, text, style), 0);
    const spaces = fragments.reduce((sum, { text }) => sum + text.split(/\s/).length - 1, 0);
    return fragments.map(({ text, style }, index) => ({ text: index < fragments.length - 1 ? text : (ending === SOFT_HYPHEN ? text.slice(0, -1) : text) + ending, style, stretch: spaces ? (width - natural) / spaces : 0 }));
  });
}

/** The words as they are typed, with the hidden hyphens. */
export const wordsOf = (shelf: FontShelf, block: TextBlock): string => spansOf(shelf, block).map(({ text }) => text).join("");

export function mainStyle(spans: Span[]): Style {
  const letters = new Map<Style, number>();
  for (const { text, style } of spans) letters.set(style, (letters.get(style) ?? 0) + text.length);
  return [...letters].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
}

const points = (value: number): string => `calc(var(--pt) * ${value})`;

function dress(shelf: FontShelf, element: HTMLElement, style: Style, index: number): void {
  const { font, size, color, opacity, rise, spacing, stroke, underline } = style;
  element.dataset.style = String(index);
  element.style.setProperty("--color", opacity === 1 ? color : `rgb(from ${color} r g b / ${opacity})`);
  Object.assign(element.style, { fontFamily: `"${shelf.css(font)}"`, fontSize: points(size), letterSpacing: points(spacing), top: points(-rise), webkitTextStroke: stroke ? `${points(stroke)} var(--color)` : "" });
  if (underline) Object.assign(element.style, { textDecoration: "underline", textDecorationSkipInk: "none", textDecorationColor: underline.color, textDecorationThickness: points(underline.width), textUnderlineOffset: points(underline.place - underline.width / 2) });
}

/** A paragraph as the browser shows it and lets it be edited. */
export class TextBoxElement {
  readonly area = document.createElement("div");
  readonly box = document.createElement("div");
  private styles: Style[] = [];
  private stretches = new Map<Element, { text: string; stretch: number }>();
  private main: Style;

  constructor(private readonly shelf: FontShelf, public block: TextBlock) {
    const spans = spansOf(shelf, block), { left, right, baseline, leading, indent, angle, align, wraps } = block;
    this.main = mainStyle(spans);
    dress(shelf, this.box, this.main, this.number(this.main));
    this.box.style.textDecoration = "none"; // it would underline every letter in it
    const top = baseline - leading / 2 - (ASCENT - 0.5) * this.main.size;
    this.area.className = "text-area";
    this.area.append(this.box);
    Object.assign(this.area.style, { width: points(right - left), transform: `rotate(${angle}deg) translate(${points(left)}, ${points(top)})`, justifyContent: { right: "flex-end", center: "center", left: "flex-start", justify: "flex-start" }[align] });
    this.box.className = wraps ? "text-box wraps" : "text-box";
    Object.assign(this.box.style, { textAlign: align, textIndent: points(indent), lineHeight: points(leading) });
    for (const { text, style, stretch } of spans) {
      if (!text) continue;
      const span = this.box.appendChild(document.createElement("span"));
      dress(shelf, span, style, this.number(style));
      span.style.wordSpacing = points(stretch);
      span.textContent = text;
      this.stretches.set(span, { text, stretch });
    }
  }

  private number(style: Style): number {
    const index = this.styles.indexOf(style);
    return index < 0 ? this.styles.push(style) - 1 : index;
  }

  private styleOf(node: Node): Style {
    return this.styles[Number((node.parentElement!.closest("[data-style]") as HTMLElement).dataset.style)]!;
  }

  private *textNodes(): Generator<Text> {
    const nodes = document.createTreeWalker(this.box, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) yield nodes.currentNode as Text;
  }

  /** After something was typed: a justified line that changed loses the wide spaces that made it full. */
  settle(): void {
    for (const element of this.box.querySelectorAll<HTMLElement>("*")) {
      if (!element.dataset.style) dress(this.shelf, element, this.main, this.number(this.main)); // made by the browser, over a whole paragraph
      const known = this.stretches.get(element), stretch = known?.stretch ?? 0;
      if (this.block.align === "justify") element.style.wordSpacing = points(element.textContent === known?.text ? stretch : Math.min(stretch, 0));
    }
  }

  spans(): Span[] {
    const spans: Span[] = [];
    for (const node of this.textNodes()) {
      const style = this.styleOf(node), stretch = Number.parseFloat(/\* (-?[\d.e-]+)/.exec(node.parentElement!.style.wordSpacing)?.[1] ?? "0"), last = spans.at(-1);
      if (last && last.style === style && last.stretch === stretch) last.text += node.data;
      else spans.push({ text: node.data, style, stretch });
    }
    return spans.length ? spans : [{ text: "", style: this.main, stretch: 0 }];
  }

  /** Where the browser put each letter. */
  measure(scale: number): Fragment[] {
    const { left, leading } = this.block, { transform } = this.area.style;
    this.area.style.transform = "none"; // rotated text is also measured along its writing direction
    const origin = this.area.getBoundingClientRect(), range = document.createRange(), fragments: Fragment[] = [];
    let fragment = null as Fragment | null, hyphen = null as { fragment: Fragment; x: number } | null;
    for (const node of this.textNodes()) {
      const style = this.styleOf(node);
      let end = 0;
      for (const letter of node.data) {
        range.setStart(node, end);
        range.setEnd(node, (end += letter.length));
        const rect = [...range.getClientRects()].at(-1);
        if (!rect || letter === "\n") continue;
        const baseline = (rect.top - origin.top) / scale + ASCENT * style.size + style.rise, x = (rect.left - origin.left) / scale + left;
        const line = Math.round((baseline - leading / 2 - (ASCENT - 0.5) * this.main.size) / leading);
        if (hyphen && hyphen.fragment.line !== line) { hyphen.fragment.text += "-"; hyphen.fragment.xs.push(hyphen.x); hyphen.fragment.right = hyphen.x + 0.3 * style.size; }
        hyphen = null;
        if (fragment?.line !== line || fragment.style !== style) fragments.push((fragment = { text: "", xs: [], right: x, line, style }));
        if (letter === SOFT_HYPHEN) hyphen = { fragment, x };
        else { fragment.text += letter; fragment.xs.push(x); fragment.right = (rect.right - origin.left) / scale + left; }
      }
    }
    this.area.style.transform = transform;
    return fragments.map(drawable).filter(({ text }) => text);
  }

  /** The letters that no font could draw are taken away. */
  remove(letters: Set<string>): void {
    for (const node of this.textNodes()) if ([...node.data].some((letter) => letters.has(letter))) node.data = [...node.data].filter((letter) => !letters.has(letter)).join("");
  }

  /** The selected part of the text, in characters. */
  selection(): [number, number] | null {
    const selection = getSelection();
    if (!selection?.rangeCount || !this.box.contains(selection.anchorNode)) return null;
    const range = selection.getRangeAt(0), before = document.createRange();
    before.selectNodeContents(this.box);
    before.setEnd(range.startContainer, range.startOffset);
    const start = before.toString().length;
    return [start, start + range.toString().length];
  }

  select(start: number, end: number): void {
    const range = document.createRange();
    range.selectNodeContents(this.box);
    range.collapse(false); // after the last letter, when the text is now shorter
    let at = 0;
    for (const node of this.textNodes()) {
      if (start >= at && start <= at + node.length) range.setStart(node, start - at);
      if (end >= at && end <= at + node.length) { range.setEnd(node, end - at); break; }
      at += node.length;
    }
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }
}

/** The same letters without what fonts do not have: separate accents, invisible characters, special spaces and hyphens. */
function drawable(fragment: Fragment): Fragment {
  let text = "";
  const xs: number[] = [];
  [...fragment.text].forEach((letter, index) => {
    const joined = /\p{M}/u.test(letter) ? (text.slice(-1) + letter).normalize("NFC") : "";
    if (joined.length === 1) text = text.slice(0, -1) + joined;
    else if (!/\p{Cf}/u.test(letter)) { text += /\s/.test(letter) ? " " : /[\u2010\u2011]/.test(letter) ? "-" : letter; xs.push(fragment.xs[index]!); }
  });
  return { ...fragment, text, xs };
}

const BENCH = 4; // pixels in a point, where texts are laid out without being shown

/** Lay out a text again, after its style, its width or its words changed. */
export async function layOut(shelf: FontShelf, block: TextBlock): Promise<TextBlock> {
  await shelf.loadFor([block]);
  return layOutNow(shelf, block);
}

/** The same once its fonts are there. */
export function layOutNow(shelf: FontShelf, block: TextBlock): TextBlock {
  const spans = spansOf(shelf, block), element = new TextBoxElement(shelf, { ...block, spans }), bench = document.body.appendChild(document.createElement("div"));
  bench.className = "text-bench";
  bench.style.setProperty("--pt", `${BENCH}px`);
  bench.append(element.area);
  if (block.align === "justify") element.settle();
  const fragments = element.measure(BENCH);
  bench.remove();
  return { ...block, spans, fragments };
}

const joinSpans = (spans: Span[]): Span[] => spans.filter(({ text }) => text).reduce<Span[]>((all, span) => {
  const last = all.at(-1);
  if (last && last.style === span.style && last.stretch === span.stretch) last.text += span.text; else all.push({ ...span });
  return all;
}, []);

/** Change the style of some characters, all of them by default. */
export function restyle(spans: Span[], change: (style: Style) => Style, [start, end]: [number, number] = [0, Infinity]): Span[] {
  const styles = new Map<Style, Style>();
  const changed = (style: Style) => { if (!styles.has(style)) styles.set(style, change(style)); return styles.get(style)!; };
  if (spans.every(({ text }) => !text)) return spans.map((span) => ({ ...span, style: changed(span.style) }));
  let at = 0;
  return joinSpans(spans.flatMap(({ text, style, stretch }) => {
    const from = Math.min(Math.max(start - at, 0), text.length), to = Math.min(Math.max(end - at, 0), text.length);
    at += text.length;
    return [{ text: text.slice(0, from), style, stretch }, { text: text.slice(from, to), style: changed(style), stretch: 0 }, { text: text.slice(to), style, stretch }];
  }));
}

/** Where a part of a text is after something was typed in it. */
export function follow(before: string, after: string, [start, end]: [number, number]): [number, number] {
  const least = Math.min(before.length, after.length), more = after.length - before.length;
  let same = 0, last = 0; // the letters that stayed at the start, and at the end
  while (same < least && before[same] === after[same]) same++;
  while (last < least - same && before.at(-1 - last) === after.at(-1 - last)) last++;
  const kept = before.length - last;
  return [start >= kept ? start + more : Math.min(start, same), end <= same ? end : Math.max(end, kept) + more];
}

/** Put other words in the place of some, in the style of the first one. The ranges go forward. */
export function replaceIn(spans: Span[], ranges: [start: number, end: number][], words: string): Span[] {
  let at = 0;
  return joinSpans(spans.map(({ text, style, stretch }) => {
    let result = "", from = 0;
    for (const [start, end] of ranges) {
      if (end <= at || start >= at + text.length) continue;
      result += text.slice(from, Math.max(from, start - at));
      if (start >= at) result += words;
      from = Math.min(text.length, end - at);
    }
    at += text.length;
    result += text.slice(from);
    return { text: result, style, stretch: result === text ? stretch : Math.min(stretch, 0) };
  }));
}
