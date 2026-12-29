import { UserError, type InputFile } from "../../../types";
import { emfToSvg } from "./emf";
import { unzip } from "../unzip";

/** The files inside an Office document. Names are found whatever their case. */
export class Package {
  private readonly parts: Map<string, Uint8Array>;
  constructor(file: InputFile) {
    const [first, second] = file.bytes;
    if (first === 0xd0 && second === 0xcf) throw new UserError(`${file.name} is protected with a password, or was saved in an old format under a new name. Open it, take the password off, then save it again.`);
    if (first !== 0x50 || second !== 0x4b) throw new UserError(`${file.name} is damaged, or is not what its extension says.`);
    this.parts = new Map(Object.entries(unzip(file)).map(([name, bytes]) => [name.replace(/\\/g, "/").toLowerCase(), bytes]));
  }
  bytes(name: string): Uint8Array | undefined { return this.parts.get(name.toLowerCase()); }
  xml(name: string): Element | undefined {
    const bytes = this.bytes(name);
    return bytes && parse(bytes);
  }
  names(pattern: RegExp): string[] { return [...this.parts.keys()].filter((name) => pattern.test(name)); }
  has(pattern: RegExp): boolean { return this.names(pattern).length > 0; }

  /** What a part points to: pictures, links, headers... */
  links(name: string): Map<string, { target: string; type: string }> {
    const folder = name.includes("/") ? name.slice(0, name.lastIndexOf("/") + 1) : "";
    const list = this.xml(`${folder}_rels/${name.slice(folder.length)}.rels`);
    return new Map(kids(list).map((link) => {
      const target = attr(link, "Target") ?? "";
      const path = attr(link, "TargetMode") === "External" ? target : decodeURIComponent(new URL(target, `file:///${folder}`).pathname.slice(1));
      return [attr(link, "Id")!, { target: path, type: attr(link, "Type")!.split("/").at(-1)! }];
    }));
  }
}

export function parse(bytes: Uint8Array): Element {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  const root = new DOMParser().parseFromString(new TextDecoder(utf16 ? "utf-16le" : "utf-8").decode(bytes), "text/xml").documentElement;
  if (root.getElementsByTagName("parsererror").length) throw new UserError("This document is damaged: a part of it cannot be read.");
  return root;
}

export const kids = (from: Element | undefined | null, name?: string): Element[] => (from ? [...from.children].filter((child) => !name || child.localName === name) : []);
/** The first element at the end of a path of names. */
export const kid = (from: Element | undefined | null, ...path: string[]): Element | undefined => path.reduce<Element | undefined>((at, name) => at && [...at.children].find((child) => child.localName === name), from ?? undefined);
/** The first element with this name, at any depth. */
export const inside = (from: Element | undefined | null, name: string): Element | undefined => from?.getElementsByTagNameNS("*", name)[0];
export const attr = (from: Element | undefined | null, name: string): string | undefined => (from ? [...from.attributes].find(({ localName }) => localName === name)?.value : undefined);
export const attributes = (from: Element | undefined): Record<string, string> => Object.fromEntries([...(from?.attributes ?? [])].map(({ localName, value }) => [localName, value]));
export const number = (value: string | undefined): number => Number.parseFloat(value ?? "0") || 0;

const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", jfif: "image/jpeg", gif: "image/gif", bmp: "image/bmp", dib: "image/bmp", webp: "image/webp", svg: "image/svg+xml" };

const svgUrl = (bytes: Uint8Array): string => `data:image/svg+xml;base64,${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))}`;

/** The address of a picture that the browser can show, or nothing for old drawings such as WMF. */
export function pictureUrl(name: string, bytes: Uint8Array): string | undefined {
  const drawing = emfToSvg(bytes);
  if (drawing) return svgUrl(new TextEncoder().encode(drawing));
  const type = bytes[0] === 0x89 ? "image/png" : bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : TYPES[name.split(".").at(-1)!.toLowerCase()];
  if (!type) return undefined;
  if (type === "image/svg+xml") return svgUrl(bytes);
  return URL.createObjectURL(new Blob([bytes.slice()], { type }));
}
