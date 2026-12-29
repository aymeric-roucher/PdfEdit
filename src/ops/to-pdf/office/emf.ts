type Point = [x: number, y: number];
type Matrix = [number, number, number, number, number, number];
interface Pen { color: string; width: number; dash: string }
interface Font { size: number; family: string; bold: boolean; italic: boolean; turn: number }
type Tool = { pen: Pen | undefined } | { brush: string | undefined } | { font: Font };
interface State { origin: Point; extent: Point; toOrigin: Point; toExtent: Point; world: Matrix; pen: Pen | undefined; brush: string | undefined; font: Font; ink: string; align: number; rule: string; clockwise: boolean; clip: string | undefined }

const FONT: Font = { size: 12, family: "Arial", bold: false, italic: false, turn: 0 };
/** Tools that every program has: brushes from white to black and none, pens white, black and none. */
const STOCK: Record<number, Tool> = {
  0: { brush: "#fff" }, 1: { brush: "#c0c0c0" }, 2: { brush: "#808080" }, 3: { brush: "#404040" }, 4: { brush: "#000" }, 5: { brush: undefined },
  6: { pen: { color: "#fff", width: 0, dash: "" } }, 7: { pen: { color: "#000", width: 0, dash: "" } }, 8: { pen: undefined },
};
const DASHES: Record<number, string> = { 1: "6 3", 2: "2 2", 3: "6 2 2 2", 4: "6 2 2 2 2 2" };
const times = (one: Matrix, two: Matrix): Matrix => [
  one[0] * two[0] + one[1] * two[2], one[0] * two[1] + one[1] * two[3], one[2] * two[0] + one[3] * two[2], one[2] * two[1] + one[3] * two[3],
  one[4] * two[0] + one[5] * two[2] + two[4], one[4] * two[1] + one[5] * two[3] + two[5],
];
/** The least size of the records that are read, by their kind. A shorter one is damaged. */
const LEAST: Record<number, number> = {
  2: 28, 3: 28, 4: 28, 5: 28, 6: 28, 7: 32, 8: 32, 85: 28, 86: 28, 87: 28, 88: 28, 89: 28, 90: 32, 91: 32, 9: 16, 10: 16, 11: 16, 12: 16, 19: 12, 22: 12, 24: 12, 27: 16, 30: 24, 34: 12,
  35: 32, 36: 36, 37: 12, 38: 28, 39: 24, 40: 12, 42: 24, 43: 24, 44: 24, 45: 40, 46: 40, 47: 40, 54: 16, 57: 12, 82: 104, 84: 52, 95: 44,
};
const escape = (text: string): string => text.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);

