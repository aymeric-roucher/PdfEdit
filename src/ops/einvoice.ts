import { openPdf, pdfFile, rename } from "../engine/pdf";
import { UserError, type InputFile, type Op, type Result } from "../types";
import { cents, UNITS } from "./invoice-model";
import { printInvoice } from "./invoice-pdf";
import { all, one, parseXml, textOf, type Xml } from "./xml";

interface Tax { rate: number; category: string; reason: string; base: number; tax: number }
interface Adjustment { reason: string; amount: number; charge: boolean; rate: number }
interface ReadLine { id: string; description: string; quantity: number; unit: string; price: number; per: number; adjustments: Adjustment[]; rate: number | null; net: number }

/** An electronic invoice, whatever its format. Amounts are as written, not in cents. */
export interface ReadInvoice {
  format: string;
  credit: boolean;
  number: string;
  date: string;
  due: string;
  currency: string;
  reference: string;
  seller: string[];
  buyer: string[];
  lines: ReadLine[];
  adjustments: Adjustment[];
  taxes: Tax[];
  sums: { lines: number; discounts: number; charges: number; base: number; tax: number; total: number; paid: number; rounding: number; due: number };
  hasTotal: boolean; // it says its total amount
  payment: string[];
  notes: string[];
}

const amount = (from: Xml | undefined, ...path: string[]): number => Number(textOf(from, ...path) || 0);
const filled = (values: string[]): string[] => values.map((value) => value.trim()).filter(Boolean);
const day = (text: string): string => text.replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3").slice(0, 10);

function profile(id: string): string {
  if (/xrechnung/i.test(id)) return ", XRechnung";
  if (/peppol/i.test(id)) return ", Peppol";
  if (/factur-x|zugferd/i.test(id)) return `, ${/extended/i.test(id) ? "extended" : /basicwl/i.test(id) ? "basic without lines" : /minimum/i.test(id) ? "minimum" : /basic/i.test(id) ? "basic" : "standard"} profile`;
  return "";
}

// The first ZUGFeRD had other names for the same things.
const OLD_NAMES: Record<string, string> = {
  SpecifiedExchangedDocumentContext: "ExchangedDocumentContext", HeaderExchangedDocument: "ExchangedDocument", SpecifiedSupplyChainTradeTransaction: "SupplyChainTradeTransaction", ApplicableSupplyChainTradeAgreement: "ApplicableHeaderTradeAgreement",
  ApplicableSupplyChainTradeSettlement: "ApplicableHeaderTradeSettlement", SpecifiedSupplyChainTradeAgreement: "SpecifiedLineTradeAgreement", SpecifiedSupplyChainTradeDelivery: "SpecifiedLineTradeDelivery",
  SpecifiedSupplyChainTradeSettlement: "SpecifiedLineTradeSettlement", SpecifiedTradeSettlementMonetarySummation: "SpecifiedTradeSettlementHeaderMonetarySummation", ApplicablePercent: "RateApplicablePercent",
};
const renew = (element: Xml): Xml => ({ ...element, name: OLD_NAMES[element.name] ?? element.name, children: element.children.map(renew) });

