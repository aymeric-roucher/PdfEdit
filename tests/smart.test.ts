import { createHunspellFromStrings } from "hunspell-wasm";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { Style } from "../src/engine/edit-types";
import { isForeign, languageOf, mainLanguage } from "../src/smart/language";
import { READ, translatorsFor } from "../src/smart/models";
import { checked, factsOf, finished } from "../src/smart/facts";
import { passagesOf, relevant, sentencesOf } from "../src/smart/passages";
import { keySentences, mapOf, quotesFor } from "../src/smart/quotes";
import { cutSound, paragraphsFrom, RATE, subtitles } from "../src/smart/sound";
import { openPdf } from "../src/engine/pdf";
import { paragraphs } from "../src/engine/spoken";
import { around, DICTIONARIES, mistakesIn } from "../src/smart/spelling";
import { sentencesToSay } from "../src/smart/speech";
import { blanksOf } from "../src/smart/quiz";
import { hasWords, keepCodes, piecesOf, spansFrom, uncut } from "../src/smart/translate";

test.each([
  ["Combien coûte un vélo ?", "en", "fr"], ["Which gas is released?", "fr", "en"], ["Der Vertrag ist nicht gültig, und das weiß er.", "en", "de"],
  ["El contrato es válido para los dos años.", "en", "es"], ["Договір набирає чинності першого січня, і його підписано.", "en", "uk"], ["契約は一月一日に始まります。", "en", "ja"], ["12 000", "fr", "fr"],
  ["Combien de navires passent chaque jour ?", "en", "fr"],
])("finds the language of %s", (text, otherwise, expected) => expect(languageOf(text, otherwise)).toBe(expected));

const SAID: Record<string, string> = {
  en: "The contract is signed by the two parties.", fr: "Le contrat est signé par les deux parties.", es: "El contrato es firmado por las dos partes.", de: "Der Vertrag ist von den Parteien unterschrieben.",
  it: "Il contratto è firmato dalle parti e non si può cambiare.", pt: "O contrato é assinado pelas partes e não pode mudar.", nl: "Het contract is door de partijen getekend en kan niet veranderen.", sv: "Avtalet är undertecknat av parterna och kan inte ändras.",
  pl: "Umowa jest podpisana i nie może się zmienić.", cs: "Smlouva je podepsaná a nemůže se změnit.", ru: "Договор подписан обеими сторонами.", uk: "Договір підписано, і його не можна змінити.", tr: "Sözleşme bir yıl için imzalandı ve çok önemli.",
  ar: "تم توقيع العقد من الطرفين.", hi: "अनुबंध पर हस्ताक्षर किए गए हैं।", zh: "合同由双方签署。", ja: "契約は両者によって署名されました。", ko: "계약은 양측이 서명했습니다.",
};
test("finds every language that the tools offer, in one sentence", () => {
  const codes = [...new Set([...READ, ...DICTIONARIES.map((code) => code.slice(0, 2))])];
  expect(codes.map((code) => languageOf(SAID[code]!, "xx"))).toEqual(codes);
  expect(codes.filter((code) => isForeign(SAID[code]!, code))).toEqual([]);
});

test("takes the language in which a document begins, and tells the paragraphs in another one", () => {
  const { en, fr, de } = SAID as { en: string; fr: string; de: string };
  expect(mainLanguage(["Annexe 12", fr, fr, en, en, en])).toBe("fr");
  expect(mainLanguage([en, ...Array(9).fill(fr)])).toBe("fr"); // a summary in English
  expect([en, de, "12 500 €", "Total", "Prestation numéro 3", "FAC-2026"].map((text) => isForeign(text, "fr"))).toEqual([true, true, false, false, false, false]);
});

test("reads whole sentences aloud, without headers and page numbers", () => {
  const said = (name: string) => sentencesToSay(paragraphs(openPdf(readFileSync(`tests/fixtures/${name}.pdf`))));
  const report = said("report");
  expect(report.slice(0, 6).map(({ text }) => text)).toEqual([
    "Rapport annuel 2026", "Ce rapport présente les résultats de l'année et les objectifs de la suivante.",
    "Il a été adopté par le conseil le 14 octobre 2026, après deux séances de travail et une consultation des équipes de chaque région.", // without the number of the footnote
    "1. Résultats", "Les ventes progressent dans toutes les régions, avec une hausse marquée dans le sud et un léger recul des charges fixes.", "Le détail figure dans le tableau suivant, qui sépare les deux semestres.",
  ]);
  expect(report.map(({ text }) => text)).toEqual(expect.arrayContaining(["Nord, 12 500,00 €, 13 750,50 €, 10 %", "nouvelle recherche"]));
  const columns = said("columns"), across = columns.find(({ text }) => text.startsWith("It is not a festival"))!;
  expect(across.parts.map(({ page }) => page)).toEqual([0, 1]);
  expect(columns.filter(({ text }) => /Coastal Review|Page \d/.test(text) || /^\p{Ll}/u.test(text))).toEqual([]);
});

