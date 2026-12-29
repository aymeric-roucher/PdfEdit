import { mupdf } from "./pdf";
import type { Border, Box } from "./layout";

/** A straight line, horizontal (flat) or vertical. */
export interface Rule {
  flat: boolean;
  at: number; // its height when flat, or its distance from the left
  from: number;
  to: number;
  width: number;
  color: string;
  dotted: boolean;
}

/** A filled or outlined rectangle, perhaps with round corners. */
export interface Panel {
  box: Box;
  fill?: string;
  border?: Border;
  radius: number;
}

/** Any other drawing. */
export interface Art {
  box: Box;
  filled: boolean;
  color: string;
}

export interface Drawings {
  rules: Rule[];
  panels: Panel[];
  arts: Art[];
  images: Box[];
  order: Map<Box, number>; // from back to front, for the panels, the arts and the images
  hiddenText: boolean; // text under a scan
  beyond: Map<string, string>; // the characters above U+FFFF, by their place
  faded: Map<string, string>; // the colors, as they are seen, of the letters that let the page show through
}

const THIN = 3;
const wide = (box: Box): number => box[2] - box[0];
const tall = (box: Box): number => box[3] - box[1];
const overlap = (a: Box, b: Box): Box => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];

const mixed = new Map<string, number[]>();
/** Any color as red, green and blue, as MuPDF shows it. */
function toRgb(space: mupdf.ColorSpace, color: number[]): number[] {
  if (color.length === 1 && space.isGray()) return [color[0]!, color[0]!, color[0]!];
  if (space.isRGB()) return color;
  const key = `${space.getName()} ${color.join()}`;
  let found = mixed.get(key);
  if (!found) {
    const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 1, 1], false);
    const device = new mupdf.DrawDevice(mupdf.Matrix.identity, pixmap);
    const path = new mupdf.Path();
    path.rect(-1, -1, 2, 2);
    device.fillPath(path, false, mupdf.Matrix.identity, space, color as mupdf.Color, 1);
    device.close();
    found = [...pixmap.getPixels().slice(0, 3)].map((value) => value / 255);
    pixmap.destroy();
    mixed.set(key, found);
  }
  return found;
}

const hex = (rgb: number[], alpha: number): string => `#${rgb.map((share) => Math.round(255 * (share * alpha + 1 - alpha)).toString(16).padStart(2, "0")).join("")}`;

type Point = [number, number];
interface Outline {
  points: Point[];
  lines: [Point, Point][];
  curved: boolean;
  closed: boolean;
}

function outlines(path: mupdf.Path, [a, b, c, d, e, f]: mupdf.Matrix): Outline[] {
  const found: Outline[] = [];
  let here: Point = [0, 0];
  const at = (x: number, y: number): Point => [a * x + c * y + e, b * x + d * y + f];
  const line = (to: Point) => {
    const own = found.at(-1)!;
    if (Math.hypot(to[0] - here[0], to[1] - here[1]) > 0.01) own.lines.push([here, to]);
    own.points.push(to);
    here = to;
  };
  path.walk({
    moveTo(x, y) { here = at(x, y); found.push({ points: [here], lines: [], curved: false, closed: false }); },
    lineTo(x, y) { line(at(x, y)); },
    curveTo(x1, y1, x2, y2, x3, y3) { const own = found.at(-1)!; own.curved = true; here = at(x3, y3); own.points.push(at(x1, y1), at(x2, y2), here); },
    closePath() { const own = found.at(-1)!; line(own.points[0]!); own.closed = true; },
  });
  return found;
}

const boundsOf = (points: Point[]): Box => [Math.min(...points.map(([x]) => x)), Math.min(...points.map(([, y]) => y)), Math.max(...points.map(([x]) => x)), Math.max(...points.map(([, y]) => y))];

