import { expect, test } from "vitest";
import { CATALOG } from "../src/catalog";
import { pages } from "../scripts/pages";
import { search } from "../src/search";
import { toolById, TOOLS } from "../src/tools";
import { WORDS } from "../src/words";

test("every tool belongs to one entry, and there are few entries", () => {
  const ids = CATALOG.flatMap((entry) => entry.tools.map((tool) => tool.id));
  expect(ids.toSorted()).toEqual(TOOLS.map((tool) => tool.id).toSorted());
  expect(CATALOG.length).toBeLessThanOrEqual(34);
});

/** What people type, and the tool they want: "phrase > tool" when it must be the first, "phrase ~ tool" when it must be among the first three. */
const TYPED = `
make smaller > compress-pdf
too big > compress-pdf
shrnk > compress-pdf
comprss > compress-pdf
reduce the size of my pdf > compress-pdf
compress pdf to 1mb > compress-pdf
hide name > redact-pdf
black out text > redact-pdf
photo ~ jpg-to-pdf
pictures to pdf > jpg-to-pdf
iphone photos to pdf ~ heic-to-pdf
heic > heic-to-pdf
date ~ edit-pdf
word ~ word-to-pdf
word ~ pdf-to-word
word to pdf > word-to-pdf
convert pdf into word > pdf-to-word
.docx > word-to-pdf
make pdf editable ~ pdf-to-word
merge > merge-pdf
put two pdfs together > merge-pdf
combine files > merge-pdf
mereg pdf > merge-pdf
rotate > rotate-pdf
turn page sideways > rotate-pdf
upside down > rotate-pdf
ocr > ocr-pdf
make scan searchable > ocr-pdf
password ~ protect-pdf
remove password > unlock-pdf
forgot password ~ unlock-pdf
lock pdf > protect-pdf
sign a contract > sign-pdf
signiture > sign-pdf
take out a page > delete-pages
delet pages > delete-pages
save one page ~ extract-pages
separate pages > split-pdf
change order of pages > organize-pdf
cut margins > crop-pdf
add numbers ~ page-numbers
pdf to excel > pdf-to-excel
bank statement to excel > pdf-to-excel
pdf to image ~ pdf-to-jpg
image to text > ocr-pdf
write on pdf ~ edit-pdf
fill out form > fill-pdf
tick box ~ fill-pdf
yellow highlight > annotate-pdf
website to pdf > webpage-to-pdf
kindle ~ pdf-to-epub
listen > pdf-to-speech
read pdf aloud > pdf-to-speech
ask questions > chat-pdf
file is broken > repair-pdf
wont open > repair-pdf
qr > qr-code
print 2 pages on one sheet > pages-per-sheet
night mode ~ invert-pdf
autocad > dxf-to-pdf
translate > translate-pdf
réduire > compress-pdf
reduire la taille > compress-pdf
trop lourd > compress-pdf
compresser un pdf > compress-pdf
déverrouiller > unlock-pdf
deverouiller > unlock-pdf
enlever le mot de passe > unlock-pdf
mot de passe ~ protect-pdf
protéger > protect-pdf
fusionner > merge-pdf
fusioner des pdf > merge-pdf
assembler plusieurs fichiers > merge-pdf
noircir > redact-pdf
cacher un nom > redact-pdf
anonymiser > redact-pdf
signer > sign-pdf
signature électronique > sign-pdf
couper > split-pdf
découper un pdf > split-pdf
séparer les pages > split-pdf
rogner > crop-pdf
tourner > rotate-pdf
pivoter une page > rotate-pdf
convertir en word > pdf-to-word
pdf en word > pdf-to-word
word en pdf > word-to-pdf
convertir en pdf ~ convert-to-pdf
pdf en jpg > pdf-to-jpg
photo en pdf > jpg-to-pdf
images en pdf > jpg-to-pdf
remplir > fill-pdf
remplir un formulaire > fill-pdf
créer un formulaire > create-form
modifier un pdf > edit-pdf
modifier le texte ~ edit-pdf
supprimer une page > delete-pages
extraire des pages > extract-pages
numéroter les pages > page-numbers
filigrane ~ watermark-pdf
enlever le filigrane > remove-watermark
surligner > annotate-pdf
scanner un document > scan-to-pdf
numériser > scan-to-pdf
tableau excel ~ pdf-to-excel
facture ~ create-invoice
facture électronique ~ read-einvoice
traduire > translate-pdf
résumer > summarize-pdf
comparer > compare-pdf
réparer > repair-pdf
fichier abîmé > repair-pdf
lire à voix haute > pdf-to-speech
noir et blanc > grayscale-pdf
imprimer en livret > booklet
affiche > poster
remplacer un mot > replace-text
marque-pages > bookmarks
pages blanches > remove-blank-pages
orthographe > spellcheck-pdf
dictée ~ speech-to-text
page web en pdf > webpage-to-pdf
coller une image > add-image
ajouter du texte > add-text
reconnaissance de texte > ocr-pdf
tampon ~ watermark-pdf
ajouter un tampon ~ watermark-pdf
aplatir > flatten-pdf
pièces jointes ~ extract-attachments
redresser un scan > deskew-pdf
send by mail > compress-pdf
envoyer par mail > compress-pdf
mettre en un seul pdf > merge-pdf
sing > sign-pdf
chapitres ~ split-pdf
stamp ~ edit-pdf
`.trim().split("\n").map((line) => / [>~] /.exec(line)!).map(({ input, index }) => [input.slice(0, index), input.slice(index + 3), input[index + 1] === ">" ? 1 : 3] as const);

