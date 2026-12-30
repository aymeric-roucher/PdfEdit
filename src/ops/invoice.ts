import { finishPdf, openPdf, pdfFile } from "../engine/pdf";
import { UserError, type InputFile, type Op } from "../types";
import { checkElectronic, totals, toXml, UNITS, type Invoice, type Party } from "./invoice-model";
import { printInvoice } from "./invoice-pdf";

const WORDS = {
  en: { invoice: "Invoice", number: "Number", date: "Date", due: "Due", from: "From", to: "To", columns: ["Description", "Quantity", "Unit price", "Tax", "Amount"], subtotal: "Subtotal", discount: "Discount", base: "Total before tax", tax: "Tax", on: "on", total: "Total", reference: "Your reference", payment: "Payment", account: "Bank account (IBAN)", notes: "Notes", taxId: "Tax number", registration: "Registration", page: "Page" },
  fr: { invoice: "Facture", number: "Numéro", date: "Date", due: "Échéance", from: "Vendeur", to: "Client", columns: ["Désignation", "Quantité", "Prix unitaire HT", "TVA", "Montant HT"], subtotal: "Sous-total HT", discount: "Remise", base: "Total HT", tax: "TVA", on: "sur", total: "Total TTC", reference: "Votre référence", payment: "Paiement", account: "Compte bancaire (IBAN)", notes: "Remarques", taxId: "Numéro de TVA", registration: "Immatriculation", page: "Page" },
  de: { invoice: "Rechnung", number: "Nummer", date: "Datum", due: "Fällig am", from: "Von", to: "An", columns: ["Beschreibung", "Menge", "Einzelpreis", "USt.", "Betrag"], subtotal: "Zwischensumme", discount: "Rabatt", base: "Nettobetrag", tax: "USt.", on: "auf", total: "Gesamtbetrag", reference: "Ihre Referenz", payment: "Zahlung", account: "Bankkonto (IBAN)", notes: "Hinweise", taxId: "USt-IdNr.", registration: "Registernummer", page: "Seite" },
  es: { invoice: "Factura", number: "Número", date: "Fecha", due: "Vencimiento", from: "Emisor", to: "Cliente", columns: ["Descripción", "Cantidad", "Precio unitario", "IVA", "Importe"], subtotal: "Subtotal", discount: "Descuento", base: "Base imponible", tax: "IVA", on: "sobre", total: "Total", reference: "Su referencia", payment: "Pago", account: "Cuenta bancaria (IBAN)", notes: "Notas", taxId: "NIF / IVA", registration: "Registro", page: "Página" },
  it: { invoice: "Fattura", number: "Numero", date: "Data", due: "Scadenza", from: "Da", to: "A", columns: ["Descrizione", "Quantità", "Prezzo unitario", "IVA", "Importo"], subtotal: "Subtotale", discount: "Sconto", base: "Imponibile", tax: "IVA", on: "su", total: "Totale", reference: "Vostro riferimento", payment: "Pagamento", account: "Conto bancario (IBAN)", notes: "Note", taxId: "Partita IVA", registration: "Registrazione", page: "Pagina" },
} as const;

const FACTUR_X = `<rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#"><fx:DocumentType>INVOICE</fx:DocumentType><fx:DocumentFileName>factur-x.xml</fx:DocumentFileName><fx:Version>1.0</fx:Version><fx:ConformanceLevel>EN 16931</fx:ConformanceLevel></rdf:Description>
<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#"><pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource"><pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema><pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI><pdfaSchema:prefix>fx</pdfaSchema:prefix><pdfaSchema:property><rdf:Seq>${[["DocumentFileName", "The name of the embedded XML document"], ["DocumentType", "The type of the hybrid document"], ["Version", "The version of the standard applying to the embedded XML document"], ["ConformanceLevel", "The conformance level of the embedded XML document"]].map(([name, what]) => `<rdf:li rdf:parseType="Resource"><pdfaProperty:name>${name}</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>${what}</pdfaProperty:description></rdf:li>`).join("")}</rdf:Seq></pdfaSchema:property></rdf:li></rdf:Bag></pdfaExtension:schemas></rdf:Description>`;

/** Put the XML in a PDF/A-3, declared as Factur-X wants it. */
function attach(bytes: Uint8Array, xml: string): Uint8Array {
  const document = openPdf(bytes);
  const name = (text: string) => document.newName(text);
  const content = new TextEncoder().encode(xml);
  const now = `D:${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}Z`;
  const stream = document.addStream(content, { Type: name("EmbeddedFile"), Subtype: name("text/xml"), Params: { Size: content.length, ModDate: document.newString(now) } });
  const file = document.addObject({ Type: name("Filespec"), F: document.newString("factur-x.xml"), UF: document.newString("factur-x.xml"), Desc: document.newString("Factur-X invoice"), AFRelationship: name("Alternative"), EF: { F: stream, UF: stream } });
  const root = document.getTrailer().get("Root");
  root.put("AF", [file]);
  root.put("Names", { EmbeddedFiles: { Names: [document.newString("factur-x.xml"), file] } });
  const metadata = root.get("Metadata").readStream().asString();
  if (!metadata.includes("</rdf:RDF>")) throw new Error("The PDF/A has no metadata to complete");
  root.put("Metadata", document.addRawStream(metadata.replace("</rdf:RDF>", `${FACTUR_X}</rdf:RDF>`), { Type: name("Metadata"), Subtype: name("XML") }));
  return finishPdf(document, "compress=yes,compress-images=no,compress-fonts=no,garbage=no");
}

