import { UserError } from "../types";
import { escapeXml } from "./xml";

export interface Party { name: string; address: string; postcode: string; city: string; country: string; taxId: string; registration: string; email: string }
export interface Line { description: string; quantity: number; unit: string; price: number; tax: number }
export type NoTax = "Z" | "E" | "AE";

export interface Invoice {
  number: string;
  date: string; // 2026-12-28
  due: string;
  currency: string;
  language: string;
  seller: Party;
  buyer: Party;
  lines: Line[];
  discount: number;
  discountKind: "percent" | "amount";
  noTax: NoTax; // why the lines at 0% have no tax
  noTaxReason: string;
  reference: string; // of the buyer
  iban: string;
  notes: string;
}

export const UNITS: [code: string, name: string][] = [["C62", "Unit"], ["HUR", "Hour"], ["DAY", "Day"], ["MON", "Month"], ["KGM", "Kilogram"], ["MTR", "Meter"], ["MTK", "Square meter"], ["LTR", "Liter"], ["KMT", "Kilometer"], ["LS", "Lump sum"]];

/** Money is counted in cents. 1.005 is 101 cents, though the computer holds a little less than 1.005. */
export const cents = (amount: number): number => Math.sign(amount) * Math.round(Number((Math.abs(amount) * 100).toFixed(6)));
const written = (amount: number): string => (amount / 100).toFixed(2);

export interface TaxShare { rate: number; lines: number; discount: number; base: number; tax: number }
export interface Totals { lines: number[]; subtotal: number; discount: number; base: number; taxes: TaxShare[]; tax: number; total: number }

/** All the amounts, in cents. The tax is counted once for each rate, on the sum of its lines. */
export function totals(invoice: Pick<Invoice, "lines" | "discount" | "discountKind">): Totals {
  const lines = invoice.lines.map(({ quantity, price }) => cents(quantity * price));
  const subtotal = lines.reduce((sum, line) => sum + line, 0);
  const discount = invoice.discountKind === "percent" ? cents((subtotal * invoice.discount) / 10000) : cents(invoice.discount);
  const byRate = new Map<number, number>();
  for (const [index, { tax }] of invoice.lines.entries()) byRate.set(tax, (byRate.get(tax) ?? 0) + lines[index]!);
  let [left, leftOver] = [discount, subtotal];
  const taxes = [...byRate].sort(([a], [b]) => b - a).map(([rate, sum]): TaxShare => {
    // Each rate takes its part of the discount, and the last one what remains.
    const part = leftOver ? Math.round((left * sum) / leftOver) : 0;
    left -= part;
    leftOver -= sum;
    const base = sum - part;
    return { rate, lines: sum, discount: part, base, tax: cents((base * rate) / 10000) };
  });
  const tax = taxes.reduce((sum, share) => sum + share.tax, 0);
  return { lines, subtotal, discount, base: subtotal - discount, taxes, tax, total: subtotal - discount + tax };
}

/** What the electronic invoice cannot do without. */
export function checkElectronic(invoice: Invoice): void {
  const { seller, buyer, lines } = invoice;
  const missing = [
    !invoice.number && "the invoice number", !invoice.date && "the date", !invoice.due && "the due date",
    !seller.name && "your name", !seller.country && "your country", !seller.taxId && !seller.registration && "your tax number or registration number",
    !buyer.name && "the name of the client", !buyer.country && "the country of the client",
    lines.some(({ description }) => !description.trim()) && "a description on each line",
    lines.some(({ tax }) => tax > 0) && !seller.taxId && "your tax number",
    lines.some(({ tax }) => !tax) && invoice.noTax !== "Z" && !invoice.noTaxReason.trim() && "the reason why there is no tax",
    lines.some(({ tax }) => !tax) && invoice.noTax === "AE" && !buyer.taxId && "the tax number of the client",
  ].filter((name): name is string => Boolean(name));
  if (missing.length) throw new UserError(`The electronic version also needs ${[...new Set(missing)].join(", ")}.`);
  if (lines.some(({ price }) => price < 0)) throw new UserError("In the electronic version, a price cannot be negative. Use a negative quantity, or the discount.");
}

type Node = [name: string, content: string | (Node | false)[], attributes?: string];
const write = (nodes: (Node | false)[]): string => nodes.filter((node) => node !== false).map(([name, content, attributes = ""]) => `<${name}${attributes && ` ${attributes}`}>${typeof content === "string" ? escapeXml(content) : write(content)}</${name}>`).join("");