function readCii(source: Xml): ReadInvoice {
  const root = source.name === "CrossIndustryDocument" ? renew(source) : source;
  const document = one(root, "ExchangedDocument");
  const trade = one(root, "SupplyChainTradeTransaction");
  const agreement = one(trade, "ApplicableHeaderTradeAgreement");
  const settlement = one(trade, "ApplicableHeaderTradeSettlement");
  const sums = one(settlement, "SpecifiedTradeSettlementHeaderMonetarySummation");
  const party = (from: Xml | undefined) => {
    const address = one(from, "PostalTradeAddress");
    return filled([
      textOf(from, "Name") || textOf(from, "SpecifiedLegalOrganization", "TradingBusinessName"), textOf(address, "LineOne"), textOf(address, "LineTwo"), textOf(address, "LineThree"), `${textOf(address, "PostcodeCode")} ${textOf(address, "CityName")}`, textOf(address, "CountryID"),
      ...all(from, "SpecifiedTaxRegistration", "ID").map(({ text }) => `Tax number: ${text.trim()}`), textOf(from, "SpecifiedLegalOrganization", "ID") && `Registration: ${textOf(from, "SpecifiedLegalOrganization", "ID")}`, textOf(from, "URIUniversalCommunication", "URIID"),
    ]);
  };
  const adjustment = (from: Xml): Adjustment => ({ reason: textOf(from, "Reason"), amount: amount(from, "ActualAmount"), charge: textOf(from, "ChargeIndicator", "Indicator") === "true", rate: amount(from, "CategoryTradeTax", "RateApplicablePercent") });
  const total = all(sums, "TaxTotalAmount");
  const currency = textOf(settlement, "InvoiceCurrencyCode");
  return {
    format: `CII${profile(textOf(root, "ExchangedDocumentContext", "GuidelineSpecifiedDocumentContextParameter", "ID"))}`,
    credit: textOf(document, "TypeCode") === "381",
    number: textOf(document, "ID"), date: day(textOf(document, "IssueDateTime", "DateTimeString")), due: day(textOf(settlement, "SpecifiedTradePaymentTerms", "DueDateDateTime", "DateTimeString")),
    currency, reference: textOf(agreement, "BuyerReference"),
    seller: party(one(agreement, "SellerTradeParty")), buyer: party(one(agreement, "BuyerTradeParty")),
    lines: all(trade, "IncludedSupplyChainTradeLineItem").map((line) => {
      const price = one(line, "SpecifiedLineTradeAgreement", "NetPriceProductTradePrice");
      const quantity = one(line, "SpecifiedLineTradeDelivery", "BilledQuantity");
      const settled = one(line, "SpecifiedLineTradeSettlement");
      const tax = one(settled, "ApplicableTradeTax");
      return {
        id: textOf(line, "AssociatedDocumentLineDocument", "LineID"), description: filled([textOf(line, "SpecifiedTradeProduct", "Name"), textOf(line, "SpecifiedTradeProduct", "Description")]).join("\n"),
        quantity: Number(quantity?.text ?? 0), unit: quantity?.attributes.unitCode ?? "", price: amount(price, "ChargeAmount"), per: amount(price, "BasisQuantity") || 1,
        adjustments: all(settled, "SpecifiedTradeAllowanceCharge").map(adjustment), rate: tax ? amount(tax, "RateApplicablePercent") : null,
        net: amount(one(settled, "SpecifiedTradeSettlementLineMonetarySummation") ?? one(settled, "SpecifiedTradeSettlementHeaderMonetarySummation"), "LineTotalAmount"),
      };
    }).filter(({ description, net, quantity }) => description || net || quantity),
    adjustments: all(settlement, "SpecifiedTradeAllowanceCharge").map(adjustment),
    taxes: all(settlement, "ApplicableTradeTax").map((tax) => ({ rate: amount(tax, "RateApplicablePercent"), category: textOf(tax, "CategoryCode"), reason: textOf(tax, "ExemptionReason"), base: amount(tax, "BasisAmount"), tax: amount(tax, "CalculatedAmount") })),
    sums: {
      lines: amount(sums, "LineTotalAmount"), discounts: amount(sums, "AllowanceTotalAmount"), charges: amount(sums, "ChargeTotalAmount"), base: amount(sums, "TaxBasisTotalAmount"),
      tax: Number((total.find(({ attributes }) => attributes.currencyID === currency) ?? total[0])?.text ?? 0), total: amount(sums, "GrandTotalAmount"), paid: amount(sums, "TotalPrepaidAmount"), rounding: amount(sums, "RoundingAmount"),
      due: textOf(sums, "DuePayableAmount") ? amount(sums, "DuePayableAmount") : amount(sums, "GrandTotalAmount") - amount(sums, "TotalPrepaidAmount"),
    },
    hasTotal: Boolean(textOf(sums, "GrandTotalAmount")),
    payment: filled([textOf(settlement, "SpecifiedTradePaymentTerms", "Description"), ...all(settlement, "SpecifiedTradeSettlementPaymentMeans", "PayeePartyCreditorFinancialAccount", "IBANID").map(({ text }) => `IBAN: ${text.trim()}`), textOf(settlement, "PaymentReference") && `Payment reference: ${textOf(settlement, "PaymentReference")}`]),
    notes: filled(all(document, "IncludedNote", "Content").map(({ text }) => text)),
  };
}

