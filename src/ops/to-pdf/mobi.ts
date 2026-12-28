import { UserError, type InputFile } from "../../types";
import type { Part } from "./web";

/** Read a Kindle book, of the old format or of the one of AZW3 files, as one web page. */
export function readMobi(file: InputFile): { html: string; read: (address: string) => Part | undefined } {
  const { bytes } = file;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const letters = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));
  if (letters(60, 8) !== "BOOKMOBI") throw new UserError(`${file.name} is not a Kindle book that can be read here.`);
  const count = view.getUint16(76);
  const starts = Array.from({ length: count }, (_, index) => view.getUint32(78 + index * 8)).concat(bytes.length);
  const record = (index: number): Uint8Array => bytes.subarray(starts[index], starts[index + 1]);

  /** The number of the first record of the second book, when the file holds the same one in both formats. */
  const boundary = Array.from({ length: count }, (_, index) => index).find((index) => index > 0 && starts[index + 1]! - starts[index]! === 8 && letters(starts[index]!, 8) === "BOUNDARY");
  const head = boundary === undefined ? 0 : boundary + 1;
  const at = starts[head]!;
  if (view.getUint16(at + 12)) throw new UserError(`${file.name} is locked to the account that bought it, so it cannot be converted.`);
  const compression = view.getUint16(at);
  const version = view.getUint32(at + 36);
  const charset = view.getUint32(at + 28) === 65001 ? "utf-8" : "windows-1252";
  const flags = view.getUint32(at + 20) >= 0xe4 ? view.getUint16(at + 242) : 0;
  const unpack = compression === 1 ? (data: Uint8Array) => data : compression === 2 ? palmDoc : huffman(Array.from({ length: view.getUint32(at + 116) }, (_, index) => record(head + view.getUint32(at + 112) + index)));

  const pieces = Array.from({ length: view.getUint16(at + 8) }, (_, index) => unpack(withoutTail(record(head + 1 + index), flags)));
  const text = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  pieces.reduce((place, piece) => { text.set(piece, place); return place + piece.length; }, 0);
  const pictures = view.getUint32(starts[0]! + 108); // both formats share the pictures of the first one
  const resource = (index: number): Part | undefined => {
    const data = pictures + index - 1 < count ? record(pictures + index - 1) : undefined;
    const type = data && (data[0] === 0xff ? "image/jpeg" : data[0] === 0x89 ? "image/png" : data[0] === 0x47 ? "image/gif" : data[0] === 0x42 ? "image/bmp" : undefined);
    return type && { bytes: data!, type };
  };
  const decoder = new TextDecoder(charset);

  if (version < 8) {
    // Links lead to a byte of the text: an anchor is put there.
    const targets = [...new Set([...decoder.decode(text).matchAll(/filepos=["']?(\d+)/gi)].map((match) => Number(match[1])))].filter((place) => place < text.length).sort((one, other) => one - other);
    let html = "";
    let from = 0;
    for (const target of targets) {
      html += `${decoder.decode(text.subarray(from, target))}<a id="at${target}"></a>`;
      from = target;
    }
    html += decoder.decode(text.subarray(from));
    html = html.replace(/filepos=["']?(\d+)["']?/gi, (_, place: string) => `href="#at${Number(place)}"`).replace(/<img([^>]*?)\brecindex=["']?(\d+)["']?/gi, '<img$1src="kindle:embed:$2"');
    return { html, read: (address) => resource(Number(/^kindle:embed:(\d+)/.exec(address)?.[1])) };
  }
  // The pages come first, then the styles and the drawings, that the pages call by number.
  const table = view.getUint32(at + 192);
  const flows: Uint8Array[] = [];
  if (table !== 0xffffffff && table < count && letters(starts[head + table]!, 4) === "FDST") {
    const place = starts[head + table]!;
    for (let index = 0; index < view.getUint32(place + 8); index++) flows.push(text.subarray(view.getUint32(place + 12 + index * 8), view.getUint32(place + 16 + index * 8)));
  } else flows.push(text);
  return {
    html: decoder.decode(flows[0]).replace(/<\?xml[^>]*>/g, ""),
    read(address) {
      const [, kind, number] = /^kindle:(embed|flow):(\w+)/.exec(address) ?? [];
      if (kind === "embed") return resource(parseInt(number!, 32));
      const flow = kind && flows[parseInt(number!, 32)];
      return flow ? { bytes: flow, type: /mime=([\w/+-]+)/.exec(address)?.[1] ?? "" } : undefined;
    },
  };
}

/** Records end with data for the readers, whose size is written at the very end. */
function withoutTail(data: Uint8Array, flags: number): Uint8Array {
  let end = data.length;
  for (let bit = 15; bit > 0; bit--) {
    if (!(flags & (1 << bit))) continue;
    let size = 0;
    for (let index = Math.max(0, end - 4); index < end; index++) size = data[index]! & 0x80 ? data[index]! & 0x7f : (size << 7) | data[index]!;
    end -= size;
  }
  if (flags & 1) end -= (data[end - 1]! & 3) + 1;
  return data.subarray(0, end);
}

function palmDoc(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let at = 0; at < data.length;) {
    const byte = data[at++]!;
    if (byte >= 0xc0) out.push(32, byte ^ 0x80);
    else if (byte >= 0x80) {
      const pair = (byte << 8) | data[at++]!;
      const [distance, length] = [(pair >> 3) & 0x7ff, (pair & 7) + 3];
      for (let index = 0; index < length; index++) out.push(out[out.length - distance]!);
    } else if (byte >= 1 && byte <= 8) for (let index = 0; index < byte; index++) out.push(data[at++]!);
    else out.push(byte);
  }
  return Uint8Array.from(out);
}

/** The strongest compression of Kindle: words of a dictionary, called by codes of 1 to 32 bits. */
function huffman([table, ...books]: Uint8Array[]): (data: Uint8Array) => Uint8Array {
  const view = new DataView(table!.buffer, table!.byteOffset, table!.length);
  const [quick, ranges] = [view.getUint32(8), view.getUint32(12)];
  const words: { bytes: Uint8Array; plain: boolean }[] = [];
  for (const book of books) {
    const inside = new DataView(book.buffer, book.byteOffset, book.length);
    const [total, bits] = [inside.getUint32(8), inside.getUint32(12)];
    const here = Math.min(2 ** bits, total - words.length);
    for (let index = 0; index < here; index++) {
      const place = 16 + inside.getUint16(16 + index * 2);
      const size = inside.getUint16(place);
      words.push({ bytes: book.subarray(place + 2, place + 2 + (size & 0x7fff)), plain: Boolean(size & 0x8000) });
    }
  }
  const unpack = (data: Uint8Array, depth = 0): Uint8Array => {
    if (depth > 32) throw new UserError("This Kindle book is damaged.");
    const out: number[] = [];
    const total = data.length * 8;
    const bitsAt = (bit: number): number => {
      const byte = bit >> 3;
      let value = 0;
      for (let index = 0; index < 5; index++) value = value * 256 + (data[byte + index] ?? 0);
      return Math.floor(value / 2 ** (8 - (bit & 7))) % 2 ** 32;
    };
    for (let bit = 0; bit < total;) {
      const code = bitsAt(bit);
      const entry = view.getUint32(quick + (code >>> 24) * 4);
      let length = entry & 0x1f;
      let highest = ((entry >>> 8) + 1) * 2 ** (32 - length) - 1;
      if (!(entry & 0x80)) {
        while (code < view.getUint32(ranges + (length - 1) * 8) * 2 ** (32 - length)) length++;
        highest = (view.getUint32(ranges + (length - 1) * 8 + 4) + 1) * 2 ** (32 - length) - 1;
      }
      bit += length;
      if (bit > total) break;
      const word = words[Math.floor((highest - code) / 2 ** (32 - length))];
      if (!word) throw new UserError("This Kindle book is damaged.");
      if (!word.plain) Object.assign(word, { bytes: unpack(word.bytes, depth + 1), plain: true });
      for (const byte of word.bytes) out.push(byte);
    }
    return Uint8Array.from(out);
  };
  return unpack;
}