test.each([...TYPED, ...TOOLS.map(({ id, name }) => [name, id, 1] as const)])("searching %s finds %s", (query, wanted, among) => {
  const { tools, isGuess } = search(query);
  expect(tools.slice(0, among).map(({ id }) => id)).toContain(wanted);
  expect(isGuess).toBe(false);
});

test("the search leaves out what has nothing to do with the words, proposes something when nothing matches, and keeps to the tools it is given", () => {
  expect(Object.keys(WORDS).toSorted()).toEqual(TOOLS.map(({ id }) => id).toSorted());
  expect(search("password").tools).not.toContain(toolById.get("word-to-pdf"));
  expect(search("heic").tools).not.toContain(toolById.get("word-to-pdf"));
  for (const query of ["zzzz", "???", "bonjour madame"]) expect(search(query)).toMatchObject({ isGuess: true, tools: { length: 6 } });
  const pictures = search("pdf", ({ accept }) => accept.includes(".png")).tools;
  expect(pictures.length).toBeGreaterThan(0);
  expect(pictures.every(({ accept }) => accept.includes(".png"))).toBe(true);
});

const HTML = await pages();
const ADDRESSES = new Set(HTML.map(({ path }) => path));

test("no two pages have the same title, description or question and answer", () => {
  expect(HTML.length).toBe(TOOLS.length + 3);
  for (const list of [HTML.map(({ title }) => title), HTML.map(({ description }) => description), HTML.map(({ html }) => /<h1.*?<\/h1>/.exec(html)![0]), HTML.flatMap(({ html }) => [...html.matchAll(/<h3[^>]*>[^<]*<\/h3><p>[^<]*<\/p>/g)].map(String))]) {
    expect(list.filter((text, index) => list.indexOf(text) !== index)).toEqual([]);
  }
});

const UNLISTED = ["/not-found", "/licenses"];
test.each(HTML.map((page) => [page.path, page] as const))("search engines can read %s", (path, { title, description, html }) => {
  expect(title.length).toBeLessThanOrEqual(62);
  expect(description.length).toBeGreaterThanOrEqual(UNLISTED.includes(path) ? 20 : 110);
  expect(description.length).toBeLessThanOrEqual(160);
  expect(html).not.toMatch(/—|undefined|<!--(head|app)-->/);
  expect(html).not.toMatch(/<script(?![^>]*(application\/ld\+json|type="module"))/); // the security policy refuses scripts in the page
  const levels = [...html.matchAll(/<h([1-6])/g)].map(([, level]) => Number(level));
  expect(levels[0]).toBe(1);
  expect(levels.filter((level) => level === 1)).toHaveLength(1);
  expect(levels.every((level, index) => !index || level <= levels[index - 1]! + 1)).toBe(true);
  for (const [, link] of html.matchAll(/<a [^>]*?href="(\/[^"#]*)/g)) expect(ADDRESSES).toContain(link);
  const [data] = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map(([, json]) => JSON.parse(json!) as { "@graph": { "@type": string; name?: string }[] });
  expect(data?.["@graph"].map((thing) => thing["@type"]) ?? []).toEqual(UNLISTED.includes(path) ? [] : path === "/" ? ["WebSite", "WebApplication"] : ["WebApplication", "BreadcrumbList"]);
  expect(html.includes('content="noindex"')).toBe(UNLISTED.includes(path));
  expect(html.includes("github.com/aymeric-roucher")).toBe(path === "/licenses");
});
