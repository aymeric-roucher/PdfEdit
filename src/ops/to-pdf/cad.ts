import type { DwgEntity, DwgLWPolylineEntity, DwgPoint2D, DwgTextBase } from "@mlightcad/libredwg-web";
import wasmUrl from "../../../node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm?url";
import { decodeText } from "../../engine/decode";
import { UserError, type InputFile } from "../../types";
import { extension } from "../../ui/files";

/** What the library draws by itself. The other shapes are first turned into these. */
const DRAWN = /^(ARC|CIRCLE|DIMENSION|ELLIPSE|INSERT|LINE|LWPOLYLINE|MTEXT|RAY|SPLINE|TABLE|ACAD_TABLE|XLINE)$/;
/** What has nothing to print. */
const SILENT = /^(ATTDEF|POINT|VIEWPORT)$/;
const BOTTOM_LEFT = 7;

/** How long a text is without the codes of its look. */
const letters = (text: string): number => text.replace(/\\[^;\\]*;|[{}]/g, "").length;
/** Cuts the paragraphs at the width of their box, when they have one. */
function wrapped(text: string, most: number): string {
  return text.split(/\r?\n|\\P/).map((paragraph) => paragraph.split(" ").reduce((line, word) => (letters(`${line.split("\\P").at(-1)} ${word}`) > most ? `${line}\\P${word}` : `${line} ${word}`))).join("\\P");
}

/** A written drawing that does not say its version is read as one of the oldest, that lack many shapes and accents. */
function withVersion(bytes: Uint8Array): Uint8Array {
  const text = new TextDecoder("latin1").decode(bytes);
  if (text.startsWith("AutoCAD Binary") || text.includes("$ACADVER")) return bytes;
  const plain = decodeText(bytes);
  const version = "  9\n$ACADVER\n  1\nAC1027\n";
  const header = /^\s*0\s*\n\s*SECTION\s*\n\s*2\s*\n\s*HEADER\s*\n/m;
  return new TextEncoder().encode(header.test(plain) ? plain.replace(header, (start) => start + version) : `  0\nSECTION\n  2\nHEADER\n${version}  0\nENDSEC\n${plain}`);
}

