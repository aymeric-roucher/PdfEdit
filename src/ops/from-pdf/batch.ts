import { explainDamage } from "../../engine/pdf";
import { UserError, type Op, type Result } from "../../types";

/** Converts each PDF on its own. One that is empty, damaged or refused does not stop the others: it is named with its reason. */
export const eachAlone = (work: Op): Op => async (files, options, context) => {
  if (files.length < 2) return work(files, options, context);
  const made: Result = { files: [], notes: [], warnings: [] };
  const failed: string[] = [];
  for (const [index, file] of files.entries()) {
    try {
      const own = await work([file], options, { ...context, progress: (fraction, label) => context.progress((index + fraction) / files.length, label) });
      made.files.push(...own.files);
      made.notes!.push(...(own.notes ?? []).map((note) => (note.includes(file.name) ? note : `${file.name}: ${note}`)));
      made.warnings!.push(...(own.warnings ?? []));
    } catch (error) {
      const known = explainDamage(error);
      if (!(known instanceof UserError)) throw known;
      failed.push(known.message.includes(file.name) ? known.message : `${file.name}: ${known.message}`);
    }
  }
  if (!made.files.length) throw new UserError(`None of these files could be converted. ${failed.join(" ")}`);
  return { ...made, warnings: [...failed, ...made.warnings!] };
};
