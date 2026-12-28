/** What EPUB and MOBI have in common: a text cut in chapters. */
import { plain, type Block, type DocumentLayout } from "../../engine/layout";
import { openPdf } from "../../engine/pdf";
import type { InputFile } from "../../types";
import { draw } from "./images";
import { flowOf } from "./shared";

export interface Chapter {
  title: string;
  blocks: Block[];
}

export interface Book {
  title: string;
  chapters: Chapter[];
  cover: Uint8Array; // the first page, as a JPEG
}

/** The chapters start at the bookmarks of the PDF, or at its largest titles. */
export function bookOf(layout: DocumentLayout, file: InputFile, notes: string[]): Book {
  const title = layout.title || file.name.replace(/\.[^.]+$/, "");
  const document = openPdf(file.bytes);
  const { width } = layout.pages[0]!;
  const cover = draw(document, 0, Math.min(300, (1000 / width) * 72));
  const picture = cover.asJPEG(85, false).slice();
  cover.destroy();
  let marks = document.loadOutline() ?? [];
  if (marks.length === 1 && marks[0]!.down?.length) marks = marks[0]!.down;
  const bookmarks = marks.filter((mark) => mark.page !== undefined && mark.page >= 0).map((mark) => ({ title: (mark.title ?? "").trim(), page: mark.page! + 1 }));
  document.destroy();

  const blocks = flowOf(layout.pages, file, notes);
  const titles = blocks.flatMap((block, at) => (block.kind === "paragraph" && block.level ? [{ at, level: block.level, title: plain(block).replace(/\s+/g, " ") }] : []));
  const starts = bookmarks.length > 1 ? atBookmarks(layout, blocks, bookmarks) : atTitles(titles);
  if (starts[0]?.at !== 0) starts.unshift({ at: 0, title });
  const chapters = starts.map((start, index) => ({ title: start.title || title, blocks: blocks.slice(start.at, starts[index + 1]?.at) })).filter((chapter) => chapter.blocks.length);
  return { title, chapters, cover: picture };
}

type Start = { at: number; title: string };

/** The largest titles that there are several of. */
function atTitles(titles: (Start & { level: number })[]): Start[] {
  const level = [1, 2, 3].find((one) => titles.filter((title) => title.level === one).length > 1);
  return titles.filter((title) => title.level === level);
}

function atBookmarks(layout: DocumentLayout, blocks: Block[], bookmarks: { title: string; page: number }[]): Start[] {
  const pages = new Map(layout.pages.flatMap((page) => page.blocks.flatMap((block) => (block.kind === "columns" ? [block, ...block.columns.flatMap((column) => column.blocks)] : [block])).map((block) => [block, page.number] as const)));
  const letters = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const starts: Start[] = [];
  for (const { title, page } of bookmarks) {
    const from = blocks.findIndex((block) => (pages.get(block) ?? 0) >= page);
    if (from < 0) continue;
    const wanted = letters(title);
    const named = blocks.findIndex((block, at) => at >= from && pages.get(block) === page && block.kind === "paragraph" && wanted !== "" && letters(plain(block)).endsWith(wanted));
    const at = named < 0 ? from : named;
    if (at > (starts.at(-1)?.at ?? -1)) starts.push({ at, title });
  }
  return starts;
}