function readUbl(root: Xml): ReadInvoice {
  const credit = root.name === "CreditNote";
  const sums = one(root, "LegalMonetaryTotal");
  const party = (from: Xml | undefined) => {
    const address = one(from, "PostalAddress");
    return filled([
      textOf(from, "PartyLegalEntity", "RegistrationName") || textOf(from, "PartyName", "Name"), textOf(address, "StreetName"), textOf(address, "AdditionalStreetName"), textOf(address, "AddressLine", "Line"), `${textOf(address, "PostalZone")} ${textOf(address, "CityName")}`, textOf(address, "Country", "IdentificationCode"),
      ...all(from, "PartyTaxScheme", "CompanyID").map(({ text }) => `Tax number: ${text.trim()}`), textOf(from, "PartyLegalEntity", "CompanyID") && `Registration: ${textOf(from, "PartyLegalEntity", "CompanyID")}`, textOf(from, "Contact", "ElectronicMail"),
    ]);
  };
  const adjustment = (from: Xml): Adjustment => ({ reason: textOf(from, "AllowanceChargeReason"), amount: amount(from, "Amount"), charge: textOf(from, "ChargeIndicator") === "true", rate: amount(from, "TaxCategory", "Percent") });
  const currency = textOf(root, "DocumentCurrencyCode");
  const taxes = all(root, "TaxTotal");
  const total = taxes.find((tax) => one(tax, "TaxAmount")?.attributes.currencyID === currency) ?? taxes[0];
  return {
    format: `UBL${profile(textOf(root, "CustomizationID"))}`, credit,
    number: textOf(root, "ID"), date: day(textOf(root, "IssueDate")), due: day(textOf(root, "DueDate") || textOf(root, "PaymentMeans", "PaymentDueDate")), currency, reference: textOf(root, "BuyerReference"),
    seller: party(one(root, "AccountingSupplierParty", "Party")), buyer: party(one(root, "AccountingCustomerParty", "Party")),
    lines: all(root, credit ? "CreditNoteLine" : "InvoiceLine").map((line) => {
      const quantity = one(line, credit ? "CreditedQuantity" : "InvoicedQuantity");
      const tax = one(line, "Item", "ClassifiedTaxCategory");
      return {
        id: textOf(line, "ID"), description: filled([textOf(line, "Item", "Name"), textOf(line, "Item", "Description")]).join("\n"), quantity: Number(quantity?.text ?? 0), unit: quantity?.attributes.unitCode ?? "",
        price: amount(line, "Price", "PriceAmount"), per: amount(line, "Price", "BaseQuantity") || 1, adjustments: all(line, "AllowanceCharge").map(adjustment), rate: tax ? amount(tax, "Percent") : null, net: amount(line, "LineExtensionAmount"),
      };
    }),
    adjustments: all(root, "AllowanceCharge").map(adjustment),
    taxes: all(total, "TaxSubtotal").map((tax) => ({ rate: amount(tax, "TaxCategory", "Percent"), category: textOf(tax, "TaxCategory", "ID"), reason: textOf(tax, "TaxCategory", "TaxExemptionReason"), base: amount(tax, "TaxableAmount"), tax: amount(tax, "TaxAmount") })),
    sums: {
      lines: amount(sums, "LineExtensionAmount"), discounts: amount(sums, "AllowanceTotalAmount"), charges: amount(sums, "ChargeTotalAmount"), base: amount(sums, "TaxExclusiveAmount"), tax: amount(total, "TaxAmount"),
      total: amount(sums, "TaxInclusiveAmount"), paid: amount(sums, "PrepaidAmount"), rounding: amount(sums, "PayableRoundingAmount"), due: amount(sums, "PayableAmount"),
    },
    hasTotal: Boolean(textOf(sums, "TaxInclusiveAmount") || textOf(sums, "PayableAmount")),
    payment: filled([textOf(root, "PaymentTerms", "Note"), ...all(root, "PaymentMeans", "PayeeFinancialAccount", "ID").map(({ text }) => `Account: ${text.trim()}`), textOf(root, "PaymentMeans", "PaymentID") && `Payment reference: ${textOf(root, "PaymentMeans", "PaymentID")}`]),
    notes: filled(all(root, "Note").map(({ text }) => text)),
  };
}

