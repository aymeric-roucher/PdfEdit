import { describe, expect, test } from "vitest";
import { diff } from "../src/engine/diff";
import { findPaper, straighten, type Corners } from "../src/engine/scan-image";

// Node has no ImageData.
globalThis.ImageData ??= class { data: Uint8ClampedArray; constructor(public width: number, public height: number) { this.data = new Uint8ClampedArray(width * height * 4); } } as unknown as typeof ImageData;

test.each([
  ["a word changed", "the cat sat", "the dog sat", [["cat", "dog"]]],
  ["words added at the end", "one two", "one two three four", [["", "three four"]]],
  ["words removed at the start", "one two three", "three", [["one two", ""]]],
  ["nothing", "same text", "same text", []],
  ["far apart in a long text", Array.from({ length: 6000 }, (_, i) => `w${i}`).join(" "), Array.from({ length: 6000 }, (_, i) => (i === 10 || i === 5000 ? "new" : `w${i}`)).join(" "), [["w10", "new"], ["w5000", "new"]]],
])("finds %s", (_, before, after, expected) => {
  const [a, b] = [before.split(" "), after.split(" ")];
  expect(diff(a, b).changes.map((change) => [a.slice(...change.before).join(" "), b.slice(...change.after).join(" ")])).toEqual(expected);
});

describe("a scanned sheet", () => {
  const [width, height] = [300, 400];
  const inside = (corners: Corners, x: number, y: number) => corners.every(([ax, ay], index) => { const [bx, by] = corners[(index + 1) % 4]!; return (bx * width - ax * width) * (y - ay * height) - (by * height - ay * height) * (x - ax * width) >= 0; });
  const photograph = (corners: Corners) => {
    const image = new ImageData(width, height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const shadow = 1 - 0.4 * (x / width);
      const noise = ((x * 7919 + y * 104729) % 13) - 6;
      const color = inside(corners, x, y) ? [235, 232, 225] : [120, 85, 60];
      image.data.set([...color.map((value) => value * shadow + noise), 255], (y * width + x) * 4);
    }
    return image;
  };
  test.each<[string, Corners]>([
    ["straight", [[0.15, 0.12], [0.85, 0.12], [0.85, 0.9], [0.15, 0.9]]],
    ["in perspective", [[0.25, 0.15], [0.8, 0.2], [0.92, 0.85], [0.08, 0.9]]],
    ["turned", [[0.3, 0.08], [0.93, 0.3], [0.7, 0.92], [0.07, 0.7]]],
  ])("is found when it is %s, and its shadow removed", (_, corners) => {
    const photo = photograph(corners);
    const found = findPaper(photo);
    for (const [index, [x, y]] of corners.entries()) expect(Math.hypot((found[index]![0] - x) * width, (found[index]![1] - y) * height)).toBeLessThan(8);
    const flat = straighten(photo, corners, 200, 280, "gray");
    expect(Math.min(...[20, 100, 180].map((x) => flat.data[(140 * 200 + x) * 4]!))).toBeGreaterThan(240);
  });
});
