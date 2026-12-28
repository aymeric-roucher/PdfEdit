/** Number the letters of a Chinese, Japanese or Korean font by their place in it. PDF calls them by their number and layout engines by their place, and MuPDF takes one for the other. */
export function numberByPlace(font: Uint8Array): Uint8Array {
  const view = new DataView(font.buffer, font.byteOffset, font.length);
  const name = (at: number) => String.fromCharCode(...font.subarray(at, at + 4));
  const tables = Object.fromEntries(Array.from({ length: view.getUint16(4) }, (_, index) => [name(12 + index * 16), view.getUint32(12 + index * 16 + 8)]));
  const cff = tables["CFF "]!;
  const glyphs = view.getUint16(tables.maxp! + 4);
  const offset = (at: number, size: number) => font.subarray(at, at + size).reduce((sum, byte) => sum * 256 + byte, 0);
  /** Where the first item of an index starts, and where the index ends. */
  const index = (at: number): [first: number, end: number] => {
    const [count, size] = [view.getUint16(at), font[at + 2]!];
    const base = at + 3 + (count + 1) * size - 1;
    return [base + offset(at + 3, size), base + offset(at + 3 + count * size, size)];
  };
  const [, top] = index(cff + font[cff + 2]!);
  const operands: number[] = [];
  for (let at = index(top)[0]; ;) {
    const byte = font[at++]!;
    if (byte === 15) break; // the list of numbers
    if (byte === 12) at++;
    if (byte <= 21) operands.length = 0;
    else if (byte === 28) { operands.push(view.getInt16(at)); at += 2; }
    else if (byte === 29) { operands.push(view.getInt32(at)); at += 4; }
    else if (byte === 30) while ((font[at]! & 15) !== 15 && font[at]! >> 4 !== 15) at++;
    else if (byte <= 246) operands.push(byte - 139);
    else if (byte <= 250) operands.push((byte - 247) * 256 + font[at++]! + 108);
    else operands.push(-(byte - 251) * 256 - font[at++]! - 108);
    if (byte === 30) at++;
  }
  const list = cff + operands.at(-1)!;
  font[list] = 2; // one range: from 1, for all the letters
  view.setUint16(list + 1, 1);
  view.setUint16(list + 3, glyphs - 2);
  return font;
}