/** The model of an AutoCAD drawing, in black on white like a print. */
export async function cadToSvg(file: InputFile): Promise<{ svg: Uint8Array; notes: string[] }> {
  const { createModule, Dwg_File_Type, LibreDwg } = await import("@mlightcad/libredwg-web");
  const library = LibreDwg.createByWasmInstance(await createModule({ locateFile: () => (import.meta.env.SSR ? `.${wasmUrl}` : wasmUrl) }));
  const written = extension(file.name) === ".dxf";
  const source = written ? withVersion(file.bytes) : file.bytes;
  // The library refuses the shortest files: a comment makes them longer.
  const bytes = written && source.length < 1024 ? Uint8Array.of(...new TextEncoder().encode(`999\n${"-".repeat(1024)}\n`), ...source) : source.slice();
  const data = library.dwg_read_data(bytes.buffer as ArrayBuffer, written ? Dwg_File_Type.DXF : Dwg_File_Type.DWG);
  if (!data) throw new UserError(`${file.name} could not be read. It may be damaged, or made by a version that is not known here.`);
  const model = library.convert(data);
  if (!model.tables.BLOCK_RECORD.entries.some(({ entities }) => entities.length)) throw new UserError(`${file.name} has nothing drawn in it.`);

  const missing = new Set<string>();
  const filled = new Set<string>();
  const turned = new Map<string, number>(); // the texts that are not level, in degrees
  let added = 0;
  const path = (entity: DwgEntity, points: DwgPoint2D[], closed: boolean): DwgEntity => ({ extrusionDirection: { x: 0, y: 0, z: 1 }, ...entity, type: "LWPOLYLINE", flag: closed ? 0x200 : 0, vertices: points.map((point) => ({ startWidth: 0, endWidth: 0, bulge: 0, ...point })) }) as DwgLWPolylineEntity;
  /** Lines of text from the start of the first one, and dots at their corners so that they are inside the page. */
  function text(entity: DwgEntity, words: string, start: DwgPoint2D, size: number, angle: number, side: number): DwgEntity[] {
    const lines = words.split("\\P");
    const width = Math.max(...lines.map(letters)) * size * 0.6;
    const handle = `text${added++}`;
    if (angle) turned.set(handle, (angle * 180) / Math.PI);
    const corner = (x: number, y: number): DwgEntity => {
      const point = { x: start.x + x * Math.cos(angle) - y * Math.sin(angle), y: start.y + x * Math.sin(angle) + y * Math.cos(angle), z: 0 };
      return { ...entity, type: "LINE", startPoint: point, endPoint: point } as DwgEntity;
    };
    const [left, low] = [-side * width, -(lines.length - 1) * size * 1.5 - size * 0.3];
    return [{ ...entity, type: "MTEXT", handle, text: words, insertionPoint: { ...start, z: 0 }, textHeight: size, extentsWidth: 0, attachmentPoint: BOTTOM_LEFT + side * 2 } as DwgEntity,
      corner(left, size), corner(left + width, size), corner(left, low), corner(left + width, low)];
  }
  /** A line of text, that writes its signs as %%d, %%p and %%c. */
  function line(entity: DwgEntity, { text: words, startPoint, endPoint, textHeight: size, rotation, halign, valign }: DwgTextBase): DwgEntity[] {
    const placed = (halign === 1 || halign === 2 || halign === 4 || valign > 0) && endPoint && (endPoint.x !== 0 || endPoint.y !== 0);
    const at = placed ? endPoint : startPoint;
    const down = !placed ? 0 : halign === 4 || valign === 2 ? size / 2 : valign === 3 ? size : 0;
    const plain = words.replace(/%%d/gi, "°").replace(/%%p/gi, "±").replace(/%%c/gi, "⌀").replace(/%%[uok]/gi, "").replace(/%%(\d{3})/g, (_, code: string) => String.fromCharCode(Number(code))).replace(/[\\{}]/g, (sign) => (sign === "\\" ? "/" : sign === "{" ? "(" : ")"));
    return text(entity, plain, { x: at.x + down * Math.sin(rotation), y: at.y - down * Math.cos(rotation) }, size, rotation, !placed ? 0 : halign === 2 ? 1 : halign === 1 || halign === 4 ? 0.5 : 0);
  }
  function drawable(entity: DwgEntity): DwgEntity[] {
    const own = entity as DwgEntity & DwgTextBase & Record<string, unknown> & { vertices: DwgPoint2D[]; flag: number; corner1: DwgPoint2D; corner2: DwgPoint2D; corner3: DwgPoint2D; corner4?: DwgPoint2D; attribs?: (DwgEntity & { text: DwgTextBase; flags: number })[] };
    switch (entity.type) {
      case "POLYLINE2D": case "POLYLINE3D": return [path(entity, own.vertices, (own.flag & 1) === 1)];
      case "LEADER": return [path(entity, own.vertices, false)];
      case "SOLID": case "TRACE": filled.add(entity.handle); return [path(entity, [own.corner1, own.corner2, own.corner4 ?? own.corner3, own.corner3], true)];
      case "3DFACE": return [path(entity, [own.corner1, own.corner2, own.corner3, own.corner4 ?? own.corner3], true)];
      case "TEXT": return line(entity, own);
      case "MTEXT": {
        const { insertionPoint: { x, y }, attachmentPoint = 1, rotation = 0, rectWidth } = entity as unknown as { insertionPoint: DwgPoint2D; rectWidth?: number; attachmentPoint?: number; rotation?: number };
        const [row, side] = [Math.floor((attachmentPoint - 1) / 3), ((attachmentPoint - 1) % 3) / 2];
        const size = own.textHeight;
        const words = wrapped(own.text, rectWidth ? rectWidth / size / 0.5 : Infinity);
        const above = (words.split("\\P").length - 1) * size * 1.5;
        const down = row === 0 ? size : row === 1 ? size / 2 - above / 2 : -above;
        return text(entity, words, { x: x + down * Math.sin(rotation), y: y - down * Math.cos(rotation) }, size, rotation, side);
      }
      case "INSERT": return [entity, ...(own.attribs ?? []).filter(({ flags }) => !(flags & 1)).flatMap((one) => line(one, one.text))];
      default:
        if (DRAWN.test(entity.type)) return [entity];
        if (!SILENT.test(entity.type)) missing.add(entity.type.toLowerCase().replace("acad_proxy_entity", "object of another program"));
        return [];
    }
  }
  for (const block of model.tables.BLOCK_RECORD.entries) block.entities = block.entities.flatMap(drawable);

  const svg = library.dwg_to_svg(model);
  const [left, top, width, height] = /viewBox="([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+)"/.exec(svg)!.slice(1).map(Number) as [number, number, number, number];
  const around = Math.max(width, height) / 100; // lines on the edge of the drawing would be cut in half, or lost
  // Lines are drawn white for a black screen, with a width that may not be seen, and texts are written as they are.
  const drawn = svg.replace(/viewBox="[^"]*"/, `viewBox="${left - around} ${top - around} ${width + 2 * around} ${height + 2 * around}"`).replaceAll("rgb(255,255,255)", "rgb(0,0,0)").replace(/stroke-width="[^"]*"/, `stroke-width="${Math.max(width, height) / 2400}"`)
    .replace(/<g id="([^"]*)"( stroke="([^"]*)") fill="none">/g, (whole, handle: string, stroke: string, color: string) => (filled.has(handle) ? `<g id="${handle}"${stroke} fill="${color}">` : whole))
    .replace(/<g id="(text\d+)"([^>]*)>([^]*?)<\/g>/g, (whole, handle: string, look: string, inner: string) => {
      const [, x, y] = /translate\(([^,]*),([^)]*)\)/.exec(inner) ?? [];
      return turned.has(handle) && x ? `<g id="${handle}"${look} transform="rotate(${turned.get(handle)} ${x} ${y})">${inner}</g>` : whole;
    })
    .replace(/(<text[^>]*>)([\s\S]*?)<\/text>/g, (_, start: string, words: string) => `${start.replace(" x=", ' stroke="none" x=')}${words.replace(/&(?!#?\w+;)/g, "&amp;").replace(/</g, "&lt;")}</text>`);
  return { svg: new TextEncoder().encode(drawn), notes: missing.size ? [`Some parts of ${file.name} are not drawn: ${[...missing].join(", ")}.`] : [] };
}