test.each(["Ask", "SidePage", "Model", "Speech", "Spellcheck", "Transcribe"])("keeps the styles of %s in its screens, because a sheet stays when the person goes to another tool", (name) => {
  const outside = readFileSync(`src/screens/${name}.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((line) => /^[^\s}]/.test(line));
  expect(outside).toEqual([expect.stringMatching(/^(?::is\()?\.screen-/)]);
});

test("cuts an excerpt between words", () => {
  const text = "Notre rapport présente en détail les résultats de l'année et les objectifs importants de la suivante.", start = text.indexOf("année");
  expect(around(text, start, start + 5)).toEqual(["… présente en détail les résultats de l'", " et les objectifs importants de la …"]);
  expect(around("Un mot", 3, 6)).toEqual(["Un ", ""]);
});

describe("passages", () => {
  const pages = Array.from({ length: 40 }, (_, page) => `Page about topic number ${page}.\nIt has many ordinary words that every page repeats. `.repeat(8) + (page === 27 ? "The bicycles cost 340 euros each." : ""));
  const passages = passagesOf(pages);
  test("gives the model the page that answers", () => {
    const read = relevant(passages, "How much does a bicycle cost?", 3000);
    expect(read.some(({ page, text }) => page === 28 && text.includes("340 euros"))).toBe(true);
    expect(read.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThanOrEqual(3000);
  });
  test.each([["When did the canal open?", "opened on 17"], ["Qui a dessiné les ponts ?", "pont fut dessiné"]])("finds what answers %s", (question, expected) => {
    const read = relevant(passagesOf([...pages, "He did it when he did. The canal opened on 17 November.", "Le premier pont fut dessiné par Eiffel.", ...pages]), question, 4000);
    expect(read.some(({ text }) => text.includes(expected))).toBe(true);
  });
});

describe("quiz", () => {
  const facts = ["The canal was opened on 17 November 1869 after ten years of work.", "Every year it carries about 12 500 ships between the two seas.", "The first plans were drawn by the engineer Alois Negrelli in Vienna.", "It was paid for by Ferdinand de Lesseps, Said Pasha and by Louis Linant together with Edmond About.", "In that year, 78.5% of the ships came from one country only."];
  const questions = blanksOf(sentencesOf([{ page: 4, text: facts.join(" ") }]), 5);
  test.each([["17 November 1869"], ["12 500 ships"], ["Alois Negrelli"], ["78.5%"]])("asks for %s", (answer) => {
    const question = questions.find(({ choices, answer: place }) => choices[place] === answer)!;
    expect(new Set(question.choices).size).toBe(4);
    expect(question.question).toBe(question.quote.replace(answer, "_____"));
    for (const choice of question.choices) expect(question.quote.includes(choice)).toBe(choice === answer);
    if (/\d/.test(answer)) for (const choice of question.choices) expect(choice.replace(/\d+/g, "0")).toBe(answer.replace(/\d+/g, "0"));
  });
  test("asks for the word that a sentence defines", () => {
    const [question] = blanksOf(sentencesOf([{ page: 1, text: "The Suez Canal is a waterway between two seas, open to ships of all countries. Its ships come from the Red Sea, the Nile and the Great Bitter Lake. This is a long way for the company." }]), 1);
    expect([question!.question, question!.choices[question!.answer]]).toEqual(["_____ is a waterway between two seas, open to ships of all countries.", "The Suez Canal"]);
  });
});

const CANAL = ["Incidents\n\nIn 2004, the canal was closed for three days when a tanker became stuck. On 18 October 2017, the OOCL Japan ran aground, which blocked the canal for a few hours.\n\n2021 obstruction\n\nOn 23 March 2021, the Suez Canal was blocked in both directions by the Ever Given. The ship was on its way to the Netherlands. The Ever Given was floated again on 29 March. Within a few hours, traffic resumed for the 450 ships that waited.",
  "Construction\n\nThe canal opened on 17 November 1869 after ten years of work. In 1875, Isma'il Pasha sold his share for £4,000,000 to the United Kingdom. More than 20,600 vessels crossed it in 2021, an average of 56 per day."];
const canal = sentencesOf(passagesOf(CANAL));

test.each([
  ["When did the canal open?", "The canal opened on 17 November 1869", 2], ["How many vessels per day?", "More than 20,600 vessels", 2], ["Who sold his share?", "In 1875, Isma'il Pasha", 2],
  ["Why was the Suez Canal blocked in 2021?", "On 23 March 2021", 1], ["What about bicycles?", undefined, undefined],
])("quotes what answers %s", (question, start, page) => {
  const [best] = quotesFor(canal, question);
  expect(best?.page).toBe(page);
  expect(best?.text.startsWith(start!)).toBe(start && true);
  if (best) expect(CANAL[best.page - 1]).toContain(best.text);
});

test("quotes each passage once, and no bare title", () => {
  const twice = "They talk about the forecast at noon and at six. The rest is left to visitors, who arrive in summer at the harbour.";
  const sentences = sentencesOf(passagesOf([`The Quiet Harbour\n\n${twice}\n\nSomething else happens in between, far from there.\n\n${twice}`]));
  expect(quotesFor(sentences, "Who arrives at the harbour in summer, and who talks about the forecast?").map(({ text }) => text)).toEqual(["The rest is left to visitors, who arrive in summer at the harbour."]);
});

test.each([
  ["plus de 20 600 navires, 4 millions de livres, le 17 novembre, trois jours", "fr", ["20600", "4000000", "17", "month 11", "3", "day"]],
  ["£4,000,000 on May 5th, for a few hours. It may take one day.", "en", ["£", "4000000", "month 5", "5", "hour"]],
])("reads the figures of %s", (text, language, expected) => expect([...factsOf(text, language, true)].toSorted()).toEqual(expected.toSorted()));

test.each([
  ["The canal opened on 17 November 1869.", 2, 0], ["Isma'il Pasha sold his share for £4 million in 1875.", 2, 0], ["En 2021, plus de 20 600 navires sont passés, soit 56 par jour.", 2, 0],
  ["On 23 March 2021, the canal was blocked for a few hours by the Ever Given.", undefined, 1], ["The canal was blocked for a few hours by the Ever Given.", undefined, 1],
  ["The exact duration is not stated beyond \"a few hours.\"", undefined, 1], ["The Suez Canal opened on 17 November 1869.", 2, 0],
  ["About 20,600 ships pass per day, or 57.", undefined, 1], ["The canal opened on 15 November 1869.", undefined, 1], ["The document does not say it.", undefined, 0],
])("keeps what a sentence of the document says: %s", (written, page, left) => {
  const { lines, dropped } = checked(written, canal, "en");
  expect([lines[0]?.sentences[0]?.source?.page, dropped]).toEqual([page, left]);
});

test.each([
  ["It opened in 1869. It cost 20", "It opened in 1869. "], ["It opened in 1869. It cost 20.6 million.", "It opened in 1869. It cost 20.6 million."],
  ["It is \"open.\" The", "It is \"open.\" "], ["- In 1869\n- For 20", "- In 1869\n"], ["1869", "1869"],
])("leaves out a sentence that was cut: %s", (text, kept) => expect(finished(text)).toBe(kept));

test("keeps the first sentences that are confirmed", () => {
  const { lines, dropped } = checked("It opened in 1868. The canal opened in 1869. A tanker became stuck. In sum, the canal opened.", canal, "en", 2);
  expect([lines.flatMap(({ sentences }) => sentences.map(({ text }) => text)), dropped]).toEqual([["The canal opened in 1869.", "A tanker became stuck."], 1]);
});

test("sums up with sentences of the document, and draws its headings", () => {
  const parts = keySentences(canal, 2, 2);
  expect(parts.map((part) => part.length)).toEqual([2, 2]);
  for (const { page, text } of parts.flat()) expect(CANAL[page - 1]).toContain(text);
  const heading = (title: string, page: number) => ({ title, page, uri: "", children: [] });
  const map = mapOf([heading("Incidents", 0), heading("2021 obstruction", 0), heading("Construction", 1)], canal, "canal");
  expect(map.children.map(({ text, page }) => [text, page])).toEqual([["Incidents", 1], ["2021 obstruction", 1], ["Construction", 2]]);
  expect(map.children[1]!.children.map(({ text }) => text)).toContain("Ever Given");
});

test("translates sentences apart, and keeps labels and names in their style", () => {
  const plain = { size: 11 } as Style, bold = { size: 11.5 } as Style, span = (text: string, style: Style) => ({ text, style, stretch: 0 });
  const pieces = piecesOf([span("• ", plain), span("Date:", bold), span(" le contrat com\u00admence lundi. ", plain), span("Marie Curie", bold), span(" le signe chez nous.", plain)], "fr");
  expect(pieces.map(({ before, text, style }) => [before, text, style])).toEqual([["• ", "Date:", bold], [" ", "le contrat commence lundi.", plain], ["", "Marie Curie le signe chez nous.", plain]]);
  const said: Record<string, string> = { "le contrat commence lundi.": "the contract starts on Monday.", "Marie Curie le signe chez nous.": "Then Marie Curie signs it at our place." };
  const spans = spansFrom(pieces, (text) => said[text] ?? text);
  expect(spans.map(({ text }) => text).join("")).toBe("• Date: the contract starts on Monday. Then Marie Curie signs it at our place.");
  expect(spans.filter(({ style }) => style === bold).map(({ text }) => text)).toContain("Marie Curie");
});

test("puts the words cut by a line end together, and keeps the other hyphens", () => {
  const spans = [{ text: "a well-known nine-teen", style: {} as Style, stretch: 0 }];
  expect(uncut(spans, ["a well-known nine-", "teen"])[0]!.text).toBe("a well-known nineteen");
});

test("leaves codes and addresses out of the translation", () => {
  const pieces = piecesOf([{ text: "Code de suivi : FAC-2026-0917", style: { size: 11 } as Style, stretch: 0 }], "fr");
  expect(pieces.map(({ text }) => [text, hasWords(text)])).toEqual([["Code de suivi :", true], ["FAC-2026-0917", false]]);
  expect(["https://exemple.fr/a", "12 500,00 €", "Total"].map(hasWords)).toEqual([false, false, true]);
});

test("keeps codes, and finds translated words and links again", () => {
  expect(keepCodes("Suivi : FAC-2026-0917 pour a.b@exemple.fr", "Tracking: FCC-2026-0917 for a.b@example.fr")).toBe("Tracking: FAC-2026-0917 for a.b@exemple.fr");
  const plain = { size: 11, link: "" } as Style, bold = { size: 12, link: "" } as Style, link = { size: 11, link: "1" } as Style, span = (text: string, style: Style) => ({ text, style, stretch: 0 });
  const said: Record<string, string> = { "En septembre 2026 avec les conditions générales en ligne.": "In September 2026 with the online terms and conditions.", "septembre 2026": "september 2026" };
  const spans = spansFrom(piecesOf([span("En ", plain), span("septembre 2026", bold), span(" avec ", plain), span("les conditions générales", link), span(" en ligne.", plain)], "fr"), (text) => said[text] ?? text);
  expect(spans.find(({ style }) => style === bold)?.text).toBe("September 2026");
  expect(spans.find(({ style }) => style === link)?.text.split(" ")).toHaveLength(3);
  expect(spans.map(({ text }) => text).join("")).toBe("In September 2026 with the online terms and conditions.");
});

test("goes through English when no model knows both languages", () => {
  expect(translatorsFor("fr", "es").map(({ repository }) => repository)).toEqual(["Xenova/opus-mt-fr-es"]);
  expect(translatorsFor("pl", "pt").map(({ repository, prefix }) => [repository, prefix])).toEqual([["Xenova/opus-mt-pl-en", undefined], ["Xenova/opus-mt-en-ROMANCE", ">>pt<<"]]);
});

test.each([
  ["fr", "L’équipe a discutté du budget. Aujourd'hui, Mme Kowalczyk écrit à a.b@exemple.fr pour l'éqipe de la SNCF.", ["discutté", "Kowalczyk?", "éqipe"]],
  ["en", "We recieved the files. The well-known colour isn't on page 3b of https://exemple.org/abcd.", ["recieved", "colour"]],
  ["en-gb", "We recieved the files in the right colour.", ["recieved"]],
  ["de", "Der Vertrag ist ungültich.", ["ungültich"]],
])("finds the mistakes of a text in %s", async (language, text, expected) => {
  const read = (kind: string) => readFileSync(`node_modules/dictionary-${language}/index.${kind}`, "utf8");
  const dictionary = await createHunspellFromStrings(read("aff"), read("dic"));
  const found = mistakesIn(text, dictionary);
  expect(found.map(({ word, name }) => word + (name ? "?" : ""))).toEqual(expected);
  for (const { word, start, end } of found) expect(text.slice(start, end)).toBe(word);
  dictionary.dispose();
});

test("cuts a recording where nobody speaks, and leaves silences out", () => {
  const sound = Float32Array.from({ length: 90 * RATE }, (_, index) => { const second = index / RATE; return second > 40 || (second > 24 && second < 25) ? 0 : 0.3 * Math.sin(index / 5); });
  const pieces = cutSound(sound);
  expect(pieces[0]!.end / RATE).toBeGreaterThan(24);
  expect(pieces[0]!.end / RATE).toBeLessThan(25);
  expect(pieces.every(({ start, end }) => end - start <= 29 * RATE)).toBe(true);
  expect(pieces.at(-1)!.start / RATE).toBeLessThan(40);
});

test("writes subtitles and paragraphs", () => {
  const heard = [{ from: 1.5, to: 3, text: "Hello." }, { from: 3.2, to: 5, text: "We start." }, { from: 3661, to: 3662.25, text: "Bye." }];
  expect(subtitles(heard)).toContain("3\n01:01:01,000 --> 01:01:02,250\nBye.\n");
  expect(paragraphsFrom(heard).map(({ text }) => text)).toEqual(["Hello. We start.", "Bye."]);
});
