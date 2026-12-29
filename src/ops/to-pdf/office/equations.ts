import { attr, kid, kids, number } from "./dom";
import { escape } from "./flow";

const span = (css: string, inner: string): string => `<span style="${css}">${inner}</span>`;
const column = (align: string, inner: string): string => span(`display:inline-block;vertical-align:${align};text-align:center;text-indent:0;line-height:1.15`, inner);
const row = (inner: string, css = ""): string => span(`display:block;${css}`, inner);
/** Signs beside something high are as high as it. */
const isHigh = (html: string): boolean => /display:(block|inline-table)/.test(html);
const beside = (sign: string, html: string): string => (isHigh(html) ? span("font-size:2em;line-height:0;vertical-align:-.2em", escape(sign)) : escape(sign));

const fraction = (top: string, bottom: string): string => column("middle", row(top, "padding:0 .2em;border-bottom:.06em solid") + row(bottom, "padding:0 .2em"));
const root = (inner: string, degree = ""): string => (degree && span("font-size:.6em;vertical-align:.6em", degree)) + beside("√", inner) + span(`display:inline-block;${isHigh(inner) ? "vertical-align:middle;" : ""}text-indent:0;border-top:.06em solid;padding:0 .1em`, inner);
const raised = (html: string, isOverHigh = false): string => span(`font-size:.7em;vertical-align:${isOverHigh ? 1.3 : 0.5}em;line-height:0`, html);
const large = (sign: string): string => span("font-size:1.5em;line-height:0;vertical-align:-.15em", escape(sign));
const lowered = (html: string): string => span("font-size:.7em;vertical-align:-.25em;line-height:0", html);
const scripts = (base: string, below: string, above: string): string => base + (below && above ? column("middle", row(span("font-size:.7em", above)) + row(span("font-size:.7em", below))) : below ? lowered(below) : above ? raised(above, isHigh(base)) : "");
const stacked = (base: string, below: string, above: string): string => column("middle", (above && row(above, "font-size:.7em")) + row(base) + (below && row(below, "font-size:.7em")));
const fenced = (open: string, inner: string, close: string): string => beside(open, inner) + inner + beside(close, inner);
const table = (rows: string[][]): string => `<table style="display:inline-table;vertical-align:middle;border-collapse:collapse;text-indent:0">${rows.map((cells) => `<tr>${cells.map((cell) => `<td style="padding:0 .4em;text-align:center">${cell}</td>`).join("")}</tr>`).join("")}</table>`;

/** Variables lean, figures and signs stand, and the signs between two sides have some room. */
const letters = (text: string, leans: boolean): string => text.split(/([=<>≤≥≠≈≡±×÷∈→⇒+−]|(?<=\S\s*)-)/).map((part, index) => {
  if (index % 2) return span("margin:0 .22em", escape(part === "-" ? "−" : part));
  return part.split(/(\p{L}+)/u).map((piece, at) => (at % 2 && leans ? `<i>${escape(piece)}</i>` : escape(piece))).join("");
}).join("");

/** An equation of a Word file, as it is written by hand. */
export function wordEquation(element: Element): string {
  const inner = (name: string): string => { const found = kid(element, name); return found ? wordEquation(found) : ""; };
  const all = (from: Element): string => kids(from).filter(({ localName }) => !localName.endsWith("Pr")).map(wordEquation).join("");
  const said = (name: string, usual: string, ...path: string[]): string => { const found = kid(element, ...path, name); return found ? attr(found, "val") ?? "" : usual; };
  switch (element.localName) {
    case "r": return letters(kids(element, "t").map(({ textContent }) => textContent).join(""), !/^[pb]$/.test(attr(kid(element, "rPr", "sty"), "val") ?? "") && !kid(element, "rPr", "nor"));
    case "f": return said("type", "bar", "fPr") === "lin" ? `${inner("num")}/${inner("den")}` : fraction(inner("num"), inner("den"));
    case "rad": return root(inner("e"), inner("deg"));
    case "sSup": case "sSub": case "sSubSup": return scripts(inner("e"), inner("sub"), inner("sup"));
    case "sPre": return scripts("", inner("sub"), inner("sup")) + inner("e");
    case "d": return fenced(said("begChr", "(", "dPr"), kids(element, "e").map(wordEquation).join(escape(said("sepChr", "|", "dPr"))), said("endChr", ")", "dPr"));
    case "nary": {
      const sign = large(said("chr", "∫", "naryPr"));
      return (said("limLoc", /[∫∬∭∮]/.test(sign) ? "subSup" : "undOvr", "naryPr") === "undOvr" ? stacked(sign, inner("sub"), inner("sup")) : scripts(sign, inner("sub"), inner("sup"))) + inner("e");
    }
    case "func": return `${inner("fName")}\u2009${inner("e")}`;
    case "limLow": return stacked(inner("e"), inner("lim"), "");
    case "limUpp": return stacked(inner("e"), "", inner("lim"));
    case "acc": return `${inner("e")}${escape(said("chr", "\u0302", "accPr"))}`;
    case "bar": return span(`text-decoration:${said("pos", "bot", "barPr") === "top" ? "overline" : "underline"}`, inner("e"));
    case "m": return table(kids(element, "mr").map((line) => kids(line, "e").map(wordEquation)));
    case "eqArr": return table(kids(element, "e").map((line) => [wordEquation(line)]));
    default: return all(element);
  }
}

/** An equation in MathML. */
export function mathEquation(element: Element): string {
  const parts = kids(element);
  const at = (index: number): string => (parts[index] ? mathEquation(parts[index]) : "");
  const text = (element.textContent ?? "").trim();
  switch (element.localName) {
    case "mi": return letters(text, [...text].length === 1 && attr(element, "mathvariant") !== "normal");
    case "mo": return /^[∑∏∫∬∭∮⋃⋂]$/.test(text) ? large(text) : letters(text, false);
    case "mn": case "ms": return letters(text, false);
    case "mtext": return escape(element.textContent!);
    case "mspace": return number(attr(element, "width")) >= 1 ? "\u2003" : "\u2009";
    case "mfrac": return fraction(at(0), at(1));
    case "msqrt": return root(parts.map(mathEquation).join(""));
    case "mroot": return root(at(0), at(1));
    case "msup": return scripts(at(0), "", at(1));
    case "msub": return scripts(at(0), at(1), "");
    case "msubsup": return scripts(at(0), at(1), at(2));
    case "munder": return stacked(at(0), at(1), "");
    case "mover": return stacked(at(0), "", at(1));
    case "munderover": return stacked(at(0), at(1), at(2));
    case "mfenced": return fenced(attr(element, "open") ?? "(", parts.map(mathEquation).join(attr(element, "separators") ?? ", "), attr(element, "close") ?? ")");
    case "mtable": return table(parts.map((line) => kids(line).map(mathEquation)));
    case "annotation": case "annotation-xml": case "mphantom": return "";
    default: {
      const inner = parts.map(mathEquation);
      const whole = inner.join("");
      return parts.map((part, index) => (part.localName === "mo" && /^[()[\]{}|]$/.test(part.textContent!.trim()) ? beside(part.textContent!.trim(), whole) : inner[index])).join("");
    }
  }
}
