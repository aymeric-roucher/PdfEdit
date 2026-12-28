import type { Op } from "../types";
import { convertOps } from "./convert";
import { pdfOps } from "./pdf";
import { screenOps } from "./screens";

/** The work of each tool that has no screen of its own, loaded when it is needed. These run in a worker. */
export const OPS: Record<string, () => Promise<Op>> = { ...pdfOps, ...convertOps, ...screenOps };