function read(xml: Xml): ReadInvoice | null {
  if (["CrossIndustryInvoice", "CrossIndustryDocument"].includes(xml.name)) return readCii(xml);
  return ["Invoice", "CreditNote"].includes(xml.name) && one(xml, "LegalMonetaryTotal") ? readUbl(xml) : null;
}

function invoiceIn(file: InputFile): ReadInvoice {
  if (!/\.pdf$/i.test(file.name)) {
    const invoice = read(parseXml(file.bytes));
    if (!invoice) throw new UserError(`${file.name} is not an electronic invoice of a known kind (UBL, or CII as in Factur-X and ZUGFeRD).`);
    return invoice;
  }
  const document = openPdf(file.bytes);
  for (const [name, attached] of Object.entries(document.getEmbeddedFiles())) {
    if (!/\.xml$/i.test(name) && !/\.xml$/i.test(document.getFilespecParams(attached).filename)) continue;
    const invoice = read(parseXml(document.getEmbeddedFileContents(attached)!.asUint8Array().slice()));
    if (invoice) return invoice;
  }
  throw new UserError(`${file.name} has no electronic invoice inside. It may be an ordinary PDF invoice.`);
}

/** Every sum of the invoice, done again. */
export function checkSums(invoice: ReadInvoice): { name: string; expected: number; written: number }[] {
  const { sums, lines, adjustments, taxes } = invoice;
  const total = (values: number[]) => values.reduce((sum, value) => sum + cents(value), 0);
  const signed = (list: Adjustment[]) => list.reduce((sum, { amount: value, charge }) => sum + (charge ? 1 : -1) * cents(value), 0);
  const checks: { name: string; expected: number; written: number }[] = [];
  const check = (name: string, expected: number, written: number) => checks.push({ name, expected, written: cents(written) });
  for (const line of lines) check(`Line ${line.id}`, cents((line.quantity * line.price) / line.per) + signed(line.adjustments), line.net);
  if (lines.length) check("Sum of the lines", total(lines.map(({ net }) => net)), sums.lines);
  check("Total before tax", sums.lines || lines.length ? cents(sums.lines) - cents(sums.discounts) + cents(sums.charges) : cents(sums.base), sums.base);
  if (adjustments.length) check("Discounts and charges", signed(adjustments), sums.charges - sums.discounts);
  const rates = new Set(taxes.map(({ rate }) => rate));
  for (const { rate, base, tax } of taxes) {
    const name = `Tax at ${rate}%`;
    if (lines.length && lines.every((line) => line.rate !== null) && taxes.length === rates.size) check(`${name}, amount taxed`, total(lines.filter((line) => line.rate === rate).map(({ net }) => net)) + signed(adjustments.filter((each) => each.rate === rate)), base);
    check(name, cents((base * rate) / 100), tax);
  }
  if (taxes.length) check("Sum of the taxes", total(taxes.map(({ tax }) => tax)), sums.tax);
  check("Total with tax", cents(sums.base) + cents(sums.tax), sums.total);
  check("To pay", cents(sums.total) - cents(sums.paid) + cents(sums.rounding), sums.due);
  return checks;
}

