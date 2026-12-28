import { createHunspellFromStrings } from "hunspell-wasm";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { Style } from "../src/engine/edit-types";
import { languageOf } from "../src/smart/language";
import { translatorsFor } from "../src/smart/models";
import { partsOf, passagesOf, relevant } from "../src/smart/passages";
import { cutSound, paragraphsFrom, RATE, subtitles } from "../src/smart/sound";
import { mistakesIn } from "../src/smart/spelling";
import { agrees, blanksOf, worded } from "../src/smart/quiz";
import { finished, readMap } from "../src/smart/study";
import { hasWords, keepCodes, piecesOf, spansFrom, uncut } from "../src/smart/translate";

test.each([
  ["Combien coûte un vélo ?", "en", "fr"], ["Which gas is released?", "fr", "en"], ["Der Vertrag ist nicht gültig, und das weiß er.", "en", "de"],
  ["El contrato es válido para los dos años.", "en", "es"], ["Договір набирає чинності першого січня, і його підписано.", "en", "uk"], ["契約は一月一日に始まります。", "en", "ja"], ["12 000", "fr", "fr"],
  ["Combien de navires passent chaque jour ?", "en", "fr"],
])("finds the language of %s", (text, otherwise, expected) => expect(languageOf(text, otherwise)).toBe(expected));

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
  test("cuts the document without losing a word", () => {
    const parts = partsOf(passages, 5000);
    expect(parts.flat()).toEqual(passages);
    for (const part of parts) expect(part.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThanOrEqual(5000);
  });
});

describe("quiz", () => {
  const facts = ["The canal was opened on 17 November 1869 after ten years of work.", "Every year it carries about 12 500 ships between the two seas.", "The first plans were drawn by the engineer Alois Negrelli in Vienna.", "It was paid for by Ferdinand de Lesseps, Said Pasha and by Louis Linant together with Edmond About.", "In that year, 78.5% of the ships came from one country only."];
  const questions = blanksOf([{ page: 4, text: facts.join(" ") }], "en", 5);
  test.each([["17 November 1869"], ["12 500 ships"], ["Alois Negrelli"], ["78.5%"]])("asks for %s", (answer) => {
    const question = questions.find(({ choices, answer: place }) => choices[place] === answer)!;
    expect(new Set(question.choices).size).toBe(4);
    expect(question.question).toBe(question.quote.replace(answer, "_____"));
    for (const choice of question.choices) expect(question.quote.includes(choice)).toBe(choice === answer);
    if (/\d/.test(answer)) for (const choice of question.choices) expect(choice.replace(/\d+/g, "0")).toBe(answer.replace(/\d+/g, "0"));
  });
  test.each([
    ["When was the canal opened?", "It opened on 17 November 1869.", true], ["When was the canal opened?", "In 1859.", false],
    ["What happened on 17 November 1869?", "", false], ["Quand est-ce que le canal est ouvert ?", "17 November 1869", false], ["The canal was opened.", "17 November 1869", false],
  ])("wording: %s %s", (written, reply, kept) => {
    const question = questions.find(({ quote }) => quote === facts[0])!;
    expect(worded(written, question, "en") !== null && agrees(reply, question)).toBe(kept);
  });
});

test("reads a mind map, with or without its subject", () => {
  const children = [{ text: "Light", children: [{ text: "Blue", children: [] }, { text: "Red", children: [] }] }, { text: "Water", children: [] }];
  expect(readMap("Plants\n- **Light**:\n  - Blue\n  - Red\n- Water", "file")).toEqual({ text: "Plants", children });
  expect(readMap("- Light\n    - Blue\n    - Red\n- Water", "file")).toEqual({ text: "file", children });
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

test.each([["- One.\n- Two.\n\nIn short, more.", "- One.\n- Two."], ["What it is.\n- One.\n- Two and", "What it is.\n- One."], ["- One\n- Two", "- One\n- Two"], ["No point", "No point"]])(
  "ends a summary with its last whole point", (text, expected) => expect(finished(text)).toBe(expected));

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
