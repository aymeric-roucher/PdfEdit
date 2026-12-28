/** The languages that can be told apart, with some of their most frequent words. */
const WORDS: Record<string, string> = {
  en: "the of and to in is that for it with as was on are be this by from which have not what when where who why how does did do many much",
  fr: "le la les des et est un une dans pour que qui sur par avec au du plus ne pas ce cette sont de quand où quoi quel quelle comment pourquoi combien chaque",
  es: "el los las de que en un una por con para es se del al como más pero sus este fue cuándo dónde quién qué cuál cuánto cuántos cada",
  de: "der die das und ist von den mit dem zu ein eine für auf nicht sich des im auch werden als wann wo wer was wie warum viele",
  it: "il di che è per un una sono con del della non le dei nel si più anche alla gli come quando dove chi cosa quale quanto quanti ogni",
  pt: "o os as do da em um uma que não para com por dos das ao mais como foi são no na de quando onde quem qual quanto quantos cada",
  nl: "de het een van en is dat op te in zijn voor met niet aan er om ook als bij wordt wanneer waar wie wat hoe hoeveel waarom",
  sv: "och att det som en på är av för med den till inte har de ett om var från vid när var vem vad hur varför många",
  pl: "i w na z do się nie to jest że o jak po od za przez dla oraz są który kiedy gdzie kto co jak ile dlaczego",
  tr: "ve bir bu için ile da de olarak çok daha olan gibi kadar sonra ancak her ne en nerede kim nasıl kaç neden",
  cs: "a se na je že v s z do o k i jako by pro ale jsou nebo které podle kdy kde kdo co jak kolik proč",
};
const SETS = Object.entries(WORDS).map(([code, words]) => [code, new Set(words.split(" "))] as const);

/** The language that only its letters tell. */
function byLetters(sample: string): string | undefined {
  const count = (letters: RegExp) => sample.match(letters)?.length ?? 0;
  const letters = count(/\p{L}/gu);
  if (count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) > 0.1 * letters) return "ja";
  if (count(/\p{Script=Hangul}/gu) > 0.3 * letters) return "ko";
  if (count(/\p{Script=Han}/gu) > 0.3 * letters) return "zh";
  if (count(/\p{Script=Arabic}/gu) > 0.3 * letters) return "ar";
  if (count(/\p{Script=Devanagari}/gu) > 0.3 * letters) return "hi";
  if (count(/\p{Script=Cyrillic}/gu) > 0.3 * letters) return count(/[іїєґ]/giu) > 0.01 * letters ? "uk" : "ru";
  return undefined;
}

/** How many small words of each language a text has. */
function scoresOf(sample: string): Map<string, number> {
  const words = sample.toLowerCase().match(/\p{L}+/gu) ?? [];
  return new Map(SETS.map(([code, known]) => [code, words.filter((word) => known.has(word)).length]));
}

/** The language of a text, by its letters then by its small words. */
export function languageOf(text: string, otherwise = "en"): string {
  const sample = text.slice(0, 20_000), scores = scoresOf(sample);
  return byLetters(sample) ?? [...scores].reduce((best, [code, score]) => (score > (scores.get(best) ?? 0) ? code : best), otherwise);
}

/** The language of a document: the first one that fills a fifth of it, because a report can start with a summary in another language, or quote one at length. */
export function mainLanguage(paragraphs: string[]): string {
  const parts: { code: string; letters: number }[] = [];
  let total = 0;
  for (const text of paragraphs) {
    const code = languageOf(text, ""), letters = text.match(/\p{L}/gu)?.length ?? 0;
    if (code) parts.push({ code, letters });
    if (code) total += letters;
    if (total > 100_000) break;
  }
  return parts.find(({ code }) => parts.reduce((sum, one) => sum + (one.code === code ? one.letters : 0), 0) >= total / 5)?.code ?? "en";
}

// A short text does not always have the letters that tell these apart.
const ALIKE: Record<string, string> = { uk: "ru", zh: "ja" };

/** Whether a paragraph is clearly in another language. */
export function isForeign(text: string, language: string): boolean {
  const letters = byLetters(text), script = (code: string) => ALIKE[code] ?? code;
  if (letters) return script(letters) !== script(language);
  const scores = scoresOf(text), own = scores.get(language);
  return Math.max(...scores.values()) >= 2 * (own ?? 0) + 2;
}

export const languageName = (code: string, inLanguage = "en"): string => new Intl.DisplayNames([inLanguage], { type: "language" }).of(code)!;
