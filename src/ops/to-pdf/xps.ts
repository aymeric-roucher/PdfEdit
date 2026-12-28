import { unzipSync } from "fflate";
import { mupdf } from "../../engine/pdf";
import { UserError, type InputFile } from "../../types";
import { all, one, parseXml, type Xml } from "../xml";

const { concat } = mupdf.Matrix;
type Paint = { color: mupdf.Color; alpha: number };

/** Draw the pages of an XPS, which are sheets of glyphs, shapes and pictures at fixed places. */
export function xps(file: InputFile): Uint8Array {
  const files = new Map(Object.entries(unzipSync(file.bytes)).map(([name, bytes]) => [name.toLowerCase(), bytes]));
  const resolve = (reference: string, from: string): string => decodeURIComponent(new URL(reference, `http://file.invalid/${from}`).pathname.slice(1)).toLowerCase();
  const read = (path: string): Xml => {
    const bytes = files.get(path);
    if (!bytes) throw new UserError(`${file.name} is damaged: ${path} is missing.`);
    return parseXml(bytes);
  };
  const start = files.has("_rels/.rels") && all(read("_rels/.rels"), "Relationship").find(({ attributes }) => /fixedrepresentation$/.test(attributes.Type!));
  if (!start) throw new UserError(`${file.name} is not an XPS document.`);
  const sequence = resolve(start.attributes.Target!, "");
  const pages = all(read(sequence), "DocumentReference").flatMap(({ attributes }) => {
    const path = resolve(attributes.Source!, sequence);
    return all(read(path), "PageContent").map((page) => resolve(page.attributes.Source!, path));
  });

  const fonts = new Map<string, mupdf.Font>();
  const fontAt = (path: string): mupdf.Font => {
    let font = fonts.get(path);
    if (!font) {
      const bytes = files.get(path)!.slice();
      const key = /([\da-f-]{36})\.odttf$/.exec(path)?.[1]?.replace(/-/g, "");
      // The first 32 bytes are hidden with the name of the file.
      if (key) for (let at = 0; at < 32; at++) bytes[at]! ^= parseInt(key.slice(30 - (at % 16) * 2, 32 - (at % 16) * 2), 16);
      font = new mupdf.Font(`Font${fonts.size}`, bytes);
      fonts.set(path, font);
    }
    return font;
  };
  const images = new Map<string, mupdf.Image>();

  const buffer = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buffer, "pdf", "compress=yes");
  for (const path of pages) {
    const page = read(path);
    const SCALE = 0.75; // 96 units in an inch
    const device = writer.beginPage([0, 0, Number(page.attributes.Width) * SCALE, Number(page.attributes.Height) * SCALE]);
    const resources = new Map<string, Xml>();
    const learn = (element: Xml) => { for (const dictionary of element.children.filter(({ name }) => name.endsWith(".Resources")).flatMap((holder) => all(holder, "ResourceDictionary"))) for (const item of (dictionary.attributes.Source ? read(resolve(dictionary.attributes.Source, path)) : dictionary).children) if (item.attributes.Key) resources.set(item.attributes.Key, item); };
    /** What a property holds: a value, or an element, given here or by its name. */
    const property = (element: Xml, name: string): string | Xml | undefined => {
      const value = element.attributes[name];
      const key = /^\{StaticResource (.+)\}$/.exec(value ?? "")?.[1];
      return key ? resources.get(key) : value ?? one(element, `${element.name}.${name}`)?.children[0];
    };
    const paint = (brush: string | Xml | undefined, opacity: number): Paint | undefined => {
      if (!brush) return undefined;
      const text = typeof brush === "string" ? brush : brush.name === "SolidColorBrush" ? brush.attributes.Color! : one(brush.children[0], "GradientStop")?.attributes.Color ?? one(brush, `${brush.name}.GradientStops`, "GradientStop")?.attributes.Color;
      if (!text) return undefined;
      const alpha = typeof brush === "string" ? 1 : Number(brush.attributes.Opacity ?? 1);
      const scrgb = /^sc#(.+)$/.exec(text)?.[1]?.split(",").map(Number);
      const light = (value: number) => (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055);
      if (scrgb) return { color: scrgb.slice(-3).map(light) as mupdf.Color, alpha: (scrgb.length > 3 ? scrgb[0]! : 1) * alpha * opacity };
      const parts = text.slice(1).match(/../g)?.map((pair) => parseInt(pair, 16) / 255);
      return parts && { color: parts.slice(-3) as mupdf.Color, alpha: (parts.length > 3 ? parts[0]! : 1) * alpha * opacity };
    };
    const matrixOf = (value: string | Xml | undefined): mupdf.Matrix => {
      const numbers = (typeof value === "string" ? value : value?.attributes.Matrix)?.split(/[\s,]+/).filter(Boolean).map(Number);
      return numbers?.length === 6 ? (numbers as mupdf.Matrix) : [1, 0, 0, 1, 0, 0];
    };
    const draw = (element: Xml, above: mupdf.Matrix, faded: number): void => {
      learn(element);
      const matrix = concat(matrixOf(property(element, "RenderTransform")), above);
      const opacity = faded * Number(element.attributes.Opacity ?? 1);
      const clip = property(element, "Clip");
      if (clip) {
        const { path: area, evenOdd } = geometry(clip);
        device.clipPath(area, evenOdd, matrix);
      }
      if (element.name === "Canvas" || element.name === "FixedPage") for (const child of element.children) draw(child, matrix, opacity);
      else if (element.name === "Path") {
        const data = property(element, "Data");
        if (data) {
          const { path: shape, evenOdd } = geometry(data);
          const fill = property(element, "Fill");
          if (typeof fill === "object" && fill.name === "ImageBrush") {
            const source = resolve(/^\{ColorConvertedBitmap (\S+)/.exec(fill.attributes.ImageSource!)?.[1] ?? fill.attributes.ImageSource!, path);
            const bytes = files.get(source);
            if (bytes && !/\.wdp$/.test(source)) {
              if (!images.has(source)) images.set(source, new mupdf.Image(bytes));
              const [x, y, width, height] = fill.attributes.Viewport!.split(/[\s,]+/).map(Number) as [number, number, number, number];
              device.clipPath(shape, evenOdd, matrix);
              device.fillImage(images.get(source)!, concat([width, 0, 0, height, x, y], concat(matrixOf(property(fill, "Transform")), matrix)), opacity);
              device.popClip();
            }
          } else {
            const ink = paint(fill, opacity);
            if (ink) device.fillPath(shape, evenOdd, matrix, mupdf.ColorSpace.DeviceRGB, ink.color, ink.alpha);
          }
          const line = paint(property(element, "Stroke"), opacity);
          if (line) {
            const width = Number(element.attributes.StrokeThickness ?? 1);
            const dashes = element.attributes.StrokeDashArray?.split(/[\s,]+/).filter(Boolean).map((dash) => Number(dash) * width);
            const lineCap = ({ Round: "Round", Square: "Square" } as const)[element.attributes.StrokeStartLineCap ?? ""] ?? "Butt";
            const lineJoin = ({ Round: "Round", Bevel: "Bevel" } as const)[element.attributes.StrokeLineJoin ?? ""] ?? "Miter";
            device.strokePath(shape, new mupdf.StrokeState({ lineWidth: width, lineCap, lineJoin, miterLimit: 10, ...(dashes && { dashes }) }), matrix, mupdf.ColorSpace.DeviceRGB, line.color, line.alpha);
          }
        }
      } else if (element.name === "Glyphs") {
        const ink = paint(property(element, "Fill"), opacity);
        const text = glyphs(element, fontAt(resolve(element.attributes.FontUri!.split("#")[0]!, path)));
        if (ink) device.fillText(text, matrix, mupdf.ColorSpace.DeviceRGB, ink.color, ink.alpha);
      }
      if (clip) device.popClip();
    };
    draw(page, [SCALE, 0, 0, SCALE, 0, 0], 1);
    writer.endPage();
  }
  writer.close();
  const document = mupdf.Document.openDocument(buffer, "application/pdf") as mupdf.PDFDocument;
  document.subsetFonts();
  return document.saveToBuffer("garbage=2,compress=yes").asUint8Array().slice();
}

