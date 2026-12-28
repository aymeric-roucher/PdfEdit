import type { Op } from "../types";

export const convertOps: Record<string, () => Promise<Op>> = {};
