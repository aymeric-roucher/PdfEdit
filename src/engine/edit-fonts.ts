import type { Content } from "./edit-content";
import { compose, readFont, readMeanings, type FontFile, type Source } from "./edit-outlines";
import type { mupdf, Pdf } from "./pdf";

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

const files = new Map<string, Promise<FontFile>>();

function siteFile(name: string): Promise<FontFile> {
  const load = async () => {
    const folder = FAMILIES[name.replace(/-.*/, "")]?.own ? "editor-fonts" : "fonts", response = await fetch(`/${folder}/${name}`);
    if (!response.ok) throw new Error(`The font ${name} did not load`);
    return readFont(new Uint8Array(await response.arrayBuffer()));
  };
  if (!files.has(name)) files.set(name, load());
  return files.get(name)!;
}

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
  private async sources(id: string): Promise<{ own: Source[]; substitute: Source }> {
    if (id.startsWith("site:")) { const source = await siteSource(`${id.slice(5)}.ttf`); return { own: [source], substitute: source }; }
    const own = this.font(id).objects.flatMap((number) => this.file(number) ?? []);
    return { own, substitute: await siteSource(`${this.lookalike(id, own).slice(5)}.ttf`) };
  }

  private async complete(sources: Source[], characters: Iterable<string>): Promise<Source[]> {
    const all = [...sources];
    for (const character of characters) {
      for (const [script, file] of SCRIPTS) {
        if (all.some((source) => source.glyph(character) !== undefined)) break;
        if (script.test(character)) all.push(await siteSource(file));
      }
    }
    return all;
  }

  /** The font for the browser, with the letters of the PDF, the ones of European languages, and others when they are typed. */
  async forBrowser(id: string, more: string): Promise<BrowserFont> {
    const { own, substitute } = await this.sources(id);
    const sources = await this.complete([...own, substitute], more), known = id.startsWith("doc:") ? this.font(id).objects.flatMap((number) => this.letters.get(number) ?? []) : [];
    const letters = [...new Set([...known.slice(0, 4000), ...LATIN, ...more])], has = (list: Source[]) => letters.filter((letter) => list.some((source) => source.glyph(letter) !== undefined)).join("");
    return { ...this.info(id), bytes: compose("Font", sources, letters), own: has(own), all: has(sources), substitute: substitute.label, isAlike: id.startsWith("site:") || (this.twin(id) !== undefined && !/narrow|cond|black|light|thin/i.test(this.info(id).name)) };
  }

  /** The font to put in a saved PDF, with the letters it writes, and enough to edit this text again later. */
  async forPage(id: string, used: Set<string>): Promise<{ name: string; bytes: Uint8Array }> {
    const { own, substitute } = await this.sources(id), sources = await this.complete([...own, substitute], used);
    const letters = new Set([...used, ...LATIN.filter((letter) => (own[0] ?? substitute).glyph(letter) !== undefined)]);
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