/** A Windows drawing (EMF) as SVG, or nothing when it holds no shape that can be read. A record that claims more than it holds is left out. */
export function emfToSvg(bytes: Uint8Array): string | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 88 || view.getUint32(0, true) !== 1 || view.getUint32(40, true) !== 0x464d4520) return undefined;
  const long = (at: number): number => view.getInt32(at, true);
  const color = (at: number): string => `rgb(${bytes[at]},${bytes[at + 1]},${bytes[at + 2]})`;
  if (!long(80) || !long(84)) return undefined; // a screen of no size
  // The frame is in hundredths of a millimeter, the drawing in the dots of a screen.
  const [across, down] = [long(72) / long(80) / 100, long(76) / long(84) / 100];
  const frame = [long(24) * across, long(28) * down, (long(32) - long(24)) * across, (long(36) - long(28)) * down];
  const tools = new Map<number, Tool>();
  const saved: State[] = [];
  const shapes: string[] = [];
  const clips: string[] = [];
  let state: State = { origin: [0, 0], extent: [1, 1], toOrigin: [0, 0], toExtent: [1, 1], world: [1, 0, 0, 1, 0, 0], pen: { color: "#000", width: 0, dash: "" }, brush: "#fff", font: FONT, ink: "#000", align: 0, rule: "evenodd", clockwise: false, clip: undefined };
  let here: Point = [0, 0];
  let path: string | undefined; // the outline between the start and the end of a path

  const scale = (): Point => [state.toExtent[0] / state.extent[0], state.toExtent[1] / state.extent[1]];
  const place = ([x, y]: Point): Point => {
    const [a, b, c, d, e, f] = state.world;
    const [wide, high] = scale();
    return [(a * x + c * y + e - state.origin[0]) * wide + state.toOrigin[0], (b * x + d * y + f - state.origin[1]) * high + state.toOrigin[1]];
  };
  const put = (point: Point): string => place(point).map((value) => value.toFixed(3)).join(" ");
  const zoom = (): number => Math.sqrt(Math.abs((state.world[0] * state.world[3] - state.world[1] * state.world[2]) * scale()[0] * scale()[1]));
  const add = (shape: string): void => void shapes.push(state.clip ? `<g clip-path="url(#${state.clip})">${shape}</g>` : shape);
  function draw(outline: string, filled: boolean, drawn = true): void {
    const { pen, brush } = state;
    const thick = pen ? Math.max(1, pen.width * zoom()) : 0;
    const line = pen && drawn ? `stroke="${pen.color}" stroke-width="${thick.toFixed(3)}"${pen.dash ? ` stroke-dasharray="${pen.dash.split(" ").map((part) => Number(part) * thick).join(" ")}"` : ""}` : 'stroke="none"';
    if (outline && ((filled && brush) || (pen && drawn))) add(`<path d="${outline}" fill="${(filled && brush) || "none"}" fill-rule="${state.rule}" ${line}/>`);
  }
  /** A shape is drawn at once, or added to the path that is being made. */
  const shape = (outline: string, filled: boolean): void => { if (path === undefined) draw(outline, filled); else path += outline; };
  const rectangle = (at: number): string => {
    const [left, top, right, bottom] = [long(at), long(at + 4), long(at + 8), long(at + 12)];
    return `M${put([left, top])}L${put([right, top])}L${put([right, bottom])}L${put([left, bottom])}Z`;
  };
  const clipTo = (outline: string): void => {
    clips.push(`<clipPath id="c${clips.length}"${state.clip ? ` clip-path="url(#${state.clip})"` : ""}><path d="${outline}"/></clipPath>`);
    state.clip = `c${clips.length - 1}`;
  };
  function round(at: number): string {
    const [left, top, right, bottom] = [long(at), long(at + 4), long(at + 8), long(at + 12)];
    const [x, y, wide, high] = [(left + right) / 2, (top + bottom) / 2, (right - left) / 2, (bottom - top) / 2];
    const near = 0.5523;
    const curve = (...points: Point[]): string => `C${points.map(([over, under]) => put([x + over * wide, y + under * high])).join(" ")}`;
    return `M${put([x + wide, y])}${curve([1, near], [near, 1], [0, 1])}${curve([-near, 1], [-1, near], [-1, 0])}${curve([-1, -near], [-near, -1], [0, -1])}${curve([near, -1], [1, -near], [1, 0])}Z`;
  }
  /** An arc, a chord or a part of a pie: 45 to 47. It goes from one line out of the center to another, against the clock unless told otherwise. */
  function sector(kind: number, at: number): string {
    const [left, top, right, bottom] = [long(at), long(at + 4), long(at + 8), long(at + 12)];
    const [x, y, wide, high] = [(left + right) / 2, (top + bottom) / 2, (right - left) / 2 || 1, (bottom - top) / 2 || 1];
    const angle = (from: number): number => Math.atan2((long(from + 4) - y) / high, (long(from) - x) / wide);
    const start = angle(at + 16);
    const full = 2 * Math.PI;
    const turn = state.clockwise ? (angle(at + 24) - start + full) % full || full : -((start - angle(at + 24) + full) % full || full);
    const steps = Math.ceil(Math.abs(turn) / 0.05);
    const points = Array.from({ length: steps + 1 }, (_, step): Point => [x + wide * Math.cos(start + (turn * step) / steps), y + high * Math.sin(start + (turn * step) / steps)]);
    if (kind === 47) points.push([x, y]);
    return `M${points.map(put).join("L")}${kind === 45 ? "" : "Z"}`;
  }
  /** The points of a line or curve, written in 2 or 4 bytes each. */
  const pointsAt = (at: number, count: number, short: boolean): Point[] => Array.from({ length: count }, (_, index) => (short ? [view.getInt16(at + 4 * index, true), view.getInt16(at + 4 * index + 2, true)] : [long(at + 8 * index), long(at + 8 * index + 4)]));
  const through = (points: Point[], curved: boolean): string => (curved ? points.map((point, index) => `${index % 3 ? " " : "C"}${put(point)}`).join("") : points.map((point) => `L${put(point)}`).join(""));
  /** Lines and curves: 2 to 8 with long numbers, 85 to 91 with short ones. */
  function lines(kind: number, at: number, size: number, short: boolean): void {
    const bytesOf = (count: number): number => count * (short ? 4 : 8);
    if (kind >= 7) { // several at once
      const [parts, all] = [long(at + 24), long(at + 28)];
      let from = at + 32 + 4 * parts;
      if (parts < 0 || all < 0 || 32 + 4 * parts + bytesOf(all) > size) return;
      const counts = Array.from({ length: parts }, (_, part) => view.getUint32(at + 32 + 4 * part, true));
      if (counts.reduce((sum, count) => sum + count, 0) > all) return;
      let outline = "";
      for (const count of counts) {
        const [first, ...rest] = pointsAt(from, count, short);
        if (first) outline += `M${put(first)}${through(rest, false)}${kind === 8 ? "Z" : ""}`;
        from += bytesOf(count);
      }
      return shape(outline, kind === 8);
    }
    const count = view.getUint32(at + 24, true);
    if (28 + bytesOf(count) > size) return;
    const points = pointsAt(at + 28, count, short);
    const goesOn = kind === 5 || kind === 6;
    const [first, ...rest] = goesOn ? [here, ...points] : points;
    if (!first) return;
    const start = goesOn && path ? "" : `M${put(first)}`;
    shape(`${start}${through(rest, kind === 2 || kind === 5)}${kind === 3 ? "Z" : ""}`, kind === 3);
    if (goesOn) here = rest.at(-1) ?? here;
  }
  function write(at: number, size: number): void {
    const [x, y, count, from] = [long(at + 36), long(at + 40), view.getUint32(at + 44, true), view.getUint32(at + 48, true)];
    if (from + 2 * count > size) return;
    const text = new TextDecoder("utf-16le").decode(bytes.subarray(at + from, at + from + 2 * count)).replace(/[\0-\x1f]/g, "");
    if (!text.trim()) return;
    const { font, align, ink } = state;
    const high = font.size * Math.abs(scale()[1] * state.world[3] || zoom());
    const [left, top] = place(align & 1 ? here : [x, y]);
    const base = top + ((align & 24) === 24 ? 0 : align & 8 ? -0.21 * high : 0.905 * high);
    add(`<text x="${left.toFixed(3)}" y="${base.toFixed(3)}" fill="${ink}" font-size="${high.toFixed(3)}" font-family="${escape(font.family)}" text-anchor="${(align & 6) === 6 ? "middle" : align & 2 ? "end" : "start"}"${font.bold ? ' font-weight="bold"' : ""}${font.italic ? ' font-style="italic"' : ""}${font.turn ? ` transform="rotate(${-font.turn} ${left.toFixed(3)} ${top.toFixed(3)})"` : ""}>${escape(text)}</text>`);
  }
  const matrixAt = (at: number): Matrix => Array.from({ length: 6 }, (_, index) => view.getFloat32(at + 4 * index, true)) as Matrix;

  for (let at = 0; at + 8 <= bytes.length;) {
    const [type, size] = [view.getUint32(at, true), view.getUint32(at + 4, true)];
    if (size < 8 || at + size > bytes.length || type === 14) break;
    if (size < (LEAST[type] ?? 0)) { /* damaged */ }
    else if (type >= 2 && type <= 8) lines(type, at, size, false);
    else if (type >= 85 && type <= 91) lines(type === 85 ? 2 : type === 86 ? 3 : type === 87 ? 4 : type === 88 ? 5 : type === 89 ? 6 : type === 90 ? 7 : 8, at, size, true);
    else switch (type) {
      case 9: state.extent = [long(at + 8) || 1, long(at + 12) || 1]; break;
      case 10: state.origin = [long(at + 8), long(at + 12)]; break;
      case 11: state.toExtent = [long(at + 8), long(at + 12)]; break;
      case 12: state.toOrigin = [long(at + 8), long(at + 12)]; break;
      case 19: state.rule = long(at + 8) === 2 ? "nonzero" : "evenodd"; break;
      case 22: state.align = long(at + 8); break;
      case 24: state.ink = color(at + 8); break;
      case 27: here = [long(at + 8), long(at + 12)]; if (path !== undefined) path += `M${put(here)}`; break;
      case 30: clipTo(rectangle(at + 8)); break;
      case 33: saved.push({ ...state }); break;
      case 34: for (let back = Math.min(-long(at + 8), saved.length); back > 0; back--) state = saved.pop()!; break;
      case 35: state.world = matrixAt(at + 8); break;
      case 36: { const way = long(at + 32); state.world = way === 1 ? [1, 0, 0, 1, 0, 0] : way === 2 ? times(matrixAt(at + 8), state.world) : way === 3 ? times(state.world, matrixAt(at + 8)) : matrixAt(at + 8); break; }
      case 37: { const id = view.getUint32(at + 8, true); Object.assign(state, id >= 0x80000000 ? STOCK[id - 0x80000000] : tools.get(id)); break; }
      case 38: { const style = long(at + 12); tools.set(long(at + 8), { pen: (style & 15) === 5 ? undefined : { width: long(at + 16), color: color(at + 24), dash: DASHES[style & 15] ?? "" } }); break; }
      case 39: tools.set(long(at + 8), { brush: long(at + 12) === 1 ? undefined : color(at + 16) }); break;
      case 95: { const style = long(at + 28); tools.set(long(at + 8), { pen: (style & 15) === 5 ? undefined : { width: long(at + 32), color: color(at + 40), dash: DASHES[style & 15] ?? "" } }); break; }
      case 82: tools.set(long(at + 8), { font: { size: Math.abs(long(at + 12)), turn: long(at + 20) / 10, bold: long(at + 28) >= 600, italic: bytes[at + 32] === 1, family: new TextDecoder("utf-16le").decode(bytes.subarray(at + 40, at + 104)).replace(/\0.*/s, "") } }); break;
      case 40: tools.delete(long(at + 8)); break;
      case 42: shape(round(at + 8), true); break;
      case 43: case 44: shape(rectangle(at + 8), true); break;
      case 45: case 46: case 47: shape(sector(type, at + 8), type !== 45); break;
      case 57: state.clockwise = long(at + 8) === 2; break;
      case 54: { const to: Point = [long(at + 8), long(at + 12)]; shape(`${path ? "" : `M${put(here)}`}L${put(to)}`, false); here = to; break; }
      case 59: path = ""; break;
      case 61: path += "Z"; break;
      case 62: case 63: case 64: draw(path ?? "", type !== 64, type !== 62); path = undefined; break;
      case 67: clipTo(path ?? ""); path = undefined; break;
      case 68: path = undefined; break;
      case 84: write(at, size); break;
    }
    at += size;
  }
  return shapes.length ? `<svg xmlns="http://www.w3.org/2000/svg" width="${frame[2]}" height="${frame[3]}" viewBox="${frame.join(" ")}" preserveAspectRatio="none">${clips.length ? `<defs>${clips.join("")}</defs>` : ""}${shapes.join("")}</svg>` : undefined;
}