/** Short lines of one length, one after the other, are one line. */
function joinDashes(rules: Rule[]): Rule[] {
  const long = (rule: Rule): number => rule.to - rule.from;
  const isDash = (rule: Rule): boolean => long(rule) < 10 * rule.width;
  const lines: Rule[][] = [];
  // The lines that can still go on, by their direction, color and place. The dashes come from the left: a line that is too far behind one is too far behind all the next.
  const open = new Map<string, { line: number; at: number; to: number; long: number }[]>();
  const keyOf = (rule: Rule, beside: number): string => `${rule.flat} ${Math.floor(rule.at) + beside} ${rule.color}`;
  for (const rule of rules.filter(isDash).toSorted((a, b) => a.from - b.from)) {
    const own = long(rule);
    let found = lines.length;
    for (const key of [-1, 0, 1].map((beside) => keyOf(rule, beside))) {
      const near = open.get(key);
      if (!near) continue;
      const ahead = near.filter((last) => rule.from - last.to < 2 * last.long);
      open.set(key, ahead);
      for (const last of ahead) {
        const gap = rule.from - last.to;
        if (last.line < found && Math.abs(last.at - rule.at) < 0.3 && Math.abs(last.long - own) < 0.15 * own && gap > 0.3 && gap < 1.5 * own) found = last.line;
      }
    }
    const line = (lines[found] ??= []);
    const before = line.at(-1);
    if (before) open.set(keyOf(before, 0), open.get(keyOf(before, 0))!.filter((last) => last.line !== found));
    line.push(rule);
    const key = keyOf(rule, 0), last = { line: found, at: rule.at, to: rule.to, long: own };
    if (!open.get(key)?.push(last)) open.set(key, [last]);
  }
  return [...rules.filter((rule) => !isDash(rule)), ...lines.flatMap((line) => (line.length > 3 ? [{ ...line[0]!, to: line.at(-1)!.to, dotted: true }] : line))];
}

/** Browsers print a dotted line as many small squares: they are one line. */
function joinDots(drawings: Drawings): void {
  const isDot = ({ box, fill, radius }: Panel): boolean => fill !== undefined && !radius && wide(box) < THIN && Math.abs(wide(box) - tall(box)) < 0.2;
  let line: Panel[] = [];
  const close = (): void => {
    if (line.length > 5) {
      const [{ box: first, fill }, last] = [line[0]!, line.at(-1)!.box], flat = last[0] - first[0] > last[1] - first[1];
      drawings.rules.push({ flat, at: flat ? (first[1] + first[3]) / 2 : (first[0] + first[2]) / 2, from: flat ? first[0] : first[1], to: flat ? last[2] : last[3], width: tall(first), color: fill!, dotted: true });
      drawings.panels = drawings.panels.filter((panel) => !line.includes(panel));
    }
    line = [];
  };
  for (const panel of drawings.panels) {
    if (!isDot(panel)) { close(); continue; }
    const last = line.at(-1);
    if (last) {
      const [x, y] = [panel.box[0] - last.box[0], panel.box[1] - last.box[1]], step = 3 * wide(panel.box);
      const goesOn = last.fill === panel.fill && ((Math.abs(y) < 0.1 && x > 0 && x < step) || (Math.abs(x) < 0.1 && y > 0 && y < step));
      const turns = line.length > 1 && Math.abs(line[1]!.box[1] - line[0]!.box[1]) < 0.1 !== Math.abs(y) < 0.1;
      if (!goesOn || turns) close();
    }
    line.push(panel);
  }
  close();
}

/** The corner radius of a rectangle, or undefined for any other shape. A ring goes around it twice, outside and inside. */
function rectangle(outline: Outline, box: Box): { radius: number; ring: boolean } | undefined {
  const edge = 0.3;
  let straight = 0;
  // The side of a frame, cut at its corners.
  if (!outline.curved && outline.points.length < 7 && Math.min(wide(box), tall(box)) < 2 * THIN && Math.max(wide(box), tall(box)) > 5 * Math.min(wide(box), tall(box))) return { radius: 0, ring: false };
  for (const [[x0, y0], [x1, y1]] of outline.lines) {
    const flat = Math.abs(y0 - y1) < edge && (Math.abs(y0 - box[1]) < edge || Math.abs(y0 - box[3]) < edge);
    const upright = Math.abs(x0 - x1) < edge && (Math.abs(x0 - box[0]) < edge || Math.abs(x0 - box[2]) < edge);
    if (!flat && !upright) return undefined;
    straight += Math.abs(x1 - x0) + Math.abs(y1 - y0);
  }
  const once = 2 * (wide(box) + tall(box)), ring = straight > 1.1 * once, around = ring ? 2 * once : once;
  if (!outline.curved) return straight > 0.7 * around ? { radius: 0, ring } : undefined;
  return straight > 0.4 * around ? { radius: (around - straight) / (ring ? 16 : 8), ring } : undefined;
}

