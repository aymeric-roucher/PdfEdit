import { readFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { describe, expect, test, vi } from "vitest";
import { diff } from "../src/engine/diff";
import { boxOf, rotate, type HiddenLetter } from "../src/engine/edit-types";
import { openPdf } from "../src/engine/pdf";
import { archiveChecks, claimedLevel } from "../src/ops/archive";
import { readEinvoice } from "../src/ops/einvoice";
import { createInvoice } from "../src/ops/invoice";
import { totals, type Invoice } from "../src/ops/invoice-model";
import { selectText } from "../src/screens/editor/objects";
import { pack } from "../src/ui/pack";
import { findPaper, straighten, type Corners } from "../src/engine/scan-image";

import site from "../worker";
// Node has no ImageData.
globalThis.ImageData ??= class { data: Uint8ClampedArray; constructor(public width: number, public height: number) { this.data = new Uint8ClampedArray(width * height * 4); } } as unknown as typeof ImageData;

test.each([
  ["a word changed", "the cat sat", "the dog sat", [["cat", "dog"]]],
  ["words added at the end", "one two", "one two three four", [["", "three four"]]],
  ["words removed at the start", "one two three", "three", [["one two", ""]]],
  ["nothing", "same text", "same text", []],
  ["far apart in a long text", Array.from({ length: 6000 }, (_, i) => `w${i}`).join(" "), Array.from({ length: 6000 }, (_, i) => (i === 10 || i === 5000 ? "new" : `w${i}`)).join(" "), [["w10", "new"], ["w5000", "new"]]],
])("finds %s", (_, before, after, expected) => {
  const [a, b] = [before.split(" "), after.split(" ")];
  expect(diff(a, b).changes.map((change) => [a.slice(...change.before).join(" "), b.slice(...change.after).join(" ")])).toEqual(expected);
});

describe("a scanned sheet", () => {
  const [width, height] = [300, 400];
  const inside = (corners: Corners, x: number, y: number) => corners.every(([ax, ay], index) => { const [bx, by] = corners[(index + 1) % 4]!; return (bx * width - ax * width) * (y - ay * height) - (by * height - ay * height) * (x - ax * width) >= 0; });
  const photograph = (corners: Corners) => {
    const image = new ImageData(width, height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const shadow = 1 - 0.4 * (x / width);
      const noise = ((x * 7919 + y * 104729) % 13) - 6;
      const color = inside(corners, x, y) ? [235, 232, 225] : [120, 85, 60];
      image.data.set([...color.map((value) => value * shadow + noise), 255], (y * width + x) * 4);
    }
    return image;
  };
  test.each<[string, Corners]>([
    ["straight", [[0.15, 0.12], [0.85, 0.12], [0.85, 0.9], [0.15, 0.9]]],
    ["in perspective", [[0.25, 0.15], [0.8, 0.2], [0.92, 0.85], [0.08, 0.9]]],
    ["turned", [[0.3, 0.08], [0.93, 0.3], [0.7, 0.92], [0.07, 0.7]]],
  ])("is found when it is %s, and its shadow removed", (_, corners) => {
    const photo = photograph(corners);
    const found = findPaper(photo);
    for (const [index, [x, y]] of corners.entries()) expect(Math.hypot((found[index]![0] - x) * width, (found[index]![1] - y) * height)).toBeLessThan(8);
    const flat = straighten(photo, corners, 200, 280, "gray");
    expect(Math.min(...[20, 100, 180].map((x) => flat.data[(140 * 200 + x) * 4]!))).toBeGreaterThan(240);
  });
});

const context = { progress: () => {} };
const party = { address: "1 rue de la Paix\nBâtiment B", postcode: "75002", city: "Paris", country: "FR", registration: "", email: "" };
const invoice: Invoice = {
  number: "2026-007", date: "2026-12-28", due: "2027-01-27", currency: "EUR", language: "fr", reference: "PO 12", iban: "FR76 3000 6000 0112 3456 7890 189", notes: "Merci & à bientôt",
  seller: { ...party, name: "Atelier Dupont", taxId: "FR 32 123456789" }, buyer: { ...party, name: "Łukasz <Client>", taxId: "" },
  lines: [{ description: "Conseil", quantity: 3, unit: "HUR", price: 33.335, tax: 20 }, { description: "Livre", quantity: 1, unit: "C62", price: 1.005, tax: 5.5 }, { description: "Formation", quantity: 1.5, unit: "DAY", price: 400, tax: 0 }],
  discount: 10, discountKind: "percent", noTax: "E", noTaxReason: "Exonération, article 261",
};

test("counts an invoice to the cent", () => {
  expect(totals(invoice)).toEqual({
    lines: [10001, 101, 60000], subtotal: 70102, discount: 7010, base: 63092, tax: 1805, total: 64897,
    taxes: [{ rate: 20, lines: 10001, discount: 1000, base: 9001, tax: 1800 }, { rate: 5.5, lines: 101, discount: 10, base: 91, tax: 5 }, { rate: 0, lines: 60000, discount: 6000, base: 54000, tax: 0 }],
  });
});

test("makes a Factur-X invoice that can be read again, with the right sums", async () => {
  const { files: [made] } = await createInvoice([], { invoice: JSON.stringify(invoice), logo: null, paper: "a4", electronic: true }, context);
  const document = openPdf(made!.bytes);
  const text = document.loadPage(0).toStructuredText("").asText();
  for (const part of ["Facture", "2026-007", "Łukasz <Client>", "Échéance", "648,97 €"]) expect(text).toContain(part);
  expect(claimedLevel(document)).toBe("3b");
  expect(archiveChecks(document, 3).filter(([, problem]) => problem)).toEqual([]);
  expect(document.getTrailer().get("Root", "AF", 0, "AFRelationship").asName()).toBe("Alternative");

  const { files, report, notes } = await readEinvoice([{ name: "invoice.pdf", bytes: made!.bytes }], {}, context);
  expect(notes).toEqual([]);
  expect(report![1]!.title).toBe("Sums: all match");
  expect(Object.fromEntries(report![0]!.rows)).toMatchObject({ Number: "2026-007", Date: "2026-12-28", From: "Atelier Dupont", To: "Łukasz <Client>", Total: "€648.97" });
  expect(openPdf(files[0]!.bytes).loadPage(0).toStructuredText("").asText()).toContain("Formation");
});

test("finds the wrong sum of a UBL invoice", async () => {
  const xml = `<?xml version="1.0"?><Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="a" xmlns:cbc="b"><cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID><cbc:ID>R-1</cbc:ID><cbc:IssueDate>2026-01-02</cbc:IssueDate><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
<cac:AccountingSupplierParty><cac:Party><cac:PartyLegalEntity><cbc:RegistrationName>M&amp;S GmbH</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:AccountingSupplierParty><cac:AccountingCustomerParty><cac:Party><cac:PartyName><cbc:Name>Kunde</cbc:Name></cac:PartyName></cac:Party></cac:AccountingCustomerParty>
<cac:TaxTotal><cbc:TaxAmount currencyID="EUR">19.00</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">100.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">19.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>
<cac:LegalMonetaryTotal><cbc:LineExtensionAmount>100.00</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount>100.00</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount>129.00</cbc:TaxInclusiveAmount><cbc:PayableAmount>129.00</cbc:PayableAmount></cac:LegalMonetaryTotal>
<cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="H87">4</cbc:InvoicedQuantity><cbc:LineExtensionAmount>100.00</cbc:LineExtensionAmount><cac:Item><cbc:Name>Stuhl</cbc:Name><cac:ClassifiedTaxCategory><cbc:Percent>19</cbc:Percent></cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount>25</cbc:PriceAmount></cac:Price></cac:InvoiceLine></Invoice>`;
  const { report, notes } = await readEinvoice([{ name: "r.xml", bytes: new TextEncoder().encode(xml) }], {}, context);
  expect(notes).toEqual(["r.xml: 1 amount does not match the sums."]);
  expect(report![1]!.rows).toContainEqual(["Total with tax", "€129.00 is written, but it should be €119.00"]);
  expect(Object.fromEntries(report![0]!.rows)).toMatchObject({ Format: "UBL, XRechnung", From: "M&S GmbH", To: "Kunde" });

  const silent = await readEinvoice([{ name: "r.xml", bytes: new TextEncoder().encode(xml.replace(/(<cac:LegalMonetaryTotal>).*(?=<\/cac:LegalMonetaryTotal>)/, "$1")) }], {}, context);
  expect(silent.report![1]!.title).toBe("Sums: not checked");
  expect(Object.fromEntries(silent.report![0]!.rows)).toMatchObject({ Total: "Not said" });
});

// The sheets of the screens stay after leaving them: an unscoped rule would change the next screen.
test.each(["Bookmarks", "Compare", "Crop", "Invoice", "Metadata", "Organize", "Reader", "Scan", "Workflow", "Write"])("the styles of %s stay in it", (screen) => {
  const outside = readFileSync(`src/screens/${screen}.css`, "utf8").split("\n").filter((line) => /^[^\s}@/]/.test(line));
  expect(outside.filter((line) => !new RegExp(`screen-${screen.toLowerCase()}|^\\.reader-(show|print|preparing)\\b`).test(line))).toEqual([]);
});

