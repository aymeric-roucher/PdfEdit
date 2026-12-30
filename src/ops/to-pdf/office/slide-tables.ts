import { attr, kid, kids, parse } from "./dom";

/** The look of a part of a table. A color is a name of the theme, with a change to it: "accent1 tint 20000". A line is its width, or its rank among the lines of the theme, then its color: "12700 dk1", "#1 dk1", "50800 double dk1". */
type Look = { ink?: string; bold?: true; fill?: string; lines?: Record<string, string> };
type Style = { back?: string; parts: Record<string, Look> };

const around = (line: string): Record<string, string> => ({ left: line, right: line, top: line, bottom: line });
const within = (line: string): Record<string, string> => ({ insideH: line, insideV: line });
const everywhere = (line: string): Record<string, string> => ({ ...around(line), ...within(line) });
const bands = (look: Look): Record<string, Look> => ({ band1H: look, band1V: look });
const sides = (look: Look): Record<string, Look> => ({ firstCol: { bold: true, ...look }, lastCol: { bold: true, ...look } });

/** The styles that PowerPoint knows without their being in the file, as PowerPoint 16 writes them (https://github.com/office-kit/pptx/blob/main/test/fixtures/native/builtin-table-styles.xml): the plain color of each family, its look for a color, and its identifiers for the plain color then for the accents 1 to 6. */
const FAMILIES: [string, (color: string) => Style, string][] = [
  ["tx1", () => ({ parts: { wholeTbl: { ink: "tx1", lines: everywhere("none") } } }), "2D5ABB26-0587-4C30-8999-92F81FD0307C"], // No Style, No Grid
  ["tx1", () => ({ parts: { wholeTbl: { ink: "tx1", lines: everywhere("12700 tx1") } } }), "5940675A-B579-460E-94D1-54222C63F5DA"], // No Style, Table Grid
  ["dk1", (color) => ({ // Themed Style 1
    back: `2 ${color}`,
    parts: {
      wholeTbl: { ink: "dk1", lines: everywhere(`#1 ${color}`) }, band1H: { fill: `${color} alpha 40000` }, band1V: { fill: `${color} alpha 40000`, lines: { top: `#1 ${color}`, bottom: `#1 ${color}` } },
      firstCol: { bold: true, lines: { ...around(`#1 ${color}`), right: `#2 ${color}`, insideH: `#1 ${color}`, insideV: "none" } }, lastCol: { bold: true, lines: { ...around(`#1 ${color}`), left: `#2 ${color}`, insideH: `#1 ${color}`, insideV: "none" } },
      firstRow: { bold: true, ink: "lt1", fill: color, lines: { ...around(`#1 ${color}`), bottom: "#2 lt1", ...within("none") } }, lastRow: { bold: true, fill: "none", lines: { ...around(`#1 ${color}`), top: `#2 ${color}`, bottom: `#2 ${color}`, ...within("none") } },
    },
  }), "- 3C2FFA5D-87B4-456A-9821-1D502468CF0F 284E427A-3D55-4303-BF80-6455036E1DE7 69C7853C-536D-4A76-A0AE-DD22124D55A5 775DCB02-9BB8-47FD-8907-85C794F793BA 35758FB7-9AC5-4552-8A53-C91805E547FA 08FB837D-C827-4EFA-A057-4D05807E0F7C"],
  ["dk1", (color) => ({ // Themed Style 2
    back: `3 ${color}`,
    parts: {
      wholeTbl: { ink: "lt1", lines: { ...around(`#1 ${color} tint 50000`), ...within("none") } }, ...bands({ fill: "lt1 alpha 20000" }), firstCol: { bold: true, lines: { right: "#2 lt1" } }, lastCol: { bold: true, lines: { left: "#2 lt1" } },
      firstRow: { bold: true, fill: "none", lines: { bottom: "#3 lt1" } }, lastRow: { bold: true, fill: "none", lines: { top: "#2 lt1" } }, neCell: { lines: { bottom: "none" } }, seCell: { lines: { left: "none", top: "none" } }, swCell: { lines: { right: "none", top: "none" } },
    },
  }), "- D113A9D2-9D6B-4929-AA2D-F23B5EE8CBE7 18603FDC-E32A-4AB5-989C-0864C3EAD2B8 306799F8-075E-4A3A-A7F6-7FBC6576F1A4 E269D01E-BC32-4049-B463-5C60D7B0CCD2 327F97BB-C833-4FB7-BDE5-3F7075034690 638B1855-1B75-4FBE-930C-398BA8C253C6"],
  ["tx1", (color) => ({ parts: { // Light Style 1
    wholeTbl: { ink: "tx1", lines: { ...everywhere("none"), top: `12700 ${color}`, bottom: `12700 ${color}` } }, ...bands({ fill: `${color} alpha 20000` }), ...sides({}),
    firstRow: { bold: true, fill: "none", lines: { bottom: `12700 ${color}` } }, lastRow: { bold: true, fill: "none", lines: { top: `12700 ${color}` } },
  } }), "9D7B26C5-4107-4FEC-AEDC-1716B250A1EF 3B4B98B0-60AC-42C2-AFA5-B58CD77FA1E5 0E3FDE45-AF77-4B5C-9715-49D594BDF05E C083E6E3-FA7D-4D7B-A595-EF9225AFEA82 D27102A9-8310-4765-A935-A1911B00CA55 5FD0F851-EC5A-4D38-B0AD-8093EC10F338 68D230F3-CF80-4859-8CE7-A43EE81993B5"],
  ["tx1", (color) => ({ parts: { // Light Style 2
    wholeTbl: { ink: "tx1", lines: { ...around(`#1 ${color}`), ...within("none") } }, band1H: { lines: { top: `#1 ${color}`, bottom: `#1 ${color}` } }, band1V: { lines: { left: `#1 ${color}`, right: `#1 ${color}` } }, band2V: { lines: { left: `#1 ${color}`, right: `#1 ${color}` } }, ...sides({}),
    firstRow: { bold: true, ink: "bg1", fill: `#1 ${color}` }, lastRow: { bold: true, lines: { top: `50800 double ${color}` } },
  } }), "7E9639D4-E3E2-4D34-9284-5A2195B3D0D7 69012ECD-51FC-41F1-AA8D-1B2483CD663E 72833802-FEF1-4C79-8D5D-14CF1EAF98D9 F2DE63D5-997A-4646-A377-4702673A728D 17292A2E-F333-43FB-9621-5CBBE7FDCDCB 5A111915-BE36-4E01-A7E5-04B1672EAD32 912C8C85-51F0-491E-9774-3900AFEF0FD7"],
  ["tx1", (color) => ({ parts: { // Light Style 3
    wholeTbl: { ink: "tx1", lines: everywhere(`12700 ${color}`) }, ...bands({ fill: `${color} alpha 20000` }), ...sides({}),
    firstRow: { bold: true, fill: "none", lines: { bottom: `25400 ${color}` } }, lastRow: { bold: true, fill: "none", lines: { top: `50800 double ${color}` } },
  } }), "616DA210-FB5B-4158-B5E0-FEB733F419BA BC89EF96-8CEA-46FF-86C4-4CE0E7609802 5DA37D80-6434-44D0-A028-1B22A696006F 8799B23B-EC83-4686-B30A-512413B5E67A ED083AE6-46FA-4A59-8FB0-9F97EB10719F BDBED569-4797-4DF1-A0F4-6AAB3CD982D8 E8B1032C-EA38-4F05-BA0D-38AFFFC7BED3"],
  ["dk1", (color) => ({ parts: { // Medium Style 1
    wholeTbl: { ink: "dk1", fill: "lt1", lines: { ...everywhere(`12700 ${color}`), insideV: "none" } }, ...bands({ fill: `${color} tint 20000` }), ...sides({}),
    firstRow: { bold: true, ink: "lt1", fill: color }, lastRow: { bold: true, fill: "lt1", lines: { top: `50800 double ${color}` } },
  } }), "793D81CF-94F2-401A-BA57-92F5A7B2D0C5 B301B821-A1FF-4177-AEE7-76D212191A09 9DCAF9ED-07DC-4A11-8D7F-57B35C25682E 1FECB4D8-DB02-4DC6-A0A2-4F2EBAE1DC90 1E171933-4619-4E11-9A3F-F7608DF75F80 FABFCF23-3B69-468F-B69F-88F6DE6A72F2 10A1B5D5-9B99-4C35-A422-299274C87663"],
  ["dk1", (color) => ({ parts: { // Medium Style 2
    wholeTbl: { ink: "dk1", fill: `${color} tint 20000`, lines: everywhere("12700 lt1") }, ...bands({ fill: `${color} tint 40000` }), ...sides({ ink: "lt1", fill: color }),
    firstRow: { bold: true, ink: "lt1", fill: color, lines: { bottom: "38100 lt1" } }, lastRow: { bold: true, ink: "lt1", fill: color, lines: { top: "38100 lt1" } },
  } }), "073A0DAA-6AF3-43AB-8588-CEC1D06C72B9 5C22544A-7EE6-4342-B048-85BDC9FD1C3A 21E4AEA4-8DFA-4A89-87EB-49C32662AFE0 F5AB1C69-6EDB-4FF4-983F-18BD219EF322 00A15C55-8517-42AA-B614-E9B94910E393 7DF18680-E054-41AD-8BC1-D1AEF772440D 93296810-A885-4BE3-A3E7-6D5BEEA58F35"],
  ["dk1", (color) => ({ parts: { // Medium Style 3
    wholeTbl: { ink: "dk1", fill: "lt1", lines: { ...everywhere("none"), top: "25400 dk1", bottom: "25400 dk1" } }, ...bands({ fill: "dk1 tint 20000" }), ...sides({ ink: "lt1", fill: color }),
    firstRow: { bold: true, ink: "lt1", fill: color, lines: { bottom: "25400 dk1" } }, lastRow: { bold: true, fill: "lt1", lines: { top: "50800 double dk1" } }, seCell: { bold: true, ink: "dk1" }, swCell: { bold: true, ink: "dk1" },
  } }), "8EC20E35-A176-4012-BC5E-935CFFF8708E 6E25E649-3F16-4E02-A733-19D2CDBF48F0 85BE263C-DBD7-4A20-BB59-AAB30ACAA65A EB344D84-9AFB-497E-A393-DC336BA19D2E EB9631B5-78F2-41C9-869B-9F39066F8104 74C1A8A3-306A-4EB7-A6B1-4F7E0EB9C5D6 2A488322-F2BA-4B5B-9748-0D474271808F"],
  ["dk1", (color) => ({ parts: { // Medium Style 4
    wholeTbl: { ink: "dk1", fill: `${color} tint 20000`, lines: everywhere(`12700 ${color}`) }, ...bands({ fill: `${color} tint 40000` }), ...sides({}),
    firstRow: { bold: true, fill: `${color} tint 20000` }, lastRow: { bold: true, fill: `${color} tint 20000`, lines: { top: `25400 ${color}` } },
  } }), "D7AC3CCA-C797-4891-BE02-D94E43425B78 69CF1AB2-1976-4502-BF36-3FF5EA218861 8A107856-5554-42FB-B03E-39F5DBC370BA 0505E3EF-67EA-436B-97B2-0124C06EBD24 C4B1156A-380E-4F78-BDF5-A606A8083BF9 22838BEF-8BB2-4498-84A7-C5851F593DF1 16D9F66E-5EB9-4882-86FB-DCBF35E3C3E4"],
  ["dk1", (color) => { // Dark Style 1. Its plain look is white on light gray, which can hardly be read, and PowerPoint 16 does draw it so.
    const [whole, band, last] = color === "dk1" ? ["dk1 tint 20000", "dk1 tint 40000", "dk1 tint 60000"] : [color, `${color} shade 60000`, `${color} shade 40000`];
    const side = color === "dk1" ? last : band;
    return { parts: {
      wholeTbl: { ink: "lt1", fill: whole!, lines: everywhere("none") }, ...bands({ fill: band! }), firstCol: { bold: true, fill: side!, lines: { right: "25400 lt1" } }, lastCol: { bold: true, fill: side!, lines: { left: "25400 lt1" } },
      firstRow: { bold: true, fill: "dk1", lines: { bottom: "25400 lt1" } }, lastRow: { bold: true, fill: last!, lines: { top: "25400 lt1" } }, nwCell: { lines: { right: "none" } }, neCell: { lines: { left: "none" } }, swCell: { lines: { right: "none" } }, seCell: { lines: { left: "none" } },
    } };
  }, "E8034E78-7F5D-4C2E-B375-FC64B27BC917 125E5076-3810-47DD-B79F-674D7AD40C01 37CE84F3-28C3-443E-9E96-99CF82512B78 D03447BB-5D67-496B-8E87-E561075AD55C E929F9F4-4A8F-4326-A1B4-22849713DDAB 8FD4443E-F989-4FC4-A0C8-D5A2AF1F390B AF606853-7671-496A-8E4F-DF71F8EC918B"],
  ["dk1", (color) => ({ parts: { // Dark Style 2, whose first row takes the accent that follows
    wholeTbl: { ink: "dk1", fill: `${color} tint 20000`, lines: everywhere("none") }, ...bands({ fill: `${color} tint 40000` }), ...sides({}),
    firstRow: { bold: true, ink: "lt1", fill: color.replace(/accent(\d)/, (_, accent) => `accent${Number(accent) + 1}`) }, lastRow: { bold: true, fill: `${color} tint 20000`, lines: { top: "50800 double dk1" } },
  } }), "5202B0CA-FC54-4496-8BCA-5EF66A818D29 0660B408-B3CF-4A94-85FC-2B1E0A45F4A2 - 91EBBBCC-DAD2-459C-BE2E-F6DE35CF9A28 - 46F890A9-2807-4EBB-B81D-B2AA78EC7F39"],
];