/** The invoice as the XML of Factur-X and ZUGFeRD, profile EN 16931. The order of the elements is imposed. */
export function toXml(invoice: Invoice): string {
  const sums = totals(invoice);
  const category = (rate: number) => (rate > 0 ? "S" : invoice.noTax);
  const day = (name: string, date: string): Node => [name, [["udt:DateTimeString", date.replaceAll("-", ""), 'format="102"']]];
  const party = (name: string, { name: title, address, postcode, city, country, taxId, registration, email }: Party): Node => {
    const [first = "", ...rest] = address.split("\n").map((line) => line.trim()).filter(Boolean);
    const registered = taxId.replace(/[\s.-]/g, "").toUpperCase();
    return [name, [
      ["ram:Name", title],
      registration !== "" && ["ram:SpecifiedLegalOrganization", [["ram:ID", registration.trim()]]],
      ["ram:PostalTradeAddress", [
        postcode !== "" && ["ram:PostcodeCode", postcode], first !== "" && ["ram:LineOne", first], rest.length > 0 && ["ram:LineTwo", rest.join(", ")],
        city !== "" && ["ram:CityName", city], ["ram:CountryID", country],
      ]],
      email !== "" && ["ram:URIUniversalCommunication", [["ram:URIID", email, 'schemeID="EM"']]],
      // Numbers that begin with a country are for trade in Europe, the others are local.
      registered !== "" && ["ram:SpecifiedTaxRegistration", [["ram:ID", registered, `schemeID="${/^[A-Z]{2}/.test(registered) ? "VA" : "FC"}"`]]],
    ]];
  };
  const body = write([
    ["rsm:ExchangedDocumentContext", [["ram:GuidelineSpecifiedDocumentContextParameter", [["ram:ID", "urn:cen.eu:en16931:2017"]]]]],
    ["rsm:ExchangedDocument", [
      ["ram:ID", invoice.number], ["ram:TypeCode", "380"], day("ram:IssueDateTime", invoice.date),
      invoice.notes.trim() !== "" && ["ram:IncludedNote", [["ram:Content", invoice.notes.trim()]]],
    ]],
    ["rsm:SupplyChainTradeTransaction", [
      ...invoice.lines.map((line, index): Node => ["ram:IncludedSupplyChainTradeLineItem", [
        ["ram:AssociatedDocumentLineDocument", [["ram:LineID", String(index + 1)]]],
        ["ram:SpecifiedTradeProduct", [["ram:Name", line.description.trim()]]],
        ["ram:SpecifiedLineTradeAgreement", [["ram:NetPriceProductTradePrice", [["ram:ChargeAmount", String(line.price)]]]]],
        ["ram:SpecifiedLineTradeDelivery", [["ram:BilledQuantity", String(line.quantity), `unitCode="${line.unit}"`]]],
        ["ram:SpecifiedLineTradeSettlement", [
          ["ram:ApplicableTradeTax", [["ram:TypeCode", "VAT"], ["ram:CategoryCode", category(line.tax)], ["ram:RateApplicablePercent", String(line.tax)]]],
          ["ram:SpecifiedTradeSettlementLineMonetarySummation", [["ram:LineTotalAmount", written(sums.lines[index]!)]]],
        ]],
      ]]),
      ["ram:ApplicableHeaderTradeAgreement", [invoice.reference !== "" && ["ram:BuyerReference", invoice.reference], party("ram:SellerTradeParty", invoice.seller), party("ram:BuyerTradeParty", invoice.buyer)]],
      ["ram:ApplicableHeaderTradeDelivery", []],
      ["ram:ApplicableHeaderTradeSettlement", [
        ["ram:PaymentReference", invoice.number], ["ram:InvoiceCurrencyCode", invoice.currency],
        invoice.iban !== "" && ["ram:SpecifiedTradeSettlementPaymentMeans", [["ram:TypeCode", "30"], ["ram:PayeePartyCreditorFinancialAccount", [["ram:IBANID", invoice.iban.replace(/\s/g, "")]]]]],
        ...sums.taxes.map(({ rate, base, tax }): Node => ["ram:ApplicableTradeTax", [
          ["ram:CalculatedAmount", written(tax)], ["ram:TypeCode", "VAT"],
          rate === 0 && invoice.noTax !== "Z" && ["ram:ExemptionReason", invoice.noTaxReason.trim()],
          ["ram:BasisAmount", written(base)], ["ram:CategoryCode", category(rate)], ["ram:RateApplicablePercent", String(rate)],
        ]]),
        ...sums.taxes.filter(({ discount }) => discount !== 0).map(({ rate, discount }): Node => ["ram:SpecifiedTradeAllowanceCharge", [
          ["ram:ChargeIndicator", [["udt:Indicator", "false"]]], ["ram:ActualAmount", written(discount)], ["ram:Reason", "Discount"],
          ["ram:CategoryTradeTax", [["ram:TypeCode", "VAT"], ["ram:CategoryCode", category(rate)], ["ram:RateApplicablePercent", String(rate)]]],
        ]]),
        ["ram:SpecifiedTradePaymentTerms", [day("ram:DueDateDateTime", invoice.due)]],
        ["ram:SpecifiedTradeSettlementHeaderMonetarySummation", [
          ["ram:LineTotalAmount", written(sums.subtotal)], sums.discount !== 0 && ["ram:AllowanceTotalAmount", written(sums.discount)],
          ["ram:TaxBasisTotalAmount", written(sums.base)], ["ram:TaxTotalAmount", written(sums.tax), `currencyID="${invoice.currency}"`],
          ["ram:GrandTotalAmount", written(sums.total)], ["ram:DuePayableAmount", written(sums.total)],
        ]],
      ]],
    ]],
  ]);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">${body}</rsm:CrossIndustryInvoice>\n`;
}
