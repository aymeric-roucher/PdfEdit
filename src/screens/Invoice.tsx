import { ImagePlus, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { runTool } from "../engine/client";
import { totals, UNITS, type Invoice, type Line, type NoTax, type Party } from "../ops/invoice-model";
import type { InputFile, Tool } from "../types";
import { useFailure } from "../ui/Boundary";
import { readFiles } from "../ui/files";
import { ActionBar, Done, useRun } from "./shared";
import { forget, keep, load } from "./storage";
import "./Invoice.css";

const COUNTRIES = "AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(" ");
const LANGUAGES = [["en", "English"], ["fr", "French"], ["de", "German"], ["es", "Spanish"], ["it", "Italian"]] as const;
const NO_TAX: [NoTax, string][] = [["E", "Exempt from tax"], ["AE", "The client pays the tax (reverse charge)"], ["Z", "Taxed at 0%"]];

const EMPTY: Party = { name: "", address: "", postcode: "", city: "", country: "", taxId: "", registration: "", email: "" };
const localDay = (after = 0) => { const day = new Date(); day.setDate(day.getDate() + after); return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`; };
const newLine = (tax: number): Line => ({ description: "", quantity: 1, unit: "C62", price: 0, tax });

/** "2026-009" is followed by "2026-010". */
const nextNumber = (number: string): string => number.replace(/\d+(?=\D*$)/, (digits) => String(Number(digits) + 1).padStart(digits.length, "0"));

interface Kept { invoice: Invoice; logo: InputFile | null; electronic: boolean; paper: string; clients: Party[] }

function start(): Kept {
  const [language = "en", region = ""] = navigator.language.split("-");
  const country = region || ({ fr: "FR", de: "DE", es: "ES", it: "IT" } as Record<string, string>)[language] || "";
  const euro = "AT BE CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK".split(" ").includes(country);
  return {
    invoice: {
      number: `${new Date().getFullYear()}-001`, date: localDay(), due: localDay(30), currency: euro ? "EUR" : country === "GB" ? "GBP" : country === "CH" ? "CHF" : "USD", language: LANGUAGES.some(([code]) => code === language) ? language : "en",
      seller: { ...EMPTY, country }, buyer: { ...EMPTY, country }, lines: [newLine(euro ? 20 : 0)], discount: 0, discountKind: "percent", noTax: "E", noTaxReason: "", reference: "", iban: "", notes: "",
    },
    logo: null, electronic: false, paper: region === "US" || region === "CA" ? "letter" : "a4", clients: [],
  };
}

function PartyForm({ title, party, onChange, known = [] }: { title: string; party: Party; onChange: (party: Party) => void; known?: Party[] }) {
  const names = new Intl.DisplayNames(undefined, { type: "region" });
  const field = (key: keyof Party, label: string, wide = false) => <label className={wide ? "wide" : ""}>{label}<input type={key === "email" ? "email" : "text"} value={party[key]} onChange={(event) => onChange({ ...party, [key]: event.target.value })} /></label>;
  return (
    <fieldset className="party">
      <legend>{title}</legend>
      <label className="wide">Name<input type="text" list={known.length ? "known-clients" : undefined} value={party.name} onChange={(event) => onChange(known.find(({ name }) => name === event.target.value) ?? { ...party, name: event.target.value })} /></label>
      {known.length > 0 && <datalist id="known-clients">{known.map(({ name }) => <option key={name} value={name} />)}</datalist>}
      <label className="wide">Address<textarea rows={2} value={party.address} onChange={(event) => onChange({ ...party, address: event.target.value })} /></label>
      {field("postcode", "Postcode")}{field("city", "City")}
      <label>Country<select value={party.country} onChange={(event) => onChange({ ...party, country: event.target.value })}><option value="">Not set</option>{COUNTRIES.map((code) => [code, names.of(code)!] as const).sort((a, b) => a[1].localeCompare(b[1])).map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
      {field("taxId", "Tax number")}
      <details className="wide"><summary>More</summary><div className="party">{field("registration", "Registration number", true)}{field("email", "Email", true)}</div></details>
    </fieldset>
  );
}

export default function InvoiceScreen({ tool }: { tool: Tool }) {
  const [kept, setKept] = useState<Kept | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const run = useRun();
  const fail = useFailure();
  useEffect(() => { load<Kept>("invoice").then((found) => setKept(found ?? start())).catch(fail); }, []);
  useEffect(() => {
    if (!kept) return;
    const timer = setTimeout(() => void keep("invoice", kept), 400);
    return () => clearTimeout(timer);
  }, [kept]);
  const logo = kept?.logo;
  const [logoUrl, setLogoUrl] = useState("");
  useEffect(() => {
    if (!logo) return setLogoUrl("");
    const url = URL.createObjectURL(new Blob([logo.bytes as BlobPart]));
    setLogoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [logo]);

  if (!kept) return <p className="space muted center-text">Opening your invoice</p>;
  const { invoice } = kept;
  const set = (values: Partial<Invoice>) => setKept({ ...kept, invoice: { ...invoice, ...values } });
  const setLine = (index: number, values: Partial<Line>) => set({ lines: invoice.lines.map((line, each) => (each === index ? { ...line, ...values } : line)) });

  /** The next invoice: the same seller, a new number, today. */
  const next = () => set({ number: nextNumber(invoice.number), date: localDay(), due: localDay(30), buyer: { ...EMPTY, country: invoice.seller.country }, lines: [newLine(invoice.lines.at(-1)!.tax)], discount: 0, reference: "" });
  if (run.result) return <Done run={run} onAgain={next} />;

  const erase = () => {
    if (!confirm("Erase your details, your customers and this invoice from this device?")) return;
    setKept(start());
    void forget("invoice");
  };
  const create = () => run.run(async (report, signal) => {
    const result = await runTool(tool.id, [], { invoice: JSON.stringify(invoice), logo: kept.logo, electronic: kept.electronic, paper: kept.paper }, report, signal);
    if (invoice.buyer.name) setKept({ ...kept, clients: [invoice.buyer, ...kept.clients.filter(({ name }) => name !== invoice.buyer.name)].slice(0, 200) });
    return result;
  });

  const number = (value: number, change: (value: number) => void, label: string, step = "any") => <input type="number" inputMode="decimal" step={step} aria-label={label} value={Number.isFinite(value) ? value : ""} onChange={(event) => change(event.target.valueAsNumber)} />;
  const right = invoice.lines.every(({ quantity, price, tax }) => [quantity, price, tax].every(Number.isFinite)) && Number.isFinite(invoice.discount);
  const sums = right ? totals(invoice) : null;
  const money = (cents: number) => new Intl.NumberFormat(undefined, { style: "currency", currency: invoice.currency }).format(cents / 100);
  return (
    <div className="work invoice-work">
      <div className="invoice-form">
        <section className="card heading">
          <div className="logo">
            {logoUrl && <img src={logoUrl} alt="Your logo" />}
            <button type="button" className="button" onClick={() => picker.current!.click()}><ImagePlus aria-hidden /> {logoUrl ? "Change logo" : "Add a logo"}</button>
            {logoUrl && <button type="button" className="button quiet" onClick={() => setKept({ ...kept, logo: null })}>Remove</button>}
            <input ref={picker} type="file" hidden accept="image/png,image/jpeg" data-testid="logo-input" onChange={async (event) => { const [file] = await readFiles(event.target.files!); event.target.value = ""; if (file) setKept({ ...kept, logo: file }); }} />
          </div>
          <label>Invoice number<input type="text" value={invoice.number} onChange={(event) => set({ number: event.target.value })} /></label>
          <label>Date<input type="date" value={invoice.date} onChange={(event) => set({ date: event.target.value })} /></label>
          <label>Due<input type="date" value={invoice.due} onChange={(event) => set({ due: event.target.value })} /></label>
        </section>
        <section className="card parties">
          <PartyForm title="You" party={invoice.seller} onChange={(seller) => set({ seller })} />
          <PartyForm title="Client" party={invoice.buyer} known={kept.clients} onChange={(buyer) => set({ buyer })} />
        </section>
        <section className="card" aria-label="Lines">
          <div className="line names" aria-hidden><span>Description</span><span>Quantity</span><span>Unit</span><span>Unit price</span><span>Tax %</span><span>Amount</span><span /></div>
          {invoice.lines.map((line, index) => (
            <div key={index} className="line" role="group" aria-label={`Line ${index + 1}`}>
              <textarea rows={1} aria-label="Description" placeholder="Description" value={line.description} onChange={(event) => setLine(index, { description: event.target.value })} />
              <label><span>Quantity</span>{number(line.quantity, (quantity) => setLine(index, { quantity }), "Quantity")}</label>
              <label><span>Unit</span><select aria-label="Unit" value={line.unit} onChange={(event) => setLine(index, { unit: event.target.value })}>{UNITS.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
              <label><span>Unit price</span>{number(line.price, (price) => setLine(index, { price }), "Unit price")}</label>
              <label><span>Tax %</span>{number(line.tax, (tax) => setLine(index, { tax }), "Tax, in percent")}</label>
              <output>{sums ? money(sums.lines[index]!) : ""}</output>
              <button type="button" className="icon" aria-label={`Delete line ${index + 1}`} disabled={invoice.lines.length === 1} onClick={() => set({ lines: invoice.lines.toSpliced(index, 1) })}><Trash2 /></button>
            </div>
          ))}
          <button type="button" className="button" onClick={() => set({ lines: [...invoice.lines, newLine(invoice.lines.at(-1)!.tax)] })}><Plus aria-hidden /> Add a line</button>
          {invoice.lines.some(({ tax }) => tax === 0) && (
            <details className="no-tax" open={kept.electronic}><summary>Why there is no tax</summary>
              <div className="party"><label className="wide">Case<select value={invoice.noTax} onChange={(event) => set({ noTax: event.target.value as NoTax })}>{NO_TAX.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
                {invoice.noTax !== "Z" && <label className="wide">Reason, printed on the invoice<input type="text" value={invoice.noTaxReason} onChange={(event) => set({ noTaxReason: event.target.value })} /></label>}</div>
            </details>
          )}
        </section>
        <section className="card party">
          <label className="wide">Bank account (IBAN)<input type="text" value={invoice.iban} onChange={(event) => set({ iban: event.target.value })} /></label>
          <label className="wide">Notes<textarea rows={3} placeholder="Thank you, payment terms, legal mentions" value={invoice.notes} onChange={(event) => set({ notes: event.target.value })} /></label>
          <label className="wide">Reference of the client<input type="text" value={invoice.reference} onChange={(event) => set({ reference: event.target.value })} /></label>
        </section>
      </div>
      <div className="panel">
        <dl className="sums" aria-live="polite">
          {sums ? <>
            {sums.discount !== 0 && <><div><dt>Subtotal</dt><dd>{money(sums.subtotal)}</dd></div><div><dt>Discount</dt><dd>{money(-sums.discount)}</dd></div></>}
            <div><dt>Before tax</dt><dd>{money(sums.base)}</dd></div>
            {sums.taxes.filter(({ rate }) => rate).map(({ rate, tax }) => <div key={rate}><dt>Tax {rate}%</dt><dd>{money(tax)}</dd></div>)}
            <div className="total"><dt>Total</dt><dd>{money(sums.total)}</dd></div>
          </> : <div><dt>A number is missing</dt><dd /></div>}
        </dl>
        <div className="party">
          <label>Discount{number(invoice.discount, (discount) => set({ discount }), "Discount")}</label>
          <label>In<select value={invoice.discountKind} onChange={(event) => set({ discountKind: event.target.value as "percent" | "amount" })}><option value="percent">Percent</option><option value="amount">{invoice.currency}</option></select></label>
          <label>Currency<select value={invoice.currency} onChange={(event) => set({ currency: event.target.value })}>{Intl.supportedValuesOf("currency").map((code) => <option key={code}>{code}</option>)}</select></label>
          <label>Language<select value={invoice.language} onChange={(event) => set({ language: event.target.value })}>{LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
        </div>
        <div className="field toggle"><label htmlFor="electronic">Electronic invoice</label><input id="electronic" type="checkbox" role="switch" checked={kept.electronic} onChange={(event) => setKept({ ...kept, electronic: event.target.checked })} /><small>Adds the Factur-X data, also called ZUGFeRD, inside the PDF.</small></div>
        <details><summary>More</summary><div className="field"><label htmlFor="invoice-paper">Paper</label><select id="invoice-paper" value={kept.paper} onChange={(event) => setKept({ ...kept, paper: event.target.value })}><option value="a4">A4</option><option value="letter">US Letter</option></select></div><button type="button" className="button" onClick={erase}><Trash2 aria-hidden /> Forget my details</button></details>
        <ActionBar run={run} label={tool.action} disabled={!right} onAction={create} />
        <small>Your details, clients and last number stay on this device.</small>
      </div>
    </div>
  );
}