interface Filled {
  whole: Box;
  shape: { radius: number; ring: boolean };
  turn: number; // 1 or -1, the way around
}

/** The rectangles that a shape paints, each with its holes: a contour in another one is a hole, by the rule of the shape. */
function withHoles(rectangles: Filled[], evenOdd: boolean): { one: Filled; holes: Box[] }[] {
  const size = ({ whole }: Filled): number => wide(whole) * tall(whole);
  const around = rectangles.map((one) => rectangles.filter((other) => other !== one && size(other) > size(one) && other.whole.every((edge, index) => (index < 2 ? edge < one.whole[index]! + 0.05 : edge > one.whole[index]! - 0.05))));
  const isPainted = (index: number): boolean => (evenOdd ? around[index]!.length % 2 === 0 : around[index]!.reduce((sum, { turn }) => sum + turn, rectangles[index]!.turn) !== 0);
  const painted = rectangles.flatMap((one, index) => (isPainted(index) ? [{ one, holes: [] as Box[] }] : []));
  for (const [index, { whole }] of rectangles.entries()) {
    if (!isPainted(index)) painted.filter(({ one }) => around[index]!.includes(one)).toSorted((a, b) => size(a.one) - size(b.one))[0]?.holes.push(whole);
  }
  return painted;
}

/** What is left of a rectangle with holes: lines and smaller rectangles. */
function stripsOf(whole: Box, holes: Box[]): Box[] {
  const rows = [...new Set([whole[1], whole[3], ...holes.flatMap((hole) => [hole[1], hole[3]])])].toSorted((a, b) => a - b);
  return rows.slice(1).flatMap((bottom, index) => {
    const top = rows[index]!, open = holes.filter((hole) => hole[1] < bottom && hole[3] > top).toSorted((a, b) => a[0] - b[0]);
    return [whole[0], ...open.map((hole) => hole[2])].map((left, at): Box => [left, top, open[at]?.[0] ?? whole[2], bottom]);
  }).filter((strip) => wide(strip) > 0.05 && tall(strip) > 0.05);
}

