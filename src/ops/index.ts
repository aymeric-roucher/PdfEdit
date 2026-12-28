import { explainDamage } from "../engine/pdf";
import type { Op } from "../types";
import { convertOps } from "./convert";
import { pdfOps } from "./pdf";
import { screenOps } from "./screens";

const explained = (load: () => Promise<Op>) => async (): Promise<Op> => {
  const work = await load();
  return async (...given) => work(...given).catch((error: unknown) => { throw explainDamage(error); });
};

/** The work of each tool that has no screen of its own, loaded when it is needed. These run in a worker. */
export const OPS: Record<string, () => Promise<Op>> = Object.fromEntries(Object.entries({ ...pdfOps, ...convertOps, ...screenOps }).map(([id, load]) => [id, explained(load)]));
