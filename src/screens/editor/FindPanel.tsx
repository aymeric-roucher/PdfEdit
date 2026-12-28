import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { areaOf, SOFT_HYPHEN, textOf, type Box, type PageChanges, type TextBlock } from "../../engine/edit-types";
import type { Editor, Place } from "./store";
import { layOut, replaceIn, spansOf } from "./text";

/** What people hide the most, and how to be sure that it is that. */
const KINDS: [id: string, name: string, pattern: RegExp, sure?: (text: string) => boolean][] = [
  ["email", "Email addresses", /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ["phone", "Phone numbers", /(?<![\w.,-])(?:\+|00)?\(?\d{1,4}\)?(?:[ .\-\u00a0\u202f]?\(?\d{1,4}\)?){2,6}(?![\w-])/g, (text) => { const digits = text.replace(/\D/g, ""); return digits.length >= 9 && digits.length <= 15 && (/^(\+|0|\()/.test(text) || /^\d{3}[ .-]\d{3}[ .-]\d{4}$/.test(text)) && !luhn(digits); }],
  ["card", "Card numbers", /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g, (text) => luhn(text.replace(/\D/g, ""))],
  ["iban", "Bank accounts (IBAN)", /\b[A-Z]{2}\d{2}(?:[ \u00a0]?[A-Z0-9]{2,4}){3,8}\b/g, (text) => checksum(text.replace(/\s/g, ""))],
];

/** The last digit of a card number proves the others. */
function luhn(digits: string): boolean {
  const sum = [...digits].reverse().reduce((total, digit, index) => { const value = Number(digit) * (index % 2 ? 2 : 1); return total + (value > 9 ? value - 9 : value); }, 0);
  return digits.length >= 13 && sum % 10 === 0;
}

/** Bank account numbers carry their own proof too. */
function checksum(text: string): boolean {
  const digits = (text.slice(4) + text.slice(0, 4)).replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  return text.length >= 15 && text.length <= 34 && [...digits].reduce((rest, digit) => (rest * 10 + Number(digit)) % 97, 0) === 1;
}

export interface Match extends Place {
  start: number; // in the text of the paragraph
  end: number;
  text: string;
  before: string;
  after: string;
  areas?: Box[]; // when it was read on the page, not in a paragraph
}

/** Where a part of the text of a paragraph is on the page. */
export function areasOf(block: TextBlock, start: number, end: number): Box[] {
  const areas: Box[] = [], text = textOf(block);
  let at = 0, line = 0;
  for (const { text: letters, xs, right, line: own, style } of block.fragments) {
    while (line < own) { line++; if (/\s/.test(text[at] ?? "")) at++; } // the end of a line is a space in the text
    const plain = [...letters].map((letter, index) => ({ letter, from: xs[index]!, to: xs[index + 1] ?? right })), baseline = block.baseline + own * block.leading;
    let from: number | null = null, to = 0;
    for (const place of plain) {
      if (text[at] !== place.letter && place.letter === "-") continue; // a word cut in two
      if (at >= start && at < end) { from ??= place.from; to = place.to; }
      at += place.letter.length;
    }
    if (from !== null) { const { x, y, w, h } = areaOf(from, to, baseline, style.size, block.angle); areas.push(block.angle ? { x, y, w, h } : { x, y: y + 0.08 * h, w, h: 0.9 * h }); }
  }
  return areas;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");

/** Write other words at some places. Returns the letters that the fonts of the PDF do not have. */
export async function replaceMatches(editor: Editor, list: Pick<Match, "page" | "id" | "start" | "end">[], words: string): Promise<string> {
  const pages: Record<number, PageChanges> = {}, letters = new Set<string>();
  for (const [, group] of Map.groupBy(list, ({ page, id }) => `${page} ${id}`)) {
    const { page, id } = group[0]!, block = editor.object({ page, id }) as TextBlock;
    await editor.fonts.loadFor([block]);
    const spans = spansOf(editor.fonts, block), all = spans.map(({ text }) => text).join(""), places: number[] = []; // without the hidden hyphens, as it was searched
    [...all].forEach((letter, index) => { if (letter !== SOFT_HYPHEN) places.push(index); });
    const ranges = group.sort((a, b) => a.start - b.start).map(({ start, end }): [number, number] => [places[start]!, places[end - 1]! + 1]);
    const next = await layOut(editor.fonts, { ...block, spans: replaceIn(spans, ranges, words) });
    for (const { style } of next.spans!) { const font = editor.fonts.ready.get(style.font)!; for (const letter of words) if (letter.trim() && !font.own.includes(letter)) letters.add(letter); }
    pages[page] = { ...pages[page], [id]: next.fragments.length ? next : null };
  }
  editor.commit(pages);
  return [...letters].join("");
}

export function FindPanel({ editor, redacting }: { editor: Editor; redacting: boolean }) {
  const [query, setQuery] = useState(""), [words, setWords] = useState(""), [matchCase, setMatchCase] = useState(false), [kinds, setKinds] = useState<string[]>([]);
  const [read, setRead] = useState(0), [out, setOut] = useState<Set<string>>(new Set()), [current, setCurrent] = useState(0), [done, setDone] = useState(""), [busy, setBusy] = useState(false);
  const [onPages, setOnPages] = useState<Match[]>([]);
  const input = useRef<HTMLInputElement>(null), count = editor.sizes.length;

  useEffect(() => {
    let alive = true;
    input.current!.focus();
    void (async () => { for (let page = 0; page < count && alive; page++) { await editor.load(page); if (alive) setRead(page + 1); } })();
    return () => { alive = false; };
  }, [editor]);

  useEffect(() => {
    let alive = true;
    setOnPages([]);
    if (redacting && /[\u0590-\u109f\u1780-\u18af]/.test(query)) void editor.find(query).then((found) => {
      if (alive) setOnPages(found.map(({ page, word, text, areas }, index) => { const at = text.indexOf(word.trim()); return { page, id: `read-${index}`, start: index, end: index, text: word, before: at > 0 ? text.slice(0, at) : "", after: at < 0 ? "" : text.slice(at + word.trim().length), areas }; }));
    });
    return () => { alive = false; };
  }, [editor, query, redacting]);

  const matches = useMemo(() => {
    const patterns = [...(query.trim() && !onPages.length ? [new RegExp(escape(query.trim()), matchCase ? "gu" : "giu")] : [])].map((pattern) => ({ pattern, sure: (_: string): boolean => true }));
    if (redacting) for (const [id, , pattern, sure] of KINDS) if (kinds.includes(id)) patterns.push({ pattern, sure: sure ?? (() => true) });
    const found: Match[] = [];
    if (patterns.length) for (let page = 0; page < read; page++) for (const [id, block] of editor.texts(page)) {
      if (block.locked) continue;
      const text = textOf(block);
      for (const { pattern, sure } of patterns) for (const { index, 0: hit } of text.matchAll(pattern)) {
        if (hit && sure(hit) && !found.some((other) => other.page === page && other.id === id && other.start < index + hit.length && index < other.end)) found.push({ page, id, start: index, end: index + hit.length, text: hit, before: text.slice(Math.max(0, index - 24), index), after: text.slice(index + hit.length, index + hit.length + 24) });
      }
    }
    return [...onPages, ...found];
  }, [onPages, query, matchCase, kinds, read, editor.changes, redacting]);
  const keyOf = ({ page, id, start }: Match) => `${page} ${id} ${start}`, chosen = matches.filter((match) => !out.has(keyOf(match)));

  const areasIn = (match: Match): Box[] => match.areas ?? areasOf(editor.object(match) as TextBlock, match.start, match.end);

  function show(index: number): void {
    const match = matches[(index + matches.length) % matches.length];
    if (!match) return;
    setCurrent((index + matches.length) % matches.length);
    const [area] = areasIn(match);
    dispatchEvent(new CustomEvent("editor-show", { detail: { page: match.page, box: area } }));
  }

  async function replace(list: Match[]): Promise<void> {
    setBusy(true);
    const letters = await replaceMatches(editor, list, words);
    setBusy(false);
    setDone(`${list.length} replaced.${letters ? ` This PDF does not have “${letters}”: a similar font draws it.` : ""}`);
  }

  function redact(list: Match[]): void {
    const pages: Record<number, PageChanges> = {};
    for (const match of list) pages[match.page] = { ...pages[match.page], [crypto.randomUUID()]: { kind: "redact", areas: areasIn(match), term: match.text } };
    editor.commit(pages);
    setOut(new Set([...out, ...list.map(keyOf)]));
    setDone(`${list.length} covered in black. Save the PDF to remove them from the file.`);
  }

  return (
    <aside className="find-panel" aria-label={redacting ? "Find and redact" : "Find and replace"}>
      <header><h2>{redacting ? "Find and redact" : "Find and replace"}</h2><button type="button" className="icon" aria-label="Close" onClick={() => editor.set({ panel: "" })}><X aria-hidden /></button></header>
      <form onSubmit={(event) => { event.preventDefault(); show(current + 1); }}>
        <input ref={input} type="text" aria-label="Find" placeholder="Find" value={query} onChange={(event) => { setQuery(event.target.value); setDone(""); setCurrent(0); }} />
        {!redacting && <input type="text" aria-label="Replace with" placeholder="Replace with" value={words} onChange={(event) => { setWords(event.target.value); setDone(""); }} />}
        {redacting && <details className="kinds"><summary><ChevronDown aria-hidden /> Other things to find{kinds.length > 0 && ` (${kinds.length} chosen)`}</summary>{KINDS.map(([id, name]) => <label key={id} className="ticked"><input type="checkbox" checked={kinds.includes(id)} onChange={(event) => { setKinds(event.target.checked ? [...kinds, id] : kinds.filter((other) => other !== id)); setDone(""); }} /> {name}</label>)}</details>}
        <label className="ticked"><input type="checkbox" checked={matchCase} onChange={(event) => setMatchCase(event.target.checked)} /> Same capital letters</label>
        <div className="row found">
          <span role="status">{read < count ? `Reading page ${read + 1} of ${count}` : query.trim() || kinds.length ? `${matches.length} found` : ""}</span>
          <button type="button" className="icon" aria-label="Previous" disabled={!matches.length} onClick={() => show(current - 1)}><ChevronUp aria-hidden /></button>
          <button type="submit" className="icon" aria-label="Next" disabled={!matches.length}><ChevronDown aria-hidden /></button>
        </div>
      </form>
      <ul>
        {matches.slice(0, 500).map((match, index) => (
          <li key={keyOf(match)} className={index === current ? "current" : ""}>
            <label><input type="checkbox" aria-label={`Include ${match.text}, page ${match.page + 1}`} checked={!out.has(keyOf(match))} onChange={() => { const next = new Set(out); if (!next.delete(keyOf(match))) next.add(keyOf(match)); setOut(next); }} /></label>
            <button type="button" onClick={() => show(index)}><span>{match.before}<mark>{match.text}</mark>{match.after}</span><small>Page {match.page + 1}</small></button>
          </li>
        ))}
      </ul>
      <div className="panel-end">
        {done && <p role="status" className="note">{done}</p>}
        <button type="button" className="button primary" disabled={!chosen.length || busy || read < count} onClick={() => (redacting ? redact(chosen) : void replace(chosen))}>{redacting ? "Redact" : "Replace"} {chosen.length || ""}</button>
      </div>
    </aside>
  );
}
