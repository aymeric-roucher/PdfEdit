import type { Content } from "./edit-content";
import { compose, readFont, readMeanings, type FontFile, type Source } from "./edit-outlines";
import type { mupdf, Pdf } from "./pdf";
import { UserError } from "../types";

/** The fonts of a PDF, which only embeds the letters it uses and may not say which glyph is which, completed by the ones of the site. */

// The first ones have the same widths as the usual fonts they are named after. The plain ones have a single weight.
export const FAMILIES: Record<string, { label: string; like: RegExp; plain?: true; own?: true }> = {
  LiberationSans: { label: "Arial", like: /arial|helvetica|liberationsans/i },
  LiberationSerif: { label: "Times", like: /times|nimbusrom|liberationserif/i },
  LiberationMono: { label: "Courier", like: /courier|liberationmono/i },
  Carlito: { label: "Calibri", like: /calibri|carlito/i },
  Caladea: { label: "Cambria", like: /cambria|caladea/i },
  Gelasio: { label: "Georgia", like: /georgia|gelasio/i, own: true },
  Caveat: { label: "Handwriting", like: /caveat/i, plain: true, own: true },
  DancingScript: { label: "Brush", like: /dancingscript/i, plain: true, own: true },
  GreatVibes: { label: "Calligraphy", like: /greatvibes/i, plain: true, own: true },
  Sacramento: { label: "Thin pen", like: /sacramento/i, plain: true, own: true },
  HomemadeApple: { label: "Notebook", like: /homemadeapple/i, plain: true, own: true },
};

// For the letters that these fonts do not have.
const SCRIPTS: [RegExp, string][] = [
  [/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/, "NotoSansJP-Regular.otf"], [/[\u3400-\u9fff]/, "NotoSansSC-Regular.otf"], [/[\uac00-\ud7af\u1100-\u11ff]/, "NotoSansKR-Regular.otf"],
  [/[\u0590-\u05ff]/, "NotoSansHebrew-Regular.ttf"], [/[\u0600-\u06ff\ufb50-\ufdff\ufe70-\ufefc]/, "NotoNaskhArabic-Regular.ttf"], [/[\u0e00-\u0e7f]/, "NotoSansThai-Regular.ttf"],
  [/[\u0900-\u097f]/, "NotoSansDevanagari-Regular.ttf"], [/[^\u0590-\u06ff\u0900-\u0e7f\u3040-\ud7af]/, "DejaVuSans.ttf"],
];

const range = (from: number, to: number): string[] => Array.from({ length: to - from }, (_, index) => String.fromCharCode(from + index));
const LATIN = [...range(0x20, 0x7f), ...range(0xa0, 0xad), ...range(0xae, 0x180), ..."–\u2014‘’‚“”„†‡•…‰‹›€™−"];

/** A font of the site that the network does not give now. */
class LateFont extends UserError {}

const PATIENCE = 10_000; // without any byte: a slow network goes on giving some
let silent = -PATIENCE; // when the network last gave nothing for so long. The fonts asked just after are not waited for in turn.

/** The bytes of a file, or `late` when the network does not give them. */
async function download(address: string, late: LateFont): Promise<Uint8Array> {
  const stop = new AbortController(), wait = () => setTimeout(() => { silent = performance.now(); stop.abort(); }, PATIENCE);
  let timer = wait();
  const read = async (): Promise<Uint8Array> => {
    const response = await fetch(address, { signal: stop.signal }), parts: Uint8Array<ArrayBuffer>[] = [];
    if (!response.ok) throw late;
    for await (const part of partsOf(response.body!)) { clearTimeout(timer); timer = wait(); parts.push(part); }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  };
  return read().catch(() => { throw late; }).finally(() => clearTimeout(timer));
}

async function* partsOf(body: ReadableStream<Uint8Array<ArrayBuffer>>): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  for (const reader = body.getReader(); ;) { const { done, value } = await reader.read(); if (done) return; yield value; }
}

const files = new Map<string, Promise<FontFile>>();

