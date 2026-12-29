import type { Drawings } from "./drawings";
import type { Box } from "./layout";

/** A text on a line of a page. */
export interface Label {
  box: Box;
  size: number;
  text: string;
}

/** A chart: where it is, with the texts that belong to it. */
export interface Chart<Text extends Label> {
  box: Box;
  texts: Text[];
}

interface Shape {
  box: Box;
  color: string;
}

/** Numbers at the same distance from each other, on the page and in value. */
interface Axis<Text> {
  labels: Text[];
  box: Box;
}

const NUMBER = /^[-+\u2212(]?\s*[€$£¥]?\s*\d[\d\s.,'\u00a0\u202f\u2019]*\)?\s*([€$£¥%]|[kKM]€?)?$/;
const near = (a: number, b: number, slack: number): boolean => Math.abs(a - b) < slack;
const spread = (values: number[]): number => Math.max(...values) - Math.min(...values);
const middle = (box: Box, side: 0 | 1): number => (box[side] + box[side + 2]!) / 2;
const span = (box: Box, side: 0 | 1): number => box[side + 2]! - box[side]!;
const around = (boxes: Box[]): Box => [Math.min(...boxes.map((box) => box[0])), Math.min(...boxes.map((box) => box[1])), Math.max(...boxes.map((box) => box[2])), Math.max(...boxes.map((box) => box[3]))];
const isIn = (box: Box, outer: Box, slack = 0): boolean =>
  middle(box, 0) > outer[0] - slack && middle(box, 0) < outer[2] + slack && middle(box, 1) > outer[1] - slack && middle(box, 1) < outer[3] + slack;
const isShort = ({ text }: Label): boolean => text.split(" ").length < 5;

function valueOf(text: string): number {
  const digits = text.replace(/[^\d.,]/g, "").replace(/[.,](?=\d{3}(\D|$))/g, "").replace(",", ".");
  return (/^\s*[-\u2212(]/.test(text) ? -1 : 1) * Number(digits);
}

/** The numbers along the side of a chart, the largest on top (`side` 1), or under it, the largest on the right (`side` 0). */
function axesOf<Text extends Label>(texts: Text[], side: 0 | 1): Axis<Text>[] {
  const numbers = texts.filter(({ text }) => NUMBER.test(text));
  const places: ((box: Box) => number)[] = side ? [(box) => box[2], (box) => box[0], (box) => middle(box, 0)] : [(box) => box[3]];
  const runs = numbers.flatMap((first) => places.map((place): Text[] => {
    const row = numbers.filter((other) => near(place(other.box), place(first.box), 1.5) && middle(other.box, side) >= middle(first.box, side)).toSorted((a, b) => middle(a.box, side) - middle(b.box, side));
    const [, second] = row;
    if (!second) return [];
    const [pitch, step] = [middle(second.box, side) - middle(first.box, side), valueOf(second.text) - valueOf(first.text)];
    if (pitch < 1.3 * first.size || (side ? step >= 0 : step <= 0)) return [];
    const end = row.findIndex((label, index) => index > 0 && !(near(middle(label.box, side) - middle(row[index - 1]!.box, side), pitch, 0.06 * pitch + 0.5) && near(valueOf(label.text) - valueOf(row[index - 1]!.text), step, 0.01 * Math.abs(step))));
    return end < 0 ? row : row.slice(0, end);
  }));
  const found: Axis<Text>[] = [];
  for (const labels of runs.filter((run) => run.length > 2).toSorted((a, b) => b.length - a.length)) {
    if (!found.some((axis) => axis.labels.some((label) => labels.includes(label)))) found.push({ labels, box: around(labels.map((label) => label.box)) });
  }
  return found;
}

/** Bars of one thickness that start from one line and have other lengths. `side` is 1 when they stand. */
function barsOf(shapes: Shape[], side: 0 | 1): Shape[][] {
  const across = side ? 0 : 1, base = side ? 3 : 0;
  const found: Shape[][] = [];
  for (const first of shapes) {
    if (found.some((bars) => bars.includes(first)) || span(first.box, across) < 3) continue;
    const bars = shapes.filter(({ box }) => near(box[base]!, first.box[base]!, 1) && near(span(box, across), span(first.box, across), 1));
    const apart = new Set(bars.map(({ box }) => Math.round(middle(box, across)))).size === bars.length;
    if (bars.length > 1 && apart && spread(bars.map(({ box }) => span(box, side))) > 2) found.push(bars);
  }
  return found;
}

/** The charts of a page, by their numbers along an axis or by their bars. Each one is a whole, with its lines, its labels and its legend. */
export function findCharts<Text extends Label>({ rules, panels, arts, images }: Drawings, texts: Text[], page: Box): Chart<Text>[] {
  const isWords = (box: Box): boolean => texts.some((text) => isIn(text.box, box) && !NUMBER.test(text.text));
  const fills: Shape[] = panels.filter((panel) => panel.fill && panel.box[2] - panel.box[0] < 0.7 * (page[2] - page[0]) && !isWords(panel.box)).map(({ box, fill }) => ({ box, color: fill! }));
  const lines: Shape[] = rules.map((rule) => ({ box: rule.flat ? [rule.from, rule.at - rule.width / 2, rule.to, rule.at + rule.width / 2] : [rule.at - rule.width / 2, rule.from, rule.at + rule.width / 2, rule.to], color: rule.color }));
  const shapes: Shape[] = [...fills, ...arts];
  const [up, along] = [axesOf(texts, 1), axesOf(texts, 0)];
  const found: { box: Box; own: Shape[] }[] = [];

  for (const { labels, box } of up) {
    const { size } = labels[0]!;
    const end = Math.min(page[2], ...up.filter((other) => other.box[0] > box[2] + 40 && other.box[1] < box[3] && other.box[3] > box[1]).map((other) => other.box[0]));
    const isBeside = (shape: Box): boolean => shape[0] > box[2] - 2 && shape[2] < end && middle(shape, 1) > box[1] - size && middle(shape, 1) < box[3] + size;
    const grid = lines.filter((line) => isBeside(line.box) && line.box[0] < box[2] + 4 * size && span(line.box, 0) > 60 && labels.some((label) => near(middle(label.box, 1), middle(line.box, 1), 0.4 * size)));
    const own: Shape[] = [];
    let edge = Math.max(box[2], ...grid.map((line) => line.box[2]));
    for (const shape of [...shapes, ...lines].filter((shape) => isBeside(shape.box)).toSorted((a, b) => a.box[0] - b.box[0])) {
      if (shape.box[0] > edge + (grid.length ? 2 : 60)) break;
      own.push(shape);
      edge = Math.max(edge, shape.box[2]);
    }
    const drawn = own.filter((shape) => shapes.includes(shape));
    const curves = drawn.filter((shape) => arts.some((art) => art.box === shape.box));
    const isScattered = curves.length > 4 && [0, 1].every((side) => spread(curves.map((shape) => middle(shape.box, side as 0 | 1))) > 3 * size);
    if (!drawn.length || (grid.length < 2 && !barsOf(drawn, 1).length && !isScattered && !curves.some((shape) => span(shape.box, 0) > 60))) continue;
    found.push({ box: around([box, ...grid.map((line) => line.box), ...own.map((shape) => shape.box)]), own });
  }
  for (const { labels, box } of along) {
    const { size } = labels[0]!;
    if (found.some((chart) => isIn(box, chart.box, 3 * size))) continue;
    const height = 0.7 * (page[3] - page[1]);
    const isAbove = (shape: Box): boolean => shape[3] < box[1] + 2 && shape[3] > box[1] - height && middle(shape, 0) > box[0] - size && middle(shape, 0) < box[2] + size;
    const [bars] = barsOf(fills.filter((shape) => isAbove(shape.box)), 0).filter((group) => near(group[0]!.box[0], middle(labels[0]!.box, 0), size));
    if (!bars) continue;
    const top = Math.min(...bars.map((bar) => bar.box[1]));
    const own = [...shapes, ...lines].filter((shape) => isAbove(shape.box) && middle(shape.box, 1) > top);
    const chart = around([box, ...own.map((shape) => shape.box)]);
    const names = texts.filter((text) => isShort(text) && text.box[2] < bars[0]!.box[0] + 2 && text.box[2] > bars[0]!.box[0] - 3 * text.size && middle(text.box, 1) > chart[1] && middle(text.box, 1) < chart[3]);
    found.push({ box: around([chart, ...names.map((name) => name.box)]), own });
  }
  for (const bars of barsOf(fills, 0)) {
    // Without an axis, the number at the end of each one tells its length. The bars of a table have their numbers in a column.
    const ends = bars.map((bar) => texts.find((text) => NUMBER.test(text.text) && near(middle(text.box, 1), middle(bar.box, 1), 0.5 * text.size) && text.box[0] > bar.box[2] && text.box[0] < bar.box[2] + 1.5 * text.size));
    const scales = bars.map((bar, index) => valueOf(ends[index]?.text ?? "") / span(bar.box, 0));
    if (bars.length < 3 || !ends.every((end) => end) || !(spread(scales) < 0.1 * Math.max(...scales)) || found.some((chart) => isIn(bars[0]!.box, chart.box))) continue;
    const names = bars.flatMap((bar) => texts.filter((text) => isShort(text) && near(middle(text.box, 1), middle(bar.box, 1), 0.5 * text.size) && text.box[2] < bar.box[0] + 1 && text.box[2] > bar.box[0] - 2 * text.size));
    found.push({ box: around([...bars.map((bar) => bar.box), ...[...ends, ...names].map((text) => text!.box)]), own: bars });
  }
  for (const bars of barsOf(fills, 0)) {
    if (bars.length < 3 || found.some((chart) => isIn(bars[0]!.box, chart.box))) continue;
    const names = bars.flatMap((bar) => texts.filter((text) => isShort(text) && near(middle(text.box, 1), middle(bar.box, 1), 0.5 * text.size) && text.box[2] < bar.box[0] + 1 && text.box[2] > bar.box[0] - 2 * text.size));
    // Other bars go on where these end, and each number tells the length of the one it is in.
    const rows = bars.map((bar) => fills.filter(({ box }) => near(box[1], bar.box[1], 1) && near(box[3], bar.box[3], 1) && box[0] > bar.box[0] - 1).toSorted((a, b) => a.box[0] - b.box[0]));
    const parts = rows.flat(), scales = parts.flatMap(({ box }) => texts.filter((text) => NUMBER.test(text.text) && isIn(text.box, box)).map((text) => valueOf(text.text) / span(box, 0)));
    const isStacked = scales.length > 0.6 * parts.length && spread(scales) < 0.15 * Math.max(...scales) && rows.every((row) => row.length > 1 && row.slice(1).every((part, index) => near(part.box[0], row[index]!.box[2], 2)));
    // Or they stand on an axis, each one beside its name.
    const [base, top, bottom] = [bars[0]!.box[0], Math.min(...bars.map(({ box }) => box[1])), Math.max(...bars.map(({ box }) => box[3]))];
    const isAxis = (edge: number, from: number, to: number): boolean => near(edge, base, 1.5) && from < top + 1 && to > bottom - 1;
    const frame = panels.find(({ box, border }) => border && isAxis(box[0], box[1], box[3])), axis = lines.find(({ box }) => span(box, 1) > span(box, 0) && isAxis(middle(box, 0), box[1], box[3]));
    if (isStacked) found.push({ box: around([...parts, ...names].map(({ box }) => box)), own: parts });
    else if ((frame ?? axis) && names.length === bars.length) found.push({ box: around([...bars.map(({ box }) => box), ...names.map(({ box }) => box), (frame ?? axis)!.box]), own: bars });
  }
  for (const bars of barsOf(fills, 1)) {
    // Without an axis, wide ones may be cards.
    if (bars.length < 3 || Math.max(...bars.map(({ box }) => span(box, 1))) < 1.2 * span(bars[0]!.box, 0) || found.some((chart) => isIn(bars[0]!.box, chart.box))) continue;
    // Several bars of one color or more stand side by side, and others may stand on them.
    const own = shapes.filter(({ box }) => bars.some((bar) => box[3] < bar.box[3] + 1 && box[0] > bar.box[0] - 1 && box[2] < bar.box[2] + 1 && box[3] > bar.box[1] - page[3] / 4));
    found.push({ box: around(own.map((shape) => shape.box)), own });
  }
  for (const box of images.filter((image) => span(image, 0) > 60 && span(image, 1) > 60)) {
    // A map of colors, between the names or the numbers of its rows and of its columns.
    const left = texts.filter((text) => isShort(text) && text.box[2] < box[0] + 1 && text.box[2] > box[0] - 2 * text.size && middle(text.box, 1) > box[1] && middle(text.box, 1) < box[3]);
    const under = texts.filter((text) => isShort(text) && text.box[1] > box[3] - 1 && text.box[1] < box[3] + 1.5 * text.size && middle(text.box, 0) > box[0] - text.size && middle(text.box, 0) < box[2] + text.size);
    if (left.length > 2 && under.length > 2) found.push({ box: around([box, ...left.map((text) => text.box)]), own: [{ box, color: "" }] });
  }
  // Parts of a circle, or other shapes of several colors: with a legend they are a chart. A quarter of a circle is read as a panel with a round corner. Rectangles may be the cells of a table.
  const quarters = panels.filter(({ box, radius }) => radius > 0.2 * Math.max(span(box, 0), span(box, 1)));
  const isPart = ({ box }: Shape): boolean => span(box, 0) > 8 && span(box, 1) > 8 && !found.some((chart) => isIn(box, chart.box));
  const groups: Shape[][] = [];
  for (const art of [...arts.filter(({ filled }) => filled), ...fills.filter(({ box }) => quarters.some((panel) => panel.box === box))].filter(isPart)) {
    const joined = groups.filter((group) => group.some(({ box }) => box[0] < art.box[2] + 3 && box[2] > art.box[0] - 3 && box[1] < art.box[3] + 3 && box[3] > art.box[1] - 3));
    for (const group of joined) groups.splice(groups.indexOf(group), 1);
    groups.push([art, ...joined.flat()]);
  }
  const round = groups.map((own) => ({ box: around(own.map((shape) => shape.box)), own }))
    .filter(({ box, own }) => span(box, 0) > 60 && span(box, 1) > 60 && new Set(own.map(({ color }) => color)).size > 1);

  return [...found.map((chart) => ({ ...chart, least: 1 })), ...round.map((chart) => ({ ...chart, least: 2 }))].flatMap(({ box, own, least }) => {
    const marks = legendOf(box, new Set(own.map(({ color }) => color)));
    if (least > 1 && marks.length < least) return [];
    let whole = around([box, ...marks.flatMap(({ mark, name }) => [mark, name.box])]);
    if (least === 1) whole = withNames(whole, box);
    const inside = texts.filter((text) => isIn(text.box, whole));
    if (inside.some((text) => text.text.split(" ").length > 7)) return [];
    // A frame around the chart alone goes with it.
    const frame = panels.find((panel) => panel.border && isIn(whole, panel.box) && panel.box[0] < whole[0] && panel.box[2] > whole[2] && panel.box[1] < whole[1] && panel.box[3] > whole[3] && texts.every((text) => !isIn(text.box, panel.box) || inside.includes(text)));
    return [{ box: around([whole, ...inside.map((text) => text.box), ...(frame ? [frame.box] : [])]), texts: inside }];
  });

  /** The marks near a chart that have one of its colors and a short text beside them. */
  function legendOf(chart: Box, colors: Set<string>): { mark: Box; name: Text }[] {
    const place: Box = [chart[0] - 20, chart[1] - 50, chart[2] + Math.max(60, 0.6 * span(chart, 0)), chart[3] + 60];
    return [...fills, ...arts, ...lines].flatMap(({ box, color }) => {
      if (!colors.has(color) || span(box, 0) > 24 || span(box, 1) > 14 || !isIn(box, place) || isIn(box, chart)) return [];
      const name = texts.find((text) => isShort(text) && text.box[0] > box[2] - 1 && text.box[0] - box[2] < 1.2 * text.size && near(middle(text.box, 1), middle(box, 1), 0.5 * text.size));
      return name ? [{ mark: box, name }] : [];
    });
  }

  /** With the names under a chart, on one line or two, and the numbers over its bars. */
  function withNames(whole: Box, chart: Box): Box {
    let [left, top, right, bottom] = whole;
    const over = texts.filter((text) => NUMBER.test(text.text) && middle(text.box, 0) > chart[0] && middle(text.box, 0) < chart[2] && text.box[3] > chart[1] - 0.7 * text.size && text.box[1] < chart[1]);
    top = Math.min(top, ...over.map((text) => text.box[1]));
    let floor = chart[3];
    for (let line = 0; line < 2; line++) {
      const below = texts.filter((text) => middle(text.box, 0) > chart[0] - text.size && middle(text.box, 0) < chart[2] + text.size && middle(text.box, 1) > floor && text.box[1] < floor + (line ? 0.4 : 1.5) * text.size);
      if (below.length < 2 || !below.every(isShort)) break;
      floor = Math.max(...below.map((text) => text.box[3]));
      [left, right, bottom] = [Math.min(left, ...below.map((text) => text.box[0])), Math.max(right, ...below.map((text) => text.box[2])), Math.max(bottom, floor)];
    }
    return [left, top, right, bottom];
  }
}