/** The lines, boxes, drawings and pictures of a page. */
export function readDrawings(page: mupdf.PDFPage, area: Box): Drawings {
  const drawings: Drawings = { rules: [], panels: [], arts: [], images: [], order: new Map(), hiddenText: false, beyond: new Map(), faded: new Map() };
  const clips: { box: Box; radius: number; dotted: boolean }[] = [{ box: area, radius: 0, dotted: false }]; // with their round corners, and whether they are a row of dots
  let masks = 0, tiles = 0;
  const seen = (box: Box): Box | undefined => {
    const shown = overlap(box, clips.at(-1)!.box);
    return masks || tiles || wide(shown) < -0.01 || tall(shown) < -0.01 ? undefined : shown;
  };
  const drawn = (box: Box): Box => { drawings.order.set(box, drawings.order.size); return box; };
  const clip = (box: Box) => { clips.push({ box: overlap(box, clips.at(-1)!.box), radius: 0, dotted: false }); };
  const clipPath = (path: mupdf.Path, matrix: mupdf.Matrix) => {
    const parts = outlines(path, matrix).filter((outline) => outline.points.length > 1), before = clips.at(-1)!;
    clip(boundsOf(parts.flatMap((outline) => outline.points)));
    const own = clips.at(-1)!, isSame = own.box.every((edge, index) => Math.abs(edge - before.box[index]!) < 0.5);
    // Browsers print dots as a line seen through a row of small shapes.
    own.dotted = parts.length > 9 && Math.min(wide(own.box), tall(own.box)) < THIN;
    own.radius = (parts.length === 1 && rectangle(parts[0]!, own.box)?.radius) || (isSame ? before.radius : 0);
  };
  const unit = ([a, b, c, d, e, f]: mupdf.Matrix): Box => boundsOf([[e, f], [a + e, b + f], [c + e, d + f], [a + c + e, b + d + f]]);
  /** White shows over another color. */
  const isSeen = (paint: string, box: Box): boolean => paint !== "#ffffff" || drawings.panels.some((under) => under.fill && under.fill !== "#ffffff" && under.box.every((edge, index) => (index < 2 ? edge < box[index]! + 1 : edge > box[index]! - 1)));
  /** A frame around the ground that was just painted belongs to it. */
  const frame = (box: Box, border: Border, radius: number): void => {
    const same = drawings.panels.at(-1);
    if (same && !same.border && same.box.every((edge, index) => Math.abs(edge - box[index]!) < 1)) same.border = border;
    else drawings.panels.push({ box: drawn(box), border, radius });
  };
  const fill = (whole: Box, color: string, { radius, ring }: Filled["shape"]): void => {
    const box = seen(whole);
    if (!box) return;
    const { dotted, radius: around, box: open } = clips.at(-1)!;
    if (tall(box) < THIN && wide(box) > 2 * tall(box)) drawings.rules.push({ flat: true, at: (box[1] + box[3]) / 2, from: box[0], to: box[2], width: tall(box), color, dotted });
    else if (wide(box) < THIN && tall(box) > 2 * wide(box)) drawings.rules.push({ flat: false, at: (box[0] + box[2]) / 2, from: box[1], to: box[3], width: wide(box), color, dotted });
    else if (isSeen(color, box)) drawings.panels.push({ box: drawn(box), ...(ring ? { border: { color, width: 0.25, dotted: false } } : { fill: color }), radius: radius || (box.every((edge, index) => Math.abs(edge - open[index]!) < 0.5) ? around : 0) });
  };
  const device = new mupdf.Device({
    fillPath(path, evenOdd, matrix, space, color, alpha) {
      const paint = hex(toRgb(space, color as number[]), alpha);
      const parts = outlines(path, matrix).filter((outline) => outline.points.length > 1);
      const rectangles = parts.flatMap(({ points }, index): Filled[] => {
        const whole = boundsOf(points), shape = rectangle(parts[index]!, whole);
        return shape ? [{ whole, shape, turn: Math.sign(points.reduce((sum, [x, y], at) => sum + x * points.at(at - 1)![1] - points.at(at - 1)![0] * y, 0)) }] : [];
      });
      if (rectangles.length < parts.length) {
        const box = seen(boundsOf(parts.flatMap((outline) => outline.points)));
        if (box && isSeen(paint, box)) drawings.arts.push({ box: drawn(box), filled: true, color: paint });
        return;
      }
      for (const { one: { whole, shape }, holes } of withHoles(rectangles, evenOdd)) {
        const sides = holes.length === 1 ? whole.map((edge, index) => Math.abs(edge - holes[0]![index]!)) : [];
        const box = seen(whole), width = Math.max(...sides);
        if (!holes.length) fill(whole, paint, shape);
        else if (sides.length && width < 4 * THIN && width - Math.min(...sides) < 0.3) { if (box && isSeen(paint, box)) frame(box, { color: paint, width, dotted: false }, shape.radius); }
        else for (const strip of stripsOf(whole, holes)) fill(strip, paint, { radius: 0, ring: false });
      }
    },
    strokePath(path, stroke, matrix, space, color, alpha) {
      const paint = hex(toRgb(space, color as number[]), alpha);
      const width = Math.max(0.25, stroke.getLineWidth() * Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2])));
      if (paint === "#ffffff") return;
      const dotted = Boolean(stroke.getDashes()?.length);
      for (const outline of outlines(path, matrix)) {
        const whole = boundsOf(outline.points);
        const box = seen(whole);
        if (!box || (!outline.lines.length && !outline.curved)) continue;
        const radius = outline.closed ? rectangle(outline, whole)?.radius : undefined;
        if (radius !== undefined && wide(box) > THIN && tall(box) > THIN) {
          frame(box, { color: paint, width, dotted }, radius);
          continue;
        }
        const straight = !outline.curved && outline.lines.every(([[x0, y0], [x1, y1]]) => Math.abs(x0 - x1) < 0.3 || Math.abs(y0 - y1) < 0.3);
        if (!straight) {
          drawings.arts.push({ box: drawn(box), filled: false, color: paint });
          continue;
        }
        for (const [start, end] of outline.lines) {
          const line = seen(boundsOf([start, end]));
          if (!line) continue;
          const flat = wide(line) >= tall(line);
          // A page may be stretched more one way than the other, and show only a part of the thickness.
          const half = stroke.getLineWidth() * (flat ? Math.hypot(matrix[1], matrix[3]) : Math.hypot(matrix[0], matrix[2])) / 2;
          const shown = overlap([line[0] - half, line[1] - half, line[2] + half, line[3] + half], clips.at(-1)!.box);
          const width = Math.max(0.25, flat ? tall(shown) : wide(shown));
          if (Math.max(wide(line), tall(line)) < width) continue;
          // A line as thick as a text is high is the ground of a label, or a bar.
          if (width > 2 * THIN) { drawings.panels.push({ box: drawn(flat ? [line[0], shown[1], line[2], shown[3]] : [shown[0], line[1], shown[2], line[3]]), fill: paint, radius: 0 }); continue; }
          drawings.rules.push(flat ? { flat, at: line[1], from: line[0], to: line[2], width, color: paint, dotted } : { flat, at: line[0], from: line[1], to: line[3], width, color: paint, dotted });
        }
      }
    },
    fillShade(shade, matrix) {
      const [x0, y0, x1, y1] = shade.getBounds();
      const box = seen(Number.isFinite(x0) && Math.abs(x0) < 1e6 ? boundsOf([[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]): Point => [matrix[0] * x! + matrix[2] * y! + matrix[4], matrix[1] * x! + matrix[3] * y! + matrix[5]])) : area);
      if (box) drawings.panels.push({ box: drawn(box), fill: "shade", radius: 0 });
    },
    fillImage(_image, matrix) { const box = seen(unit(matrix)); if (box) drawings.images.push(drawn(box)); },
    fillImageMask(_image, matrix) { const box = seen(unit(matrix)); if (box) drawings.images.push(drawn(box)); },
    clipPath(path, _evenOdd, matrix) { clipPath(path, matrix); },
    clipStrokePath(path, _stroke, matrix) { clipPath(path, matrix); },
    clipText() { clip(clips.at(-1)!.box); },
    clipStrokeText() { clip(clips.at(-1)!.box); },
    clipImageMask(_image, matrix) { clip(unit(matrix)); },
    popClip() { clips.pop(); },
    beginMask() { masks++; },
    endMask() { masks--; clip(clips.at(-1)!.box); },
    beginTile(box) { const shown = seen(box as Box); if (shown) drawings.arts.push({ box: drawn(shown), filled: true, color: "" }); tiles++; return 0; },
    endTile() { tiles--; },
    ignoreText() { drawings.hiddenText = true; },
    fillText(text, matrix, space, color, alpha) {
      text.walk({
        showGlyph(_font, place, _glyph, code) {
          if (code <= 0xffff && alpha > 0.99) return;
          const [x, y] = [place[4] * matrix[0] + place[5] * matrix[2] + matrix[4], place[4] * matrix[1] + place[5] * matrix[3] + matrix[5]];
          if (code > 0xffff) drawings.beyond.set(`${Math.round(x)} ${Math.round(y)}`, String.fromCodePoint(code));
          if (alpha > 0.01 && alpha <= 0.99) drawings.faded.set(`${Math.round(x)} ${Math.round(y)}`, hex(toRgb(space, color as number[]), alpha));
        },
      });
    },
  });
  page.runPageContents(device, mupdf.Matrix.identity);
  page.runPageWidgets(device, mupdf.Matrix.identity);
  device.close();
  joinDots(drawings);
  drawings.rules = joinDashes(drawings.rules);
  const shades = drawings.panels.filter((panel) => panel.fill === "shade");
  if (shades.length) {
    // A gradient becomes its middle color.
    const pixmap = page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false);
    const [pixels, stride, left, top] = [pixmap.getPixels(), pixmap.getStride(), pixmap.getX(), pixmap.getY()];
    for (const panel of shades) {
      const at = (Math.round(panel.box[1] + 3) - top) * stride + (Math.round((panel.box[0] + panel.box[2]) / 2) - left) * 3;
      panel.fill = hex([...pixels.slice(at, at + 3)].map((value) => value / 255), 1);
    }
    pixmap.destroy();
  }
  return drawings;
}

