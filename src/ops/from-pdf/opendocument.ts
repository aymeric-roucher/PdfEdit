import { strToU8, zipSync, type Zippable } from "fflate";
import type { Border, Cell, Paragraph, Picture, Run } from "../../engine/layout";
import { escapeXml, sizeOf } from "./shared";

const SPACES = Object.entries({
  office: "urn:oasis:names:tc:opendocument:xmlns:office:1.0", style: "urn:oasis:names:tc:opendocument:xmlns:style:1.0", text: "urn:oasis:names:tc:opendocument:xmlns:text:1.0", table: "urn:oasis:names:tc:opendocument:xmlns:table:1.0",
  draw: "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0", fo: "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0", svg: "urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0", number: "urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0",
  loext: "urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0", // what LibreOffice adds to the standard
  presentation: "urn:oasis:names:tc:opendocument:xmlns:presentation:1.0", xlink: "http://www.w3.org/1999/xlink", dc: "http://purl.org/dc/elements/1.1/", meta: "urn:oasis:names:tc:opendocument:xmlns:meta:1.0",
}).map(([name, address]) => `xmlns:${name}="${address}"`).join(" ");

export const pt = (points: number): string => `${Math.round(points * 100) / 100}pt`;

/** An XML element. Attributes that are undefined are left out. */
export function xml(name: string, attributes: Record<string, string | number | undefined> = {}, content = ""): string {
  const written = Object.entries(attributes).filter(([, value]) => value !== undefined).map(([key, value]) => ` ${key}="${escapeXml(String(value))}"`).join("");
  return content ? `<${name}${written}>${content}</${name}>` : `<${name}${written}/>`;
}

/** The parts of an OpenDocument file. Equal styles are written once. */
export class Package {
  private readonly names = new Map<string, string>();
  private readonly pictures: Record<string, Uint8Array> = {};
  private readonly media: string[] = [];

  /** The name of an automatic style. */
  style(family: string, properties: string, attributes: Record<string, string | undefined> = {}): string {
    return this.named((name) => xml("style:style", { "style:name": name, "style:family": family, ...attributes }, properties));
  }

  /** The name of any element that has one, like a list style. */
  named(make: (name: string) => string): string {
    const key = make("");
    const name = this.names.get(key) ?? `a${this.names.size + 1}`;
    this.names.set(key, name);
    this.made.set(name, make(name));
    return name;
  }
  private readonly made = new Map<string, string>();

  picture({ bytes, type }: Picture): string {
    const name = `Pictures/${this.media.length + 1}.${type === "image/png" ? "png" : "jpg"}`;
    this.pictures[name] = bytes;
    this.media.push(xml("manifest:file-entry", { "manifest:full-path": name, "manifest:media-type": type }));
    return name;
  }

