import { explainDamage, isDamage, lacksMemory } from "../engine/pdf";
import { UserError, type Op } from "../types";
import { convertOps } from "./convert";
import { pdfOps } from "./pdf";
import { screenOps } from "./screens";

const explained = (id: string, load: () => Promise<Op>) => async (): Promise<Op> => {
  const work = await load();
  return async (files, ...given) => work(files, ...given).catch((error: unknown) => {
    const known = explainDamage(error);
    if (id === "repair-pdf" && isDamage(known)) throw new UserError("This PDF cannot be recovered: too much of it is lost.", { cause: error });
    // Each file may be fine: it is their total that is too large.
    throw files.length > 1 && lacksMemory(known) ? new UserError(`Together these files are too large. ${id === "merge-pdf" ? "Merge" : "Choose"} fewer at a time.`, { cause: error }) : known;
  });
};

/** The work of each tool that has no screen of its own, loaded when it is needed. These run in a worker. */
export const OPS: Record<string, () => Promise<Op>> = Object.fromEntries(Object.entries({ ...pdfOps, ...convertOps, ...screenOps }).map(([id, load]) => [id, explained(id, load)]));
