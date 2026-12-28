/** What to do to go from one list of words to the other: `from` and `to` are ranges [start, end). */
export interface Change {
  before: [start: number, end: number];
  after: [start: number, end: number];
}

const LARGEST_TABLE = 4_000_000;

/** The pairs of equal words found in one part of both lists, in order. */
function pairs(a: string[], b: string[], a0: number, a1: number, b0: number, b1: number, found: [number, number][]): void {
  while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) found.push([a0++, b0++]);
  const end: [number, number][] = [];
  while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) end.push([--a1, --b1]);
  if (a0 < a1 && b0 < b1) {
    if ((a1 - a0) * (b1 - b0) <= LARGEST_TABLE) table(a, b, a0, a1, b0, b1, found);
    else {
      // Too long for a table: words that are there once on each side cut it in smaller parts.
      let [x, y] = [a0, b0];
      const cuts = anchors(a, b, a0, a1, b0, b1);
      for (const [i, j] of cuts) {
        pairs(a, b, x, i, y, j, found);
        found.push([i, j]);
        [x, y] = [i + 1, j + 1];
      }
      if (cuts.length) pairs(a, b, x, a1, y, b1, found);
    }
  }
  found.push(...end.reverse());
}

/** The longest list of common words. */
function table(a: string[], b: string[], a0: number, a1: number, b0: number, b1: number, found: [number, number][]): void {
  const width = b1 - b0 + 1;
  const lengths = new Uint16Array((a1 - a0 + 1) * width);
  for (let i = a1 - a0 - 1; i >= 0; i--) {
    for (let j = width - 2; j >= 0; j--) {
      const at = i * width + j;
      lengths[at] = a[a0 + i] === b[b0 + j] ? lengths[at + width + 1]! + 1 : Math.max(lengths[at + width]!, lengths[at + 1]!);
    }
  }
  for (let i = 0, j = 0; i < a1 - a0 && j < width - 1; ) {
    const at = i * width + j;
    if (a[a0 + i] === b[b0 + j]) found.push([a0 + i++, b0 + j++]);
    else if (lengths[at + width]! >= lengths[at + 1]!) i++;
    else j++;
  }
}

/** Words that appear once on each side, keeping the longest list that is in the same order in both. */
function anchors(a: string[], b: string[], a0: number, a1: number, b0: number, b1: number): [number, number][] {
  const once = (words: string[], start: number, end: number) => {
    const places = new Map<string, number>();
    for (let i = start; i < end; i++) places.set(words[i]!, places.has(words[i]!) ? -1 : i);
    return places;
  };
  const inA = once(a, a0, a1);
  const inB = once(b, b0, b1);
  const common: { i: number; j: number; previous: number }[] = [];
  const tails: number[] = []; // the last pair of the best list of each length
  for (const [word, i] of inA) {
    const j = inB.get(word) ?? -1;
    if (i < 0 || j < 0) continue;
    let [low, high] = [0, tails.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (common[tails[middle]!]!.j < j) low = middle + 1;
      else high = middle;
    }
    common.push({ i, j, previous: low ? tails[low - 1]! : -1 });
    tails[low] = common.length - 1;
  }
  const list: [number, number][] = [];
  for (let at = tails.at(-1) ?? -1; at >= 0; at = common[at]!.previous) list.push([common[at]!.i, common[at]!.j]);
  return list.reverse();
}

export function diff(a: string[], b: string[]): { changes: Change[]; same: [number, number][] } {
  const same: [number, number][] = [];
  pairs(a, b, 0, a.length, 0, b.length, same);
  const changes: Change[] = [];
  let [x, y] = [0, 0];
  for (const [i, j] of [...same, [a.length, b.length] as const]) {
    if (i > x || j > y) changes.push({ before: [x, i], after: [y, j] });
    [x, y] = [i + 1, j + 1];
  }
  return { changes, same };
}
