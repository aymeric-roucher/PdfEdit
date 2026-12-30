import { decodeText, encodingOf, readText } from "../../engine/decode";
import { PAPERS, type Paper } from "../../engine/html";
import { UserError, type InputFile, type Options } from "../../types";
import { extension } from "../../ui/files";
import { texEquation } from "./office/equations";
import { unzip } from "./unzip";

/** A file told as web pages, for the browser to lay out. Each one starts on a new sheet. */
export interface Web { pages: { html: string; title?: string }[]; paper: Paper; notes?: string[] }

const STYLE = `
  body { font: 11pt/1.5 Arial, sans-serif; color: #1f1d1a; overflow-wrap: anywhere; }
  h1 { font-size: 22pt; line-height: 1.2; margin: 0 0 12pt; } h2 { font-size: 16pt; line-height: 1.3; margin: 18pt 0 6pt; } h3 { font-size: 13pt; margin: 14pt 0 4pt; }
  p, ul, ol, blockquote, table, pre { margin: 0 0 9pt; } ul, ol { padding-left: 22pt; } li > ul, li > ol, li > p { margin-bottom: 0; }
  blockquote { padding-left: 12pt; border-left: 2pt solid #b6bcc8; color: #55504a; }
  a { color: #1a56ff; } hr { border: 0; border-top: 0.75pt solid #b6bcc8; margin: 14pt 0; }
  code, pre { font-family: monospace; font-size: 9.5pt; background: #f3f0ea; border-radius: 2pt; } code { padding: 0 2pt; }
  pre { padding: 8pt 10pt; line-height: 1.4; white-space: pre-wrap; } pre code { padding: 0; }
  table { border-collapse: collapse; } td, th { border: 0.75pt solid #b6bcc8; padding: 3pt 6pt; vertical-align: top; text-align: left; } th { background: #f3f0ea; }`;

