import type { Op } from "../types";

export const pdfOps: Record<string, () => Promise<Op>> = {
  "merge-pdf": async () => (await import("./merge")).merge,
};
