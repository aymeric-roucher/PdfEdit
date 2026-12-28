/** A font served by the site for the letters that the usual fonts do not have. */
interface ScriptFont {
  family: string;
  file: string;
  letters: RegExp;
  from: string; // where scripts/assets.ts gets it
}

const noto = (script: string, letters: RegExp): ScriptFont => ({
  family: `Noto Sans ${script}`, file: `NotoSans${script}-Regular.ttf`, letters,
  from: `https://cdn.jsdelivr.net/gh/notofonts/notofonts.github.io@main/fonts/NotoSans${script}/hinted/ttf/NotoSans${script}-Regular.ttf`,
});
const cjk = (code: string, letters: RegExp): ScriptFont => ({
  family: `Noto Sans ${code}`, file: `NotoSans${code}-Regular.otf`, letters,
  from: `https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/SubsetOTF/${code}/NotoSans${code}-Regular.otf`,
});

const HAN = /\p{Script=Han}|[\u3000-\u303f\uff01-\uff5e]/u;

export const SCRIPT_FONTS: ScriptFont[] = [
  cjk("JP", /[\p{Script=Hiragana}\p{Script=Katakana}]/u),
  cjk("KR", /\p{Script=Hangul}/u),
  cjk("TC", /[這國們說會來對學發嗎沒]/), // letters that only one of the two Chinese writings has, and Japanese has not
  cjk("SC", /[这们为说时对过还发现开问题经长见车东业吗试]/),
  noto("Arabic", /\p{Script=Arabic}/u),
  noto("Hebrew", /\p{Script=Hebrew}/u),
  noto("Armenian", /\p{Script=Armenian}/u),
  noto("Georgian", /\p{Script=Georgian}/u),
  noto("Lao", /\p{Script=Lao}/u),
  noto("Devanagari", /\p{Script=Devanagari}/u),
  noto("Bengali", /\p{Script=Bengali}/u),
  noto("Tamil", /\p{Script=Tamil}/u),
  noto("Telugu", /\p{Script=Telugu}/u),
  noto("Gujarati", /\p{Script=Gujarati}/u),
  noto("Gurmukhi", /\p{Script=Gurmukhi}/u),
  noto("Kannada", /\p{Script=Kannada}/u),
  noto("Malayalam", /\p{Script=Malayalam}/u),
  noto("Thai", /\p{Script=Thai}/u),
  noto("Khmer", /\p{Script=Khmer}/u),
  noto("Myanmar", /\p{Script=Myanmar}/u),
  noto("Sinhala", /\p{Script=Sinhala}/u),
  noto("Ethiopic", /\p{Script=Ethiopic}/u),
  { family: "DejaVu Sans", file: "DejaVuSans.ttf", letters: /[\u2100-\u2bff]/, from: "https://cdn.jsdelivr.net/npm/dejavu-fonts-ttf@2.37.3/ttf/DejaVuSans.ttf" },
  { family: "Noto Emoji", file: "NotoEmoji.ttf", letters: /\p{Extended_Pictographic}/u, from: "https://raw.githubusercontent.com/google/fonts/main/ofl/notoemoji/NotoEmoji%5Bwght%5D.ttf" },
];

/** The fonts that a text needs besides the usual ones. */
export function fontsFor(text: string): ScriptFont[] {
  const needed = SCRIPT_FONTS.filter(({ letters }) => letters.test(text));
  const asian = needed.some(({ file }) => /(JP|KR|TC|SC)-/.test(file));
  return HAN.test(text) && !asian ? [...needed, SCRIPT_FONTS.find(({ file }) => file.startsWith("NotoSansSC"))!] : needed;
}

/** Where to look for letters that the fonts chosen for the text do not have. */
export const alsoFor = (letters: string): string[] => [...(HAN.test(letters) ? ["NotoSansSC-Regular.otf", "NotoSansTC-Regular.otf", "NotoSansJP-Regular.otf", "NotoSansKR-Regular.otf"] : []), "DejaVuSans.ttf", "NotoEmoji.ttf"];

/** The bytes of a font served by the site. The browser keeps them. */
export async function loadFont(file: string): Promise<Uint8Array> {
  const response = await fetch(`/fonts/${file}`);
  if (!response.ok) throw new Error(`The font ${file} could not be loaded (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}