export const readEinvoice: Op = async (files, _, { progress }) => {
  const outputs: Result["files"] = [];
  const report: NonNullable<Result["report"]> = [];
  const notes: string[] = [];
  for (const [index, file] of files.entries()) {
    const invoice = invoiceIn(file);
    const { sums } = invoice;
    const money = (value: number) => new Intl.NumberFormat("en", { style: "currency", currency: invoice.currency || "XXX" }).format(value);
    const figure = (value: number) => new Intl.NumberFormat("en", { maximumFractionDigits: 6 }).format(value);
    const checks = checkSums(invoice);
    const wrong = checks.filter(({ expected, written }) => expected !== written);
    const unit = (code: string) => { const name = UNITS.find(([key]) => key === code)?.[1].toLowerCase() ?? code; return name === "unit" || ["EA", "H87", "XPP"].includes(code) ? "" : ` ${name}`; };
    const title = invoice.credit ? "Credit note" : "Invoice";
    const facts = ([["Number", invoice.number], ["Date", invoice.date], ["Due", invoice.due], ["Reference", invoice.reference]] as [string, string][]).filter(([, value]) => value);
    const extra = (list: Adjustment[]) => list.map(({ reason, amount: value, charge }) => `${reason || (charge ? "Charge" : "Discount")}: ${charge ? "+" : "-"}${money(value)}`);
    outputs.push(pdfFile(rename(file.name, "-readable"), printInvoice({
      title, paper: "a4", facts, seller: { label: "From", lines: invoice.seller }, buyer: { label: "To", lines: invoice.buyer },
      columns: ["Description", "Quantity", "Unit price", "Tax", "Amount"],
      lines: invoice.lines.map((line) => [[line.description, ...extra(line.adjustments)].join("\n"), figure(line.quantity) + unit(line.unit), `${figure(line.price)}${line.per === 1 ? "" : ` / ${figure(line.per)}`}`, line.rate === null ? "" : `${figure(line.rate)}%`, money(line.net)]),
      sums: [
        ...(invoice.adjustments.length ? [{ label: "Subtotal", value: money(sums.lines) }, ...invoice.adjustments.map(({ reason, amount: value, charge }) => ({ label: reason || (charge ? "Charge" : "Discount"), value: money(charge ? value : -value) }))] : []),
        { label: "Total before tax", value: money(sums.base) }, ...invoice.taxes.map(({ rate, base, tax }) => ({ label: `Tax ${figure(rate)}% on ${money(base)}`, value: money(tax) })),
        { label: "Total", value: money(sums.total), strong: true },
        ...(sums.paid ? [{ label: "Already paid", value: money(-sums.paid) }] : []), ...(sums.rounding ? [{ label: "Rounding", value: money(sums.rounding) }] : []), ...(sums.due !== sums.total ? [{ label: "To pay", value: money(sums.due), strong: true }] : []),
      ],
      notes: [{ label: "Payment", text: invoice.payment.join("\n") }, { label: "Notes", text: [...invoice.taxes.map(({ reason }) => reason), ...invoice.notes].filter(Boolean).join("\n") }].filter(({ text }) => text),
      page: (page, count) => `Page ${page} / ${count}`,
    })));
    report.push({ title: files.length > 1 ? file.name : title, rows: [["Format", invoice.format], ...facts, ["From", invoice.seller[0] ?? ""], ["To", invoice.buyer[0] ?? ""], ["Total", invoice.hasTotal ? money(sums.total) : "Not said"], ["To pay", invoice.hasTotal ? money(sums.due) : "Not said"]] });
    if (!invoice.hasTotal) {
      const missing = "The invoice does not say its total amount, so its sums could not be checked.";
      report.push({ title: "Sums: not checked", rows: [["Total", missing]] });
      notes.push(`${file.name}: ${missing}`);
    } else report.push({ title: wrong.length ? "Sums: some do not match" : "Sums: all match", rows: checks.map(({ name, expected, written }) => [name, expected === written ? `${money(written / 100)}, right` : `${money(written / 100)} is written, but it should be ${money(expected / 100)}`]) });
    if (invoice.hasTotal && wrong.length) notes.push(`${file.name}: ${wrong.length} amount${wrong.length > 1 ? "s do" : " does"} not match the sums.`);
    progress((index + 1) / files.length);
  }
  return { files: outputs, report, notes };
};