/** `invoice` is an Invoice in JSON, `logo` an optional picture, `electronic` adds the Factur-X file. */
export const createInvoice: Op = async (_, options, context) => {
  const invoice = JSON.parse(options.invoice as string) as Invoice;
  const logo = options.logo as InputFile | null;
  if (invoice.lines.some(({ quantity, price, tax }) => ![quantity, price, tax].every(Number.isFinite))) throw new UserError("A line has an empty quantity, price or tax.");
  if (options.electronic) checkElectronic(invoice);
  const words = WORDS[invoice.language as keyof typeof WORDS];
  const sums = totals(invoice);
  const money = (amount: number) => new Intl.NumberFormat(invoice.language, { style: "currency", currency: invoice.currency }).format(amount / 100);
  const number = (value: number, digits = 6) => new Intl.NumberFormat(invoice.language, { maximumFractionDigits: digits }).format(value);
  const price = (value: number) => new Intl.NumberFormat(invoice.language, { style: "currency", currency: invoice.currency, maximumFractionDigits: 6 }).format(value);
  const day = (date: string) => (date ? new Intl.DateTimeFormat(invoice.language, { dateStyle: "long", timeZone: "UTC" }).format(new Date(date)) : "");
  const country = (code: string) => (code ? new Intl.DisplayNames([invoice.language], { type: "region" }).of(code)! : "");
  const party = ({ name, address, postcode, city, country: code, taxId, registration, email }: Party) =>
    [name, ...address.split("\n"), `${postcode} ${city}`, code !== invoice.seller.country || code !== invoice.buyer.country ? country(code) : "", email, taxId && `${words.taxId}: ${taxId}`, registration && `${words.registration}: ${registration}`].map((line) => line.trim()).filter(Boolean);
  const unit = (code: string) => (code === "C62" ? "" : ` ${({ HUR: "h", KGM: "kg", MTR: "m", MTK: "m²", LTR: "l", KMT: "km" } as Record<string, string>)[code] ?? (invoice.language === "en" ? UNITS.find(([key]) => key === code)![1].toLowerCase() : "")}`.trimEnd());

  const bytes = printInvoice({
    title: words.invoice, paper: options.paper as "a4" | "letter", logo: logo?.bytes,
    facts: ([[words.number, invoice.number], [words.date, day(invoice.date)], [words.due, day(invoice.due)], [words.reference, invoice.reference]] as [string, string][]).filter(([, value]) => value),
    seller: { label: words.from, lines: party(invoice.seller) }, buyer: { label: words.to, lines: party(invoice.buyer) },
    columns: [...words.columns],
    lines: invoice.lines.map((line, index) => [line.description, number(line.quantity) + unit(line.unit), price(line.price), `${number(line.tax)}%`, money(sums.lines[index]!)]),
    sums: [
      ...(sums.discount ? [{ label: words.subtotal, value: money(sums.subtotal) }, { label: words.discount + (invoice.discountKind === "percent" ? ` (${number(invoice.discount)}%)` : ""), value: money(-sums.discount) }] : []),
      { label: words.base, value: money(sums.base) },
      ...sums.taxes.filter(({ rate }) => rate > 0 || sums.taxes.length > 1).map(({ rate, base, tax }) => ({ label: `${words.tax} ${number(rate)}% ${words.on} ${money(base)}`, value: money(tax) })),
      { label: words.total, value: money(sums.total), strong: true },
    ],
    notes: [
      { label: words.payment, text: invoice.iban && `${words.account}: ${invoice.iban}` },
      { label: words.notes, text: [sums.taxes.some(({ rate }) => !rate) && invoice.noTax !== "Z" ? invoice.noTaxReason : "", invoice.notes].filter((note) => note.trim()).join("\n") },
    ].filter(({ text }) => text),
    page: (page, count) => `${words.page} ${page} / ${count}`,
  });
  const name = `${words.invoice} ${invoice.number}`.trim().replace(/[\\/:*?"<>|]/g, "-");
  if (!options.electronic) return { files: [pdfFile(`${name}.pdf`, bytes)] };

  const xml = toXml(invoice);
  const { toArchive } = await import("./archive"); // heavy, so only now
  const archived = await toArchive([{ name: "invoice.pdf", bytes }], { level: "3" }, context);
  return {
    files: [pdfFile(`${name}.pdf`, attach(archived.files[0]!.bytes, xml))],
    notes: ["This PDF also holds the invoice as data (Factur-X, also called ZUGFeRD). Rules change from one country to another: check what yours asks for before you rely on it.", ...archived.notes!.filter((note) => note.includes("still has a problem"))],
  };
};