function glyphs({ attributes }: Xml, font: mupdf.Font): mupdf.Text {
  const text = new mupdf.Text();
  const size = Number(attributes.FontRenderingEmSize);
  const letters = (attributes.UnicodeString ?? "").replace(/^\{\}/, "");
  const back = Number(attributes.BidiLevel ?? 0) % 2 === 1;
  let x = Number(attributes.OriginX);
  const y = Number(attributes.OriginY);
  const entries = attributes.Indices?.split(";") ?? [];
  let at = 0; // the letter
  let group = 0; // glyphs still to come for the letters already taken
  for (let index = 0; index < entries.length || at < letters.length; index++) {
    const [glyph = "", advance, right, up] = (entries[index] ?? "").split(",");
    const [, , many, id] = /^(?:\((\d+)(?::(\d+))?\))?(\d*)$/.exec(glyph) ?? [];
    const cluster = /^\((\d+)/.exec(glyph)?.[1];
    let letter = -1;
    if (!group) {
      letter = letters.codePointAt(at) ?? -1;
      at += cluster ? Number(cluster) : letter > 0xffff ? 2 : 1;
      group = Number(many ?? 1);
    }
    group--;
    const drawn = id ? Number(id) : font.encodeCharacter(letter);
    const wide = advance ? (Number(advance) * size) / 100 : font.advanceGlyph(drawn) * size;
    if (back) x -= wide;
    text.showGlyph(font, [size, 0, 0, -size, x + ((Number(right || 0) * size) / 100) * (back ? -1 : 1), y - (Number(up || 0) * size) / 100], drawn, letter);
    if (!back) x += wide;
  }
  return text;
}

/** A shape, written as in SVG with a first F0 or F1, or as elements. */
function geometry(source: string | Xml): { path: mupdf.Path; evenOdd: boolean } {
  const path = new mupdf.Path();
  if (typeof source === "object") {
    if (source.attributes.Figures) return geometry(`${source.attributes.FillRule === "NonZero" ? "F1" : "F0"} ${source.attributes.Figures}`);
    const point = (text: string) => text.split(",").map(Number) as [number, number];
    for (const figure of all(source, "PathFigure")) {
      path.moveTo(...point(figure.attributes.StartPoint!));
      for (const { name, attributes } of figure.children) {
        const points = (attributes.Points ?? attributes.Point ?? "").trim().split(/\s+/).map(point);
        if (name === "PolyBezierSegment") for (let at = 0; at + 2 < points.length; at += 3) path.curveTo(...points[at]!, ...points[at + 1]!, ...points[at + 2]!);
        else for (const end of points) path.lineTo(...end);
      }
      if (figure.attributes.IsClosed === "true") path.closePath();
    }
    return { path, evenOdd: source.attributes.FillRule !== "NonZero" };
  }
  let [x, y, startX, startY, handleX, handleY] = [0, 0, 0, 0, 0, 0];
  for (const [, letter, rest] of source.replace(/^\s*F\s*[01]/, "").matchAll(/([a-zA-Z])([^a-zA-Z]*(?:[eE][-+]?\d+[^a-zA-Z]*)*)/g)) {
    const values = [...rest!.matchAll(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)].map(Number);
    const kind = letter!.toUpperCase();
    const own = letter !== kind;
    const size = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, A: 7, Z: 0 }[kind] ?? 0;
    if (kind === "Z") { path.closePath(); [x, y] = [startX, startY]; continue; }
    for (let at = 0; size && at + size <= values.length; at += size) {
      const part = values.slice(at, at + size);
      const [dx, dy] = own ? [x, y] : [0, 0];
      const points = part.map((value, index) => value + (index % 2 ? dy : dx));
      if (kind === "M" && at === 0) { [x, y] = points as [number, number]; [startX, startY] = [x, y]; path.moveTo(x, y); }
      else if (kind === "H") path.lineTo(x = part[0]! + dx, y);
      else if (kind === "V") path.lineTo(x, y = part[0]! + dy);
      else if (kind === "M" || kind === "L") {
        [x, y] = points as [number, number];
        path.lineTo(x, y);
      } else if (kind === "A") {
        const [endX, endY] = [part[5]! + dx, part[6]! + dy];
        arc(path, x, y, part as [number, number, number, number, number], endX, endY);
        [x, y] = [endX, endY];
      } else if (kind === "Q") {
        const [a, b, c, d] = points as [number, number, number, number];
        path.curveTo(x + (2 * (a - x)) / 3, y + (2 * (b - y)) / 3, c + (2 * (a - c)) / 3, d + (2 * (b - d)) / 3, c, d);
        [x, y] = [c, d];
      } else {
        const [a, b, c, d, e, f] = (kind === "S" ? [2 * x - handleX, 2 * y - handleY, ...points] : points) as [number, number, number, number, number, number];
        path.curveTo(a, b, c, d, e, f);
        [handleX, handleY, x, y] = [c, d, e, f];
        continue;
      }
      [handleX, handleY] = [x, y];
    }
  }
  return { path, evenOdd: !/^\s*F\s*1/.test(source) };
}

