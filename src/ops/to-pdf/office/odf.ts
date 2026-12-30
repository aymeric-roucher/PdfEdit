import { layOut, marginsOf, type Paper, type Scene } from "../../../engine/html";
import { UserError, type InputFile } from "../../../types";
import { contrast } from "./color";
import { attr, attributes, kid, kids, number, Package, parse, pictureUrl } from "./dom";
import { mathEquation } from "./equations";
import { MOST_CELLS, tooMany } from "../../xls-to-xlsx";
import type { Look as CellLook, Looks } from "./sheets";
import { mapsOf, rulesOf } from "./odf-rules";
import type { Range } from "xlsx";
import { equalColumns, escape, onSheet, PLACED, placed, type Drawing, inColumns, letters, lineHeight, PAGE, PAGES, pageOf, roman, RULE, runningOf, type Flow, type Running, type Section } from "./flow";

type Look = Record<string, Record<string, string>>; // the settings of a style by kind: text, paragraph, graphic...

const UNITS: Record<string, number> = { cm: 28.3465, mm: 2.83465, in: 72, pt: 1, pc: 12, px: 0.75 };
/** A length in points. */
const length = (value: string | undefined): number => number(value) * (UNITS[/[a-z]+$/.exec(value ?? "")?.[0] ?? ""] ?? 1);

/** What text, slides and drawings of OpenDocument have in common. */
class Reader {
  readonly notes = new Set<string>();
  readonly body: Element;
  private readonly pack?: Package;
  private readonly styles = new Map<string, Element>();
  private readonly usual = new Map<string, Element>();
  private readonly fonts = new Map<string, string>();
  private readonly lists = new Map<string, Element>();
  readonly masters = new Map<string, Element>();
  readonly layouts = new Map<string, Element>();
  readonly fills = new Map<string, Element>();
  readonly title: string;
  private readonly outline?: Element;
  private readonly counts = new Map<string, number[]>();
  readonly footnotes: string[] = [];
  readonly endnotes: string[] = [];
  ruled = 0; // the footnotes of the sections before
  private noteCount = 0;
  tabStep = 35.4;

