import { eachPdf, rootOf } from "./objects";

export const viewerPreferences = eachPdf("-view", (pdf, options) => {
  const root = rootOf(pdf);
  root.put("PageLayout", pdf.newName(options.layout as string));
  root.put("PageMode", pdf.newName(options.mode as string));
  if (root.get("ViewerPreferences").isNull()) root.put("ViewerPreferences", pdf.newDictionary());
  root.get("ViewerPreferences").put("DisplayDocTitle", options.showTitle as boolean);
  if (options.showTitle && !pdf.getMetaData("info:Title")) return "This PDF has no title to show. Give it one with Edit title and author.";
  if (options.mode === "UseOutlines" && root.get("Outlines", "First").isNull()) return "This PDF has no bookmarks to show yet. Add some with Edit bookmarks.";
});
