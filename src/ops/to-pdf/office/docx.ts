import { marginsOf, type Paper } from "../../../engine/html";
import { UserError, type InputFile } from "../../../types";
import { chart } from "./chart";
import { contrast, drawnColor, themeOf } from "./color";
import { attr, attributes, inside, kid, kids, number, Package, pictureUrl } from "./dom";
import { RULE, equalColumns, escape, inColumns, lineHeight, numbered, PAGE, PAGES, signs, type Column, type Flow, type Running, type Section } from "./flow";

type Attributes = Record<string, string>;
/** Paragraph or run settings, the last word on each. */
type Props = Map<string, { own: Attributes; element: Element }>;
interface Style { type: string; basedOn?: string; element: Element; name: string }
interface Level { element: Element; start: number; format: string; text: string }
interface Edge { css: string; width: number }

const twips = (value: string | undefined): number => number(value) / 20;
const emus = (value: string | undefined): number => number(value) / 12700;
const isOn = (prop: { own: Attributes } | undefined): boolean => prop !== undefined && !/^(0|false|off|none)$/.test(prop.own.val ?? "1");
const HIGHLIGHTS: Record<string, string> = { yellow: "#ff0", green: "#0f0", cyan: "#0ff", magenta: "#f0f", blue: "#00f", red: "#f00", darkBlue: "#000080", darkCyan: "#008080", darkGreen: "#008000", darkMagenta: "#800080", darkRed: "#800000", darkYellow: "#808000", darkGray: "#808080", lightGray: "#c0c0c0", black: "#000", white: "#fff" };
/** Read a Word document as pages for the browser to lay out. */
export function docx(file: InputFile): Flow {
  const pack = new Package(file);
  const main = [...pack.links("").values()].find(({ type }) => type === "officeDocument")?.target ?? "word/document.xml";
  const root = pack.xml(main);
  if (!kid(root, "body")) throw new UserError(`${file.name} is damaged: its text is missing.`);
  const links = pack.links(main);
  const part = (type: string): Element | undefined => { const name = [...links.values()].find((link) => link.type === type)?.target; return name ? pack.xml(name) : undefined; };
  const notes = new Set<string>();
  const themeRoot = part("theme");
  const theme = themeOf(themeRoot);
  const settings = part("settings");
  const stylesRoot = part("styles");
  const mode = number(attr(kids(kid(settings, "compat"), "compatSetting").find((one) => attr(one, "name") === "compatibilityMode"), "val"));
  const tabStep = twips(attr(kid(settings, "defaultTabStop"), "val") ?? "720");

  // Styles

  const styles = new Map<string, Style>(kids(stylesRoot, "style").map((element) => [attr(element, "styleId")!, { type: attr(element, "type") ?? "paragraph", basedOn: attr(kid(element, "basedOn"), "val"), element, name: (attr(kid(element, "name"), "val") ?? "").toLowerCase() }]));
  const usual = (type: string): string | undefined => kids(stylesRoot, "style").filter((style) => attr(style, "type") === type && /^(1|true)$/.test(attr(style, "default") ?? "")).map((style) => attr(style, "styleId")!)[0];
  const [usualParagraph, usualTable] = [usual("paragraph"), usual("table")];
  const chain = (id: string | undefined): Style[] => {
    const found: Style[] = [];
    for (let style = styles.get(id ?? ""); style && !found.includes(style); style = styles.get(style.basedOn ?? "")) found.unshift(style);
    return found;
  };
  const merge = (...layers: (Element | undefined)[]): Props => {
    const props: Props = new Map();
    for (const layer of layers) for (const element of kids(layer)) {
      const own = attributes(element);
      const before = /^(ind|spacing|rFonts)$/.test(element.localName) ? { ...props.get(element.localName)?.own } : {};
      if ("firstLine" in own) delete before.hanging;
      if ("hanging" in own) delete before.firstLine;
      for (const kind of ["ascii", "hAnsi", "cs", "eastAsia"]) if (kind in own) delete before[kind === "cs" ? "cstheme" : `${kind}Theme`];
      props.set(element.localName, { own: { ...before, ...own }, element });
    }
    return props;
  };
  const defaults = kid(stylesRoot, "docDefaults");
  const [paragraphDefaults, runDefaults] = [kid(defaults, "pPrDefault", "pPr"), kid(defaults, "rPrDefault", "rPr")];
  const themeFont = (name: string): string => attr(kid(themeRoot, "themeElements", "fontScheme", name.startsWith("major") ? "majorFont" : "minorFont", /Bidi$/.test(name) ? "cs" : "latin"), "typeface") || "Calibri";

  const fontOf = (props: Props, complex = false): string => {
    const own = props.get("rFonts")?.own ?? {};
    const theme = complex ? own.cstheme : own.asciiTheme ?? own.hAnsiTheme;
    return theme ? themeFont(theme) : (complex ? own.cs : own.ascii ?? own.hAnsi) ?? "Times New Roman";
  };
  const shade = (own: Attributes | undefined): string | undefined => {
    if (!own || own.val === "nil") return undefined;
    if (own.val === "solid" && own.color !== "auto") return `#${own.color}`;
    return own.fill && own.fill !== "auto" ? `#${own.fill}` : undefined;
  };
  function runCss(props: Props): string {
    const complex = isOn(props.get("rtl"));
    const size = number(props.get(complex ? "szCs" : "sz")?.own.val ?? props.get("sz")?.own.val ?? "20") / 2;
    const css = [`font-family:'${fontOf(props, complex).replace(/['";<>]/g, "")}'`, `font-size:${size}pt`];
    css.push(`font-weight:${isOn(props.get(complex && props.has("bCs") ? "bCs" : "b")) ? 700 : 400}`, `font-style:${isOn(props.get(complex && props.has("iCs") ? "iCs" : "i")) ? "italic" : "normal"}`);
    const color = props.get("color")?.own.val;
    if (color && color !== "auto") css.push(`color:#${color}`);
    const line = props.get("u")?.own.val ?? "";
    const lines = [isOn(props.get("u")) && "underline", (isOn(props.get("strike")) || isOn(props.get("dstrike"))) && "line-through"].filter(Boolean);
    if (lines.length) css.push(`text-decoration:${lines.join(" ")}${/^dotted/.test(line) ? " dotted" : /dash/i.test(line) ? " dashed" : ""}`);
    const back = HIGHLIGHTS[props.get("highlight")?.own.val ?? ""] ?? shade(props.get("shd")?.own);
    if (back) css.push(`background:${back}`, ...(css.some((rule) => rule.startsWith("color:")) ? [] : [`color:${contrast(back)}`]));
    const place = props.get("vertAlign")?.own.val;
    if (place === "superscript" || place === "subscript") css.push(`font-size:${size * 0.65}pt`, `vertical-align:${place === "superscript" ? size * 0.33 : -size * 0.14}pt`, "line-height:0");
    else if (props.has("position")) css.push(`vertical-align:${number(props.get("position")!.own.val) / 2}pt`);
    if (isOn(props.get("caps"))) css.push("text-transform:uppercase");
    if (isOn(props.get("smallCaps"))) css.push("text-transform:uppercase", `font-size:${size * 0.8}pt`);
    if (props.has("spacing")) css.push(`letter-spacing:${twips(props.get("spacing")!.own.val)}pt`);
    return css.join(";");
  }

  // Lists

  const numbering = part("numbering");
  const abstracts = new Map(kids(numbering, "abstractNum").map((element) => [attr(element, "abstractNumId")!, element]));
  const lists = new Map<string, { key: string; levels: Map<number, Level> }>();
  for (const one of kids(numbering, "num")) {
    let abstract = abstracts.get(attr(kid(one, "abstractNumId"), "val")!);
    const linked = attr(kid(abstract, "numStyleLink"), "val");
    if (linked) abstract = [...abstracts.values()].find((other) => attr(kid(other, "styleLink"), "val") === linked) ?? abstract;
    const levels = new Map<number, Level>();
    const changes = kids(one, "lvlOverride");
    for (const element of [...kids(abstract, "lvl"), ...changes.flatMap((change) => kids(change, "lvl"))]) {
      levels.set(number(attr(element, "ilvl")), { element, start: number(attr(kid(element, "start"), "val") ?? "1"), format: attr(kid(element, "numFmt"), "val") ?? "decimal", text: attr(kid(element, "lvlText"), "val") ?? "" });
    }
    const id = attr(one, "numId")!;
    const restarts = changes.filter((change) => kid(change, "startOverride"));
    for (const change of restarts) { const level = levels.get(number(attr(change, "ilvl"))); if (level) level.start = number(attr(kid(change, "startOverride"), "val")); }
    lists.set(id, { key: restarts.length ? `own ${id}` : attr(abstract, "abstractNumId") ?? id, levels });
  }
  const counts = new Map<string, number[]>();
  function marker(list: { key: string; levels: Map<number, Level> }, depth: number): string {
    const level = list.levels.get(depth)!;
    const count = counts.get(list.key) ?? [];
    counts.set(list.key, count);
    count[depth] = (count[depth] ?? level.start - 1) + 1;
    count.length = depth + 1;
    if (level.format === "bullet") return signs(level.text, attr(kid(level.element, "rPr", "rFonts"), "ascii"));
    return level.text.replace(/%(\d)/g, (_, digit: string) => {
      const at = Number(digit) - 1;
      const other = list.levels.get(at);
      return numbered(count[at] ?? other?.start ?? 1, kid(level.element, "isLgl") ? "decimal" : other?.format);
    });
  }

  // Text

  interface Story { links: ReturnType<Package["links"]>; paper: Paper; header?: boolean; loose: string[] } // `loose` is placed on the sheet, not in the header
  let story: Story;
  interface Field { code: string; shown: boolean; replaced: boolean; link?: string }
  const fields: Field[] = [];
  const called: { id: string; kind: "footnote" | "endnote"; label: string }[] = [];
  let noteLabel = "";
  let pendingBreak = false;

  const linkOf = (code: string): string | undefined => {
    const [, address, anchor] = /HYPERLINK\s+(?:"([^"]*)")?\s*(?:\\l\s+"([^"]*)")?/i.exec(code) ?? [];
    return address ? address + (anchor ? `#${anchor}` : "") : anchor ? `#${anchor}` : undefined;
  };
  const fieldMark = (code: string): string | undefined => (/^\s*PAGE\b/i.test(code) ? PAGE : /^\s*(NUMPAGES|SECTIONPAGES)\b/i.test(code) ? PAGES : undefined);

  interface Line { base: (Element | undefined)[]; css?: string; before: string; indent: number; width: number; tabs: boolean } // a paragraph being written
  function run(element: Element, line: Line, link?: string): string {
    const own = kid(element, "rPr");
    const props = merge(...line.base, ...chain(attr(kid(own, "rStyle"), "val")).map((style) => kid(style.element, "rPr")), own);
    if (isOn(props.get("vanish")) || props.has("del")) return "";
    const css = runCss(props);
    const font = fontOf(props);
    let html = "";
    const put = (text: string): void => { html += text; if (text) line.css ??= css; };
    for (const child of element.children) {
      const field = fields.at(-1);
      if (child.localName === "fldChar") {
        const kind = attr(child, "fldCharType");
        if (kind === "begin") fields.push({ code: "", shown: false, replaced: false });
        else if (field) {
          if (!field.shown) {
            const mark = fieldMark(field.code);
            if (mark) { put(mark); field.replaced = true; }
            field.link = linkOf(field.code);
            field.shown = true;
          }
          if (kind === "end") fields.pop();
        }
        continue;
      }
      if (child.localName === "instrText") { if (field) field.code += child.textContent; continue; }
      if (fields.some((one) => !one.shown || one.replaced)) continue;
      switch (child.localName) {
        case "t": put(escape(signs(child.textContent!, font))); break;
        case "tab": case "ptab": line.tabs = true; put(`<span class="pdf-tab"></span>`); break;
        case "br": {
          const kind = attr(child, "type");
          put(kind === "page" || kind === "column" ? "\u0000" : "<br>");
          break;
        }
        case "cr": put("<br>"); break;
        case "noBreakHyphen": put("\u2011"); break;
        case "softHyphen": put("\u00ad"); break;
        case "sym": put(escape(signs(String.fromCharCode(0xf000 | (Number.parseInt(attr(child, "char") ?? "0", 16) & 0xff)), attr(child, "font")))); break;
        case "pgNum": put(PAGE); break;
        case "footnoteReference": case "endnoteReference": {
          const kind = child.localName === "footnoteReference" ? "footnote" : "endnote";
          const label = attr(child, "customMarkFollows") ? "" : kind === "endnote" ? numbered(called.filter((one) => one.kind === kind).length + 1, "lowerRoman") : String(called.filter((one) => one.kind === kind).length + 1);
          const id = `${kind}${attr(child, "id")}`;
          called.push({ id, kind, label });
          put(`<span data-call="${id}">${label}</span>`);
          break;
        }
        case "footnoteRef": case "endnoteRef": put(noteLabel); break;
        case "drawing": html += drawing(child, line); break;
        case "pict": case "object": html += oldDrawing(child, line); break;
        case "AlternateContent": {
          const [choice, other] = [kid(child, "Choice"), kid(child, "Fallback")];
          const drawn = kid(choice, "drawing");
          if (drawn) html += drawing(drawn, line); else html += kids(other, "pict").map((old) => oldDrawing(old, line)).join("");
          break;
        }
      }
    }
    if (!html) return "";
    const address = link ?? fields.findLast((field) => field.link)?.link;
    const text = html.split("\u0000").map((piece) => (piece ? `<span style="${css}">${piece}</span>` : "")).join("\u0000");
    return address ? `<a href="${escape(address)}">${text.replaceAll("\u0000", "")}</a>` : text;
  }

  function inline(parent: Element, line: Line, link?: string): string {
    let html = "";
    for (const child of parent.children) switch (child.localName) {
      case "r": html += run(child, line, link); break;
      case "hyperlink": {
        const [id, anchor] = [attr(child, "id"), attr(child, "anchor")];
        const target = id ? story.links.get(id)?.target : undefined;
        html += inline(child, line, target ? target + (anchor ? `#${anchor}` : "") : anchor ? `#${anchor}` : link);
        break;
      }
      case "bookmarkStart": html += `<span id="${escape(attr(child, "name") ?? "")}"></span>`; break;
      case "fldSimple": {
        const code = attr(child, "instr") ?? "";
        const mark = fieldMark(code);
        html += mark ? `<span style="${runCss(merge(...line.base, kid(kid(child, "r"), "rPr")))}">${mark}</span>` : inline(child, line, linkOf(code) ?? link);
        break;
      }
      case "ins": case "moveTo": case "smartTag": case "customXml": html += inline(child, line, link); break;
      case "sdt": html += inline(kid(child, "sdtContent") ?? child, line, link); break;
      case "oMath": case "oMathPara": {
        html += `<span style="${runCss(merge(...line.base))};font-family:Cambria;font-style:italic">${escape(equation(child))}</span>`;
        notes.add("Equations are written on one line.");
        break;
      }
    }
    return html;
  }

  /** An equation on one line. */
  function equation(element: Element): string {
    const inner = (name: string): string => { const found = kid(element, name); return found ? equation(found) : ""; };
    const group = (text: string): string => (/^[\p{L}\p{N}.,]*$/u.test(text) ? text : `(${text})`);
    switch (element.localName) {
      case "t": return element.textContent!;
      case "f": return `${group(inner("num"))}/${group(inner("den"))}`;
      case "rad": return `${inner("deg")}√${group(inner("e"))}`;
      case "sSup": return `${inner("e")}^${group(inner("sup"))}`;
      case "sSub": return `${inner("e")}_${group(inner("sub"))}`;
      case "sSubSup": return `${inner("e")}_${group(inner("sub"))}^${group(inner("sup"))}`;
      case "d": return `${attr(kid(element, "dPr", "begChr"), "val") ?? "("}${kids(element, "e").map(equation).join(", ")}${attr(kid(element, "dPr", "endChr"), "val") ?? ")"}`;
      case "nary": return `${attr(kid(element, "naryPr", "chr"), "val") ?? "∫"}${inner("sub") && `_${group(inner("sub"))}`}${inner("sup") && `^${group(inner("sup"))}`} ${inner("e")}`;
      default: return kids(element).filter(({ localName }) => !localName.endsWith("Pr")).map(equation).join("");
    }
  }

  const edge = (border: Element | undefined): Edge | undefined => {
    if (!border) return undefined;
    const { val, sz, color } = attributes(border);
    if (!val || /^(nil|none)$/.test(val)) return { css: "none", width: 0 };
    const width = Math.max(0.25, number(sz) / 8) * (val === "double" ? 3 : 1);
    return { css: `${width}pt ${val === "double" ? "double" : /dot/i.test(val) ? "dotted" : /dash/i.test(val) ? "dashed" : "solid"} ${color && color !== "auto" ? `#${color}` : "#000"}`, width };
  };

  interface Around { table: { pPr?: Element; rPr?: Element }[]; width: number }
  const settingsOf = (element: Element, around: Around) => {
    const own = kid(element, "pPr");
    const id = attr(kid(own, "pStyle"), "val") ?? usualParagraph;
    const chained = chain(id);
    const styled = merge(...chained.map((style) => kid(style.element, "pPr")));
    const direct = merge(own);
    const numPr = direct.get("numPr")?.element ?? styled.get("numPr")?.element;
    const list = lists.get(attr(kid(numPr, "numId"), "val") ?? "");
    let depth = number(attr(kid(numPr, "ilvl"), "val"));
    if (list && !direct.has("numPr")) for (const [at, level] of list.levels) if (attr(kid(level.element, "pStyle"), "val") === id) depth = at;
    const level = list?.levels.get(depth);
    const fromList = level && kid(level.element, "pPr");
    const fromStyles = chained.map((style) => kid(style.element, "pPr"));
    const props = merge(paragraphDefaults, ...around.table.map(({ pPr }) => pPr), ...(direct.has("numPr") ? [...fromStyles, fromList] : [fromList, ...fromStyles]), own);
    return { own, id, chained, props, list: level && list, depth, level };
  };

  function paragraph(element: Element, around: Around, previous?: Element, next?: Element): string {
    const { own, id, chained, props, list, depth, level } = settingsOf(element, around);
    const ind = props.get("ind")?.own ?? {};
    const [start, end] = [twips(ind.start ?? ind.left), twips(ind.end ?? ind.right)];
    const first = "hanging" in ind ? -twips(ind.hanging) : twips(ind.firstLine);
    const runBase = [runDefaults, ...around.table.map(({ rPr }) => rPr), ...chained.map((style) => kid(style.element, "rPr"))];
    const line: Line = { base: runBase, before: "", indent: start, width: around.width, tabs: false };
    let html = inline(element, line);
    const mark = merge(...runBase, kid(own, "rPr"));
    if (kid(own, "rPr", "del") && !html) return "";

    if (list && level) {
      const text = marker(list, depth);
      const css = runCss(merge(...runBase, kid(own, "rPr"), kid(level.element, "rPr"))).replace(/text-decoration:[^;]*;?/, "");
      const after = attr(kid(level.element, "suff"), "val") ?? "tab";
      const picture = `<span style="${css}">${escape(text)}</span>`;
      if (text) {
        if (after === "tab") line.tabs = true;
        const side = attr(kid(level.element, "lvlJc"), "val");
        html = (side === "right" ? `<span style="display:inline-block;width:0;direction:rtl;white-space:nowrap"><bdi>${picture}</bdi></span>` : picture) + (after === "tab" ? `<span class="pdf-tab"></span>` : after === "space" ? " " : "") + html;
      }
    }

    // A page break cuts the paragraph. When nothing follows it, the next paragraph starts the page.
    const css: string[] = [];
    if (pendingBreak || isOn(props.get("pageBreakBefore"))) css.push("break-before:page");
    pendingBreak = false;
    if (html.endsWith("\u0000")) { pendingBreak = true; html = html.replace(/\u0000+$/, ""); }
    html = html.replaceAll("\u0000", `<span style="display:block;height:0;break-before:page"></span>`);

    const right = isOn(props.get("bidi"));
    if (right) css.push("direction:rtl");
    const spacing = props.get("spacing")?.own ?? {};
    const alike = (other: Element | undefined): boolean => other?.localName === "p" && (attr(kid(other, "pPr", "pStyle"), "val") ?? usualParagraph) === id;
    const close = isOn(props.get("contextualSpacing"));
    const space = (side: "before" | "after"): number => (/^(1|true|on)$/.test(spacing[`${side}Autospacing`] ?? "") ? (list ? 0 : 14) : twips(spacing[side]));
    const [above, below] = [close && alike(previous) ? 0 : space("before"), close && alike(next) ? 0 : space("after")];
    css.push(`margin:${above}pt ${right ? start : end}pt ${below}pt ${right ? end : start}pt`);
    if (first) css.push(`text-indent:${first}pt`);
    const align = props.get("jc")?.own.val;
    if (align) css.push(`text-align:${{ center: "center", both: "justify", distribute: "justify", right: "end", end: "end", lowKashida: "justify" }[align] ?? "start"}`);
    line.css ??= runCss(mark);
    css.push(line.css.replace(/(?<![-\w])(color|text-decoration|background|vertical-align|text-transform|line-height|letter-spacing):[^;]*;?/g, ""));
    const font = /font-family:'([^']*)'/.exec(line.css)![1]!;
    const size = number(/font-size:([\d.]+)/.exec(line.css)![1]);
    if (spacing.line) {
      const exact = twips(spacing.line);
      if ((spacing.lineRule ?? "auto") === "auto") css.push(`line-height:${lineHeight(number(spacing.line) / 240, font)}`);
      else if (spacing.lineRule === "exact" || exact > size * 1.2) css.push(`line-height:${exact}pt`);
    }
    if (isOn(props.get("keepNext"))) css.push("break-after:avoid");
    if (isOn(props.get("keepLines"))) css.push("break-inside:avoid");
    const back = shade(props.get("shd")?.own);
    if (back) css.push(`background:${back}`, `color:${contrast(back)}`);
    const borders = props.get("pBdr")?.element;
    if (borders) {
      const same = (other: Element | undefined): boolean => other?.localName === "p" && settingsOf(other, around).props.get("pBdr")?.element.outerHTML === borders.outerHTML;
      const [joinsAbove, joinsBelow] = [same(previous), same(next)];
      for (const side of ["top", "right", "bottom", "left"]) {
        const found = edge(kid(borders, side));
        if (!found?.width || (side === "top" && joinsAbove) || (side === "bottom" && joinsBelow)) continue;
        const gap = number(attr(kid(borders, side), "space"));
        css.push(`border-${side}:${found.css}`, `padding-${side}:${gap}pt`);
        if (side === "left" || side === "right") css.push(`margin-${side}:${((side === "left") === !right ? start : end) - gap - found.width}pt`);
      }
      if (joinsBelow) css.push(`margin-bottom:0;padding-bottom:${below}pt`);
      if (joinsAbove) css.push("margin-top:0");
    }
    let stops = "";
    if (line.tabs) {
      const own = new Map<number, string>();
      for (const layer of [kid(level?.element, "pPr"), ...chained.map((style) => kid(style.element, "pPr")), kid(element, "pPr")]) for (const tab of kids(kid(layer, "tabs"), "tab")) {
        const [kind, place, leader] = [attr(tab, "val"), twips(attr(tab, "pos")), attr(tab, "leader")];
        if (kind === "clear") own.delete(place);
        else if (kind !== "bar") own.set(place, `${place},${{ center: "center", right: "right", end: "right", decimal: "decimal" }[kind ?? ""] ?? "left"},${{ dot: ".", hyphen: "-", underscore: "_", middleDot: "·" }[leader ?? ""] ?? ""}`);
      }
      if (first < 0 && !own.has(start)) own.set(start, `${start},left,`);
      stops = ` data-stops="${[...own].sort(([one], [other]) => one - other).map(([, stop]) => stop).join(";")}|${tabStep || 36}"`;
    }
    const outline = props.get("outlineLvl")?.own.val;
    const depthOf = outline !== undefined ? Number(outline) + 1 : number(/^heading (\d)/.exec(styles.get(id ?? "")?.name ?? "")?.[1]);
    const tag = depthOf >= 1 && depthOf <= 6 && !story.header ? `h${depthOf}` : "div";
    if (line.before) css.push("position:relative");
    return `<${tag} class="p" style="${css.join(";")}"${stops}>${line.before}${html.replace(/<span id="[^"]*"><\/span>/g, "").trim() ? html : `${html}<br>`}</${tag}>`;
  }

  // Drawings

  /** Put a drawing in the line, beside the text or anywhere on the page. */
  function placed(element: Element, html: string, width: number, height: number, line: Line): string {
    if (element.localName === "inline") return `<span style="display:inline-block;position:relative;width:${width}pt;height:${height}pt;vertical-align:baseline;text-indent:0">${html}</span>`;
    const { paper, header } = story;
    const [topMargin, rightMargin, bottomMargin, leftMargin] = marginsOf(paper);
    const across = kid(element, "positionH");
    const down = kid(element, "positionV");
    const [fromH, fromV] = [attr(across, "relativeFrom") ?? "column", attr(down, "relativeFrom") ?? "paragraph"];
    const align = (holder: Element | undefined, start: number, size: number, own: number): number => {
      const side = kid(holder, "align")?.textContent;
      if (!side) return start + emus(kid(holder, "posOffset")?.textContent ?? "0");
      return side === "center" ? start + (size - own) / 2 : /right|bottom|outside/.test(side) ? start + size - own : start;
    };
    const inner = paper.width - leftMargin - rightMargin;
    const x = fromH === "page" ? align(across, -leftMargin, paper.width, width) : fromH === "rightMargin" ? align(across, inner, rightMargin, width) : fromH === "leftMargin" ? align(across, -leftMargin, leftMargin, width) : align(across, 0, line.width, width);
    const wrap = kids(element).find(({ localName }) => localName.startsWith("wrap"))?.localName;
    const page = /page|margin/i.test(fromV);
    const y = !page ? emus(kid(down, "posOffset")?.textContent ?? "0") : fromV === "page" || fromV === "topMargin" ? align(down, -topMargin, paper.height, height) : fromV === "bottomMargin" ? align(down, paper.height - topMargin - bottomMargin, bottomMargin, height) : align(down, 0, paper.height - topMargin - bottomMargin, height);
    const behind = /^(1|true)$/.test(attr(element, "behindDoc") ?? "");
    const box = `width:${width}pt;height:${height}pt;text-indent:0;text-align:left;break-inside:avoid`;
    if (wrap === "wrapTopAndBottom" && !(page && header)) {
      line.before += `<div style="position:relative;${box};margin:${Math.max(0, page ? 0 : y)}pt 0 ${emus(attr(element, "distB"))}pt ${x - line.indent}pt">${html}</div>`;
    } else if (wrap && wrap !== "wrapNone" && !header) {
      const onRight = x + width / 2 > line.width / 2;
      const gap = 9;
      line.before += `<div style="float:${onRight ? "right" : "left"};position:relative;${box};margin:${Math.max(0, page ? 0 : y)}pt ${onRight ? line.width - x - width : gap}pt 4pt ${onRight ? gap : x - line.indent}pt">${html}</div>`;
    } else if (page) {
      if (!header) line.before += `<div data-page-top="${y}" data-behind="${behind}" data-order="${number(attr(element, "relativeHeight"))}" style="position:absolute;top:0;left:${x - line.indent}pt;${box}">${html}</div>`;
      else story.loose.push(`<div style="position:absolute;top:${y + topMargin}pt;left:${x + leftMargin}pt;${box}">${html}</div>`);
    } else line.before += `<div style="position:absolute;top:${y}pt;left:${x - line.indent}pt;${box}">${html}</div>`;
    return "";
  }

  function drawing(element: Element, line: Line): string {
    const holder = element.firstElementChild!;
    const [width, height] = [emus(attr(kid(holder, "extent"), "cx")), emus(attr(kid(holder, "extent"), "cy"))];
    const data = kid(holder, "graphic", "graphicData");
    const html = kids(data).map((graphic) => shape(graphic, width, height)).join("");
    const link = story.links.get(attr(kid(kid(holder, "docPr"), "hlinkClick"), "id") ?? "")?.target;
    return placed(holder, link ? `<a href="${escape(link)}" style="display:block">${html}</a>` : html, width, height, line);
  }

  const turned = (frame: Element | undefined): string => {
    const [turn, flipH, flipV] = [number(attr(frame, "rot")) / 60000, attr(frame, "flipH") === "1", attr(frame, "flipV") === "1"];
    return turn || flipH || flipV ? `transform:rotate(${turn}deg) scale(${flipH ? -1 : 1},${flipV ? -1 : 1});` : "";
  };

  /** The corners of a shape, or of a picture cut to a shape. */
  function rounded(look: Element | undefined, width: number, height: number): string {
    const kind = attr(kid(look, "prstGeom"), "prst") ?? "rect";
    if (!/^(rect|roundRect|ellipse|line|.*connector.*|flowChartProcess|flowChartAlternateProcess|plaque|snip.*|round.*)$/i.test(kind)) notes.add("Some drawn shapes are shown as rectangles.");
    if (kind === "ellipse") return "50%";
    const asked = /val (\d+)/.exec(attr(kid(look, "prstGeom", "avLst", "gd"), "fmla") ?? "")?.[1];
    return /^round/.test(kind) ? `${(Math.min(width, height) * number(asked ?? "16667")) / 100000}pt` : "0";
  }

  function shape(element: Element, width: number, height: number): string {
    const full = `position:absolute;left:0;top:0;width:${width}pt;height:${height}pt;box-sizing:border-box;`;
    switch (element.localName) {
      case "pic": {
        const blip = kid(element, "blipFill", "blip");
        const vector = attr(inside(blip, "svgBlip"), "embed");
        const url = pictureOf(vector ?? attr(blip, "embed"));
        if (!url) return "";
        const crop = attributes(kid(element, "blipFill", "srcRect"));
        const [left, top, right, bottom] = ["l", "t", "r", "b"].map((side) => number(crop[side]) / 100000) as [number, number, number, number];
        const [wide, high] = [width / (1 - left - right), height / (1 - top - bottom)];
        const border = kid(element, "spPr", "ln");
        const ink = drawnColor(kid(border, "solidFill"), theme);
        return `<span style="${full}overflow:hidden;border-radius:${rounded(kid(element, "spPr"), width, height)};${turned(kid(element, "spPr", "xfrm"))}${ink ? `border:${emus(attr(border, "w") ?? "9525")}pt solid ${ink}` : ""}"><img src="${url}" style="position:absolute;left:${-left * wide}pt;top:${-top * high}pt;width:${wide}pt;height:${high}pt"></span>`;
      }
      case "wsp": {
        const look = kid(element, "spPr");
        const kind = attr(kid(look, "prstGeom"), "prst") ?? "rect";
        const style = kid(element, "style");
        const fill = kid(look, "noFill") ? undefined : drawnColor(kid(look, "solidFill") ?? kid(look, "gradFill", "gsLst", "gs") ?? (number(attr(kid(style, "fillRef"), "idx")) ? kid(style, "fillRef") : undefined), theme);
        const border = kid(look, "ln");
        const ink = kid(border, "noFill") ? undefined : drawnColor(kid(border, "solidFill") ?? (number(attr(kid(style, "lnRef"), "idx")) ? kid(style, "lnRef") : undefined), theme);
        const thick = emus(attr(border, "w") ?? "9525");
        const turn = turned(kid(look, "xfrm"));
        if (/line|connector/i.test(kind)) return `<svg style="${full}overflow:visible;${turn}" viewBox="0 0 ${width || 1} ${height || 1}" width="${width || 1}pt" height="${height || 1}pt"><line x1="0" y1="0" x2="${width}" y2="${height}" stroke="${ink ?? "#000"}" stroke-width="${thick}"/></svg>`;
        const body = kid(element, "bodyPr");
        const inset = ["tIns", "rIns", "bIns", "lIns"].map((side, index) => `${emus(attr(body, side) ?? (index % 2 ? "91440" : "45720"))}pt`).join(" ");
        const at = { ctr: "center", b: "flex-end" }[attr(body, "anchor") ?? ""] ?? "flex-start";
        const text = kid(element, "txbx", "txbxContent");
        const color = drawnColor(kid(style, "fontRef"), theme);
        const grows = kid(body, "spAutoFit") ? `height:auto;min-height:${height}pt;` : "";
        return `<div style="${full}${grows}${turn}${fill ? `background:${fill};` : ""}${ink ? `border:${thick}pt solid ${ink};` : ""}border-radius:${rounded(look, width, height)};padding:${inset};display:flex;flex-direction:column;justify-content:${at};${color ? `color:${color}` : ""}">${text ? `<div>${blocks([...text.children], { table: [], width: width - 14.4 })}</div>` : ""}</div>`;
      }
      case "wgp": case "grpSp": {
        const frame = kid(element, "grpSpPr", "xfrm");
        const [origin, size] = [kid(frame, "chOff"), kid(frame, "chExt") ?? kid(frame, "ext")];
        const [sx, sy] = [width / (emus(attr(size, "cx")) || width), height / (emus(attr(size, "cy")) || height)];
        return `<div style="${full}${turned(frame)}">${kids(element).filter(({ localName }) => /^(wsp|pic|grpSp)$/.test(localName)).map((child) => {
          const own = kid(child, "spPr", "xfrm") ?? kid(child, "grpSpPr", "xfrm");
          const [x, y] = [(emus(attr(kid(own, "off"), "x")) - emus(attr(origin, "x"))) * sx, (emus(attr(kid(own, "off"), "y")) - emus(attr(origin, "y"))) * sy];
          const [wide, high] = [emus(attr(kid(own, "ext"), "cx")) * sx, emus(attr(kid(own, "ext"), "cy")) * sy];
          return `<div style="position:absolute;left:${x}pt;top:${y}pt;width:${wide}pt;height:${high}pt">${shape(child, wide, high)}</div>`;
        }).join("")}</div>`;
      }
      case "chart": {
        const target = story.links.get(attr(element, "id") ?? "")?.target;
        const drawn = target && chart(pack.xml(target)!, width, height, theme);
        if (drawn) return `<span style="${full}">${drawn}</span>`;
        notes.add("A chart of a rare kind is not shown.");
        return "";
      }
      default:
        notes.add("A diagram is not shown.");
        return "";
    }
  }

  function pictureOf(id: string | undefined): string | undefined {
    const target = story.links.get(id ?? "")?.target;
    const bytes = target ? pack.bytes(target) : undefined;
    const url = bytes && pictureUrl(target!, bytes);
    if (!url) notes.add(/\.[ew]mf$/i.test(target ?? "") ? "A picture in an old Windows format (WMF or EMF) is not shown." : /\.(pict?|tiff?)$/i.test(target ?? "") ? "A picture in an old format (PICT or TIFF) is not shown." : "A picture that is not inside the file is not shown.");
    return url;
  }

  /** The drawings of Word 2007 and before. */
  function oldDrawing(element: Element, line: Line): string {
    if (element.localName === "object") notes.add("An embedded object is shown as its picture, when it has one.");
    let html = "";
    for (const one of element.querySelectorAll("*")) {
      const style = Object.fromEntries((attr(one, "style") ?? "").split(";").map((rule) => rule.split(":").map((side) => side.trim()) as [string, string]));
      const size = (value: string | undefined): number => number(value) * ({ in: 72, cm: 28.35, mm: 2.835, px: 0.75 }[/[a-z]+$/.exec(value ?? "")?.[0] ?? ""] ?? 1);
      const [width, height] = [size(style.width), size(style.height)];
      const picture = kid(one, "imagedata");
      const text = kid(one, "textbox", "txbxContent");
      const writing = kid(one, "textpath");
      if (/^(shape|rect|roundrect|oval)$/.test(one.localName) && (picture || text || writing)) {
        const url = picture && pictureOf(attr(picture, "id"));
        const inner = url ? `<img src="${url}" style="display:block;width:${width}pt;height:${height}pt">`
          : text ? `<div style="box-sizing:border-box;width:${width}pt;min-height:${height}pt;padding:3.6pt 7.2pt;${attr(one, "stroked") === "f" ? "" : "border:0.75pt solid #000;"}${attr(one, "filled") === "f" ? "" : `background:${attr(one, "fillcolor")?.split(" ")[0] ?? "#fff"}`}">${blocks([...text.children], { table: [], width: width - 14.4 })}</div>`
          : writing ? `<svg width="${width}pt" height="${height}pt" viewBox="0 0 ${width} ${height}" style="transform:rotate(${number(style.rotation)}deg)"><text x="0" y="${height * 0.8}" textLength="${width}" lengthAdjust="spacingAndGlyphs" font-family="Arial" font-size="${height}" fill="${attr(one, "fillcolor")?.split(" ")[0] ?? "silver"}" fill-opacity="${attr(kid(one, "fill"), "opacity")?.replace(/^\./, "0.") ?? 1}">${escape(attr(writing, "string") ?? "")}</text></svg>` : "";
        if (!inner) continue;
        if (style.position !== "absolute") { html += `<span style="display:inline-block;vertical-align:baseline;text-indent:0">${inner}</span>`; continue; }
        const { paper, header } = story;
        const [top, right, bottom, left] = marginsOf(paper);
        const centered = style["mso-position-horizontal"] === "center";
        const x = centered ? (paper.width - left - right - width) / 2 : size(style["margin-left"]);
        const middle = style["mso-position-vertical"] === "center";
        const y = middle ? (paper.height - top - bottom - height) / 2 : size(style["margin-top"]);
        if (header && (middle || /page|margin/.test(style["mso-position-vertical-relative"] ?? ""))) story.loose.push(`<div style="position:absolute;left:${x + left}pt;top:${y + top}pt">${inner}</div>`);
        else if (/square|tight|through/.test(attr(kid(one, "wrap"), "type") ?? "") && !header) {
          const onRight = style["mso-position-horizontal"] === "right" || x + width / 2 > line.width / 2;
          line.before += `<div style="float:${onRight ? "right" : "left"};text-indent:0;break-inside:avoid;margin:${Math.max(0, y)}pt ${onRight ? Math.max(0, line.width - x - width) * (style["mso-position-horizontal"] ? 0 : 1) : 9}pt 4pt ${onRight ? 9 : x - line.indent}pt">${inner}</div>`;
        } else line.before += `<div style="position:absolute;left:${x - line.indent}pt;top:${y}pt;text-indent:0;break-inside:avoid">${inner}</div>`;
      }
    }
    return html;
  }

  // Tables

  function table(element: Element, around: Around): string {
    const own = kid(element, "tblPr");
    const chained = chain(attr(kid(own, "tblStyle"), "val") ?? usualTable);
    const props = merge(...chained.map((style) => kid(style.element, "tblPr")), own);
    const look = props.get("tblLook")?.own ?? {};
    const flags = Number.parseInt(look.val ?? "04A0", 16);
    const wants = (name: string, bit: number): boolean => (name in look ? /^(1|true)$/.test(look[name]!) : (flags & bit) !== 0);
    const [firstRow, lastRow, firstColumn, lastColumn, rowBands, columnBands] = [wants("firstRow", 0x20), wants("lastRow", 0x40), wants("firstColumn", 0x80), wants("lastColumn", 0x100), !wants("noHBand", 0x200), !wants("noVBand", 0x400)];
    const [rowBand, columnBand] = [number(props.get("tblStyleRowBandSize")?.own.val) || 1, number(props.get("tblStyleColBandSize")?.own.val) || 1];
    const styleParts = new Map<string, Element[]>();
    for (const style of chained) for (const one of kids(style.element, "tblStylePr")) styleParts.set(attr(one, "type")!, [...(styleParts.get(attr(one, "type")!) ?? []), one]);

    const flat = (parent: Element, name: string): Element[] => kids(parent).flatMap((child) => (child.localName === name ? [child] : /^(sdt|sdtContent|ins|customXml)$/.test(child.localName) ? flat(child, name) : []));
    const rows = flat(element, "tr").map((row) => {
      let column = number(attr(kid(row, "trPr", "gridBefore"), "val"));
      const before = column;
      return { row, before, cells: flat(row, "tc").map((cell) => { const span = number(attr(kid(cell, "tcPr", "gridSpan"), "val")) || 1; const at = column; column += span; return { cell, at, span, merge: kid(cell, "tcPr", "vMerge") }; }) };
    });
    const columns = Math.max(0, ...rows.map(({ cells }) => (cells.at(-1)?.at ?? 0) + (cells.at(-1)?.span ?? 1)));
    let grid = kids(kid(element, "tblGrid"), "gridCol").map((column) => twips(attr(column, "w")));
    // The widths of cells are truer than the grid, that some programs leave empty.
    const row = rows.find(({ cells, before }) => !before && cells.length === columns);
    if (row && row.cells.every(({ cell }) => attr(kid(cell, "tcPr", "tcW"), "type") === "dxa" && number(attr(kid(cell, "tcPr", "tcW"), "w")))) grid = row.cells.map(({ cell }) => twips(attr(kid(cell, "tcPr", "tcW"), "w")));
    grid = grid.slice(0, columns);
    const wanted = props.get("tblW")?.own;
    const total = grid.reduce((sum, width) => sum + width, 0);
    const width = wanted?.type === "pct" ? (around.width * number(wanted.w)) / (wanted.w!.endsWith("%") ? 100 : 5000) : wanted?.type === "dxa" && number(wanted.w) ? twips(wanted.w) : total;
    const known = grid.length === columns && grid.every((one) => one > 0);
    if (known && total) grid = grid.map((one) => (one * width) / total);

    const margins = (holder: Element | undefined): Record<string, number> => Object.fromEntries(kids(holder).map((side) => [side.localName.replace("start", "left").replace("end", "right"), twips(attr(side, "w"))]));
    const padding = { top: 0, right: 5.4, bottom: 0, left: 5.4, ...Object.assign({}, ...[...chained.map((style) => kid(style.element, "tblPr")), own].map((one) => margins(kid(one, "tblCellMar")))) as Record<string, number> };
    const borderLayers = [...chained.map((style) => kid(style.element, "tblPr", "tblBorders")), kid(own, "tblBorders")];
    const last = rows.length - 1;
    const body: string[] = [];
    let head = "";
    const continues = (merged: Element | undefined): boolean => merged !== undefined && (attr(merged, "val") ?? "continue") === "continue";
    // A cell cannot go from the rows repeated on each page into the others: those that it reaches are repeated too, unless they are many.
    const titles = rows.findIndex(({ row }) => !isOn(merge(kid(row, "trPr")).get("tblHeader")));
    let heads = titles < 0 ? rows.length : titles;
    while (heads && rows[heads]?.cells.some(({ merge: joined }) => continues(joined))) heads++;
    if (heads > titles + 3 && titles >= 0) heads = 0;
    for (const [index, { row, before, cells }] of rows.entries()) {
      let html = before ? `<td colspan="${before}" style="border:none"></td>` : "";
      for (const { cell, at, span, merge: joined } of cells) {
        if (continues(joined) && index > 0) continue;
        let deep = 1;
        if (joined) while (rows[index + deep]?.cells.some((other) => other.at === at && continues(other.merge))) deep++;
        const [bottom, right] = [index + deep - 1, at + span - 1];
        // Each part of the table style, with the rows and columns it covers.
        const regions: [name: string, applies: boolean, area: [number, number, number, number]][] = [];
        const [rowAt, columnAt] = [index - (firstRow ? 1 : 0), at - (firstColumn ? 1 : 0)];
        const band = (value: number, size: number): boolean => Math.floor(value / size) % 2 === 0;
        const bandArea = (value: number, size: number, shift: number): [number, number] => { const start = Math.floor(value / size) * size + shift; return [start, start + size - 1]; };
        const [bandTop, bandBottom] = bandArea(rowAt, rowBand, firstRow ? 1 : 0);
        const [bandLeft, bandRight] = bandArea(columnAt, columnBand, firstColumn ? 1 : 0);
        const special = (firstRow && index === 0) || (lastRow && bottom === last);
        regions.push(["wholeTable", true, [0, columns - 1, last, 0]]);
        regions.push([band(columnAt, columnBand) ? "band1Vert" : "band2Vert", columnBands && columnAt >= 0 && !special, [0, bandRight, last, bandLeft]]);
        regions.push([band(rowAt, rowBand) ? "band1Horz" : "band2Horz", rowBands && !special, [bandTop, columns - 1, bandBottom, 0]]);
        regions.push(["firstCol", firstColumn && at === 0, [0, 0, last, 0]], ["lastCol", lastColumn && right === columns - 1, [0, columns - 1, last, columns - 1]]);
        regions.push(["firstRow", firstRow && index === 0, [0, columns - 1, 0, 0]], ["lastRow", lastRow && bottom === last, [last, columns - 1, last, 0]]);
        const formats = regions.filter(([, applies]) => applies).flatMap(([name, , area]) => (styleParts.get(name) ?? []).map((format) => ({ format, area })));
        const edges: Record<string, Edge | undefined> = {};
        const useEdges = (holder: Element | undefined, [north, east, south, west]: [number, number, number, number]): void => {
          if (!holder) return;
          const set = (side: string, name: string, other?: string): void => { const found = edge(kid(holder, name) ?? (other ? kid(holder, other) : undefined)); if (found) edges[side] = found; };
          if (index === north) set("top", "top"); else set("top", "insideH");
          if (bottom >= south) set("bottom", "bottom"); else set("bottom", "insideH");
          if (at === west) set("left", "left", "start"); else set("left", "insideV");
          if (right >= east) set("right", "right", "end"); else set("right", "insideV");
        };
        for (const layer of borderLayers) useEdges(layer, [0, columns - 1, last, 0]);
        for (const { format, area } of formats) useEdges(kid(format, "tcPr", "tcBorders"), area);
        const cellOwn = kid(cell, "tcPr");
        useEdges(kid(cellOwn, "tcBorders"), [index, right, bottom, at]);
        const cellProps = merge(...chained.map((style) => kid(style.element, "tcPr")), ...formats.map(({ format }) => kid(format, "tcPr")), cellOwn);
        const inner = { ...padding, ...margins(kid(cellOwn, "tcMar")) };
        const css = Object.entries(edges).map(([side, found]) => `border-${side}:${found!.css}`);
        css.push(`padding:${inner.top}pt ${inner.right}pt ${inner.bottom}pt ${inner.left}pt`);
        const back = shade(cellProps.get("shd")?.own);
        if (back) css.push(`background:${back}`, `color:${contrast(back)}`);
        const upright = cellProps.get("vAlign")?.own.val;
        if (upright === "center" || upright === "bottom") css.push(`vertical-align:${upright === "center" ? "middle" : "bottom"}`);
        const wide = grid.slice(at, at + span).reduce((sum, one) => sum + one, 0);
        const layers = [...chained.map((style) => ({ pPr: kid(style.element, "pPr"), rPr: kid(style.element, "rPr") })), ...formats.map(({ format }) => ({ pPr: kid(format, "pPr"), rPr: kid(format, "rPr") }))];
        html += `<td${span > 1 ? ` colspan="${span}"` : ""}${deep > 1 ? ` rowspan="${deep}"` : ""} style="${css.join(";")}">${blocks([...cell.children], { table: layers, width: (known ? wide : around.width / columns) - inner.left - inner.right })}</td>`;
      }
      const height = twips(attr(kid(row, "trPr", "trHeight"), "val"));
      const line = `<tr${height ? ` style="height:${height}pt"` : ""}>${html}</tr>`;
      if (index < heads) head += line; else body.push(line);
    }
    const right = isOn(props.get("bidiVisual"));
    const align = props.get("jc")?.own.val;
    const shift = twips(props.get("tblInd")?.own.w) - (mode < 15 ? padding.left : 0);
    const css = [`margin:0 ${align === "center" || align === "right" || align === "end" ? (align === "center" ? "auto" : "0") : right ? `${shift}pt` : "auto"} 0 ${align === "center" || align === "right" || align === "end" || right ? "auto" : `${shift}pt`}`];
    if (known) css.push("table-layout:fixed", `width:${width}pt`);
    else if (wanted?.type === "pct") css.push(`width:${width}pt`);
    if (right) css.push("direction:rtl");
    if (pendingBreak) css.push("break-before:page");
    pendingBreak = false;
    return `<table style="${css.join(";")}">${known ? `<colgroup>${grid.map((one) => `<col style="width:${one}pt">`).join("")}</colgroup>` : ""}${head ? `<thead>${head}</thead>` : ""}<tbody>${body.join("")}</tbody></table>`;
  }

  function flatten(elements: Element[]): Element[] {
    return elements.flatMap((element) => (/^(sdt|sdtContent|customXml|ins|moveTo)$/.test(element.localName) ? flatten([...element.children]) : [element]));
  }
  const blocks = (elements: Element[], around: Around): string => blocksOf(elements, around).join("");
  function blocksOf(elements: Element[], around: Around): string[] {
    const flat = flatten(elements).filter(({ localName }) => /^(p|tbl|altChunk)$/.test(localName));
    return flat.map((element, index) => {
      if (element.localName === "p") return paragraph(element, around, flat[index - 1], flat[index + 1]);
      if (element.localName === "tbl") return table(element, around);
      notes.add("A document inserted in this one is not shown.");
      return "";
    });
  }

  // Sections

  /** The columns of a section, on `inner` points in all. They are equal unless each has its own width. */
  function columnsOf(settings: Element | undefined, inner: number): Column[] {
    const own = kids(settings, "col");
    if (!own.length || /^(1|true|on)$/.test(attr(settings, "equalWidth") ?? "")) return equalColumns(number(attr(settings, "num")), twips(attr(settings, "space") ?? "720"), inner);
    let left = 0;
    return own.map((column) => {
      const at = left;
      const width = Math.max(10, twips(attr(column, "w")));
      left += width + twips(attr(column, "space"));
      return { left: at, width };
    });
  }
  const backdrop = attr(kid(root, "background"), "color") ?? "auto";
  const background = isOn(merge(settings).get("displayBackgroundShape")) && backdrop !== "auto" ? `#${backdrop}` : "transparent";

  const noteParts = { footnote: part("footnotes"), endnote: part("endnotes") };
  const noteLinks = { footnote: [...links.values()].find(({ type }) => type === "footnotes")?.target, endnote: [...links.values()].find(({ type }) => type === "endnotes")?.target };
  const noteText = ({ id, kind, label }: (typeof called)[number], width: number): string => {
    const found = kids(noteParts[kind]).find((note) => `${kind}${attr(note, "id")}` === id);
    const above = story;
    story = { ...above, links: pack.links(noteLinks[kind]!) };
    noteLabel = label;
    const html = blocks([...(found?.children ?? [])], { table: [], width });
    story = above;
    return html;
  };

  const groups: { elements: Element[]; settings: Element | undefined }[] = [{ elements: [], settings: undefined }];
  for (const element of flatten([...kid(root, "body")!.children])) {
    if (element.localName === "sectPr") { groups.at(-1)!.settings = element; continue; }
    groups.at(-1)!.elements.push(element);
    const ends = kid(element, "pPr", "sectPr");
    if (ends) { groups.at(-1)!.settings = ends; groups.push({ elements: [], settings: undefined }); }
  }
  if (!groups.at(-1)!.elements.length && groups.length > 1) groups.pop();

  const sections: Section[] = [];
  let header: Record<string, { target: string }> = {};
  let footer: Record<string, { target: string }> = {};
  for (const [index, { elements, settings: own }] of groups.entries()) {
    const size = attributes(kid(own, "pgSz"));
    const margin = attributes(kid(own, "pgMar"));
    const gutter = twips(margin.gutter);
    const paper: Paper = { width: twips(size.w ?? "12240"), height: twips(size.h ?? "15840"), margin: 0, exact: true, margins: [Math.abs(twips(margin.top ?? "1440")), twips(margin.right ?? "1440"), Math.abs(twips(margin.bottom ?? "1440")), twips(margin.left ?? "1440") + gutter] };
    const inner = paper.width - paper.margins![1] - paper.margins![3];
    const before = sections.at(-1);
    const columns = columnsOf(kid(own, "cols"), inner);
    const thinnest = Math.min(...columns.map(({ width }) => width));
    const continues = before !== undefined && attr(kid(own, "type"), "val") === "continuous" && before.paper.width === paper.width && before.paper.height === paper.height;
    story = { links, paper, loose: [] };
    const firstCall = called.length;
    const written = blocksOf(elements, { table: [], width: thinnest });
    let body = inColumns(columns.some(({ width }) => width !== thinnest) ? written.map((block) => `<div>${block}</div>`).join("") : written.join(""), columns);
    if (index === groups.length - 1 && called.some(({ kind }) => kind === "endnote")) {
      body += `<div style="width:30%;border-top:0.5pt solid #000;margin:12pt 0 4pt"></div>${called.filter(({ kind }) => kind === "endnote").map((note) => noteText(note, inner)).join("")}`;
    }
    const below = called.slice(firstCall).filter(({ kind }) => kind === "footnote").map((note, at) => `<div data-note="${note.id}" style="display:flow-root;clear:both;padding-top:2pt">${at ? "" : RULE}${noteText(note, inner)}</div>`).join("");
    if (continues) {
      before.body = before.body.replace("<!--notes-->", `${body}<!--notes-->`) + below;
      continue;
    }
    header = { ...header, ...Object.fromEntries(kids(own, "headerReference").map((one) => [attr(one, "type") ?? "default", links.get(attr(one, "id")!)!])) };
    footer = { ...footer, ...Object.fromEntries(kids(own, "footerReference").map((one) => [attr(one, "type") ?? "default", links.get(attr(one, "id")!)!])) };
    const [headerAt, footerAt] = [twips(margin.header ?? "720"), twips(margin.footer ?? "720")];
    const running = (parts: Record<string, { target: string }>): Running => Object.fromEntries(Object.entries(parts).map(([kind, { target }]) => {
      story = { links: pack.links(target), paper, header: true, loose: [] };
      const html = blocks([...pack.xml(target)!.children], { table: [], width: inner });
      return [kind, { html, loose: story.loose.join("") }];
    }));
    const pageNumbers = kid(own, "pgNumType");
    sections.push({
      body: `${body}<!--notes-->${below}`, paper, header: running(header), footer: running(footer), headerAt, footerAt, background, titlePage: isOn(merge(own).get("titlePg")),
      ...(attr(pageNumbers, "start") !== undefined && { firstPage: number(attr(pageNumbers, "start")) }), ...(attr(pageNumbers, "fmt") && { numbers: attr(pageNumbers, "fmt") }),
    });
    pendingBreak = false;
  }
  if (["ins", "del", "moveFrom"].some((name) => inside(root, name))) notes.add("The tracked changes are shown as accepted: what was added is there, and what was deleted is not.");
  if (kids(part("comments")).length) notes.add("The comments are not shown.");
  if (pack.has(/vbaproject\.bin$/)) notes.add("The macros are left out.");
  return { sections, evenAndOdd: isOn(merge(settings).get("evenAndOddHeaders")), title: kid(pack.xml("docProps/core.xml"), "title")?.textContent ?? "", notes: [...notes] };
}