  constructor(file: InputFile) {
    const flat = file.bytes[0] !== 0x50;
    if (!flat) this.pack = new Package(file);
    if (this.pack?.xml("META-INF/manifest.xml")?.getElementsByTagNameNS("*", "encryption-data").length) throw new UserError(`${file.name} is protected with a password. Open it, take the password off, then save it again.`);
    const content = flat ? parse(file.bytes) : this.pack!.xml("content.xml");
    if (!content) throw new UserError(`${file.name} is damaged: it has no content.`);
    const roots = [flat ? undefined : this.pack!.xml("styles.xml"), content];
    for (const root of roots) for (const holder of [kid(root, "styles"), kid(root, "automatic-styles"), kid(root, "master-styles"), kid(root, "font-face-decls")]) for (const one of kids(holder)) {
      const name = attr(one, "name") ?? "";
      // The hidden styles of styles.xml and content.xml can have the same names.
      const key = `${attr(one, "family")} ${name}`;
      if (one.localName === "style") this.styles.set(holder!.localName === "automatic-styles" && root === roots[0] && roots[0] ? `master ${key}` : key, one);
      if (one.localName === "default-style") this.usual.set(attr(one, "family")!, one);
      if (one.localName === "font-face") this.fonts.set(name, (attr(one, "font-family") ?? name).replace(/['"]/g, ""));
      if (one.localName === "list-style") this.lists.set(name, one);
      if (one.localName === "outline-style") this.outline = one;
      if (one.localName === "master-page") this.masters.set(name, one);
      if (one.localName === "page-layout") this.layouts.set(name, one);
      if (/^(gradient|fill-image)$/.test(one.localName)) this.fills.set(name, one);
    }
    this.outline ??= kid(kid(roots[0] ?? content, "styles"), "outline-style");
    const body = kid(content, "body")?.firstElementChild;
    if (!body) throw new UserError(`${file.name} is damaged: it has no content.`);
    this.body = body;
    this.title = (flat ? kid(content, "meta") : kid(this.pack!.xml("meta.xml"), "meta"))?.getElementsByTagNameNS("*", "title")[0]?.textContent ?? "";
  }

  inMaster = false; // reading a header, or what all slides share

  style(name: string | undefined, family: string): Element | undefined {
    return (this.inMaster ? this.styles.get(`master ${family} ${name}`) : undefined) ?? this.styles.get(`${family} ${name}`);
  }
  chain(name: string | undefined, family: string): Element[] {
    const found: Element[] = [];
    for (let style = this.style(name, family); style && !found.includes(style); style = this.style(attr(style, "parent-style-name"), family)) found.unshift(style);
    return found;
  }
  look(name: string | undefined, family: string): Look {
    const usual = this.usual.get(family);
    return this.settings([...(usual ? [usual] : []), ...this.chain(name, family)]);
  }
  /** What styles say together, the last one wins. */
  settings(styles: Element[]): Look {
    const look: Look = {};
    for (const style of styles) for (const holder of kids(style)) {
      const kind = holder.localName.replace("-properties", "");
      const own = attributes(holder);
      // A percentage is a part of the size of the style above.
      if (own["font-size"]?.endsWith("%")) own["font-size"] = `${(length(look.text?.["font-size"] ?? "12pt") * number(own["font-size"])) / 100}pt`;
      look[kind] = { ...look[kind], ...own };
    }
    return look;
  }

  font(text: Record<string, string>): string {
    return (this.fonts.get(text["font-name"] ?? "") ?? text["font-family"] ?? text["font-name"] ?? "Times New Roman").replace(/['";<>]/g, "");
  }
  textCss(text: Record<string, string> = {}): string {
    const css: string[] = [];
    if (text["font-name"] || text["font-family"]) css.push(`font-family:'${this.font(text)}'`);
    if (text["font-size"]) css.push(`font-size:${text["font-size"].endsWith("%") ? text["font-size"] : `${length(text["font-size"])}pt`}`);
    if (text["font-weight"]) css.push(`font-weight:${text["font-weight"]}`);
    if (text["font-style"]) css.push(`font-style:${text["font-style"]}`);
    if (text.color && text["use-window-font-color"] !== "true") css.push(`color:${text.color}`);
    if (text["background-color"] && text["background-color"] !== "transparent") css.push(`background:${text["background-color"]}`, ...(css.some((rule) => rule.startsWith("color:")) ? [] : [`color:${contrast(text["background-color"])}`]));
    const lines = [text["text-underline-style"] && text["text-underline-style"] !== "none" && "underline", ((text["text-line-through-style"] && text["text-line-through-style"] !== "none") || (text["text-line-through-type"] && text["text-line-through-type"] !== "none")) && "line-through"].filter(Boolean);
    if (lines.length) css.push(`text-decoration:${lines.join(" ")}${/dot|dash/.exec(text["text-underline-style"] ?? "")?.[0].replace("dot", " dotted").replace("dash", " dashed") ?? ""}`);
    const [place, part] = (text["text-position"] ?? "").split(" ");
    // The place is a part of the size of the letters beside, and the CSS counts it in these smaller letters.
    if (place && place !== "0%") css.push(`vertical-align:${(place === "super" ? 33 : place === "sub" ? -14 : number(place)) / number(part ?? "58%")}em`, `font-size:${part ?? "58%"}`, "line-height:0");
    if (text["text-transform"]) css.push(`text-transform:${text["text-transform"]}`);
    if (text["font-variant"] === "small-caps") css.push("text-transform:uppercase", "font-size:80%");
    if (text["letter-spacing"] && text["letter-spacing"] !== "normal") css.push(`letter-spacing:${length(text["letter-spacing"])}pt`);
    return css.join(";");
  }
  /** The usual color of a text over this background. The text's own color comes after it, and wins. */
  backCss(back: string | undefined): string { return back && back !== "transparent" ? `color:${contrast(back)};` : ""; }
  boxCss(own: Record<string, string> = {}): string {
    return Object.entries(own).filter(([name, value]) => /^(border|padding)(-(top|right|bottom|left))?$/.test(name) || (name === "background-color" && value !== "transparent"))
      .map(([name, value]) => `${name}:${name.startsWith("border") && value !== "none" ? value.replace(/^[\d.]+\w+/, (width) => `${Math.max(0.25, length(width))}pt`) : name.startsWith("padding") ? `${length(value)}pt` : value}`).join(";");
  }

  /** The picture at an address inside the file, or written in it. */
  picture(image: Element): string | undefined {
    const inner = kid(image, "binary-data")?.textContent;
    const name = decodeURIComponent((attr(image, "href") ?? "").replace(/^\.\//, ""));
    const bytes = inner ? Uint8Array.from(atob(inner.replace(/\s/g, "")), (letter) => letter.charCodeAt(0)) : this.pack?.bytes(name);
    const url = bytes?.length ? pictureUrl(name || "x", bytes) : undefined;
    if (!url) this.notes.add("A picture in an old format, or that is not inside the file, is not shown.");
    return url;
  }

  /** The equation that a frame holds, when it has no picture of it. */
  private math(frame: Element): Element | undefined {
    const object = kid(frame, "object");
    if (!object || kid(frame, "image")) return undefined;
    const own = kid(object, "math") ?? this.pack?.xml(`${(attr(object, "href") ?? "").replace(/^\.\/|\/$/g, "")}/content.xml`);
    return own?.localName === "math" ? own : undefined;
  }

  // Text

  inline(parent: Element, page?: string): string {
    let html = "";
    for (const node of parent.childNodes) {
      if (node.nodeType === 3) { html += escape(node.textContent!.replace(/[\t\r\n ]+/g, " ")); continue; }
      if (node.nodeType !== 1) continue;
      const child = node as Element;
      switch (child.localName) {
        case "span": html += `<span style="${escape(this.textCss(this.look(attr(child, "style-name"), "text").text))}">${this.inline(child, page)}</span>`; break;
        case "a": html += `<a href="${escape(attr(child, "href") ?? "")}">${this.inline(child, page)}</a>`; break;
        case "s": html += "\u00a0".repeat(Math.min(1000, number(attr(child, "c")) || 1)); break;
        case "tab": html += `<span class="pdf-tab"></span>`; break;
        case "line-break": html += "<br>"; break;
        case "page-number": html += page ?? PAGE; break;
        case "page-count": html += PAGES; break;
        case "bookmark": case "bookmark-start": html += `<span id="${escape(attr(child, "name") ?? "")}"></span>`; break;
        case "note": {
          const end = attr(child, "note-class") === "endnote";
          const id = `n${++this.noteCount}`;
          const label = escape(kid(child, "note-citation")?.textContent ?? "");
          html += `<span style="font-size:58%;vertical-align:.57em;line-height:0"${end ? "" : ` data-call="${id}"`}>${label}</span>`;
          const text = this.blocks([...(kid(child, "note-body")?.children ?? [])], 0).replace(/(<(?:div|h\d)[^>]*>)/, `$1${label} `);
          if (end) this.endnotes.push(text); else this.footnotes.push(`<div data-note="${id}" style="display:flow-root;clear:both;padding-top:2pt">${this.footnotes.length > this.ruled ? "" : RULE}${text}</div>`);
          break;
        }
        case "annotation": this.notes.add("The comments are not shown."); break;
        case "frame": {
          const math = this.math(child);
          html += math ? `<span style="font-family:Cambria">${mathEquation(math)}</span>` : this.anchored(child);
          break;
        }
        case "custom-shape": case "rect": case "ellipse": case "line": case "g": html += this.anchored(child); break;
        case "annotation-end": case "bookmark-end": case "soft-page-break": case "tracked-changes": case "change-start": case "change-end": case "change": break;
        default: html += this.inline(child, page);
      }
    }
    return html;
  }

  private paper: Paper = { width: 400, height: 400, margin: 0 };
  private get inner(): number { const [, right, , left] = marginsOf(this.paper); return this.paper.width - right - left; } // the width of the text, in points
  setPaper(paper: Paper): void { this.paper = paper; }
  loose: string[] = []; // the drawings of a header or a footer that have their place on the sheet

  /** A picture or box in the line, or beside the text. */
  private anchored(frame: Element): string {
    const graphic = this.look(attr(frame, "style-name"), "graphic").graphic ?? {};
    const [x, y, width, height] = [length(attr(frame, "x")), length(attr(frame, "y")), /%$/.test(attr(frame, "rel-width") ?? "") ? (this.inner * number(attr(frame, "rel-width"))) / 100 : length(attr(frame, "width")), length(attr(frame, "height"))];
    const html = this.shape(frame, 0, 0);
    const kind = attr(frame, "anchor-type") ?? "paragraph";
    const box = `position:relative;width:${width}pt;height:${height}pt;text-indent:0;text-align:left;break-inside:avoid`;
    if (kind === "as-char") return `<span style="display:inline-block;vertical-align:baseline;${box}">${html}</span>`;
    const [top, end, bottom, start] = marginsOf(this.paper);
    const [relX, relY] = ["horizontal-rel", "vertical-rel"].map((name) => graphic[name] ?? (kind === "page" ? "page" : "paragraph"));
    // The part of the page that the place is told from: where it starts, from the margin, and its size.
    const [fromX, wide] = relX === "page" ? [-start, this.paper.width] : relX === "page-start-margin" ? [-start, start] : relX === "page-end-margin" ? [this.inner, end] : [0, this.inner];
    const [fromY, high] = relY === "page" ? [-top, this.paper.height] : [0, this.paper.height - top - bottom];
    const onPage = relY === "page" || relY === "page-content";
    const [across, down] = [graphic["horizontal-pos"], graphic["vertical-pos"]];
    const drawing: Drawing = {
      html, width, height, inner: this.inner, onPage, behind: graphic["run-through"] === "background", order: number(attr(frame, "z-index")),
      x: fromX + (across === "center" ? (wide - width) / 2 : across === "right" ? wide - width : across === "left" ? 0 : x),
      y: fromY + (onPage && down === "middle" ? (high - height) / 2 : onPage && down === "bottom" ? high - height : onPage && down === "top" ? 0 : y),
      wrap: graphic.wrap === "run-through" ? "none" : (graphic.wrap ?? "none") === "none" ? "above" : "around",
    };
    if (!onPage || !this.inMaster) return placed(drawing);
    this.loose.push(onSheet(drawing, this.paper));
    return "";
  }

  paragraph(element: Element, extra: { css?: string; prefix?: string; stop?: number; ownMargin?: boolean; family?: string; base?: Record<string, string>; page?: string } = {}): string {
    const name = attr(element, "style-name");
    const look = this.look(name, extra.family ?? "paragraph");
    const own = look.paragraph ?? {};
    const text = { ...extra.base, ...look.text };
    const css: string[] = [];
    const right = own["writing-mode"]?.startsWith("rl");
    const margin = (side: string): number => length(own[`margin-${side}`] ?? own.margin);
    const list = extra.css !== undefined && !extra.ownMargin;
    css.push(`margin:${margin("top")}pt ${margin("right")}pt ${margin("bottom")}pt ${list ? 0 : margin("left")}pt`);
    if (own["text-indent"] && !list) css.push(`text-indent:${length(own["text-indent"])}pt`);
    if (own["text-align"]) css.push(`text-align:${own["text-align"]}`);
    css.push(`direction:${right ? "rtl" : own["writing-mode"]?.startsWith("lr") ? "ltr" : "inherit"}`); // one that says nothing, or "page", follows what it is in
    css.push(this.backCss(own["background-color"]), this.textCss(text).replace(/(vertical-align|line-height|text-decoration|background):[^;]*;?/g, ""));
    const high = own["line-height"];
    if (high?.endsWith("%")) css.push(`line-height:${lineHeight(number(high) / 100, this.font(text))}`); else if (high && high !== "normal") css.push(`line-height:${length(high)}pt`);
    const least = length(own["line-height-at-least"]);
    css.push(this.boxCss(own));
    if (own["break-before"] === "page" && !this.inTable) css.push("break-before:page");
    if (own["break-after"] === "page" && !this.inTable) css.push("break-after:page");
    if (own["keep-with-next"] === "always") css.push("break-after:avoid");
    if (own["keep-together"] === "always") css.push("break-inside:avoid");
    if (extra.css) css.push(extra.css);
    const underlined = /text-decoration:[^;]*/.exec(this.textCss(text))?.[0];
    let html = this.inline(element, extra.page);
    // Lines are as high as the letters they have, not as those of the paragraph, when none are in it.
    const size = /font-size:([\d.]+)pt/.exec(/<span style="([^"]*)">[^<]/.exec(html)?.[1] ?? "")?.[1];
    const bare = [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim());
    if (size && !bare) css.push(`font-size:${size}pt`);
    if (least > 1.2 * (size && !bare ? Number(size) : length(text["font-size"] ?? "12pt"))) css.push(`line-height:${least}pt`);
    if (html.includes(PLACED)) css.push("position:relative");
    if (underlined) html = `<span style="${underlined}">${html}</span>`;
    let stops = "";
    if (html.includes("pdf-tab") || extra.prefix?.includes("pdf-tab")) {
      const tabs = [...(extra.family ? [] : this.chain(name, "paragraph"))].reverse().map((style) => kid(style, "paragraph-properties", "tab-stops")).find(Boolean);
      const shift = margin("left");
      const all = kids(tabs, "tab-stop").map((tab) => { const at = length(attr(tab, "position")) + shift; return { at, text: `${at},${{ center: "center", right: "right", char: "decimal" }[attr(tab, "type") ?? ""] ?? "left"},${attr(tab, "leader-text") ?? (attr(tab, "leader-style") && attr(tab, "leader-style") !== "none" ? "." : "")}` }; });
      if (extra.stop) all.push({ at: extra.stop, text: `${extra.stop},left,` });
      stops = ` data-stops="${escape(all.sort((one, other) => one.at - other.at).map((stop) => stop.text).join(";"))}|${this.tabStep}"`;
    }
    const level = element.localName === "h" && !this.inMaster ? Math.min(6, number(attr(element, "outline-level")) || 1) : 0;
    const tag = level ? `h${level}` : "div";
    return `<${tag} class="p${/^[\d.]+[a-z]/.test(high ?? "") ? " exact" : ""}" style="${escape(css.join(";"))}"${stops}>${extra.prefix ?? ""}${html.replace(/<[^>]*>/g, "").trim() || /<(img|svg|br|div)/.test(html) ? html : `${html}<br>`}</${tag}>`;
  }

  /** The number or sign of a list item, and the CSS of its place. */
  private marker(style: Element | undefined, key: string, depth: number, start: string | undefined): { css: string; prefix: string; stop: number } {
    const level = kids(style).find((one) => number(attr(one, "level")) === depth + 1);
    const place = kid(level, "list-level-properties");
    const label = kid(place, "list-level-label-alignment");
    const count = this.counts.get(key) ?? [];
    this.counts.set(key, count);
    count[depth] = start !== undefined ? number(start) : (count[depth] ?? (number(attr(level, "start-value")) || 1) - 1) + 1;
    count.length = depth + 1;
    const write = (at: number): string => {
      const kind = attr(kids(style).find((one) => number(attr(one, "level")) === at + 1), "num-format") ?? "1";
      const value = count[at] ?? 1;
      return kind === "a" ? letters(value) : kind === "A" ? letters(value).toUpperCase() : kind === "i" ? roman(value) : kind === "I" ? roman(value).toUpperCase() : kind ? String(value) : "";
    };
    let text = "";
    if (level?.localName === "list-level-style-bullet") text = (attr(level, "bullet-char") ?? "•").replace(/[\ue000-\uf8ff]/g, "•");
    else if (level?.localName === "list-level-style-image") text = "•";
    else if (level && attr(level, "num-format") !== "") text = (attr(level, "num-prefix") ?? "") + Array.from({ length: Math.min(depth + 1, number(attr(level, "display-levels")) || 1) }, (_, index, all = Math.min(depth + 1, number(attr(level, "display-levels")) || 1)) => write(depth - all + 1 + index)).join(".") + (attr(level, "num-suffix") ?? "");
    const [left, first] = label ? [length(attr(label, "margin-left")), length(attr(label, "text-indent"))] : [length(attr(place, "space-before")) + length(attr(place, "min-label-width")), -length(attr(place, "min-label-width"))];
    const own = this.textCss({ ...this.look(attr(level, "style-name"), "text").text, ...attributes(kid(level, "text-properties")) }).replace(/font-family:'[^']*(symbol|wingdings)[^']*';?/i, "");
    const after = attr(label, "label-followed-by") ?? "listtab";
    return { css: `margin-left:${left}pt;text-indent:${first}pt`, prefix: text ? `<span style="${escape(own)}">${escape(text)}</span>${after === "listtab" ? `<span class="pdf-tab"></span>` : after === "space" ? " " : ""}` : "", stop: left };
  }

  private listCount = 0;
  private lastLists = new Map<string, string>(); // the last list of each style, that another one can go on with
  list(element: Element, depth: number, above: { style?: Element; key?: string } = {}, family?: string, base?: Record<string, string>, page?: string): string {
    const name = attr(element, "style-name");
    const style = this.lists.get(name ?? "") ?? above.style;
    let key = above.key;
    if (!key) {
      const goesOn = attr(element, "continue-numbering") === "true" ? this.lastLists.get(name ?? "") : this.lastLists.get(`#${attr(element, "continue-list")}`);
      key = goesOn ?? `list ${++this.listCount}`;
      this.lastLists.set(name ?? "", key);
      if (attr(element, "id")) this.lastLists.set(`#${attr(element, "id")}`, key);
    }
    return kids(element).flatMap((item) => {
      if (!/^list-(item|header)$/.test(item.localName)) return [];
      let first = item.localName === "list-item";
      return kids(item).map((child) => {
        if (child.localName === "list") return this.list(child, depth + 1, { style, key }, family, base, page);
        if (!/^[ph]$/.test(child.localName)) return this.blocks([child], depth);
        const { css, prefix, stop } = first ? this.marker(style, key, depth, attr(item, "start-value")) : { ...this.marker(style, `${key} rest`, depth, undefined), prefix: "" };
        first = false;
        const auto = kid(this.style(attr(child, "style-name"), "paragraph"), "paragraph-properties");
        const ownMargin = !family && attr(auto, "margin-left") !== undefined;
        return this.paragraph(child, { css: ownMargin ? css.replace(/margin-left:[^;]*;/, "") : css, prefix, stop, ownMargin, family, base, page });
      });
    }).join("");
  }

  blocks(elements: Element[], depth: number, options: { family?: string; base?: Record<string, string>; page?: string } = {}): string {
    return elements.map((element) => {
      switch (element.localName) {
        case "p": return this.paragraph(element, options);
        case "h": {
          const level = number(attr(element, "outline-level")) - 1;
          const own = kids(this.outline).find((one) => number(attr(one, "level")) === level + 1);
          return own && attr(own, "num-format") && attr(element, "is-list-header") !== "true" ? this.paragraph(element, this.marker(this.outline, "outline", level, attr(element, "start-value"))) : this.paragraph(element, options);
        }
        case "list": return this.list(element, depth, {}, options.family, options.base, options.page);
        case "table": return this.table(element);
        case "section": {
          const columns = kid(this.style(attr(element, "style-name"), "section"), "section-properties", "columns");
          const count = number(attr(columns, "column-count"));
          const inner = this.blocks(kids(element), depth, options);
          if (count < 2) return inner;
          const gap = length(attr(columns, "column-gap")) || 14;
          return inColumns(inner, equalColumns(count, gap, this.inner));
        }
        case "frame": case "custom-shape": case "rect": case "ellipse": case "g": return `<div style="position:relative">${this.anchored(element)}</div>`;
        case "sequence-decls": case "forms": case "tracked-changes": case "variable-decls": case "user-field-decls": case "soft-page-break": case "table-of-content-source": case "alphabetical-index-source": return "";
        default: return this.blocks(kids(element), depth, options);
      }
    }).join("");
  }

  private inTable = false; // where nothing starts a page
  table(element: Element, width?: number): string {
    const outside = this.inTable;
    this.inTable = true;
    const own = this.look(attr(element, "style-name"), "table");
    const settings = own.table ?? {};
    const inGroups = (parent: Element, name: string): Element[] => kids(parent).flatMap((child) => (child.localName === name ? [child] : /^table-(columns|column-group|header-columns|rows|row-group)$/.test(child.localName) ? inGroups(child, name) : []));
    const said = inGroups(element, "table-column").flatMap((column) => Array<number>(Math.min(200, number(attr(column, "number-columns-repeated")) || 1)).fill(length(this.look(attr(column, "style-name"), "table-column")["table-column"]?.["column-width"])));
    // A table that says no width at all fills the text, with columns of one width.
    const isFree = !width && !settings.width && !settings["rel-width"] && !said.some(Boolean);
    const columns = isFree ? said.map(() => 1) : said;
    const row = (line: Element): string => {
      const look = this.look(attr(line, "style-name"), "table-row")["table-row"] ?? {};
      const cells = kids(line).map((cell) => {
        if (cell.localName !== "table-cell") return "";
        const inner = this.look(attr(cell, "style-name") ?? attr(line, "default-cell-style-name"), "table-cell");
        const properties = { ...inner.graphic, ...inner["table-cell"] };
        const fill = properties["fill-color"] && properties.fill !== "none" ? `background:${properties["fill-color"]};` : "";
        const [across, down] = [number(attr(cell, "number-columns-spanned")) || 1, number(attr(cell, "number-rows-spanned")) || 1];
        const base = inner.text ? { base: inner.text } : {};
        const right = own.table?.["writing-mode"]?.startsWith("rl");
        return `<td${across > 1 ? ` colspan="${across}"` : ""}${down > 1 ? ` rowspan="${down}"` : ""} style="${escape(`${fill}${this.backCss(properties["background-color"] ?? (fill ? properties["fill-color"] : undefined))}${this.boxCss({ ...inner.paragraph, ...properties })};vertical-align:${properties["vertical-align"] || properties["textarea-vertical-align"] || "top"}${right ? ";direction:rtl" : ""}`)}">${this.blocks(kids(cell), 0, base)}</td>`.repeat(Math.min(200, number(attr(cell, "number-columns-repeated")) || 1));
      });
      const height = length(look["row-height"] ?? look["min-row-height"]);
      return `<tr${height ? ` style="height:${height}pt"` : ""}>${cells.join("")}</tr>`.repeat(Math.min(100, number(attr(line, "number-rows-repeated")) || 1));
    };
    const head = kids(element, "table-header-rows").flatMap((rows) => inGroups(rows, "table-row")).map(row).join("");
    const total = columns.reduce((sum, one) => sum + one, 0);
    const known = columns.length > 0 && columns.every(Boolean);
    const wide = width ?? (settings["rel-width"] ? (this.inner * number(settings["rel-width"])) / 100 : length(settings.width) || total);
    const css = [known ? `table-layout:fixed;width:${isFree ? "100%" : `${wide}pt`}` : wide ? `width:${wide}pt` : ""];
    css.push(`margin:${length(settings["margin-top"])}pt ${settings.align === "center" ? "auto" : settings.align === "right" ? "0" : "auto"} ${length(settings["margin-bottom"])}pt ${settings.align === "center" || settings.align === "right" ? "auto" : `${length(settings["margin-left"])}pt`}`);
    if (settings["break-before"] === "page") css.push("break-before:page");
    if (settings["writing-mode"]?.startsWith("rl")) css.push("direction:rtl");
    const html = `<table style="${css.join(";")}">${known ? `<colgroup>${columns.map((one) => `<col style="width:${(100 * one) / total}%">`).join("")}</colgroup>` : ""}${head ? `<thead>${head}</thead>` : ""}<tbody>${inGroups(element, "table-row").map(row).join("")}</tbody></table>`;
    this.inTable = outside;
    return html;
  }

  // Drawings

  /** A shape at its place on the slide, or at `x` and `y` when they are given. */
  shape(element: Element, x = length(attr(element, "x")), y = length(attr(element, "y")), page?: string): string {
    const family = attr(element, "style-name") && this.style(attr(element, "style-name"), "presentation") ? "presentation" : "graphic";
    const look = this.look(attr(element, "style-name"), family);
    const graphic = look.graphic ?? {};
    let [width, height] = [length(attr(element, "width")), length(attr(element, "height"))];
    if (element.localName === "g") return kids(element).map((child) => this.shape(child, undefined, undefined, page)).join("");
    let turn = "";
    const move = attr(element, "transform");
    if (move) {
      const angle = number(/rotate\s*\(([^)]*)\)/.exec(move)?.[1]);
      const [across, down] = (/translate\s*\(([^)]*)\)/.exec(move)?.[1] ?? "0 0").trim().split(/[\s,]+/);
      [x, y] = [length(across), length(down)];
      if (angle) turn = `transform-origin:0 0;transform:rotate(${(-angle * 180) / Math.PI}deg);`;
    }
    const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((name) => length(attr(element, name))) as [number, number, number, number];
    const line = /^(line|connector|measure)$/.test(element.localName);
    if (line) [x, y, width, height] = [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)];
    const at = `position:absolute;left:${x}pt;top:${y}pt;width:${width}pt;height:${height}pt;${turn}`;
    if (element.localName === "frame") {
      const image = kid(element, "image");
      const box = kid(element, "text-box");
      const table = kid(element, "table");
      if (table) return `<span style="display:block;${at}">${this.table(table, width)}</span>`;
      if (box) return this.box(kids(box), look, `${at}`, family, page, attr(element, "min-height") ?? attr(box, "min-height"), height);
      const url = image && this.picture(image);
      if (kid(element, "object") && !url) this.notes.add("A chart or another inserted object is not shown.");
      return url ? `<span style="display:block;${at}${this.boxCss(graphic)}"><img src="${url}" style="width:100%;height:100%;display:block"></span>` : "";
    }
    const stroke = graphic.stroke === "none" ? "none" : graphic["stroke-color"] ?? (graphic.stroke ? "#3465a4" : line ? "#000" : "none");
    const thick = Math.max(0.5, length(graphic["stroke-width"]));
    const fill = this.fill(graphic);
    const pen = `stroke="${stroke}" stroke-width="${thick}"${graphic.stroke === "dash" ? ` stroke-dasharray="${thick * 4} ${thick * 2}"` : ""}`;
    const paint = fill.startsWith("#") ? fill : fill ? "url(#g)" : "none";
    const [w, h] = [width || 0.1, height || 0.1]; // the browser gives no place to less
    const kind = attr(kid(element, "enhanced-geometry"), "type") ?? "";
    if (kind && !/^(ooxml-)?(rect|rectangle|round-rectangle|roundRect|ellipse|circle|text-?box|mso-spt202)$/i.test(kind) && !SHAPES[kind.replace("ooxml-", "")]) this.notes.add("Some drawn shapes are shown as rectangles.");
    const polygon = (points: string): string => `<polygon points="${points.split(" ").map((point) => { const [px, py] = point.split(",").map(Number) as [number, number]; return `${(px * w) / 100},${(py * h) / 100}`; }).join(" ")}" fill="${paint}" ${pen}/>`;
    const path = attr(element, "d") ?? "";
    const [, , boxWidth, boxHeight] = (attr(element, "viewBox") ?? `0 0 ${w} ${h}`).split(" ").map(Number) as [number, number, number, number];
    const drawn = line ? `<line x1="${x1 - x}" y1="${y1 - y}" x2="${x2 - x}" y2="${y2 - y}" ${pen}/>`
      : path || attr(element, "points") ? `<g transform="scale(${w / (boxWidth || 1)} ${h / (boxHeight || 1)})">${path ? `<path d="${escape(path)}"` : `<${element.localName === "polygon" ? "polygon" : "polyline"} points="${attr(element, "points")}"`} fill="${element.localName === "polyline" ? "none" : paint}" stroke="${stroke}" stroke-width="${(thick * (boxWidth || 1)) / w}"/></g>`
      : /ellipse|circle/.test(element.localName + kind) ? `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2}" ry="${h / 2}" fill="${paint}" ${pen}/>`
      : SHAPES[kind.replace("ooxml-", "")] ? polygon(SHAPES[kind.replace("ooxml-", "")]!)
      : `<rect width="${w}" height="${h}" rx="${/round/i.test(kind) ? Math.min(w, h) / 6 : length(attr(element, "corner-radius"))}" fill="${paint}" ${pen}/>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;left:0;top:0;overflow:visible" width="${w}pt" height="${h}pt" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${fill && !fill.startsWith("#") ? `<defs>${fill}</defs>` : ""}${drawn}</svg>`;
    const text = kids(element).filter(({ localName }) => /^(p|list|h)$/.test(localName));
    return `<span style="display:block;${at}">${svg}${text.some((one) => one.textContent!.trim()) ? this.box(text, { ...look, graphic: { ...graphic, fill: "none", stroke: "none", "textarea-vertical-align": graphic["textarea-vertical-align"] ?? "middle" } }, `position:absolute;left:0;top:0;width:${w}pt;height:${h}pt;`, family, page) : ""}</span>`;
  }

  /** A color, a gradient for an SVG, or nothing. */
  fill(graphic: Record<string, string>): string {
    if (graphic.fill === "none" || (!graphic.fill && !graphic["fill-color"])) return "";
    const gradient = graphic.fill === "gradient" ? this.fills.get(graphic["fill-gradient-name"] ?? "") : undefined;
    if (!gradient) return graphic["fill-color"] ?? "#729fcf";
    const [start, end] = [attr(gradient, "start-color") ?? "#fff", attr(gradient, "end-color") ?? "#fff"];
    const stops = (from: string, to: string): string => `<stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/>`;
    if (!/^(linear|axial)$/.test(attr(gradient, "style") ?? "linear")) return `<radialGradient id="g">${stops(end, start)}</radialGradient>`;
    const angle = number(attr(gradient, "angle")) / (/deg$/.test(attr(gradient, "angle") ?? "") ? 1 : 10);
    return `<linearGradient id="g" x1="0" y1="0" x2="0" y2="1" gradientTransform="rotate(${-angle} 0.5 0.5)">${stops(start, end)}</linearGradient>`;
  }

  private box(children: Element[], look: Look, at: string, family: string, page?: string, least?: string, height = 0): string {
    const graphic = look.graphic ?? {};
    const inset = (side: string): number => length(graphic[`padding-${side}`] ?? graphic.padding ?? (family === "graphic" && !this.slides ? "0" : side === "top" || side === "bottom" ? "3.6pt" : "7.2pt"));
    const place = { middle: "center", bottom: "flex-end" }[graphic["textarea-vertical-align"] ?? ""] ?? "flex-start";
    const fill = this.fill(graphic);
    const css = [at, `padding:${inset("top")}pt ${inset("right")}pt ${inset("bottom")}pt ${inset("left")}pt`, `box-sizing:border-box;display:flex;flex-direction:column;justify-content:${place}`, fill.startsWith("#") ? `background:${fill}` : "", this.boxCss({ ...Object.fromEntries(Object.entries(graphic).filter(([name]) => !name.startsWith("padding"))) })];
    if (graphic.stroke && graphic.stroke !== "none" && graphic["stroke-color"]) css.push(`border:${Math.max(0.5, length(graphic["stroke-width"]))}pt solid ${graphic["stroke-color"]}`);
    if (least) css.push(`height:auto;min-height:${Math.max(height, length(least))}pt`);
    const base = look.text;
    // The text of a shape follows the paragraph settings of its style.
    const align = look.paragraph?.["text-align"] ? `text-align:${look.paragraph["text-align"]};` : "";
    return `<div style="${escape(css.join(";"))}"><div style="${escape(`${align}${this.textCss(base)}`)}">${this.blocks(children, 0, { base, page })}</div></div>`;
  }
  slides = false;
}

/** Usual shapes, in hundredths of their size. */
const SHAPES: Record<string, string> = {
  "isosceles-triangle": "50,0 100,100 0,100", "right-triangle": "0,0 100,100 0,100", triangle: "50,0 100,100 0,100", diamond: "50,0 100,50 50,100 0,50", parallelogram: "25,0 100,0 75,100 0,100", trapezoid: "0,0 100,0 78,100 22,100",
  hexagon: "25,0 75,0 100,50 75,100 25,100 0,50", octagon: "29,0 71,0 100,29 100,71 71,100 29,100 0,71 0,29", pentagon: "50,0 100,38 81,100 19,100 0,38",
  "right-arrow": "0,25 75,25 75,0 100,50 75,100 75,75 0,75", rightArrow: "0,25 75,25 75,0 100,50 75,100 75,75 0,75", "left-arrow": "100,25 25,25 25,0 0,50 25,100 25,75 100,75", "up-arrow": "25,100 25,25 0,25 50,0 100,25 75,25 75,100", "down-arrow": "25,0 25,75 0,75 50,100 100,75 75,75 75,0",
  "left-right-arrow": "0,50 20,0 20,25 80,25 80,0 100,50 80,100 80,75 20,75 20,100", chevron: "0,0 75,0 100,50 75,100 0,100 25,50", "pentagon-right": "0,0 75,0 100,50 75,100 0,100", star5: "50,0 61,35 98,35 68,57 79,91 50,70 21,91 32,57 2,35 39,35", cross: "25,0 75,0 75,25 100,25 100,75 75,75 75,100 25,100 25,75 0,75 0,25 25,25",
};

/** Read a text document, .odt, .ott or .fodt. */
export function odt(file: InputFile): Flow {
  const reader = new Reader(file);
  if (reader.body.localName !== "text") throw new UserError(`${file.name} is not a text document.`);
  const groups: { master?: string; elements: Element[]; first?: string }[] = [];
  const usual = reader.masters.has("Standard") ? "Standard" : [...reader.masters.keys()][0];
  for (const element of kids(reader.body)) {
    if (/-decls$|^(forms|tracked-changes)$/.test(element.localName)) continue;
    const family = element.localName === "table" ? "table" : "paragraph";
    // The first page of a list or of an index decides for all of it.
    const lead = /^(list|section|table-of-content|index-body)$/.test(element.localName) ? element.querySelector("*|p, *|h") ?? element : element;
    const names = reader.chain(attr(lead, "style-name"), lead === element ? family : "paragraph");
    const master = names.map((style) => attr(style, "master-page-name")).filter(Boolean).at(-1);
    if (master || !groups.length) {
      const start = names.map((style) => kid(style, `${family}-properties`)).map((one) => attr(one, "page-number")).filter((one) => one && one !== "auto").at(-1);
      groups.push({ master: master ?? usual, elements: [], ...(start && { first: start }) });
    }
    groups.at(-1)!.elements.push(element);
  }
  const sections: Section[] = groups.map(({ master: name, elements, first }) => {
    const master = reader.masters.get(name ?? "");
    const nextName = attr(master, "next-style-name");
    const next = nextName && nextName !== name ? reader.masters.get(nextName) : undefined;
    const layout = reader.layouts.get(attr(master, "page-layout-name") ?? "");
    const own = attributes(kid(layout, "page-layout-properties"));
    const side = (which: string): number => length(own[`margin-${which}`] ?? own.margin ?? "2cm") + length(own[`padding-${which}`] ?? own.padding);
    const paper: Paper = { width: length(own["page-width"] ?? "21cm"), height: length(own["page-height"] ?? "29.7cm"), margin: 0, exact: true, margins: [side("top"), side("right"), side("bottom"), side("left")] };
    const inner = paper.width - paper.margins![1] - paper.margins![3];
    reader.setPaper(paper);
    const running = (kind: "header" | "footer"): Running => {
      const settings = attributes(kid(layout, `${kind}-style`, "header-footer-properties"));
      const gap = length(settings[kind === "header" ? "margin-bottom" : "margin-top"]);
      const write = (holder: Element | undefined): { html: string; loose: string } | undefined => {
        if (!holder || attr(holder, "display") === "false") return undefined;
        reader.inMaster = true;
        reader.loose = [];
        const html = reader.blocks(kids(holder), 0);
        reader.inMaster = false;
        return { html: `<div style="padding-${kind === "header" ? "bottom" : "top"}:${gap}pt;min-height:${Math.max(0, length(settings["min-height"] ?? settings.height) - gap)}pt">${html}</div>`, loose: reader.loose.join("") };
      };
      const [usual, even, special] = [write(kid(next ?? master, kind)), write(kid(next ?? master, `${kind}-left`)), next ? write(kid(master, kind)) : write(kid(master, `${kind}-first`))];
      return { ...(usual && { default: usual }), ...(even && { even }), ...(special && { first: special }) };
    };
    const [header, footer] = [running("header"), running("footer")];
    const before = reader.footnotes.length;
    reader.ruled = before;
    let body = reader.blocks(elements, 0);
    const count = number(attr(kid(layout, "page-layout-properties", "columns"), "column-count"));
    if (count > 1) { const gap = length(attr(kid(layout, "page-layout-properties", "columns"), "column-gap")) || 14; body = inColumns(body, equalColumns(count, gap, inner)); }
    if (elements === groups.at(-1)!.elements && reader.endnotes.length) body += `<div style="width:30%;border-top:0.5pt solid #000;margin:12pt 0 4pt"></div>${reader.endnotes.join("")}`;
    return { body: body + reader.footnotes.slice(before).join(""), paper, header, footer, headerAt: paper.margins![0], footerAt: paper.margins![2], background: own["background-color"] ?? "transparent", titlePage: Boolean(next || kid(master, "header-first") || kid(master, "footer-first")), ...(first && { firstPage: number(first) }) };
  });
  if (kids(reader.body).some((one) => one.localName === "tracked-changes" && one.children.length)) reader.notes.add("The tracked changes are shown as accepted: what was added is there, and what was deleted is not.");
  return { sections, evenAndOdd: sections.some(({ header, footer }) => header.even || footer.even), title: reader.title, notes: [...reader.notes] };
}

/** The looks of the sheets of an .ods file. */
export function readOds(file: InputFile, notes: Set<string>): [string, Looks][] {
  const reader = new Reader(file);
  const LAST = 2000; // the styles of the empty rows and columns that end a sheet are not followed further
  const looks = new Map<string, CellLook>();
  const cssOf = ({ text = {}, "table-cell": cell = {} }: Look): string => [reader.backCss(cell["background-color"]) + reader.textCss(text).replace(/font-(family|size):[^;]*;?/g, ""), reader.boxCss(cell)].filter(Boolean).join(";");
  const lookOf = (name: string): CellLook => {
    if (!looks.has(name)) {
      const look = reader.look(name, "table-cell");
      const { text = {}, paragraph = {}, "table-cell": cell = {} } = look;
      const align = cell["text-align-source"] === "value-type" ? undefined : paragraph["text-align"];
      const css = [cssOf(look), `vertical-align:${cell["vertical-align"]?.replace("automatic", "bottom") || "bottom"}`];
      if (align === "start" && length(paragraph["margin-left"])) css.push(`padding-left:${2 + length(paragraph["margin-left"])}pt`);
      looks.set(name, { css: css.filter(Boolean).join(";"), font: reader.font({ "font-name": "Liberation Sans", ...text }), size: length(text["font-size"] ?? "10pt"), wrap: cell["wrap-option"] === "wrap", turn: ((number(cell["rotation-angle"]) + 180) % 360) - 180, ...(align && { align }), ...(/^(lr|rl)/.test(cell["writing-mode"] ?? "") && { reads: cell["writing-mode"]!.startsWith("rl") ? "rtl" : "ltr" }) });
    }
    return looks.get(name)!;
  };
  // The usual style is above the one of a rule, and is not a change of the cell.
  const changeOf = (name: string): string => cssOf(reader.settings(reader.chain(name, "table-cell").filter((style) => attr(style, "name") !== "Default")));
  const deep = (parent: Element, name: string): Element[] => kids(parent).flatMap((child) => (child.localName === name ? [child] : /^table-(columns|column-group|header-columns|rows|row-group|header-rows)$/.test(child.localName) ? deep(child, name) : []));
  return kids(reader.body, "table").map((table): [string, Looks] => {
    const [cells, widths, heights, hiddenColumns, hiddenRows, usual, breaks] = [new Map<string, CellLook>(), new Map<number, number>(), new Map<number, number>(), new Set<number>(), new Set<number>(), new Map<number, string>(), new Set<number>()];
    const drawings: Looks["drawings"] = [];
    // Older files write the rules in the styles of the cells, and newer ones after the rows.
    const formats = kid(table, "conditional-formats");
    const ruled = new Map<string, { maps: Element[]; areas: Range[] }>();
    const rule = (style: string, area: Range): void => {
      if (!ruled.has(style)) ruled.set(style, { maps: reader.chain(style, "table-cell").flatMap((one) => kids(one, "map")), areas: [] });
      const { maps, areas } = ruled.get(style)!;
      if (maps.length) areas.push(area);
    };
    const each = (element: Element, what: "columns" | "rows", from: number, act: (at: number) => void): number => {
      const end = from + (number(attr(element, `number-${what}-repeated`)) || 1);
      for (let at = from; at < Math.min(end, LAST); at++) act(at);
      return end;
    };
    let at = 1;
    for (const column of deep(table, "table-column")) at = each(column, "columns", at, (place) => {
      widths.set(place, length(reader.look(attr(column, "style-name"), "table-column")["table-column"]?.["column-width"]) || 64);
      if (attr(column, "default-cell-style-name")) usual.set(place, attr(column, "default-cell-style-name")!);
      if (/^(collapse|filter)$/.test(attr(column, "visibility") ?? "")) hiddenColumns.add(place);
    });
    let rowAt = 1;
    // A small file can repeat a value over the whole sheet, and the values are read one by one.
    const repeated = (element: Element, what: "columns" | "rows"): number => number(attr(element, `number-${what}-repeated`)) || 1;
    const all = deep(table, "table-row").map((row) => { const own = kids(row); return { times: repeated(row, "rows"), wide: own.reduce((sum, cell) => sum + repeated(cell, "columns"), 0), filled: own.filter((cell) => cell.children.length).reduce((sum, cell) => sum + repeated(cell, "columns"), 0) }; });
    const [deepest, widest] = [all.reduce((sum, { times }) => sum + times, 0), Math.max(0, ...all.map((row) => row.wide))];
    if (all.reduce((sum, { times, filled }) => sum + times * filled, 0) > MOST_CELLS || deepest > 2 ** 21 || widest > 2 ** 15) throw tooMany(file, attr(table, "name")!, deepest, widest);
    for (const row of deep(table, "table-row")) {
      const own = reader.look(attr(row, "style-name"), "table-row")["table-row"] ?? {};
      const first = rowAt;
      rowAt = each(row, "rows", rowAt, (place) => {
        if (own["row-height"]) heights.set(place, length(own["row-height"]));
        if (/^(collapse|filter)$/.test(attr(row, "visibility") ?? "")) hiddenRows.add(place);
      });
      if (own["break-before"] === "page") breaks.add(first);
      if (rowAt - first > LAST / 2) continue;
      let columnAt = 1;
      for (const cell of kids(row)) {
        const style = attr(cell, "style-name") ?? attr(row, "default-cell-style-name");
        const start = columnAt;
        columnAt = each(cell, "columns", columnAt, (column) => {
          if (style) for (let line = first; line < rowAt; line++) cells.set(`${line} ${column}`, lookOf(style));
          const own = style ?? usual.get(column);
          if (own && !formats) rule(own, { s: { r: first - 1, c: column - 1 }, e: { r: rowAt - 2, c: column - 1 } });
        });
        if (attr(cell, "formula") && !attr(cell, "value-type")) notes.add("Some formulas have no result in the file, and are left empty. Open it in your spreadsheet program and save it, then convert it again.");
        for (const frame of kids(cell, "frame")) {
          const image = kid(frame, "image");
          const url = image && !kid(frame, "object") ? reader.picture(image) : undefined;
          if (url) drawings.push({ html: `<img src="${url}" style="width:100%;height:100%;display:block">`, row: first, column: start, x: length(attr(frame, "x")), y: length(attr(frame, "y")), width: length(attr(frame, "width")), height: length(attr(frame, "height")) });
          else notes.add("Charts and other objects over the cells are not shown.");
        }
      }
    }
    const master = reader.masters.get(attr(reader.style(attr(table, "style-name"), "table"), "master-page-name") ?? "");
    const page = attributes(kid(reader.layouts.get(attr(master, "page-layout-name") ?? ""), "page-layout-properties"));
    const [wide, high] = [length(page["page-width"]), length(page["page-height"])];
    const running = (kind: "header" | "footer"): Running => {
      reader.inMaster = true;
      const write = (name: string): { html: string; loose: string } | undefined => {
        const holder = kid(master, name);
        if (!holder || attr(holder, "display") === "false") return undefined;
        const parts = (["left", "center", "right"] as const).flatMap((side) => { const region = kid(holder, `region-${side}`); return region ? [[side, reader.blocks(kids(region), 0)] as [string, string]] : []; });
        return { html: runningOf(parts.length ? parts : [["center", reader.blocks(kids(holder), 0)]]).replaceAll("???", escape(attr(table, "name")!)), loose: "" };
      };
      const [usual, even, first] = [write(kind), write(`${kind}-left`), write(`${kind}-first`)];
      reader.inMaster = false;
      return { ...(usual && { default: usual }), ...(even && { even }), ...(first && { first }) };
    };
    return [attr(table, "name")!, {
      header: running("header"), footer: running("footer"), headerAt: length(page["margin-top"] ?? page.margin ?? "2cm"), footerAt: length(page["margin-bottom"] ?? page.margin ?? "2cm"), titlePage: Boolean(kid(master, "header-first") ?? kid(master, "footer-first")),
      cell: (row, column) => cells.get(`${row} ${column}`) ?? (usual.has(column) ? lookOf(usual.get(column)!) : undefined), widths, heights, hiddenColumns, hiddenRows, breaks, drawings, usualWidth: 64, usualHeight: 12.8,
      rules: formats ? rulesOf(formats, changeOf) : [...ruled.values()].flatMap(({ maps, areas }) => mapsOf(maps, areas, changeOf)), gridlines: false, right: Boolean(reader.look(attr(table, "style-name"), "table").table?.["writing-mode"]?.startsWith("rl")), centred: /^(horizontal|both)$/.test(page["table-centering"] ?? ""), ...(wide && { paper: [Math.min(wide, high), Math.max(wide, high)] as [number, number] }), ...(page["print-orientation"] === "landscape" && { landscape: true }),
    }];
  });
}

/** Lay out slides or drawings, .odp, .odg and the like, a page for each. */
export async function odp(file: InputFile): Promise<{ scenes: Scene[]; notes: string[] }> {
  const reader = new Reader(file);
  reader.slides = true;
  const pages = kids(reader.body, "page").filter((page) => (reader.look(attr(page, "style-name"), "drawing-page")["drawing-page"]?.visibility ?? "visible") !== "hidden");
  if (!pages.length) throw new UserError(`${file.name} has no page to show.`);
  if (pages.length < kids(reader.body, "page").length) reader.notes.add("Hidden slides are left out.");
  if (pages.some((page) => kids(kid(page, "notes"), "frame").some((frame) => attr(frame, "class") === "notes" && frame.textContent?.trim() && attr(frame, "placeholder") !== "true"))) reader.notes.add("The speaker notes are left out.");
  const headings: Scene["headings"] = [];
  const master = (page: Element): Element | undefined => reader.masters.get(attr(page, "master-page-name") ?? "");
  const size = attributes(kid(reader.layouts.get(attr(master(pages[0]!), "page-layout-name") ?? ""), "page-layout-properties"));
  const [width, height] = [length(size["page-width"] ?? "28cm"), length(size["page-height"] ?? "21cm")];
  const DRAWN = /^(frame|custom-shape|rect|ellipse|circle|line|connector|measure|polyline|polygon|path|g|a)$/;
  const bodies = pages.map((page, index) => {
    const above = master(page);
    const own = reader.look(attr(page, "style-name"), "drawing-page")["drawing-page"] ?? {};
    reader.inMaster = true;
    const shared = reader.look(attr(above, "style-name"), "drawing-page")["drawing-page"] ?? {};
    const under = own["background-objects-visible"] === "false" ? "" : kids(above).filter((shape) => DRAWN.test(shape.localName) && !(attr(shape, "class") && own[`display-${attr(shape, "class")}`] !== "true")).map((shape) => reader.shape(shape, undefined, undefined, String(index + 1))).join("");
    reader.inMaster = false;
    const paint = reader.fill(own.fill ? own : shared);
    const image = (own.fill ?? shared.fill) === "bitmap" ? reader.fills.get((own.fill ? own : shared)["fill-image-name"] ?? "") : undefined;
    const url = image && reader.picture(image);
    const back = url ? `<img src="${url}" style="position:absolute;left:0;top:0;width:${width}pt;height:${height}pt">` : paint && !paint.startsWith("#") ? `<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;left:0;top:0" width="${width}pt" height="${height}pt" viewBox="0 0 ${width} ${height}"><defs>${paint}</defs><rect width="${width}" height="${height}" fill="url(#g)"/></svg>` : "";
    const shapes = kids(page).filter((shape) => DRAWN.test(shape.localName) && attr(shape, "placeholder") !== "true");
    const title = shapes.find((shape) => attr(shape, "class") === "title")?.textContent?.trim();
    headings.push({ title: title || attr(page, "name") || `${index + 1}`, level: 1, y: (index * height) / 0.75 });
    return `<div style="position:relative;width:${width}pt;height:${height}pt;overflow:hidden;${paint.startsWith("#") ? `background:${paint};` : ""}${index ? "break-before:page" : ""}">${back}${under}${shapes.map((shape) => (shape.localName === "a" ? `<a href="${escape(attr(shape, "href") ?? "")}">${kids(shape).map((child) => reader.shape(child)).join("")}</a>` : reader.shape(shape, undefined, undefined, String(index + 1)))).join("")}</div>`;
  });
  const scene = await layOut(pageOf(bodies.join("").replaceAll(PAGES, String(pages.length)), reader.title), { width, height, margin: 0, exact: true });
  return { scenes: [{ ...scene, headings }], notes: [...reader.notes] };
}