  zip(kind: "text" | "spreadsheet" | "presentation", body: string, styles: { styles?: string; automatic?: string; master?: string }, title: string, more = ""): Uint8Array {
    const type = `application/vnd.oasis.opendocument.${kind}`;
    const root = (name: string, content: string): Uint8Array => strToU8(`<?xml version="1.0" encoding="UTF-8"?>\n<office:${name} ${SPACES} office:version="1.3">${content}</office:${name}>`);
    const automatic = [...this.made.values()].join("") + more;
    const files: Zippable = {
      mimetype: [strToU8(type), { level: 0 }],
      "content.xml": root("document-content", xml("office:automatic-styles", {}, automatic) + xml("office:body", {}, xml(`office:${kind}`, {}, body))),
      "styles.xml": root("document-styles", xml("office:styles", {}, styles.styles ?? "") + xml("office:automatic-styles", {}, (styles.automatic ?? "") + automatic) + xml("office:master-styles", {}, styles.master ?? "")),
      "meta.xml": root("document-meta", xml("office:meta", {}, xml("dc:title", {}, escapeXml(title)))),
      ...Object.fromEntries(Object.entries(this.pictures).map(([name, bytes]) => [name, [bytes, { level: 0 }]])),
      "META-INF/manifest.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>\n<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">${
        xml("manifest:file-entry", { "manifest:full-path": "/", "manifest:version": "1.3", "manifest:media-type": type })}${["content", "styles", "meta"].map((name) => xml("manifest:file-entry", { "manifest:full-path": `${name}.xml`, "manifest:media-type": "text/xml" })).join("")}${this.media.join("")}</manifest:manifest>`),
    };
    return zipSync(files);
  }

  /** The runs of a paragraph, with their styles. `plain` writes a text without breaks, for the page numbers of headers. */
  runs(paragraph: Paragraph, scale = 1, plain: (text: string) => string = spaced): string {
    return paragraph.runs.map((run) => {
      const style = this.style("text", textProperties(paragraph, run, scale));
      const content = run.text.split(/([\n\t])/).map((piece) => (piece === "\n" ? "<text:line-break/>" : piece === "\t" ? "<text:tab/>" : plain(piece))).join("");
      return xml("text:span", { "text:style-name": style }, run.style.link ? xml("text:a", { "xlink:type": "simple", "xlink:href": run.style.link }, content) : content);
    }).join("");
  }
}

/** Several spaces in a row have to be counted. */
export const spaced = (text: string): string => escapeXml(text).replace(/ {2,}|^ /g, (spaces) => xml("text:s", { "text:c": spaces.length }));

export function fontProperties(style: Pick<Run["style"], "font" | "color" | "bold" | "italic">, size: number): Record<string, string | undefined> {
  const [bold, italic] = [style.bold ? "bold" : "normal", style.italic ? "italic" : "normal"];
  return {
    "fo:font-family": `'${style.font}'`, "style:font-family-asian": `'${style.font}'`, "style:font-family-complex": `'${style.font}'`,
    "fo:font-size": pt(size), "style:font-size-asian": pt(size), "style:font-size-complex": pt(size), "fo:color": style.color,
    "fo:font-weight": bold, "style:font-weight-asian": bold, "style:font-weight-complex": bold, "fo:font-style": italic, "style:font-style-asian": italic, "style:font-style-complex": italic,
  };
}

const textProperties = (paragraph: Paragraph, run: Run, scale: number): string => xml("style:text-properties", {
  ...fontProperties(run.style, sizeOf(paragraph, run) * scale),
  "style:text-underline-style": run.style.underline ? (run.style.underline === "dotted" ? "dotted" : "solid") : "none", "style:text-line-through-style": run.style.strike ? "solid" : undefined, "fo:background-color": run.style.highlight, "fo:letter-spacing": run.style.spacing ? pt(run.style.spacing) : undefined,
  "style:text-position": run.style.rise ? `${run.style.rise > 0 ? "super" : "sub"} 62%` : undefined,
});

export const ALIGN = { left: "start", right: "end", center: "center", justify: "justify" };

export function borderProperties(borders: Cell["borders"]): Record<string, string> {
  const line = (border: Border | undefined): string => (border ? `${pt(Math.max(0.25, border.width))} ${border.dotted ? "dotted" : "solid"} ${border.color}` : "none");
  return { "fo:border-top": line(borders.top), "fo:border-right": line(borders.right), "fo:border-bottom": line(borders.bottom), "fo:border-left": line(borders.left) };
}

/** The cells of a row, and the places that merged cells cover. */
export function rowCells<T extends { column: number; rowSpan: number; columnSpan: number }>(rows: { cells: T[] }[], row: number, columns: number): (T | "covered" | undefined)[] {
  return Array.from({ length: columns }, (_, column) => {
    const own = rows[row]!.cells.find((cell) => cell.column === column);
    if (own) return own;
    const covered = rows.slice(0, row + 1).some(({ cells }, above) => cells.some((cell) => above + cell.rowSpan > row && cell.column <= column && cell.column + cell.columnSpan > column));
    return covered ? "covered" : undefined;
  });
}