export interface Grid {
  box: Box;
  columns: number[];
  rows: number[];
  cells: { row: number; column: number; rowSpan: number; columnSpan: number; box: Box; borders: { top?: Border; right?: Border; bottom?: Border; left?: Border } }[];
}

/** Values close to each other become one. */
function steps(values: number[]): number[] {
  const groups: number[][] = [];
  for (const value of values.toSorted((a, b) => a - b)) {
    if (groups.length && value - groups.at(-1)!.at(-1)! < 4) groups.at(-1)!.push(value);
    else groups.push([value]);
  }
  return groups.map((group) => (group[0]! + group.at(-1)!) / 2);
}

/** Tables drawn with lines that cross. */
export function gridOf(rules: Rule[]): Grid[] {
  const touch = (a: Rule, b: Rule): boolean => (a.flat === b.flat ? Math.abs(a.at - b.at) < 2 && a.from < b.to + 2 && b.from < a.to + 2 : a.from < b.at + 3 && a.to > b.at - 3 && b.from < a.at + 3 && b.to > a.at - 3);
  const groups: Rule[][] = [];
  for (const rule of rules) {
    const joined = groups.filter((group) => group.some((other) => touch(rule, other)));
    for (const group of joined) groups.splice(groups.indexOf(group), 1);
    groups.push([rule, ...joined.flat()]);
  }
  return groups.flatMap((group) => {
    const flat = group.filter((rule) => rule.flat), upright = group.filter((rule) => !rule.flat);
    if (!flat.length || !upright.length) return [];
    const columns = steps([...upright.map((rule) => rule.at), Math.min(...flat.map((rule) => rule.from)), Math.max(...flat.map((rule) => rule.to))]);
    const rows = steps([...flat.map((rule) => rule.at), Math.min(...upright.map((rule) => rule.from)), Math.max(...upright.map((rule) => rule.to))]);
    const wideCount = columns.length - 1, tallCount = rows.length - 1;
    if (wideCount < 1 || tallCount < 1 || wideCount * tallCount < 2) return [];
    // The line on an edge between two places, if it is drawn over most of it.
    const drawn = (lines: Rule[], at: number, from: number, to: number): Border | undefined => {
      const own = lines.filter((rule) => Math.abs(rule.at - at) < 3 && rule.from < to && rule.to > from);
      const length = own.reduce((sum, rule) => sum + Math.min(rule.to, to) - Math.max(rule.from, from), 0);
      return length > 0.6 * (to - from) ? { color: own[0]!.color, width: own[0]!.width, dotted: own[0]!.dotted } : undefined;
    };
    const place = Array.from({ length: tallCount }, () => new Array<number>(wideCount).fill(-1));
    const cells: Grid["cells"] = [];
    for (let row = 0; row < tallCount; row++) for (let column = 0; column < wideCount; column++) {
      if (place[row]![column]! >= 0) continue;
      let columnSpan = 1, rowSpan = 1;
      while (column + columnSpan < wideCount && place[row]![column + columnSpan]! < 0 && !drawn(upright, columns[column + columnSpan]!, rows[row]!, rows[row + 1]!)) columnSpan++;
      const open = (next: number): boolean => Array.from({ length: columnSpan }, (_, index) => column + index).every((each) => place[next]![each]! < 0 && !drawn(flat, rows[next]!, columns[each]!, columns[each + 1]!));
      while (row + rowSpan < tallCount && open(row + rowSpan)) rowSpan++;
      for (let y = row; y < row + rowSpan; y++) for (let x = column; x < column + columnSpan; x++) place[y]![x] = cells.length;
      const box: Box = [columns[column]!, rows[row]!, columns[column + columnSpan]!, rows[row + rowSpan]!];
      cells.push({ row, column, rowSpan, columnSpan, box, borders: { top: drawn(flat, box[1], box[0], box[2]), bottom: drawn(flat, box[3], box[0], box[2]), left: drawn(upright, box[0], box[1], box[3]), right: drawn(upright, box[2], box[1], box[3]) } });
    }
    return cells.length < 2 ? [] : [{ box: [columns[0]!, rows[0]!, columns.at(-1)!, rows.at(-1)!] as Box, columns, rows, cells }];
  });
}