export const escape = (text: string): string => text.replace(/[&<>"]/g, (sign) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[sign]!);
const page = (body: string, style = STYLE): string => `<!doctype html><html><head><meta charset="utf-8"><style>${style}</style></head><body>${body}</body></html>`;

export function paperOf(options: Options, margin = 50): Paper {
  const usual = /-(US|CA|MX|PH)$/.test(navigator.language) ? "letter" : "a4";
  const [width, height] = PAPERS[String(options.paper ?? usual)]!;
  const sheet = { margin: Number(options.margin ?? margin) };
  return options.orientation === "landscape" ? { ...sheet, width: height, height: width } : { ...sheet, width, height };
}

const charsetOf = (bytes: Uint8Array): string | undefined => /<(?:meta|\?xml)[^>]+(?:charset|encoding)\s*=\s*["']?([\w-]+)/i.exec(new TextDecoder("latin1").decode(bytes.subarray(0, 2048)))?.[1];
export const decodeHtml = (bytes: Uint8Array): string => decodeText(bytes, charsetOf(bytes));
const guessNotes = (bytes: Uint8Array): string[] => (charsetOf(bytes) ? [] : encodingOf(bytes).notes);

const dataUrl = async (bytes: Uint8Array, type: string): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(new Blob([bytes as BlobPart], { type }));
});

const TYPES: Record<string, string> = { ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".bmp": "image/bmp", ".ico": "image/x-icon" };

export interface Part { bytes: Uint8Array; type?: string }
type Read = (address: string) => Part | undefined | Promise<Part | undefined>;

/** Put in a page the pictures and the styles that it calls. `base` is the address of the page, and `read` gives what is at an address. */
export async function embed(html: string, base: string, read: Read): Promise<Document> {
  const document = new DOMParser().parseFromString(html, "text/html");
  const own = document.querySelector("base[href]");
  if (own) base = URL.parse(own.getAttribute("href")!, base)?.href ?? base;
  own?.remove();
  const known = new Map<string, Promise<string | undefined>>();
  const picture = (reference: string, from: string): Promise<string | undefined> => {
    if (/^(data|blob):/i.test(reference)) return Promise.resolve(reference);
    const address = URL.parse(reference, from)?.href;
    if (!address) return Promise.resolve(undefined);
    if (!known.has(address)) known.set(address, Promise.resolve(read(address)).then((part) => part && dataUrl(part.bytes, part.type ?? TYPES[extension(new URL(address).pathname)] ?? "")));
    return known.get(address)!;
  };
  const style = async (css: string, from: string, depth = 0): Promise<string> => {
    css = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@font-face\s*\{[^}]*\}/gi, "");
    const pieces = await Promise.all(css.split(/(@import[^;]+;|url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\))/i).map(async (piece, index) => {
      if (index % 2 === 0) return piece;
      const reference = /url\(\s*["']?(.*?)["']?\s*\)/i.exec(piece)?.[1] ?? /["'](.*?)["']/.exec(piece)?.[1] ?? "";
      if (!piece.startsWith("@")) return `url("${(await picture(reference, from)) ?? "data:,"}")`;
      const address = URL.parse(reference, from)?.href;
      const part = address && depth < 5 ? await read(address) : undefined;
      return part ? style(decodeText(part.bytes), address!, depth + 1) : "";
    }));
    return pieces.join("");
  };
  const work: Promise<void>[] = [];
  for (const element of document.querySelectorAll("img")) {
    const later = ["data-src", "data-lazy-src", "data-original"].map((name) => element.getAttribute(name)).find(Boolean);
    const src = element.getAttribute("src");
    const reference = later && (!src || src.startsWith("data:")) ? later : src ?? element.getAttribute("srcset")?.trim().split(/\s/)[0];
    element.removeAttribute("srcset");
    if (reference) work.push(picture(reference, base).then((found) => { if (found) element.src = found; }));
  }
  for (const element of document.querySelectorAll("picture source, script, link:not([rel~=stylesheet]), iframe, object, embed, template")) element.remove();
  for (const link of document.querySelectorAll<HTMLLinkElement>("link[rel~=stylesheet][href]")) {
    const address = URL.parse(link.getAttribute("href")!, base)?.href;
    work.push((async () => {
      const part = address ? await read(address) : undefined;
      if (!part) return;
      const element = document.createElement("style");
      if (link.media) element.media = link.media;
      element.textContent = await style(decodeText(part.bytes), address!);
      link.replaceWith(element);
    })());
  }
  for (const element of document.querySelectorAll("style")) work.push(style(element.textContent!, base).then((css) => { element.textContent = css; }));
  for (const element of document.querySelectorAll("[style*='url(']")) work.push(style(element.getAttribute("style")!, base).then((css) => element.setAttribute("style", css)));
  await Promise.all(work);
  return document;
}
/** Scripts are not run. Those that write in the page are told, and all of them when the page has almost no text without them. */
function scriptNotes(html: string, document: Document): string[] {
  const scripts = [...html.matchAll(/<script\b(?![^>]*json)[^>]*>([^]*?)<\/script>/gi)].map(([, script]) => script!);
  if ((document.body.textContent ?? "").trim().length < 200 && scripts.length) return ["This page has very little text of its own: it probably writes a part of its content with scripts, which are not run here. If something is missing, open it in your browser and print it to PDF."];
  return scripts.some((script) => /document\.write|\.(innerHTML|outerHTML)\s*\+?=|insertAdjacent|insertRow|\.(append|appendChild|replaceChildren)\(/.test(script)) ? ["This page writes a part of its content with scripts, which are not run here. If something is missing, open it in your browser and print it to PDF."] : [];
}
export const written = (document: Document): string => `<!doctype html>${document.documentElement.outerHTML}`;

const LOCAL = "http://file.invalid/"; // the address given to the files that come together
/** An address without its codes, such as %20 for a space. */
const plain = (address: string): string => address.replace(/(?:%[\da-f]{2})+/gi, (codes) => new TextDecoder().decode(Uint8Array.from(codes.slice(1).split("%"), (code) => Number.parseInt(code, 16))));
/** The same path, whatever the case of its letters and the way their accents are written. */
const alike = (path: string): string => path.normalize("NFC").toLowerCase();
const pathOf = (address: string): string | undefined => (address.startsWith(LOCAL) ? plain(new URL(address).pathname.slice(1)) : undefined);
/** Reads among files known by their path. */
export function reader(files: Map<string, Uint8Array>): Read {
  const lower = new Map([...files].map(([path, bytes]) => [alike(path), bytes]));
  return (address) => {
    const bytes = lower.get(alike(pathOf(address) ?? ""));
    return bytes && { bytes };
  };
}
export const localAddress = (path: string): string => LOCAL + path.split("/").map(encodeURIComponent).join("/");

const LENGTHS: Record<string, number> = { cm: 28.35, mm: 2.835, in: 72, pt: 1, px: 0.75 };
const USUAL_MARGIN = 50;

/** A page is printed with the styles that it keeps for paper, and without those for screens. */
const forPrint = (media: string): string => media.replace(/\bnot\s+(only\s+)?screen\b/gi, "all").replace(/\b(only\s+)?screen\b/gi, "not all").replace(/\b(only\s+)?print\b/gi, "all").replace(/\bnot\s+not all\b/gi, "all");
function asPrinted(document: Document): void {
  for (const style of document.querySelectorAll("style")) {
    if (style.media) style.media = forPrint(style.media);
    style.textContent = style.textContent!.replace(/@media\s+([^{]*)\{/gi, (_, media: string) => `@media ${forPrint(media)}{`);
  }
}
/** The paper that the page asks for. What the person chose wins over it. */
function ownPaper(document: Document, { paper, orientation, margin }: Options): Paper {
  const rules = [...document.querySelectorAll("style")].flatMap((style) => [...style.textContent!.matchAll(/@page\s*\{([^}]*)\}/gi)].map(([, rule]) => rule!)).join(";");
  const said = (name: string): string | undefined => [...rules.matchAll(new RegExp(`(?<![-\\w])${name}\\s*:([^;]*)`, "gi"))].at(-1)?.[1]!.replace(/!important/i, "").trim().toLowerCase();
  const lengths = (text = ""): number[] => [...text.matchAll(/([\d.]+)(cm|mm|in|pt|px)?(?![\w.])/g)].map(([, value, unit]) => Number(value) * (LENGTHS[unit ?? ""] ?? 0));
  const size = said("size") ?? "";
  const [wide, high = wide] = lengths(size);
  const chosen = { ...(paper !== "auto" && paper !== undefined && { paper }), ...(orientation !== "auto" && orientation !== undefined && { orientation }) };
  const sheet = paperOf({ ...(/^(a3|a4|a5|letter|legal)\b/.test(size) && { paper: size.split(/\s/)[0]! }), ...(/landscape/.test(size) && { orientation: "landscape" }), ...chosen, margin: margin ?? USUAL_MARGIN });
  if (wide && high && !chosen.paper && !chosen.orientation) Object.assign(sheet, { width: wide, height: high });
  if (margin !== undefined && margin !== USUAL_MARGIN) return sheet;
  const [top, right = top, bottom = top, left = right] = lengths(said("margin"));
  const each = [["top", top], ["right", right], ["bottom", bottom], ["left", left]].map(([side, usual]) => lengths(said(`margin-${side}`))[0] ?? (usual as number | undefined) ?? sheet.margin);
  return { ...sheet, margins: each as [number, number, number, number] };
}

/** What the page calls and does not carry, with what to do about it. */
function missingNotes(document: Document, advice = " Put the page and its pictures in one ZIP, then convert it as HTML."): string[] {
  const calls = [...document.images].map((image) => image.getAttribute("src") ?? "").filter((address) => address && !/^(data|blob):/i.test(address));
  const web = calls.filter((address) => /^(https?:)?\/\//i.test(address)).length;
  const local = [...new Set(calls.filter((address) => !/^(https?:)?\/\//i.test(address)))];
  const styles = [...document.querySelectorAll("link[rel~=stylesheet][href]")].map((link) => link.getAttribute("href")!);
  return [
    ...(web ? [`${web === 1 ? "one picture is" : `${web} pictures are`} on the web and not in the file, so ${web === 1 ? "it is" : "they are"} left out.`] : []),
    ...(local.length ? [`${local.length === 1 ? "A picture is" : `${local.length} pictures are`} not in the file, and left out: ${local.slice(0, 6).map(plain).join(", ")}${local.length > 6 ? "..." : ""}.${advice}`] : []),
    ...(styles.length ? [`The styles of the page are not in the file, so it looks plainer: ${styles.slice(0, 4).join(", ")}${styles.length > 4 ? "..." : ""}.`] : []),
  ];
}

export async function html(file: InputFile, options: Options): Promise<Web> {
  let source = file.bytes;
  let files = new Map<string, Uint8Array>();
  let path = file.name;
  if (extension(file.name) === ".zip") {
    files = new Map(Object.entries(unzip(file)));
    const pages = [...files.keys()].filter((name) => /\.x?html?$/i.test(name) && !name.startsWith("__MACOSX")).sort((one, other) => one.split("/").length - other.split("/").length || Number(/index\.\w+$/i.test(other)) - Number(/index\.\w+$/i.test(one)) || one.localeCompare(other));
    if (!pages.length) throw new UserError(`${file.name} has no web page inside.`);
    path = pages[0]!;
    source = files.get(path)!;
  }
  const html = decodeHtml(source);
  const document = await embed(html, localAddress(path), reader(files));
  asPrinted(document);
  return { pages: [{ html: written(document) }], paper: ownPaper(document, options), notes: [...guessNotes(source), ...scriptNotes(html, document), ...missingNotes(document, files.size ? "" : undefined)] };
}

/** Footnotes, that Markdown writes as [^name] in the text and "[^name]: words" further down. */
function footnotes(text: string): { text: string; notes: Map<string, string> } {
  const notes = new Map<string, string>();
  const rest = text.replace(/^\[\^([^\]\s]+)\]:[ \t]*(.*(?:\n(?:[ \t]+.*|(?=\n[ \t]+\S)))*)\n?/gm, (_, name: string, words: string) => { notes.set(name, words.replace(/^[ \t]+/gm, "")); return ""; });
  return { text: rest, notes };
}

export async function markdown(file: InputFile, options: Options): Promise<Web> {
  const { Marked } = await import("marked");
  const read = readText(file.bytes, options.encoding);
  const source = read.text.replace(/\r\n?/g, "\n").replace(/^---\n[\s\S]*?\n---\n/, ""); // the settings that some programs put first
  const { text, notes } = footnotes(source);
  const called: string[] = [];
  const unknown = new Set<string>();
  const formula = (raw: string | undefined, tex: string | undefined, isAlone: boolean): { type: string; raw: string; html: string } | undefined => {
    if (!raw || !tex?.trim() || /\p{L}{2,}\s+\p{L}{2,}/u.test(tex.replace(/\\[a-zA-Z]+\s*(\{[^}]*\})?/g, ""))) return undefined; // two sums of money, with words between them
    const html = texEquation(tex, isAlone);
    if (html === undefined) unknown.add("A formula that holds a sign not known here is shown as it is written.");
    return html === undefined ? undefined : { type: isAlone ? "formulas" : "formula", raw, html: isAlone ? `<p style="text-align:center">${html}</p>` : `<span style="white-space:nowrap">${html}</span>` };
  };
  const marked = new Marked({ extensions: [{
    name: "footnote", level: "inline", start: (rest) => rest.indexOf("[^"),
    tokenizer(rest) { const [raw, name] = /^\[\^([^\]\s]+)\]/.exec(rest) ?? []; return raw && notes.has(name!) ? { type: "footnote", raw, name } : undefined; },
    renderer({ name }) { if (!called.includes(name as string)) called.push(name as string); const number = called.indexOf(name as string) + 1; return `<sup><a href="#note-${number}">${number}</a></sup>`; },
  }, {
    name: "formulas", level: "block", start: (rest) => /(?<=^|\n)\$\$/.exec(rest)?.index,
    tokenizer(rest) { const [raw, tex] = /^\$\$((?:\\[^]|[^\\$])+)\$\$[ \t]*(?:\n|$)/.exec(rest) ?? []; return formula(raw, tex, true); },
    renderer: ({ html }) => html as string,
  }, {
    name: "formula", level: "inline", start: (rest) => rest.indexOf("$"),
    tokenizer(rest) { const [raw, , tex] = /^(\$\$?)(?![\s$])((?:\\.|[^\\$\n])*(?:\\.|[^\\$\s]))\1(?!\d)/.exec(rest) ?? []; return formula(raw, tex, false); },
    renderer: ({ html }) => html as string,
  }] });
  let html = await marked.parse(text);
  let list = "";
  for (let at = 0; at < called.length; at++) list += `<li id="note-${at + 1}">${await marked.parseInline(notes.get(called[at]!)!)}</li>`; // a note can call another one
  if (list) html += `<hr><ol style="font-size:9pt">${list}</ol>`;
  const document = await embed(page(html), LOCAL, () => undefined);
  return { pages: [{ html: written(document) }], paper: paperOf(options, 57), notes: [...read.notes, ...unknown, ...missingNotes(document)] };
}

export async function text(file: InputFile, options: Options): Promise<Web> {
  const read = readText(file.bytes, options.encoding);
  const sheets = read.text.replace(/\r\n?/g, "\n").replace(/\f\s*$/, "").split("\f");
  const style = "body { font: 10pt/1.4 monospace; } pre { margin: 0; font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 8; } pre + pre { break-before: page; }";
  return { pages: [{ html: page(sheets.map((sheet) => `<pre>\n${escape(sheet)}</pre>`).join(""), style) }], paper: paperOf(options), notes: read.notes };
}

export async function csv(file: InputFile, options: Options): Promise<Web> {
  const { isNumber, readCsv } = await import("../csv");
  const { text, notes } = readText(file.bytes, options.encoding);
  const all = readCsv(text);
  const wide = all.reduce((most, row) => Math.max(most, row.findLastIndex(Boolean) + 1), 0);
  if (wide > 1000) throw new UserError(`${file.name} has ${wide.toLocaleString("en")} columns, and a page cannot show more than 1,000. Keep the columns that matter, then convert it again.`);
  const [head = [], ...rows] = all.map((row) => row.slice(0, wide));
  const cells = (row: string[], tag: string) => `<tr>${row.map((cell) => `<${tag}${isNumber(cell) ? ' class="number"' : ""}>${escape(cell)}</${tag}>`).join("")}</tr>`;
  const style = `${STYLE} body { font-size: 9pt; line-height: 1.35; overflow-wrap: break-word; } table { min-width: 100%; } td, th { max-width: 260pt; } .number { text-align: right; white-space: nowrap; }`;
  return { pages: [{ html: page(`<table><thead>${cells(head, "th")}</thead><tbody>${rows.map((row) => cells(row, "td")).join("")}</tbody></table>`, style) }], paper: { ...paperOf(options, 36), turn: true }, notes };
}

export async function xml(file: InputFile, options: Options): Promise<Web> {
  const document = new DOMParser().parseFromString(decodeHtml(file.bytes), "text/xml");
  if (document.querySelector("parsererror")) throw new UserError(`${file.name} is not valid XML: its tags do not match.`);
  const show = (node: Node): string => {
    if (node instanceof Element) {
      const attributes = [...node.attributes].map(({ name, value }) => ` <i>${escape(name)}</i>=<u>"${escape(value)}"</u>`).join("");
      const inside = [...node.childNodes].filter((child) => child.nodeType !== Node.TEXT_NODE || child.textContent!.trim());
      if (!inside.length) return `<div><b>&lt;${node.nodeName}</b>${attributes}<b>/&gt;</b></div>`;
      const content = inside.every((child) => child.nodeType === Node.TEXT_NODE) ? escape(node.textContent!.trim()) : `<section>${inside.map(show).join("")}</section>`;
      return `<div><b>&lt;${node.nodeName}</b>${attributes}<b>&gt;</b>${content}<b>&lt;/${node.nodeName}&gt;</b></div>`;
    }
    return node.nodeType === Node.COMMENT_NODE ? `<div><em>&lt;!--${escape(node.textContent!)}--&gt;</em></div>` : `<div>${escape(node.textContent!.trim())}</div>`;
  };
  const style = "body { font: 9pt/1.5 monospace; white-space: pre-wrap; overflow-wrap: anywhere; } section { padding-left: 14pt; } b { font-weight: 400; color: #1a56ff; } i { font-style: normal; color: #8a5a12; } u { text-decoration: none; color: #33567f; } em { color: #77716a; }";
  return { pages: [{ html: page([...document.childNodes].map(show).join(""), style) }], paper: paperOf(options) };
}

/** A page saved by a browser: an email whose parts are the page, its pictures and its styles. */
export async function mhtml(file: InputFile, options: Options): Promise<Web> {
  const { mimeParts } = await import("./mime");
  const parts = mimeParts(file.bytes);
  const main = parts.find(({ type }) => /html/.test(type));
  if (!main) throw new UserError(`${file.name} has no web page inside.`);
  const found = new Map<string, Part>();
  for (const part of parts) for (const name of [part.location && URL.parse(part.location, main.location || LOCAL)?.href, part.id && `cid:${part.id}`]) if (name) found.set(name, part);
  const document = await embed(decodeText(main.bytes, main.charset), main.location || LOCAL, (address) => found.get(address));
  return { pages: [{ html: written(document) }], paper: paperOf(options), notes: missingNotes(document, "") };
}

/** A page of the web. Browsers do not let a site read another one, so it comes through the site's own relay. */
export async function webPage(address: string, options: Options): Promise<Web & { name: string }> {
  const url = URL.parse(/^[a-z]+:\/\//i.test(address) ? address : `https://${address}`);
  if (!url || !/^https?:$/.test(url.protocol) || !url.hostname.includes(".")) throw new UserError("Write the address of a page, like https://example.com.");
  const read = async (from: string): Promise<(Part & { address: string }) | undefined> => {
    const response = await fetch(`/relay?url=${encodeURIComponent(from)}`);
    if (!response.ok) return undefined;
    return { bytes: new Uint8Array(await response.arrayBuffer()), type: response.headers.get("Content-Type") ?? "", address: response.headers.get("X-Address") ?? from };
  };
  const main = await read(url.href);
  if (!main) throw new UserError(`The page ${url.href} could not be read. Check its address. Some sites also refuse visits that do not come from a browser: open the page and print it to PDF instead.`);
  if (!/html/.test(main.type!)) throw new UserError(`${url.href} is not a web page. Download it, then use "Anything to PDF".`);
  const charset = /charset=([\w-]+)/i.exec(main.type!)?.[1];
  const html = charset ? decodeText(main.bytes, charset) : decodeHtml(main.bytes);
  const document = await embed(html, main.address, read);
  for (const link of document.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href")!;
    if (!href.startsWith("#")) link.setAttribute("href", URL.parse(href, main.address)?.href ?? "");
  }
  return {
    pages: [{ html: written(document) }], paper: paperOf(options, 36), name: (document.title.trim() || url.hostname).replace(/[\\/:*?"<>|\s]+/g, " ").slice(0, 80),
    notes: scriptNotes(html, document),
  };
}

export async function email(file: InputFile, options: Options): Promise<Web> {
  const { readEmail } = await import("./email");
  const { fields, html, text, inline, attached } = await readEmail(file);
  const document = await embed(html ?? page(`<div style="white-space: pre-wrap">${escape(text)}</div>`), LOCAL, (address) => inline.get(address));
  const rows = [...fields, ...(attached.length ? [["Attachments", attached.join(", ")]] : [])].filter(([, value]) => value);
  const top = document.createElement("div");
  top.innerHTML = `<table style="border-collapse:collapse;margin:0 0 16px;width:100%;border:0;border-bottom:1px solid #b6bcc8;font:10pt/1.4 Arial;color:#1f1d1a;background:none">${rows.map(([name, value]) => `<tr><td style="border:0;padding:0 14px 4px 0;color:#6b655d;white-space:nowrap;vertical-align:top;width:1%">${name}</td><td style="border:0;padding:0 0 4px;overflow-wrap:anywhere${name === "Subject" ? ";font-weight:bold" : ""}">${escape(value!)}</td></tr>`).join("")}</table>`;
  document.body.prepend(top);
  return { pages: [{ html: written(document) }], paper: paperOf(options, 43), notes: missingNotes(document, "") };
}

const bookStyle = (options: Options): string => `html { font-size: ${Number(options.size ?? 11)}pt; } body { font-family: serif; font-size: 1rem; line-height: 1.4; } p { text-align: justify; }`;

export async function kindle(file: InputFile, options: Options): Promise<Web> {
  const { readMobi } = await import("./mobi");
  const book = readMobi(file);
  const document = await embed(book.html, LOCAL, (address) => book.read(address));
  document.head.prepend(Object.assign(document.createElement("style"), { textContent: bookStyle(options) }));
  // The old format marks its pages and its links in ways that browsers do not know.
  for (const mark of document.querySelectorAll("mbp\\:pagebreak")) {
    mark.before(Object.assign(document.createElement("div"), { style: "break-after: page" }));
    mark.replaceWith(...mark.childNodes);
  }
  return { pages: [{ html: written(document) }], paper: paperOf({ paper: "a5", ...options }, 36) };
}

const BOOK_TAGS: Record<string, string> = { p: "p", emphasis: "em", strong: "strong", strikethrough: "s", sub: "sub", sup: "sup", code: "code", table: "table", tr: "tr", td: "td", th: "th", cite: "blockquote", epigraph: "blockquote", poem: "blockquote", stanza: "div", v: "div", "text-author": "address", subtitle: "h4", section: "section", annotation: "blockquote", body: "article" };

/** A FictionBook: one XML file with the text, and the pictures at its end. */
export async function fictionBook(file: InputFile, options: Options): Promise<Web> {
  const source = new DOMParser().parseFromString(decodeHtml(file.bytes), "text/xml");
  if (source.querySelector("parsererror") || source.documentElement.localName !== "FictionBook") throw new UserError(`${file.name} is damaged, or is not a FictionBook.`);
  const pictures = new Map([...source.getElementsByTagName("binary")].map((binary) => [binary.id, `data:${binary.getAttribute("content-type")};base64,${binary.textContent!.replace(/\s+/g, "")}`]));
  const linkOf = (element: Element): string => [...element.attributes].find(({ localName }) => localName === "href")?.value ?? "";
  const show = (node: Node, level: number): string => {
    if (!(node instanceof Element)) return node.nodeType === Node.TEXT_NODE ? escape(node.textContent!) : "";
    const name = node.localName;
    if (name === "image") return pictures.has(linkOf(node).slice(1)) ? `<img src="${pictures.get(linkOf(node).slice(1))}">` : "";
    if (name === "empty-line") return "<br>";
    if (name === "title") return `<h${Math.min(6, level)}>${[...node.children].map((line) => [...line.childNodes].map((child) => show(child, level)).join("")).join("<br>")}</h${Math.min(6, level)}>`;
    const inside = [...node.childNodes].map((child) => show(child, name === "section" ? level + 1 : level)).join("");
    if (name === "a") return `<a href="${escape(linkOf(node))}">${inside}</a>`;
    const tag = BOOK_TAGS[name];
    return tag ? `<${tag}${node.id ? ` id="${escape(node.id)}"` : ""}>${inside}</${tag}>` : inside;
  };
  const first = (name: string) => source.querySelector(`description > title-info > ${name}`);
  const cover = first("coverpage");
  const author = [...(first("author")?.children ?? [])].filter(({ localName }) => /name$/.test(localName)).map((part) => part.textContent!.trim()).join(" ");
  const title = first("book-title")?.textContent!.trim() ?? "";
  const start = `<header>${cover ? show(cover, 1) : ""}<h1>${escape(title)}</h1><p>${escape(author)}</p></header>`;
  const style = `${bookStyle(options)} header { text-align: center; break-after: page; } header p { text-align: center; } article > section > h2 { break-before: page; } p { margin: 0; text-indent: 1.5em; } h1, h2, h3, h4, h5, h6 { text-align: center; margin: 1em 0; } td, th { border: 1px solid #999; padding: 2pt 4pt; } table { border-collapse: collapse; } blockquote { font-style: italic; }`;
  const body = [...source.documentElement.children].filter(({ localName }) => localName === "body").map((part) => show(part, 1)).join("");
  return { pages: [{ html: page(start + body, style) }], paper: paperOf({ paper: "a5", ...options }, 36) };
}

/** A help file: web pages in an archive, with a table of contents. */
export async function help(file: InputFile, options: Options, unpack: (file: InputFile) => Promise<InputFile[]>): Promise<Web> {
  const files = new Map((await unpack(file)).map(({ name, bytes }) => [name, bytes]));
  const names = new Map([...files.keys()].map((name) => [name.toLowerCase(), name]));
  const contents = [...files].find(([name]) => /\.hhc$/i.test(name));
  const entries: { title: string; path: string }[] = [];
  if (contents) {
    for (const item of new DOMParser().parseFromString(decodeHtml(contents[1]), "text/html").querySelectorAll("object")) {
      const value = (name: string) => [...item.querySelectorAll("param")].find((param) => param.name.toLowerCase() === name)?.value;
      const path = names.get(value("local")?.split("#")[0]!.replace(/^[\\/]+/, "").toLowerCase() ?? "");
      if (path && !entries.some((entry) => entry.path === path)) entries.push({ title: value("name") ?? "", path });
    }
  }
  for (const path of [...files.keys()].sort()) if (/\.x?html?$/i.test(path) && !entries.some((entry) => entry.path === path)) entries.push({ title: "", path });
  if (!entries.length) throw new UserError(`${file.name} has no page inside.`);
  // Styles made for Internet Explorer pull texts up with margins that it counted in another way.
  for (const [name, bytes] of files) if (/\.css$/i.test(name)) files.set(name, new TextEncoder().encode(decodeText(bytes).replace(/(margin-top\s*:\s*)-[\d.]+\w+/gi, (_, name: string) => `${name}0`)));
  const read = reader(files);
  const pages = [];
  for (const { title, path } of entries) {
    const document = await embed(decodeHtml(files.get(path)!), localAddress(path), read);
    pages.push({ html: written(document), title: title || document.title });
  }
  return { pages, paper: paperOf(options, 43) };
}
