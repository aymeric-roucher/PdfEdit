/** A font served by the site for the letters that the usual fonts do not have. `office` ones are already inside the Office converter. */
interface ScriptFont {
  family: string;
  file: string;
  letters: RegExp;
  from?: string; // where scripts/assets.ts gets it. The others come with the Office converter
}

const noto = (script: string, letters: RegExp): ScriptFont => ({
  family: `Noto Sans ${script}`, file: `NotoSans${script}-Regular.ttf`, letters,
  from: `https://cdn.jsdelivr.net/gh/notofonts/notofonts.github.io@main/fonts/NotoSans${script}/hinted/ttf/NotoSans${script}-Regular.ttf`,
});
const cjk = (code: string, letters: RegExp): ScriptFont => ({
  family: `Noto Sans ${code}`, file: `NotoSans${code}-Regular.otf`, letters,
  from: `https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/SubsetOTF/${code}/NotoSans${code}-Regular.otf`,
});
const office = (family: string, file: string, letters: RegExp): ScriptFont => ({ family, file, letters });

const HAN = /\p{Script=Han}|[\u3000-\u303f\uff01-\uff5e]/u;

export const SCRIPT_FONTS: ScriptFont[] = [
  cjk("JP", /[\p{Script=Hiragana}\p{Script=Katakana}]/u),
  cjk("KR", /\p{Script=Hangul}/u),
  cjk("TC", /[這國們說會來對學發嗎沒]/), // letters that only one of the two Chinese writings has, and Japanese has not
  cjk("SC", /[这们为说时对过还发现开问题经长见车东业吗试]/),
  office("Noto Sans Arabic", "NotoSansArabic-Regular.ttf", /\p{Script=Arabic}/u),
  office("Noto Sans Hebrew", "NotoSansHebrew-Regular.ttf", /\p{Script=Hebrew}/u),
  office("Noto Sans Armenian", "NotoSansArmenian-Regular.ttf", /\p{Script=Armenian}/u),
  office("Noto Sans Georgian", "NotoSansGeorgian-Regular.ttf", /\p{Script=Georgian}/u),
  office("Noto Sans Lao", "NotoSansLao-Regular.ttf", /\p{Script=Lao}/u),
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
  office("DejaVu Sans", "DejaVuSans.ttf", /[\u2100-\u2bff]/),
  { family: "Noto Emoji", file: "NotoEmoji.ttf", letters: /\p{Extended_Pictographic}/u, from: "https://raw.githubusercontent.com/google/fonts/main/ofl/notoemoji/NotoEmoji%5Bwght%5D.ttf" },
];

/** The fonts that a text needs besides the usual ones. */
export function fontsFor(text: string): ScriptFont[] {
  const needed = SCRIPT_FONTS.filter(({ letters }) => letters.test(text));
  const asian = needed.some(({ file }) => /(JP|KR|TC|SC)-/.test(file));
  return HAN.test(text) && !asian ? [...needed, SCRIPT_FONTS.find(({ file }) => file.startsWith("NotoSansSC"))!] : needed;
}

/** The bytes of a font served by the site. The browser keeps them. */
export async function loadFont(file: string): Promise<Uint8Array> {
  const response = await fetch(`/fonts/${file}`);
  if (!response.ok) throw new Error(`The font ${file} could not be loaded (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}
