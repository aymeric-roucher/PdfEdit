import type { Op } from "../types";

/** The tools that need the page itself, to lay out HTML or start workers of their own. */
export const MAIN_OPS: Record<string, () => Promise<Op>> = {};