/** A part of an ellipse, as curves of a quarter turn at most. */
function arc(path: mupdf.Path, x: number, y: number, [radiusX, radiusY, degrees, large, sweep]: [number, number, number, number, number], endX: number, endY: number): void {
  if (!radiusX || !radiusY || (x === endX && y === endY)) return path.lineTo(endX, endY);
  const turn: mupdf.Matrix = mupdf.Matrix.rotate(degrees);
  // In the space where the ellipse is a circle of radius 1.
  let toCircle = concat(mupdf.Matrix.invert(turn), mupdf.Matrix.scale(1 / radiusX, 1 / radiusY));
  const apply = ([a, b, c, d, e, f]: mupdf.Matrix, px: number, py: number): [number, number] => [a * px + c * py + e, b * px + d * py + f];
  let [from, to] = [apply(toCircle, x, y), apply(toCircle, endX, endY)];
  const half = Math.hypot(to[0] - from[0], to[1] - from[1]) / 2;
  if (half > 1) { // too small to reach both ends: made larger
    toCircle = concat(toCircle, mupdf.Matrix.scale(1 / half, 1 / half));
    [from, to] = [apply(toCircle, x, y), apply(toCircle, endX, endY)];
  }
  const reach = Math.min(1, half);
  const away = (Math.sqrt(1 - reach * reach) / reach) * (large === sweep ? -1 : 1);
  const center = [(from[0] + to[0]) / 2 - ((to[1] - from[1]) / 2) * away, (from[1] + to[1]) / 2 + ((to[0] - from[0]) / 2) * away] as const;
  const start = Math.atan2(from[1] - center[1], from[0] - center[0]);
  let angle = Math.atan2(to[1] - center[1], to[0] - center[0]) - start;
  if (sweep && angle < 0) angle += 2 * Math.PI;
  if (!sweep && angle > 0) angle -= 2 * Math.PI;
  const steps = Math.ceil(Math.abs(angle) / (Math.PI / 2) - 1e-6);
  const back = mupdf.Matrix.invert(toCircle);
  const step = angle / steps;
  const handle = (4 / 3) * Math.tan(step / 4);
  for (let index = 0; index < steps; index++) {
    const [one, two] = [start + index * step, start + (index + 1) * step];
    const place = (at: number, along: number) => apply(back, center[0] + Math.cos(at) - along * Math.sin(at), center[1] + Math.sin(at) + along * Math.cos(at));
    path.curveTo(...place(one, handle), ...place(two, -handle), ...place(two, 0));
  }
}
