import { checkPaper, FAMILIES, familyOf, layOut, layOutBetween, marginsOf, type Paper, type Scene } from "../../../engine/html";

/** What is written at the top or bottom of the pages, by kind of page. What is `loose` is placed on the sheet. */
export type Running = Partial<Record<"first" | "even" | "default", { html: string; loose: string }>>;
/** A part of a document whose pages are alike. */
export interface Section {
  body: string;
  paper: Paper;
  header: Running;
  footer: Running;
  headerAt: number; // from the edge of the sheet, in points
  footerAt: number;
  background: string; // the color of the whole sheet, "transparent" when it has none
  titlePage: boolean; // the first page has its own header
  firstPage?: number; // the number of its first page, when it does not follow
  numbers?: string; // how pages are numbered
  heading?: string; // its name in the outline
}
/** A document of flowing text, as Word, OpenDocument and RTF have. Footnotes are `data-note` boxes after the body, called by `data-call`. */
export interface Flow { sections: Section[]; evenAndOdd: boolean; title: string; notes: string[] }

export const escape = (text: string): string => text.replace(/[&<>"]/g, (sign) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[sign]!);

const STYLE = `
  body { font: 10pt "Times New Roman"; color: #000; overflow-wrap: break-word; }
  .p { white-space: pre-wrap; direction: ltr; } /* a paragraph says itself that it is read from the right: its table only places the columns */
  h1, h2, h3, h4, h5, h6 { margin: 0; font-size: inherit; font-weight: inherit; white-space: pre-wrap; }
  table { border-collapse: collapse; border-spacing: 0; } td { padding: 0; vertical-align: top; text-align: start; font-weight: normal; }
  a { color: inherit; text-decoration: none; } img, svg { max-width: none; } sup, sub { line-height: 0; }
  .exact > * { line-height: 0; } .exact .p { line-height: normal; } /* lines of a given height take it whatever they hold */
  .pdf-tab { display: inline-block; white-space: pre; height: 1em; line-height: 1em; vertical-align: baseline; }`;

/** Texts that follow each other with the same look become one: letters that change with those beside them need it. */
const joined = (html: string): string => html.replace(/<span style="([^"]*)">[^<]*<\/span>(?:<span style="\1">[^<]*<\/span>)+/g, (runs, style: string) => (/display|position|float/.test(style) ? runs : `<span style="${style}">${runs.replace(/<[^>]*>/g, "")}</span>`));

export const pageOf = (body: string, title = ""): string => `<!doctype html><html><head><meta charset="utf-8"><title>${escape(title)}</title><style>${STYLE}</style></head><body>${joined(body)}</body></html>`;

/** The short line above the first footnote of a page. */
export const RULE = `<div style="width:30%;border-top:0.5pt solid #000;margin-bottom:2pt"></div>`;
/** The fields that change with the page are written as these marks, then filled. */
export const PAGE = "\ue000";
export const PAGES = "\ue001";

/** The parts of a header at the left, in the middle and at the right, each on the whole width. */
export const runningOf = (parts: [side: string, html: string][]): string => (parts.length ? `<div style="display:grid;align-items:end">${parts.map(([side, html]) => `<div style="grid-area:1/1;text-align:${side}">${html}</div>`).join("")}</div>` : "");

/** The signs of Wingdings that lists use. */
const SIGNS: Record<string, string> = { "\uf0b7": "•", "\uf0a7": "▪", "\uf0d8": "➢", "\uf0fc": "✓", "\uf0fb": "✗", "\uf076": "❖", "\uf0a8": "◻", "\uf06f": "☐", "\uf0fe": "☑", "\uf0e0": "→", "\uf0e8": "➔", "\uf02d": "−", "\uf06e": "■", "\uf06c": "●", "\uf071": "❑", "\uf04a": "☺" };
/** Those of Webdings: arrows and simple shapes. */
const SHAPES: Record<string, string> = { "\uf033": "◀", "\uf034": "▶", "\uf035": "▲", "\uf036": "▼", "\uf061": "✓", "\uf063": "□", "\uf067": "■", "\uf06e": "●", "\uf072": "✗" };
/** The signs of the Symbol font, from the space and from 160. */
const SYMBOLS = [" !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼", "€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…⏐⎯↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪•〉∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭"];
/** Fonts of signs hold them where others hold letters, or in a place of their own from f000. */
export function signs(text: string, font = ""): string {
  const own = /^(symbol|wingdings|webdings)/i.test(font) ? text.replace(/[\x21-\xff]/g, (sign) => String.fromCharCode(0xf000 + sign.charCodeAt(0))) : text;
  return own.replace(/[\uf000-\uf0ff]/g, (sign) => {
    const at = sign.charCodeAt(0) & 255;
    return (/^symbol/i.test(font) ? SYMBOLS[at < 128 ? 0 : 1]![at - (at < 128 ? 32 : 160)] : /^webdings/i.test(font) ? SHAPES[sign] : SIGNS[sign]) ?? "•";
  });
}

export const letters = (number: number): string => (number > 780 ? String(number) : number > 0 ? String.fromCharCode(97 + ((number - 1) % 26)).repeat(Math.ceil(number / 26)) : "");
export const roman = (number: number): string => {
  if (number > 32767) return String(number); // as Word does
  let rest = number;
  return ([["m", 1000], ["cm", 900], ["d", 500], ["cd", 400], ["c", 100], ["xc", 90], ["l", 50], ["xl", 40], ["x", 10], ["ix", 9], ["v", 5], ["iv", 4], ["i", 1]] as const)
    .map(([letter, value]) => { const times = Math.floor(rest / value); rest -= times * value; return letter.repeat(times); }).join("");
};
const HAN = "〇一二三四五六七八九";
/** A number said in the words of East Asia, where 24 is "two ten four". */
function said(number: number, digits: string, tens: [ten: string, hundred: string, thousand: string], { one = "", gap = "" } = {}): string {
  if (number > 9999) return String(number);
  let text = "";
  for (const [value, name] of [[1000, tens[2]], [100, tens[1]], [10, tens[0]], [1, ""]] as const) {
    const digit = Math.floor(number / value) % 10;
    if (digit) text += (digit === 1 && value > 1 && (value === 10 ? !text : !one) ? "" : digits[digit]) + name;
    else if (text && number % value && !text.endsWith(gap || "\0")) text += gap;
  }
  return text;
}
const CHINESE = { one: "一", gap: "零" };
/** The number of a sign in a row of signs: after the last one, Word doubles them. */
const signOf = (row: string) => (number: number): string => { const all = [...row]; return number > 0 ? all[(number - 1) % all.length]!.repeat(Math.ceil(number / all.length)) : ""; };
/** Signs that exist up to a number, such as those in a circle. After it, the number is written plainly. */
const upTo = (first: string, last: number) => (number: number): string => (number > 0 && number <= last ? String.fromCodePoint(first.codePointAt(0)! + number - 1) : String(number));
const digitsOf = (digits: string) => (number: number): string => String(number).replace(/\d/g, (digit) => [...digits][Number(digit)]!);
const [STEMS, BRANCHES] = ["甲乙丙丁戊己庚辛壬癸", "子丑寅卯辰巳午未申酉戌亥"];
const KANA = "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン";
const IROHA = "イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセスン";
const CYRILLIC = "абвгдежзиклмнопрстуфхцчшщыэюя";
const chinese = (number: number): string => said(number, HAN, ["十", "百", "千"], CHINESE);

/** Formats of numbers outside the West, by the names that Word gives them. */
const FORMATS: Record<string, (number: number) => string> = {
  chineseCounting: chinese, chineseCountingThousand: chinese, taiwaneseCounting: chinese, taiwaneseCountingThousand: chinese,
  ideographDigital: digitsOf(HAN), taiwaneseDigital: digitsOf(HAN), japaneseDigitalTenThousand: digitsOf(HAN), koreanDigital2: digitsOf("零一二三四五六七八九"),
  japaneseCounting: (number) => said(number, HAN, ["十", "百", "千"]),
  chineseLegalSimplified: (number) => said(number, "零壹贰叁肆伍陆柒捌玖", ["拾", "佰", "仟"], CHINESE).replace(/^拾/, "壹拾"),
  ideographLegalTraditional: (number) => said(number, "零壹貳參肆伍陸柒捌玖", ["拾", "佰", "仟"], CHINESE).replace(/^拾/, "壹拾"),
  japaneseLegal: (number) => said(number, "〇壱弐参四伍六七八九", ["拾", "百", "阡"], { one: "壱" }).replace(/^拾/, "壱拾"),
  koreanDigital: digitsOf("영일이삼사오육칠팔구"),
  koreanCounting: (number) => said(number, "영일이삼사오육칠팔구", ["십", "백", "천"]),
  koreanLegal: (number) => (number > 0 && number < 100 ? ["", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔"][Math.floor(number / 10)]! + ["", "하나", "둘", "셋", "넷", "다섯", "여섯", "일곱", "여덟", "아홉"][number % 10]! : String(number)),
  ganada: signOf("가나다라마바사아자차카타파하"), chosung: signOf("ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ"),
  aiueo: signOf(KANA), aiueoFullWidth: signOf(KANA), iroha: signOf(IROHA), irohaFullWidth: signOf(IROHA),
  ideographTraditional: signOf(STEMS), ideographZodiac: signOf(BRANCHES),
  ideographZodiacTraditional: (number) => (number > 0 ? STEMS[(number - 1) % 10]! + BRANCHES[(number - 1) % 12]! : ""),
  ideographEnclosedCircle: upTo("㊀", 10), decimalEnclosedCircle: upTo("①", 20), decimalEnclosedCircleBlack: upTo("❶", 10), decimalEnclosedCircleChinese: upTo("①", 20), decimalEnclosedFullstop: upTo("⒈", 20), decimalEnclosedParen: upTo("⑴", 20),
  decimalFullWidth: digitsOf("０１２３４５６７８９"), decimalFullWidth2: digitsOf("０１２３４５６７８９"), numberInDash: (number) => `- ${number} -`,
  russianLower: signOf(CYRILLIC), russianUpper: signOf(CYRILLIC.toUpperCase()), hebrew2: signOf("אבגדהוזחטיכלמנסעפצקרשת"),
  arabicAlpha: signOf("أبتثجحخدذرزسشصضطظعغفقكلمنهوي"), arabicAbjad: signOf("أبجدهوزحطيكلمنسعفصقرشتثخذضظغ"),
  thaiLetters: signOf("กขคงจฉชซฌญฎฏฐฑฒณดตถทธนบปผฝพฟภมยรลวศษสหฬอฮ"), thaiNumbers: digitsOf("๐๑๒๓๔๕๖๗๘๙"), hindiNumbers: digitsOf("०१२३४५६७८९"),
};

/** A number written as Word names its formats. */
export function numbered(number: number, format = "decimal"): string {
  if (format === "none") return "";
  if (format === "lowerLetter") return letters(number);
  if (format === "upperLetter") return letters(number).toUpperCase();
  if (format === "lowerRoman") return roman(number);
  if (format === "upperRoman") return roman(number).toUpperCase();
  if (format === "decimalZero") return String(number).padStart(2, "0");
  if (format === "ordinal") return `${number}.`;
  return FORMATS[format]?.(number) ?? String(number);
}

/** The height of lines that are `times` as high as the font asks. */
export const lineHeight = (times: number, font: string): string => (Math.abs(times - 1) < 0.01 ? "normal" : (times * FAMILIES[familyOf(font)].line).toFixed(3));

/** A drawing that is not in the line. `x` is from the left margin, and `y` from the top margin of the page or from its paragraph. `inner` is the width of the text. */
export interface Drawing { html: string; x: number; y: number; width: number; height: number; inner: number; onPage: boolean; wrap: "none" | "above" | "around"; behind: boolean; order: number }
export const PLACED = '<span data-placed'; // a paragraph that holds one is the origin of its place

/** Put a drawing under or over the text, above it or beside it. */
export function placed({ html, x, y, width, height, inner, onPage, wrap, behind, order }: Drawing): string {
  const size = `width:${width}pt;height:${height}pt;text-indent:0;text-align:left;break-inside:avoid`;
  if (wrap === "none") return `${onPage ? `<span data-page-top="${y}" data-behind="${behind}" data-order="${order}"` : PLACED} style="display:block;position:absolute;left:${x}pt;top:${onPage ? 0 : y}pt;${size}">${html}</span>`;
  const above = onPage ? 0 : y;
  if (wrap === "above") return `<span style="display:block;position:relative;${size};margin:${above}pt 0 4pt ${x}pt">${html}</span>`;
  const right = x + width / 2 > inner / 2;
  return `<span style="float:${right ? "right" : "left"};position:relative;${size};margin:${above}pt ${right ? Math.max(0, inner - x - width) : 6}pt 4pt ${right ? 6 : x}pt">${html}</span>`;
}
/** The same in a header or a footer, at its place on the sheet. */
export const onSheet = ({ html, x, y, width, height }: Drawing, paper: Paper): string => `<div style="position:absolute;left:${x + marginsOf(paper)[3]}pt;top:${y + marginsOf(paper)[0]}pt;width:${width}pt;height:${height}pt">${html}</div>`;

/** A column of text: its place from the left margin and its width, in points. */
export interface Column { left: number; width: number }

/** Columns that are alike, on `inner` points in all. None is thinner than 10 points, whatever their number says. */
export function equalColumns(asked: number, gap: number, inner: number): Column[] {
  const count = Math.max(1, Math.min(asked, Math.floor((inner + gap) / (gap + 10))));
  const width = (inner - gap * (count - 1)) / count;
  return Array.from({ length: count }, (_, index) => ({ left: index * (width + gap), width }));
}

/** The text in columns. When they have different widths, each of its blocks takes the width of its column. */
export function inColumns(html: string, columns: Column[]): string {
  if (columns.length === 1) return html;
  return `<div data-columns="${columns.map(({ left, width }) => `${left},${width}`).join(";")}" style="clear:both;width:${Math.max(...columns.map(({ width }) => width))}pt">${html}</div>`;
}

/** Lay out the body, then the headers and footers, that need to know how many pages there are. */
export async function flowScenes({ sections, evenAndOdd, title }: Flow): Promise<Scene[]> {
  type Side = { html: string; loose: string };
  type Sides = [top: Side, bottom: Side];
  const none: Side = { html: "", loose: "" };
  const kindOf = (section: Section, index: number, number: number): keyof Running => (section.titlePage && index === 0 ? "first" : evenAndOdd && number % 2 === 0 ? "even" : "default");
  const running = (section: Section, kind: keyof Running): Sides => [section.header[kind] ?? none, section.footer[kind] ?? none];
  const sheets = (section: Section, contents: Sides[]): Promise<Scene> => {
    const { width, height } = section.paper;
    const [, right, , left] = marginsOf(section.paper);
    const place = `position:absolute;left:${left}pt;width:${width - left - right}pt`;
    return layOut(pageOf(contents.map(([top, bottom], index) => `<div style="position:relative;height:${height}pt;overflow:hidden;background:${escape(section.background)};${index ? "break-before:page" : ""}">
      ${top.loose}${bottom.loose}<div data-mark="top${index}" style="${place};top:${section.headerAt}pt">${top.html}</div><div data-mark="bottom${index}" style="${place};bottom:${section.footerAt}pt">${bottom.html}</div></div>`).join("")), { width, height, margin: 0, exact: true });
  };
  const scenes: Scene[] = [];
  let before = 0; // the number of the last page
  for (const section of sections) {
    checkPaper(section.paper);
    // A header higher than the margin pushes the text down, and a footer pushes it up, on the pages that show them. Both leave some room for the text.
    if (section.firstPage !== undefined) before = section.firstPage - 1;
    const start = before + 1;
    const kinds = ["first", "even", "default"] as const;
    const contents = kinds.map((kind) => running(section, kind));
    const taken: Record<keyof Running, [above: number, below: number]> = { first: [0, 0], even: [0, 0], default: [0, 0] };
    const used = contents.flat().some(({ html, loose }) => html || loose);
    if (used) {
      const { marks } = await sheets(section, contents);
      const [top, , bottom] = marginsOf(section.paper);
      const most = (section.paper.height - Math.max(top, bottom)) / 2;
      const beyond = (html: string, name: string, edge: number, margin: number): number => (html ? Math.max(0, Math.min(most, edge + marks[name]!.height * 0.75) - margin) : 0);
      for (const [index, kind] of kinds.entries()) {
        const [header, footer] = contents[index]!;
        taken[kind] = [beyond(header.html, `top${index}`, section.headerAt, top), beyond(footer.html, `bottom${index}`, section.footerAt, bottom)];
      }
    }
    const scene = await layOutBetween(pageOf(section.body, title), section.paper, (index) => taken[kindOf(section, index, start + index)]);
    before += scene.pages.length;
    if (section.heading) scene.headings = [{ title: section.heading, level: 1, y: 0 }];
    scenes.push(scene);
  }
  const total = scenes.reduce((sum, { pages }) => sum + pages.length, 0);
  let number = 0;
  for (const [at, section] of sections.entries()) {
    const scene = scenes[at]!;
    if (section.firstPage !== undefined) number = section.firstPage - 1;
    const contents = scene.pages.map((_, index): Sides => {
      number++;
      const fill = (text: string): string => text.replaceAll(PAGE, numbered(number, section.numbers)).replaceAll(PAGES, String(total));
      const filled = ({ html, loose }: Side): Side => ({ html: fill(html), loose: fill(loose) });
      const [top, bottom] = running(section, kindOf(section, index, number));
      return [filled(top), filled(bottom)];
    });
    if (section.background !== "transparent" || contents.flat().some(({ html, loose }) => html || loose)) scene.under = await sheets(section, contents);
  }
  return scenes;
}
