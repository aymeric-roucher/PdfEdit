export interface InputFile {
  name: string;
  bytes: Uint8Array;
  password?: string; // of a PDF that was just protected, for the next tool to open it. Only in memory, and never shown
}

/** A file of a page, which goes from tool to tool. */
export interface GivenFile extends InputFile {
  hadPassword: boolean; // it was opened with its password, which what is made of it does not have
}

export interface OutputFile extends InputFile {
  type: string; // its media type
}

export type Value = string | number | boolean | InputFile | null;
export type Options = Record<string, Value>;

/** What a tool gives back: files to download, and sometimes facts to read on the page. */
export interface Result {
  files: OutputFile[];
  notes?: string[]; // what the person should know, like "2 images were already small"
  warnings?: string[]; // what the person must look at before using the files, shown first
  quiet?: string[]; // what limits that, in one text that does not stand out
  details?: string[]; // what was done and what was not, one by one, folded
  page?: number; // the one to show, when the first one says nothing of what was done
  report?: { title: string; rows: [string, string][] }[];
}

export interface Context {
  progress: (fraction: number, label?: string) => void;
  signal?: AbortSignal; // tells the tools that run on the page to stop. The others are stopped from outside
}

/** A tool's work. PDFs are already decrypted when it receives them. Problems the person can act on are thrown as UserError. */
export type Op = (files: InputFile[], options: Options, context: Context) => Promise<Result>;

interface FieldBase {
  id: string;
  label: string;
  help?: string;
  when?: [field: string, ...values: Value[]]; // only shown when this other field has one of these values
  more?: boolean; // under "More options"
  many?: boolean; // only shown with several files
}

export type Field = FieldBase &
  (
    | { kind: "choice"; choices: [value: string, label: string][]; default: string; open?: boolean } // open: all in sight, even when they are many
    | { kind: "number"; default: number; min?: number; max?: number; step?: number; unit?: string }
    | { kind: "length"; default: number; max: number } // in points, and shown in millimeters or inches
    | { kind: "slider"; default: number; min: number; max: number; step: number; unit?: string }
    | { kind: "text"; default: string; placeholder?: string; long?: boolean }
    | { kind: "pages"; default: string } // like "1-3, 7", empty for all pages
    | { kind: "password"; default: string }
    | { kind: "color"; default: string }
    | { kind: "toggle"; default: boolean | null } // null: on when all the files are pictures
    | { kind: "position"; default: string } // "top-left" to "bottom-right"
    | { kind: "file"; accept: string[]; default: null }
  );

export type Group = "Organize" | "Edit" | "Convert from PDF" | "Convert to PDF" | "Optimize" | "Security" | "View" | "Create" | "Smart";

export interface Tool {
  id: string; // also its address: /merge-pdf
  name: string;
  short?: string; // among the variants of its page, when its name does not say what one gets
  group: Group;
  blurb: string; // one sentence, under its name
  accept: string[]; // extensions, like ".pdf". Empty when the tool starts from nothing
  min?: number; // files needed, 1 by default
  max?: number; // files taken at once, unlimited by default
  action: string; // on the button, like "Merge PDF"
  fields?: Field[];
  screen?: string; // a screen of its own in src/screens, instead of the usual files, options, result
  mode?: string; // how this screen starts
  popular?: boolean;
}

/** A problem to show to the person as it is written. */
export class UserError extends Error {
  override name = "UserError";
}