test.each([
  ["a file that never ends", true, 413],
  ["a visitor who asks too often", false, 429],
])("the relay refuses %s", async (_, success, status) => {
  let sent = 0;
  const endless = new ReadableStream({ pull: (stream) => { sent += 1_000_000; if (sent > 60_000_000) stream.close(); else stream.enqueue(new Uint8Array(1_000_000)); } });
  vi.stubGlobal("fetch", async () => new Response(endless, { headers: { "Content-Type": "image/png" } }));
  const answer = await site.fetch(new Request("https://everypdf.io/relay?url=https://example.com/a.png", { headers: { "Sec-Fetch-Site": "same-origin" } }), { VISITS: { limit: async () => ({ success }) } });
  vi.unstubAllGlobals();
  expect(answer.status).toBe(status);
  expect(sent).toBeLessThan(25_000_000);
});

test("a ZIP keeps files of the same name, and only compresses what gains from it", () => {
  const bytes = new Uint8Array(5000).fill(65), made = pack(["a.pdf", "a.pdf", "b.JPG", "c.txt"].map((name) => ({ name, bytes })));
  expect(Object.keys(unzipSync(made))).toEqual(["a.pdf", "a (2).pdf", "b.JPG", "c.txt"]);
  const sizes: Record<string, number> = {};
  unzipSync(made, { filter: ({ name, size }) => { sizes[name] = size; return false; } });
  expect([sizes["a.pdf"], sizes["b.JPG"], sizes["c.txt"]! < 200]).toEqual([5000, 5000, true]);
});

