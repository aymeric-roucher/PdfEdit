import type { InputFile } from "../types";
import { extension } from "../ui/files";

const PICTURE = /^\.(jpe?g|jfif|png|webp|hei[cf]|avif|tiff?|gif|bmp|svg|psd|ico|jp2|jpx|j2k)$/;
const OFFICE = /^\.(do[ct]|xl[st]|pp[st]|pot|(do[ct]|xl[st]|pp[st]|pot)[xm]|rtf)$/;
/** The first letters of files whose extension may lie. */
const STARTS: [RegExp, string][] = [
  [/^\x89PNG/, ".png"], [/^\xff\xd8\xff/, ".jpg"], [/^GIF8/, ".gif"], [/^RIFF....WEBP/s, ".webp"], [/^....ftyp(hei[cfmsx]|hev[cmsx]|mif1|msf1)/s, ".heic"], [/^....ftypavi[fs]/s, ".avif"], [/^8BPS/, ".psd"],
  [/^\0\0\0\x0cjP {2}/, ".jp2"], [/^%PDF-/, ".pdf"], [/^\s*\{\\rtf/, ".rtf"], [/^AT&TFORM/, ".djvu"],
];

/** The kind of a file, as an extension. Many have the extension of another kind: their first letters tell. */
export function kindOf({ name, bytes }: InputFile): string {
  const kind = extension(name);
  const latin = new TextDecoder("latin1");
  const start = latin.decode(bytes.subarray(0, 300));
  const found = STARTS.find(([letters]) => letters.test(start))?.[1];
  if (found) return found === ".pdf" && kind === ".ai" ? kind : found;
  if (PICTURE.test(kind)) return /^BM/.test(start) ? ".bmp" : /^(II\*\0|MM\0\*)/.test(start) ? ".tif" : /^\s*(<\?xml[^>]*>\s*)?(<!--.*?-->\s*)*<svg/s.test(start) ? ".svg" : /^\0\0\x01\0/.test(start) ? ".ico" : kind;
  if (/^\.(do[ct])$/.test(kind) && /^\s*(\xef\xbb\xbf)?\s*<(!doctype html|html)/i.test(start)) return ".html";
  if (/^\.(do[ct])$/.test(kind) && /^\s*(mime-version|date|from|content-type):/i.test(start)) return ".mhtml";
  if (!OFFICE.test(kind) && kind !== ".pdf" && kind !== "") return kind;
  const own = (names: RegExp): boolean => names.test(kind); // the right family already
  if (start.startsWith("PK")) {
    const names = latin.decode(bytes);
    // A presentation or a document may hold a whole workbook: the family that the extension tells comes first.
    const families = ([["word/document", /^\.do[ct][xm]$/, ".docx"], ["xl/workbook", /^\.xl([st][xm]|sb)$/, ".xlsx"], ["ppt/presentation", /^\.(pp[st]|pot)[xm]$/, ".pptx"]] as const).filter(([part]) => names.includes(part));
    if (families.some(([, usual]) => own(usual))) return kind;
    if (families[0]) return families[0][2];
    const open = /opendocument\.(text|spreadsheet|presentation|graphics)/.exec(names.slice(0, 300))?.[1];
    if (open) return { text: ".odt", spreadsheet: ".ods", presentation: ".odp", graphics: ".odg" }[open]!;
  }
  if (start.startsWith("\xd0\xcf\x11\xe0")) {
    const names = latin.decode(bytes);
    const has = (stream: string): boolean => names.includes([...stream].join("\0"));
    if (has("EncryptedPackage")) return kind;
    if (has("WordDocument")) return own(/^\.do[ct]$/) ? kind : ".doc";
    if (has("Workbook")) return own(/^\.xl[st]$/) ? kind : ".xls";
    if (has("PowerPoint Document")) return own(/^\.(pp[st]|pot)$/) ? kind : ".ppt";
  }
  if (kind === "" && start) return /^\s*<(!doctype html|html)/i.test(start) ? ".html" : /[\0-\x08\x0e-\x1f]/.test(start) ? kind : ".txt";
  return kind;
}
