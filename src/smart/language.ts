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

/** The language of a text, by its letters then by its small words. */
export function languageOf(text: string, otherwise = "en"): string {
  const sample = text.slice(0, 20_000);
  const count = (letters: RegExp) => sample.match(letters)?.length ?? 0;
  const letters = count(/\p{L}/gu);
  if (count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) > 0.1 * letters) return "ja";
  if (count(/\p{Script=Hangul}/gu) > 0.3 * letters) return "ko";
  if (count(/\p{Script=Han}/gu) > 0.3 * letters) return "zh";
  if (count(/\p{Script=Arabic}/gu) > 0.3 * letters) return "ar";
  if (count(/\p{Script=Devanagari}/gu) > 0.3 * letters) return "hi";
  if (count(/\p{Script=Cyrillic}/gu) > 0.3 * letters) return count(/[іїєґ]/giu) > 0.01 * letters ? "uk" : "ru";
  const words = sample.toLowerCase().match(/\p{L}+/gu) ?? [];
  const score = (known: Set<string>) => words.reduce((sum, word) => sum + Number(known.has(word)), 0);
  let best = otherwise, most = score(new Map(SETS).get(otherwise) ?? new Set());
  for (const [code, known] of SETS) if (score(known) > most) { most = score(known); best = code; }
  return best;
}

export const languageName = (code: string, inLanguage = "en"): string => new Intl.DisplayNames([inLanguage], { type: "language" }).of(code)!;
