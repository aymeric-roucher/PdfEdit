import type { mupdf, Pdf } from "../engine/pdf";

export interface Operation {
  name: string;
  operands: string[]; // as written, with arrays and dictionaries in one piece
  start: number;
  end: number;
  data?: number; // where the bytes of an inline picture start
}

const SPACE = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITERS = new Set([..."()<>[]{}/%"].map((char) => char.charCodeAt(0)));
const latin = new TextDecoder("latin1");
const encoder = new TextEncoder();

/** The decoder reads some bytes as other letters, as browsers do. */
const LATIN = new Map(Array.from({ length: 256 }, (_, byte) => [latin.decode(Uint8Array.of(byte)), byte]));
/** The bytes that were read as this text. */
export const latinBytes = (text: string): Uint8Array => Uint8Array.from(text, (char) => LATIN.get(char) ?? char.charCodeAt(0));

/** Reads the drawing instructions of a page. Comments are not instructions: `onComment` gets their places. */
export function parseContent(bytes: Uint8Array, onComment?: (start: number, end: number) => void): Operation[] {
  const operations: Operation[] = [];
  let at = 0;
  const skipSpace = () => {
    for (; at < bytes.length; at++) {
      if (bytes[at] === 0x25) {
        const start = at;
        while (at < bytes.length && bytes[at] !== 10 && bytes[at] !== 13) at++;
        onComment?.(start, at);
      } else if (!SPACE.has(bytes[at]!)) return;
    }
  };
  const skipWord = () => {
    while (at < bytes.length && !SPACE.has(bytes[at]!) && !DELIMITERS.has(bytes[at]!)) at++;
  };
  /** Goes past one value. Returns false when it was an instruction. */
  const skipValue = (): boolean => {
    const char = String.fromCharCode(bytes[at]!);
    if (char === "(") {
      let depth = 0;
      do {
        if (bytes[at] === 0x5c) at++;
        else if (bytes[at] === 0x28) depth++;
        else if (bytes[at] === 0x29) depth--;
        at++;
      } while (depth && at < bytes.length);
    } else if (char === "/") {
      at++;
      skipWord();
    } else if (char === "[" || (char === "<" && bytes[at + 1] === 0x3c)) {
      const [close, width] = char === "[" ? [0x5d, 1] : [0x3e, 2];
      at += width;
      for (skipSpace(); at < bytes.length && bytes[at] !== close; skipSpace()) skipValue();
      at += width;
    } else if (char === "<") {
      while (at < bytes.length && bytes[at] !== 0x3e) at++;
      at++;
    } else if (DELIMITERS.has(bytes[at]!)) {
      at++;
    } else {
      const start = at;
      skipWord();
      const word = latin.decode(bytes.subarray(start, at));
      return /^[+\-.\d]/.test(word) || ["true", "false", "null"].includes(word);
    }
    return true;
  };

  let operands: string[] = [];
  let first = 0;
  for (skipSpace(); at < bytes.length; skipSpace()) {
    const start = at;
    if (!operands.length) first = start;
    if (skipValue()) {
      operands.push(latin.decode(bytes.subarray(start, at)));
      continue;
    }
    const name = latin.decode(bytes.subarray(start, at));
    if (name === "ID") {
      // An inline picture ends with EI between spaces.
      const data = ++at;
      while (at < bytes.length && !(SPACE.has(bytes[at]!) && bytes[at + 1] === 0x45 && bytes[at + 2] === 0x49 && (at + 3 >= bytes.length || SPACE.has(bytes[at + 3]!)))) at++;
      at += 3;
      operations.push({ name: "BI", operands, start: operations.pop()!.start, end: at, data });
    } else {
      operations.push({ name, operands, start: first, end: at });
    }
    operands = [];
  }
  return operations;
}

export function pageContent(page: mupdf.PDFObject): Uint8Array {
  const contents = page.get("Contents");
  if (contents.isStream()) return contents.readStream().asUint8Array().slice();
  const parts: Uint8Array[] = [];
  contents.forEach((part) => {
    if (part.isStream()) parts.push(part.readStream().asUint8Array().slice(), encoder.encode("\n"));
  });
  return join(parts);
}

export function join(parts: Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

/** Draws before and after what a page already has, without its state leaking out. */
export function wrapContent(pdf: Pdf, page: mupdf.PDFObject, before: string, after: string): void {
  let open = 0;
  for (const { name } of parseContent(pageContent(page))) {
    if (name === "q") open++;
    else if (name === "Q" && open) open--;
  }
  const contents = pdf.newArray();
  contents.push(pdf.addStream(`${before}\nq\n`, {}));
  const old = page.get("Contents");
  if (old.isStream()) contents.push(old);
  else old.forEach((part) => contents.push(part));
  contents.push(pdf.addStream(`\n${"Q ".repeat(open + 1)}\n${after}`, {}));
  page.put("Contents", contents);
}
