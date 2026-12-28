import UTIF from "utif2";

/** The code of each run length, for white then black. The library has them the other way, to read faxes. */
const CODES = (UTIF as unknown as { decode: { _lens: Record<string, number>[] } }).decode._lens.map((lengths) => new Map(Object.entries(lengths).map(([code, length]) => [length, code])));
const VERTICAL: Record<number, string> = { 0: "1", 1: "011", 2: "000011", 3: "0000011", [-1]: "010", [-2]: "000010", [-3]: "0000010" };

/** Packs a black and white picture as fax machines do (CCITT Group 4), without loss. `pixels` has 1 for black. */
export function encodeFax(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const out: number[] = [];
  let byte = 0;
  let bits = 0;
  const write = (code: string) => {
    for (const bit of code) {
      byte = (byte << 1) | (bit === "1" ? 1 : 0);
      if (++bits === 8) {
        out.push(byte);
        byte = bits = 0;
      }
    }
  };
  const writeRun = (black: number, length: number) => {
    let rest = length;
    for (; rest >= 2560; rest -= 2560) write(CODES[black]!.get(2560)!);
    if (rest >= 64) write(CODES[black]!.get(rest - (rest % 64))!);
    write(CODES[black]!.get(rest % 64)!);
  };
  // The places where the color of a row changes: even ones start black, odd ones start white.
  const changesOf = (row: number): number[] => {
    const found: number[] = [];
    let last = 0;
    for (let x = 0; x < width; x++) {
      const pixel = pixels[row * width + x]!;
      if (pixel !== last) found.push(x);
      last = pixel;
    }
    return found;
  };
  let above: number[] = [];
  for (let row = 0; row < height; row++) {
    const changes = changesOf(row);
    let at = -1;
    let black = 0;
    let next = 0; // in changes
    let over = 0; // in above
    while (at < width) {
      while (next < changes.length && (changes[next]! <= at || next % 2 !== black)) next++;
      over = Math.max(0, over - 2);
      while (over < above.length && (above[over]! <= at || over % 2 !== black)) over++;
      const [a1, b1, b2] = [changes[next] ?? width, above[over] ?? width, above[over + 1] ?? width];
      if (b2 < a1) {
        write("0001");
        at = b2;
      } else if (Math.abs(a1 - b1) <= 3) {
        write(VERTICAL[a1 - b1]!);
        at = a1;
        black ^= 1;
      } else {
        const a2 = changes[next + 1] ?? width;
        write("001");
        writeRun(black, a1 - Math.max(at, 0));
        writeRun(black ^ 1, a2 - a1);
        at = a2;
      }
    }
    above = changes;
  }
  write("000000000001000000000001");
  if (bits) out.push(byte << (8 - bits));
  return Uint8Array.from(out);
}