/** Lines of letters 6 wide and 10 high: where each starts, its baseline, and its words, from right to left if asked. */
const written = (lines: [x: number, baseline: number, words: string][], angle = 0, isBack = false, size = 10): HiddenLetter[] => lines.flatMap(([x, baseline, words], line) => [...words].map((text, index) => {
  const from = x + 6 * (isBack ? words.length - 1 - index : index), corners = [rotate(from, baseline - 0.8 * size, angle), rotate(from + 6, baseline + 0.22 * size, angle)] as [[number, number], [number, number]];
  return { box: boxOf(corners), text, line: `text ${line}`, from, to: from + 6, baseline, size, angle };
}));
const CONTRACT: [number, number, string][] = [[50, 100, "The parties agree to all of this"], [50, 113, "and sign here"], [50, 126, "the second of the two copies kept"]];
const COLUMNS: [number, number, string][] = [[50, 100, "one column with words"], [50, 113, "its end"], [250, 100, "the other column"], [250, 113, "has more words"]];

test.each<[string, HiddenLetter[], [number, number], [number, number], string]>([
  ["past the end of a line under a longer one", written(CONTRACT), [51, 109], [190, 106], "and sign here"],
  ["from the gap under the line above", written(CONTRACT), [51, 103.2], [112, 110], "and sign he"],
  ["from the gap, closer to the heading above", written([[50, 80, "Heading"], [50, 104, "the first line"]]), [51, 88], [190, 101], "the first line"],
  ["down to a part of the next line", written(CONTRACT), [75, 110], [66, 123], "sign here the"],
  ["past the end of the last line of a column", written(COLUMNS), [51, 97], [190, 110], "one column with words its end"],
  ["in the second column, from its margin", written(COLUMNS), [246, 102.5], [420, 97], "the other column"],
  ["on a page that is turned", written(CONTRACT, 90), rotate(51, 109, 90), rotate(190, 106, 90), "and sign here"],
  ["from right to left, past the end", written([[50, 100, "abcdefghijklmnop"], [104, 113, "qrstuvw"]], 0, true), [144, 110], [60, 107], "qrstuvw"],
])("a marker keeps to the line where the finger is: %s", (_, letters, from, to, words) => {
  expect(selectText(letters, from, to).text).toBe(words);
  expect(selectText(letters, from, to, true).text).toContain(words); // a redaction never takes less
});
