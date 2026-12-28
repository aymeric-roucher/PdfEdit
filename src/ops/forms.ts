import { decodeText } from "../engine/decode";
import { openPdf, pdfFile, rename, savePdf } from "../engine/pdf";
import { UserError, type InputFile, type Op, type OutputFile } from "../types";
import { readCsv, writeCsv } from "./csv";
import { COMPACT, formFields, items, type Obj } from "./objects";

const isButton = (field: Obj): boolean => field.getInheritable("FT").toString() === "/Btn";
const isPush = (field: Obj): boolean => isButton(field) && (field.getInheritable("Ff").asNumber() & 0x10000) !== 0;

/** The text of a button's choice. Some files name their buttons 0, 1, 2, and keep the texts in a list. */
function choiceOf(field: Obj, name: string): string {
  const text = /^\d+$/.test(name) ? field.getInheritable("Opt").get(Number(name)) : undefined;
  return text?.isString() ? text.asString() : name;
}

function answer(field: Obj): string {
  const value = field.getInheritable("V");
  if (value.isName()) return value.asName() === "Off" ? "" : choiceOf(field, value.asName());
  if (value.isArray()) return items(value).map((one) => one.asString()).join(", ");
  if (value.isStream()) return value.readStream().asString();
  return value.isString() ? value.asString() : "";
}

/** One line for each PDF, one column for each field, whichever of the PDFs has it. */
export const formToCsv: Op = async (files, options) => {
  const columns = new Set<string>();
  const lines = files.map((file) => {
    const pdf = openPdf(file.bytes);
    const answers = new Map(formFields(pdf).filter(({ name, field }) => name && !isPush(field) && field.getInheritable("FT").toString() !== "/Sig").map(({ name, field }) => [name, answer(field)]));
    pdf.destroy();
    for (const name of answers.keys()) columns.add(name);
    return { name: file.name, answers };
  });
  if (!columns.size) throw new UserError(files.length > 1 ? "These PDFs have no fields to read." : "This PDF has no fields to read.");
  const rows = [["File", ...columns], ...lines.map(({ name, answers }) => [name, ...[...columns].map((column) => answers.get(column) ?? "")])];
  const empty = lines.filter(({ answers }) => !answers.size).map(({ name }) => name);
  return { files: [{ name: "answers.csv", type: "text/csv", bytes: writeCsv(rows, options.separator as string) }], notes: empty.length ? [`No fields in ${empty.join(", ")}.`] : [] };
};

/** Boxes take the name of their choice, or a word that means yes. */
function fill(bytes: Uint8Array, values: Map<string, string>): Uint8Array {
  const pdf = openPdf(bytes);
  for (let index = 0; index < pdf.countPages(); index++) {
    const page = pdf.loadPage(index);
    for (const widget of page.getWidgets()) {
      const value = values.get(widget.getName());
      if (value === undefined || widget.isPushButton()) continue;
      if (widget.isCheckbox() || widget.isRadioButton()) {
        const on = Object.keys(namesOf(widget.getObject().get("AP", "N"))).find((name) => name !== "Off");
        const wanted = value === on || (on !== undefined && value === choiceOf(widget.getObject(), on)) || (widget.isCheckbox() && /^(yes|true|x|1|on|oui|vrai)$/i.test(value));
        if (wanted !== (widget.getObject().get("AS").toString() === `/${on}`) && (wanted || widget.isCheckbox())) widget.toggle();
      } else if (widget.isChoice()) widget.setChoiceValue(value);
      else widget.setTextValue(value);
      widget.update();
    }
  }
  const saved = savePdf(pdf, COMPACT);
  pdf.destroy();
  return saved;
}

function namesOf(looks: Obj): Record<string, true> {
  const names: Record<string, true> = {};
  if (looks.isDictionary()) looks.forEach((_, name) => { names[String(name)] = true; });
  return names;
}

export const fillFromList: Op = async ([form], options, { progress }) => {
  const list = options.list as InputFile | null;
  if (!list) throw new UserError("Add the list: a CSV file with a line for each PDF to make.");
  const [heading, ...rows] = readCsv(decodeText(list.bytes)).filter((row) => row.some((cell) => cell.trim()));
  if (!heading || !rows.length) throw new UserError("The list needs a first line with the names of the fields, then a line for each PDF to make.");
  const pdf = openPdf(form!.bytes);
  const fields = formFields(pdf).filter(({ name, field }) => name && !isPush(field)).map(({ name }) => name);
  pdf.destroy();
  if (!fields.length) throw new UserError("This PDF has no fields to fill. Add some with \"Create a form\" first.");
  const names = heading.map((name) => name.trim());
  const known = names.filter((name) => fields.includes(name));
  if (!known.length) throw new UserError(`No column of the list has the name of a field. The fields of this form are: ${fields.join(", ")}.`);
  const unknown = names.filter((name) => name && name !== "File" && !fields.includes(name));
  const made: OutputFile[] = [];
  for (const [index, row] of rows.entries()) {
    const values = new Map(names.map((name, column) => [name, row[column] ?? ""] as const).filter(([name]) => fields.includes(name)));
    const title = (values.get(known[0]!) ?? "").replace(/[\\/:*?"<>|\n\r]/g, " ").trim().slice(0, 60);
    made.push(pdfFile(rename(form!.name, `-${index + 1}${title && ` ${title}`}`), fill(form!.bytes, values)));
    progress((index + 1) / rows.length);
  }
  return { files: made, notes: unknown.length ? [`These columns match no field and were left out: ${unknown.join(", ")}.`] : [] };
};
