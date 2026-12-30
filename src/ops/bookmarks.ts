import { insertBookmarks } from "../engine/append";
import { finishPdf, openPdf, pdfFile, rename } from "../engine/pdf";
import type { Bookmark } from "../engine/views";
import type { Op } from "../types";

/** `tree` is a list of Bookmark in JSON, which replaces the bookmarks of the PDF. Without `uri`, a bookmark goes to the top of its page. */
export const editBookmarks: Op = async ([file], options) => {
  const document = openPdf(file!.bytes);
  const address = (items: Bookmark[]): Bookmark[] => items.map((item) => ({
    ...item,
    uri: item.uri || (item.page < 0 ? "" : document.formatLinkURI({ type: "Fit", chapter: 0, page: item.page, x: 0, y: 0, width: 0, height: 0, zoom: 0 })),
    children: address(item.children),
  }));
  const tree = address(JSON.parse(options.tree as string) as Bookmark[]);
  const root = document.getTrailer().get("Root");
  root.delete("Outlines");
  insertBookmarks(document.outlineIterator(), tree);
  if (tree.length) root.put("PageMode", document.newName("UseOutlines"));
  return { files: [pdfFile(rename(file!.name, "-bookmarks"), finishPdf(document))] };
};
