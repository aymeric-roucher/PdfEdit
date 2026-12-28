import type { Op } from "../types";

/** What the tools with a screen do when their button is pressed. */
export const screenOps: Record<string, () => Promise<Op>> = {
  ...Object.fromEntries(["organize-pdf", "delete-pages", "extract-pages", "rotate-pdf"].map((id) => [id, async () => (await import("./organize")).organize])),
  bookmarks: async () => (await import("./bookmarks")).editBookmarks,
  "crop-pdf": async () => (await import("./crop")).crop,
  "edit-metadata": async () => (await import("./metadata")).editMetadata,
  "scan-to-pdf": async () => (await import("./scan")).scan,
  "create-invoice": async () => (await import("./invoice")).createInvoice,
};
