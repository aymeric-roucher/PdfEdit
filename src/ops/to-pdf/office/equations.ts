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
const stacked = (base: string, below: string, above: string): string => column("middle", (above && row(above, "font-size:.7em")) + row(base) + (below && row(below, "font-size:.7em;padding-top:.25em")));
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

const GREEK = "alpha α beta β gamma γ delta δ epsilon ϵ varepsilon ε zeta ζ eta η theta θ vartheta ϑ iota ι kappa κ lambda λ mu μ nu ν xi ξ pi π rho ρ sigma σ varsigma ς tau τ upsilon υ phi ϕ varphi φ chi χ psi ψ omega ω Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Upsilon Υ Phi Φ Psi Ψ Omega Ω";
const SIGNS = "times × div ÷ pm ± mp ∓ cdot ⋅ ast ∗ circ ∘ leq ≤ le ≤ geq ≥ ge ≥ neq ≠ ne ≠ approx ≈ equiv ≡ sim ∼ simeq ≃ propto ∝ ll ≪ gg ≫ in ∈ notin ∉ subset ⊂ subseteq ⊆ supset ⊃ cup ∪ cap ∩ setminus ∖ emptyset ∅ forall ∀ exists ∃ neg ¬ land ∧ wedge ∧ lor ∨ vee ∨ oplus ⊕ otimes ⊗ to → rightarrow → leftarrow ← leftrightarrow ↔ Rightarrow ⇒ Leftarrow ⇐ Leftrightarrow ⇔ implies ⇒ iff ⇔ mapsto ↦ infty ∞ partial ∂ nabla ∇ hbar ℏ ell ℓ Re ℜ Im ℑ ldots … dots … cdots ⋯ vdots ⋮ ddots ⋱ prime ′ perp ⊥ parallel ∥ mid ∣ angle ∠ degree ° langle ⟨ rangle ⟩ lfloor ⌊ rfloor ⌋ lceil ⌈ rceil ⌉ vert | lvert | rvert | quad \u2003 qquad \u2003\u2003";
const LARGE = "sum ∑ prod ∏ int ∫ iint ∬ iiint ∭ oint ∮ bigcup ⋃ bigcap ⋂";
const ACCENTS = "hat \u0302 widehat \u0302 bar \u0304 tilde \u0303 dot \u0307 ddot \u0308";
const pairs = (words: string): Map<string, string> => new Map(words.match(/\S+ [^ ]+/g)!.map((pair) => pair.split(" ") as [string, string]));
const [greek, signs, largeOnes, accents] = [GREEK, SIGNS, LARGE, ACCENTS].map(pairs) as [Map<string, string>, Map<string, string>, Map<string, string>, Map<string, string>];
const NAMES = /^(sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|log|ln|lg|exp|lim|max|min|sup|inf|det|dim|ker|gcd|deg|arg|Pr)$/;
const BLANKS: Record<string, string> = { "\\,": "\u2009", "\\:": "\u2005", "\\;": "\u2005", "\\!": "", "\\ ": " ", "~": "\u00a0" };

/** An equation in the language of TeX, on its own line or in the text, or nothing when it holds something not known here. */
export function texEquation(source: string, isAlone: boolean): string | undefined {
  const marks = source.match(/\\[a-zA-Z]+|\\[^]|\s+|\d+(?:[.,]\d+)*|[^]/gu) ?? [];
  let at = 0;
  let isKnown = true;
  const skip = (): void => { while (/^\s/.test(marks[at] ?? "")) at++; };
  /** The words in braces as they are written, for a name or a text. */
  const words = (): string => {
    skip();
    if (marks[at++] !== "{") { isKnown = false; return ""; }
    const from = at;
    while (at < marks.length && marks[at] !== "}") at++;
    const said = marks.slice(from, at++).join("");
    if (/[\\{$]/.test(said)) isKnown = false;
    return escape(said);
  };
  const delimiter = (): string => { skip(); const mark = marks[at++] ?? ""; return mark === "." ? "" : signs.get(mark.slice(1)) ?? mark.replace(/^\\(?=[{}|])/, ""); };
  function one(hasLeft: boolean): string {
    skip();
    const mark = marks[at++];
    if (mark === undefined || mark === "}" || mark === "&" || mark === "%" || mark === "#") { isKnown = false; return ""; }
    if (mark === "{") { const inner = several("}"); at++; return inner; }
    if (BLANKS[mark] !== undefined) return BLANKS[mark];
    if (mark === "'") return "′";
    if (mark === ",") return ",\u2009";
    if (/^\\[{}%$&#_]$/.test(mark)) return escape(mark[1]!);
    const name = mark.startsWith("\\") ? mark.slice(1) : undefined;
    const sign = name ? signs.get(name) : mark === "-" ? "−" : /^\p{L}/u.test(mark) ? undefined : mark;
    if (sign) return hasLeft ? letters(sign, false) : escape(sign);
    if (!name) return letters(mark, true);
    if (greek.has(name)) return letters(greek.get(name)!, /^[a-z]/.test(name));
    if (largeOnes.has(name)) return large(largeOnes.get(name)!);
    if (accents.has(name)) return one(false).replace(/(?=(?:<\/\w+>)*$)/, accents.get(name)!);
    if (NAMES.test(name)) return `${name}\u2009`;
    if (/^[dt]?frac$/.test(name)) { const top = one(false); return fraction(top, one(false)); }
    if (name === "sqrt") {
      skip();
      const degree = marks[at] === "[" ? (at++, several("]")) : "";
      if (degree) at++;
      return root(one(false), degree);
    }
    if (name === "vec") return span("position:relative", one(false) + span("position:absolute;left:0;top:-.9em;font-size:.7em", "→"));
    if (name === "overline") return span("text-decoration:overline", one(false));
    if (/^(text|mathrm|operatorname)$/.test(name)) return words();
    if (/^(mathbf|textbf|boldsymbol)$/.test(name)) return span("font-weight:700", words());
    if (name === "left") {
      const open = delimiter();
      const inner = several("\\right");
      at++;
      return fenced(open, inner, delimiter());
    }
    isKnown = false;
    return "";
  }
  /** What stands before a mark, which is not taken. */
  function several(end: string | undefined): string {
    let made = "";
    let hasLeft = false;
    for (skip(); isKnown && at < marks.length && marks[at] !== end; skip()) {
      const start = marks[at]!;
      const base = /^[_^]$/.test(start) ? "" : one(hasLeft);
      const around: Record<string, string> = { _: "", "^": "" };
      for (skip(); /^[_^]$/.test(marks[at] ?? ""); skip()) { const place = marks[at++]!; around[place] += one(false); }
      const isStacked = isAlone && /^\\(sum|prod|bigcup|bigcap|lim|max|min|sup|inf)$/.test(start);
      made += isStacked && (around._ || around["^"]) ? `${stacked(base, around._!, around["^"]!)}\u2009` : scripts(base, around._!, around["^"]!);
      hasLeft = !/^([=<>+\-(,[]|\\(times|pm|leq?|geq?|neq?|approx|cdot|to|in))$/.test(start);
    }
    if (end !== undefined && marks[at] !== end) isKnown = false;
    return made;
  }
  const made = several(undefined);
  return isKnown ? made : undefined;
}
