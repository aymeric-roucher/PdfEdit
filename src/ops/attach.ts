import { openPdf, pdfFile, rename, savePdf } from "../engine/pdf";
import { UserError, type Op } from "../types";
import { COMPACT, plural } from "./objects";

export const attachFiles: Op = async (files) => {
  const main = files.find((file) => /\.pdf$/i.test(file.name));
  if (!main) throw new UserError("Add the PDF that will hold the files.");
  const pdf = openPdf(main.bytes);
  const attached = files.filter((file) => file !== main);
  const taken = new Set(Object.keys(pdf.getEmbeddedFiles()));
  const now = new Date();
  for (const { name, bytes } of attached) {
    let key = name;
    for (let number = 2; taken.has(key); number++) key = `${name} (${number})`;
    taken.add(key);
    pdf.insertEmbeddedFile(key, pdf.addEmbeddedFile(name, "application/octet-stream", bytes, now, now));
  }
  const saved = savePdf(pdf, COMPACT);
  pdf.destroy();
  return { files: [pdfFile(rename(main.name, "-with-files"), saved)], notes: [`${plural(attached.length, "file")} attached to ${main.name}. Readers show them in a panel named Attachments.`] };
};