/** A font of the site. One that did not come is asked for again the next time. */
function siteFile(name: string): Promise<FontFile> {
  const known = files.get(name), family = FAMILIES[name.replace(/-.*/, "")], late = new LateFont(`The font ${family?.label ?? name.replace(/-.*/, "")} did not arrive. Check your connection, then try again.`);
  if (known) return known;
  if (performance.now() - silent < 300) return Promise.reject(late);
  const asked = download(`/${family?.own ? "editor-fonts" : "fonts"}/${name}`, late).then(readFont);
  files.set(name, asked);
  asked.catch(() => files.delete(name));
  return asked;
}

/** What a font gives, or nothing when it is late. */
const unlessLate = <T,>(source: Promise<T>): Promise<T | null> => source.catch((error: Error) => { if (error instanceof LateFont) return null; throw error; });

async function siteSource(file: string): Promise<Source> {
  const font = await siteFile(file);
  return { ...font, label: file.replace(/(-Regular)?\.\w+$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace("-", " "), glyph: (character) => font.names.get(character) };
}

const siteFont = (family: string, bold: boolean, italic: boolean): string => `site:${family}-${FAMILIES[family]!.plain ? "Regular" : `${bold ? "Bold" : ""}${italic ? "Italic" : ""}` || "Regular"}`;

/** Serifs make "i" and "l" fill their width, while they are thin stems without them. */
function hasSerifs(source: Source, italic: boolean): boolean | null {
  const fills = [..."il"].flatMap((letter) => {
    const glyph = source.glyph(letter), xs = glyph === undefined ? [] : source.outline(glyph).flat().map(({ x, y }) => x - (italic ? 0.21 * y : 0));
    return xs.length ? [(Math.max(...xs) - Math.min(...xs)) / source.width(glyph!)] : [];
  });
  return fills.length ? Math.min(...fills) > 0.7 : null;
}

interface DocumentFont {
  name: string; // with the tag that makes it unique
  objects: number[];
}

export interface FontInfo {
  name: string;
  family: string; // of the site, for its own fonts
  bold: boolean;
  italic: boolean;
}

export interface BrowserFont extends FontInfo {
  bytes: Uint8Array;
  own: string; // the letters that it really has
  all: string; // the ones that can be drawn
  late: string; // the ones that were asked, and whose font did not arrive
  substitute: string; // the font that draws most of the others
  isAlike: boolean; // whether it looks the same
}

export class Fonts {
  private readonly fonts: DocumentFont[] = [];
  private readonly seen = new Map<number, Map<string, number>>(); // the glyph of each character, for each font object
  private readonly embedded = new Map<number, Source | null>();
  private readonly letters = new Map<number, string[]>();

  constructor(private readonly document: Pdf) {}

  /** Take note of the letters of a page, and give the way to name its fonts. */
  read(content: Content): { id: (font: number) => string; name: (font: number) => string } {
    const names = new Map<number, string>();
    for (const { font, text, gid } of content.glyphs) {
      if (!names.has(font)) names.set(font, this.baseName(font));
      if (!this.seen.has(font)) this.seen.set(font, new Map());
      if (gid > 0 && text.length === 1 && !this.seen.get(font)!.has(text)) {
        this.seen.get(font)!.set(text, gid);
        this.embedded.delete(font); // it is read again with this letter
      }
    }
    const ids = new Map<number, string>();
    // Word splits a font in two objects of the same name.
    for (const [name, group] of Map.groupBy(names, ([, name]) => name)) {
      const objects = group.map(([number]) => number).sort((a, b) => a - b), key = objects.join();
      let index = this.fonts.findIndex((font) => font.name === name && font.objects.join() === key);
      if (index < 0) index = this.fonts.push({ name, objects }) - 1;
      for (const number of objects) ids.set(number, `doc:${index}`);
    }
    return { id: (font) => ids.get(font)!, name: (font) => names.get(font)!.replace(/^[A-Z]{6}\+/, "") };
  }

  private dictionary(number: number): mupdf.PDFObject {
    const font = this.document.newIndirect(number), inner = font.get("DescendantFonts", 0);
    return inner.isDictionary() ? inner : font;
  }

  private baseName(number: number): string {
    const font = this.dictionary(number), name = font.get("BaseFont");
    return name.isName() ? name.asName() : "Drawn letters";
  }

  private flags(number: number): number {
    const flags = this.dictionary(number).get("FontDescriptor", "Flags");
    return flags.isNumber() ? flags.asNumber() : 0;
  }

  info(id: string): FontInfo {
    const site = /^site:(.+)-(\w+)$/.exec(id);
    if (site) return { name: FAMILIES[site[1]!]!.label, family: site[1]!, bold: site[2]!.includes("Bold"), italic: site[2]!.includes("Italic") };
    const { name, objects } = this.font(id), flags = this.flags(objects[0]!);
    return { name: name.replace(/^[A-Z]{6}\+/, ""), family: "", bold: /bold|black|heavy|demi|medi(?!um)/i.test(name) || Boolean(flags & 0x40000), italic: /ital|obli|slant/i.test(name) || Boolean(flags & 64) };
  }

  private font(id: string): DocumentFont {
    return this.fonts[Number(id.slice(4))]!;
  }

  private file(number: number): Source | null {
    if (this.embedded.has(number)) return this.embedded.get(number)!;
    const font = this.document.newIndirect(number), dictionary = this.dictionary(number);
    const stream = ["FontFile", "FontFile2", "FontFile3"].map((key) => dictionary.get("FontDescriptor", key)).find((file) => file.isStream());
    let source: Source | null = null;
    if (stream) {
      const file = readFont(stream.readStream().asUint8Array().slice()), glyphs = new Map(file.names);
      const kind = font.get("Subtype").asName(), meanings = font.get("ToUnicode");
      if (meanings.isStream() && (kind === "TrueType" || (kind === "Type0" && font.get("Encoding").isName()))) {
        const map = dictionary.get("CIDToGIDMap"), glyphOf = map.isStream() ? map.readStream().asUint8Array().slice() : null;
        for (const [code, text] of readMeanings(meanings.readStream().asUint8Array().slice())) {
          const glyph = kind === "TrueType" ? file.code(code) : glyphOf ? glyphOf[2 * code]! * 256 + glyphOf[2 * code + 1]! : file.cid(code);
          if (glyph && text.length === 1) glyphs.set(text, glyph);
        }
      }
      for (const [character, glyph] of this.seen.get(number) ?? []) glyphs.set(character, glyph);
      // A PDF can leave an empty glyph in the place of the letters it does not need.
      for (const [character, glyph] of glyphs) if (character.trim() && !file.outline(glyph).length) glyphs.delete(character);
      source = { ...file, label: this.baseName(number).replace(/^[A-Z]{6}\+/, ""), glyph: (character) => glyphs.get(character) };
      this.letters.set(number, [...glyphs.keys()]);
    }
    this.embedded.set(number, source);
    return source;
  }
  /** The font of the site that is made to look like this one. */
  private twin(id: string): string | undefined {
    const { name } = this.info(id);
    return Object.entries(FAMILIES).find(([, { like }]) => like.test(name))?.[0];
  }

  private lookalike(id: string, own: Source[]): string {
    const { name, bold, italic } = this.info(id), flags = this.flags(this.font(id).objects[0]!);
    const twin = this.twin(id);
    if (twin) return siteFont(twin, bold, italic);
    if (flags & 1 || /mono|menlo|consol|code/i.test(name)) return siteFont("LiberationMono", bold, italic);
    const serifs = (own[0] && hasSerifs(own[0], italic)) ?? Boolean(flags & 2);
    return siteFont(serifs ? "LiberationSerif" : "LiberationSans", bold, italic);
  }

  /** Where to take the letters of a font: in the PDF, then in the font that looks most like it. */
  private async sources(id: string): Promise<{ own: Source[]; substitute: Source | null }> {
    if (id.startsWith("site:")) { const source = await siteSource(`${id.slice(5)}.ttf`); return { own: [source], substitute: source }; }
    const own = this.font(id).objects.flatMap((number) => this.file(number) ?? []), substitute = siteSource(`${this.lookalike(id, own).slice(5)}.ttf`);
    return { own, substitute: own.length ? await unlessLate(substitute) : await substitute };
  }

  /** All that draws some letters, and those whose font is late. */
  private async complete({ own, substitute }: { own: Source[]; substitute: Source | null }, characters: Iterable<string>): Promise<{ sources: Source[]; late: string }> {
    const sources = substitute ? [...own, substitute] : [...own], has = (character: string) => sources.some((source) => source.glyph(character) !== undefined);
    let isLate = !substitute, late = "";
    for (const character of characters) {
      for (const [script, file] of SCRIPTS) {
        if (has(character)) break;
        if (!script.test(character)) continue;
        const source = await unlessLate(siteSource(file));
        if (source) sources.push(source); else isLate = true;
      }
      if (isLate && !has(character) && /[^\s\p{Cf}\p{M}]/u.test(character)) late += character;
    }
    return { sources, late };
  }

  /** The font for the browser, with the letters of the PDF, the ones of European languages, and others when they are typed. */
  async forBrowser(id: string, more: string): Promise<BrowserFont> {
    const found = await this.sources(id), { own } = found, { sources, late } = await this.complete(found, more), known = id.startsWith("doc:") ? this.font(id).objects.flatMap((number) => this.letters.get(number) ?? []) : [];
    const letters = [...new Set([...known.slice(0, 4000), ...LATIN, ...more])], has = (list: Source[]) => letters.filter((letter) => list.some((source) => source.glyph(letter) !== undefined)).join("");
    return { ...this.info(id), bytes: compose("Font", sources, letters), own: has(own), all: has(sources), late, substitute: (found.substitute ?? sources.at(-1)!).label, isAlike: id.startsWith("site:") || (this.twin(id) !== undefined && !/narrow|cond|black|light|thin/i.test(this.info(id).name)) };
  }

  /** The font to put in a saved PDF, with the letters it writes, and enough to edit this text again later. Also the letters that it cannot write now: all of them when it is the one that is late. */
  async forPage(id: string, used: Set<string>): Promise<{ name: string; bytes: Uint8Array } | { late: string }> {
    const found = await unlessLate(this.sources(id));
    if (!found) return { late: [...used].join("") };
    const { sources, late } = await this.complete(found, used), letters = new Set([...used, ...LATIN.filter((letter) => sources[0]!.glyph(letter) !== undefined)]);
    if (late) return { late };
    const tag = String.fromCharCode(...crypto.getRandomValues(new Uint8Array(6)).map((byte) => 65 + (byte % 26))); // the PDF may already have a font of this name
    const name = `${tag}+${id.startsWith("doc:") ? this.info(id).name : id.replace(/^site:/, "")}`;
    return { name, bytes: compose(name, sources, letters) };
  }

  /** The same font in another weight or slant: in the PDF if it is there, or the one of the site that looks like it. */
  variant(id: string, bold: boolean, italic: boolean): string {
    if (id.startsWith("site:")) return siteFont(this.info(id).family, bold, italic);
    const family = (name: string) => name.replace(/^[A-Z]{6}\+/, "").replace(/bold|black|heavy|semi|demi|medi(um)?|regu(lar)?|roman|ital(ic)?|obli(que)?|slanted|mt$|ps(?=mt|-|$)|[-,\s]/gi, "").replace(/mt$/i, "").toLowerCase();
    const mine = this.font(id);
    const found = this.fonts.findIndex((font, index) => { const info = this.info(`doc:${index}`); return family(font.name) === family(mine.name) && info.bold === bold && info.italic === italic; });
    if (found >= 0) return `doc:${found}`;
    const [, name] = /^site:(.+)-\w+$/.exec(this.lookalike(id, mine.objects.flatMap((number) => this.file(number) ?? [])))!;
    return siteFont(name!, bold, italic);
  }
}
