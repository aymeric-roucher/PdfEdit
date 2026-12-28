import { UserError } from "../types";

/** An element of an XML file. Names come without their prefix: "cbc:ID" is "ID". */
export interface Xml { name: string; attributes: Record<string, string>; children: Xml[]; text: string }

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (text: string) => text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, code: string) => (code.startsWith("#") ? String.fromCodePoint(code[1]!.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1))) : ENTITIES[code] ?? whole));
const local = (name: string) => name.slice(name.indexOf(":") + 1);

export function parseXml(bytes: Uint8Array): Xml {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : /encoding=["']([\w-]+)/.exec(new TextDecoder("latin1").decode(bytes.subarray(0, 200)))?.[1] ?? "utf-8";
  const source = new TextDecoder(encoding).decode(bytes);
  const top: Xml = { name: "", attributes: {}, children: [], text: "" };
  const open = [top];
  for (const [, , cdata, closing, name, attributes, alone, text] of source.matchAll(/(<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?[^>]*>)|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g)) {
    const parent = open.at(-1)!;
    if (cdata !== undefined) parent.text += cdata;
    else if (text) parent.text += plain(text);
    else if (closing) {
      if (open.length < 2 || parent.name !== local(closing)) throw new UserError("This XML file is damaged: its tags do not match.");
      open.pop();
    } else if (name) {
      const element: Xml = { name: local(name), attributes: {}, children: [], text: "" };
      for (const [, key, double, single] of attributes!.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) element.attributes[local(key!)] = plain(double ?? single!);
      parent.children.push(element);
      if (!alone) open.push(element);
    }
  }
  if (open.length > 1 || !top.children.length) throw new UserError("This XML file is damaged or empty.");
  return top.children[0]!;
}

/** All the elements at the end of a path of names. */
export const all = (from: Xml | undefined, ...path: string[]): Xml[] => path.reduce<Xml[]>((found, name) => found.flatMap(({ children }) => children.filter((child) => child.name === name)), from ? [from] : []);
export const one = (from: Xml | undefined, ...path: string[]): Xml | undefined => all(from, ...path)[0];
export const textOf = (from: Xml | undefined, ...path: string[]): string => one(from, ...path)?.text.trim() ?? "";

export const escapeXml = (text: string): string => text.replace(/[&<>"]/g, (sign) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[sign]!).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