const color = (words: string): string => {
  const [name, change, by] = words.split(" ");
  return `<a:schemeClr val="${name}">${change ? `<a:${change} val="${by}"/>` : ""}</a:schemeClr>`;
};
const ranked = (tag: string, words: string): string => words.replace(/^#?(\d) (.*)$/, (_, rank: string, rest: string) => `<a:${tag} idx="${rank}">${color(rest)}</a:${tag}>`);
function line(words: string): string {
  if (words === "none") return "<a:ln><a:noFill/></a:ln>";
  if (words.startsWith("#")) return ranked("lnRef", words);
  const [, width, kind, rest] = /^(\d+) (double )?(.*)$/.exec(words)!;
  return `<a:ln w="${width}" cmpd="${kind ? "dbl" : "sng"}"><a:solidFill>${color(rest!)}</a:solidFill></a:ln>`;
}
const fill = (words: string): string => (words.startsWith("#") ? ranked("fillRef", words) : `<a:fill>${words === "none" ? "<a:noFill/>" : `<a:solidFill>${color(words)}</a:solidFill>`}</a:fill>`);
const text = ({ ink, bold }: Look): string => (ink || bold ? `<a:tcTxStyle${bold ? ' b="on"' : ""}>${ink ? `<a:fontRef idx="minor"/>${color(ink)}` : ""}</a:tcTxStyle>` : "");
const written = ({ back, parts }: Style, id: string): string => `<a:tblStyle styleId="{${id}}">${back ? `<a:tblBg>${ranked("fillRef", back)}</a:tblBg>` : ""}${Object.entries(parts).map(([part, look]) =>
  `<a:${part}>${text(look)}<a:tcStyle><a:tcBdr>${Object.entries(look.lines ?? {}).map(([side, words]) => `<a:${side}>${line(words)}</a:${side}>`).join("")}</a:tcBdr>${look.fill ? fill(look.fill) : ""}</a:tcStyle></a:${part}>`).join("")}</a:tblStyle>`;
const known = (): string => FAMILIES.flatMap(([plain, look, ids]) => ids.split(" ").flatMap((id, accent) => (id === "-" ? [] : [written(look(accent ? `accent${accent}` : plain), id)]))).join("");

/** The library knows the styles of its own list by looks that are not all right, and only when the file has a list too: here are the styles of the file, then those of PowerPoint. */
export function withKnownStyles(xml: string | undefined): string {
  const list = (styles: string): Element => parse(new TextEncoder().encode(`<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${styles}</a:tblStyleLst>`));
  const root = xml ? parse(new TextEncoder().encode(xml)) : list("");
  root.append(...list(known()).children);
  for (const style of kids(root)) settle(style);
  return doubled(new XMLSerializer().serializeToString(root));
}

const CORNERS = [["nwCell", "firstRow", "firstCol"], ["neCell", "firstRow", "lastCol"], ["swCell", "lastRow", "firstCol"], ["seCell", "lastRow", "lastCol"]] as const;
/** The library draws the first and last columns over the first and last rows, while PowerPoint does the reverse: the corners say the look of their row. It also takes the text from one part only: each part that says something of its text says its color. */
function settle(style: Element): void {
  const make = (name: string, ...children: (Element | undefined)[]): Element => {
    const made = style.ownerDocument.createElementNS(style.namespaceURI, `a:${name}`);
    made.append(...children.flatMap((child) => (child ? [child.cloneNode(true)] : [])));
    return made;
  };
  for (const part of kids(style)) kid(part, "tcStyle", "fillRef")?.replaceWith(make("fill", kid(part, "tcStyle", "fillRef"))); // the only place where the library looks for it
  const ink = (part: string): Element | undefined => kids(kid(style, part, "tcTxStyle")).find(({ localName }) => localName.endsWith("Clr"));
  const paint = (part: string): Element | undefined => kids(kid(style, part, "tcStyle")).find(({ localName }) => localName === "fill");
  const corners = CORNERS.filter(([, row]) => kid(style, row)).map(([corner, row, column]) => {
    const words = make("tcTxStyle", ...kids(kid(style, row, "tcTxStyle")).filter(({ localName }) => /^font/.test(localName)), ink(corner) ?? ink(row) ?? ink(column) ?? ink("wholeTbl"));
    const bold = [corner, row, column].map((part) => attr(kid(style, part, "tcTxStyle"), "b")).find(Boolean);
    if (bold) words.setAttribute("b", bold);
    const own = kids(kid(style, corner, "tcStyle", "tcBdr"));
    const lines = make("tcBdr", ...kids(kid(style, row, "tcStyle", "tcBdr")).filter(({ localName }) => !own.some((line) => line.localName === localName)), ...own);
    return make(corner, words, make("tcStyle", lines, paint(corner) ?? paint(row)));
  });
  for (const made of corners) { kid(style, made.localName)?.remove(); style.append(made); }
  const usual = ink("wholeTbl");
  if (usual) for (const part of kids(style)) if (kid(part, "tcTxStyle") && !ink(part.localName)) kid(part, "tcTxStyle")!.append(usual.cloneNode(true));
}

/** The library draws a double line as one: it gets a width of whole pixels and a little more, which says what it is. */
export const doubled = (xml: string): string => xml.replace(/<a:ln[LRTB]?\b[^>]*\bcmpd="dbl"[^>]*>/g, (line) => line.replace(/\bw="(\d+)"/, (_, width: string) => `w="${Math.max(3, Math.round(Number(width) / 9525)) * 9525 + 67}"`));
export const DOUBLE = /(\d\.0070\d*px) \w+/;
