import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { checksum, isOther, luhn, type Kind } from "../../engine/edit-kinds";
import { areaOf, redactionOver, SOFT_HYPHEN, textOf, touches, type Box, type Corners, type EditorObject, type PageChanges, type Spot, type TextBlock } from "../../engine/edit-types";
import { countBefore, lettersIn, type Edit } from "../../engine/edit-follow";
import { say } from "../../ui/live";
import { useTold } from "./Bars";
import { escape, mayHold } from "./objects";
import { nameOfPlace, type Editor, type Place } from "./store";
import { follow, replaceIn, spansOf, wordsOf } from "./text";

const NINE_DIGITS = /(?:\d\D*){9}/;
/** What people hide the most. The engine finds it on the pages of the file, and these patterns in the paragraphs, also in what was typed since. */
const KINDS: [id: Kind, name: string, needs: RegExp, pattern: RegExp, sure?: (text: string) => boolean][] = [ // `needs` is in the letters of a page that has one
  ["email", "Email addresses", /@/, /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ["phone", "Phone numbers", NINE_DIGITS, /(?<![\w.,-])(?:\+|00)?\(?\d{1,4}\)?(?:[ .\-\u00a0\u202f]?\(?\d{1,4}\)?){2,6}(?![\w-])/g, (text) => { const digits = text.replace(/\D/g, ""); return digits.length >= 9 && digits.length <= 15 && (/^(\+|0|\()/.test(text) || /^\d{3}[ .-]\d{3}[ .-]\d{4}$/.test(text)) && !isOther(text) && !luhn(digits); }],
  ["card", "Card numbers", NINE_DIGITS, /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g, (text) => luhn(text.replace(/\D/g, ""))],
  ["iban", "Bank accounts (IBAN)", /[A-Z]{2}\d{2}/, /\b[A-Z]{2}\d{2}(?:[ \u00a0]?[A-Z0-9]{2,4}){3,8}\b/g, (text) => checksum(text.replace(/\s/g, ""))],
];

export interface Match extends Place {
  start: number; // in the text of the paragraph
  end: number;
  text: string;
  before: string;
  after: string;
  areas?: Box[]; // when it was read on the page, not in a paragraph
  bars?: Corners[]; // over them
  isKind?: boolean;
}

/** Where the letters of a part of a paragraph are, line by line. */
export function spotsOf(block: TextBlock, start: number, end: number): Spot[][] {
  const lines: Spot[][] = [], text = textOf(block);
  let at = 0, line = 0;
  for (const { text: letters, xs, right, line: own, style } of block.fragments) {
    while (line < own) { line++; if (/\s/.test(text[at] ?? "")) at++; } // the end of a line is a space in the text
    [...letters].forEach((letter, index) => {
      if (text[at] !== letter && letter === "-") return; // a word cut in two
      if (at >= start && at < end) (lines[own] ??= []).push({ from: xs[index]!, to: xs[index + 1] ?? right, baseline: block.baseline + own * block.leading, size: style.size, angle: block.angle });
      at += letter.length;
    });
  }
  return lines.filter((spots) => spots);
}

/** Where a part of the text of a paragraph is on the page. */
export function areasOf(block: TextBlock, start: number, end: number): Box[] {
  return spotsOf(block, start, end).flatMap((line) => [...Map.groupBy(line, ({ size }) => size).values()]).map((spots) => {
    const { baseline, size, angle } = spots[0]!, { x, y, w, h } = areaOf(Math.min(...spots.map(({ from }) => from)), Math.max(...spots.map(({ to }) => to)), baseline, size, angle);
    return angle ? { x, y, w, h } : { x, y: y + 0.08 * h, w, h: 0.9 * h };
  });
}

const listed = (pages: number[]): string => pages.length > 6 ? `${pages.slice(0, 6).join(", ")} and ${pages.length - 6} more` : pages.length > 1 ? `${pages.slice(0, -1).join(", ")} and ${pages.at(-1)}` : `${pages[0]}`;

/** Write other words at some places. Returns the letters that the fonts of the PDF do not have. */
export async function replaceMatches(editor: Editor, list: Pick<Match, "page" | "id" | "start" | "end">[], words: string): Promise<string> {
  const letters = new Set<string>(), groups = new Map([...Map.groupBy(list, nameOfPlace)].map(([name, group]) => {
    const { page, id } = group[0]!, before = wordsOf(editor.fonts, editor.object({ page, id }) as TextBlock), places: number[] = []; // without the hidden hyphens, as it was searched
    [...before].forEach((letter, index) => { if (letter !== SOFT_HYPHEN) places.push(index); });
    return [name, { page, id, before, ranges: group.sort((a, b) => a.start - b.start).map(({ start, end }): [number, number] => [places[start]!, places[end - 1]! + 1]), edits: new Array<Edit>() }];
  }));
  await editor.rework([...groups.values()], (block, place) => {
    const group = groups.get(nameOfPlace(place))!, { before, ranges } = group, now = wordsOf(editor.fonts, block);
    const found = ranges.map((range) => [range, follow(before, now, range)] as const).filter(([from, to]) => before.slice(...from) === now.slice(...to)).map(([, to]) => to); // not where one typed since
    group.edits = found.map(([start, end]) => ({ at: countBefore(now, start), removed: lettersIn(now.slice(start, end)).length, added: lettersIn(words).length, joined: 0 })).reverse();
    return { ...block, spans: replaceIn(spansOf(editor.fonts, block), found, words) };
  }, (place) => groups.get(nameOfPlace(place))!.edits);
  for (const place of groups.values()) {
    const block = editor.object(place);
    if (block?.kind !== "text") continue; // nothing is left of it
    for (const { style } of block.spans!) { const font = editor.fonts.ready.get(style.font)!; for (const letter of words) if (letter.trim() && !font.isAlike && !font.own.includes(letter)) letters.add(letter); }
  }
  return [...letters].join("");
}

/** What the engine reads on the pages for a query, as far as it is. */
const NOTHING: { count: number; found: Map<number, Match[]>; unsure: number[]; pictures: number[]; recognized: number[] } = { count: 0, found: new Map(), unsure: [], pictures: [], recognized: [] };

export function FindPanel({ editor, redacting }: { editor: Editor; redacting: boolean }) {
  const [query, setQuery] = useState(""), [words, setWords] = useState(""), [matchCase, setMatchCase] = useState(false), [kinds, setKinds] = useState<Kind[]>([]);
  const [out, setOut] = useState<Set<string>>(new Set()), [current, setCurrent] = useState(0), [done, setDone] = useState(""), [busy, setBusy] = useState(false);
  const [onPages, setOnPages] = useState(NOTHING);
  const written = useRef(new Map<string, { block: EditorObject | undefined; ranges: [number, number][] }>()); // what was just replaced, which is not offered again
  const input = useRef<HTMLInputElement>(null), count = editor.sizes.length, isAsked = query.trim() !== "" || kinds.length > 0;

  useEffect(() => input.current!.focus(), []);

  useEffect(() => {
    if (!isAsked) return;
    const needed = KINDS.filter(([id]) => kinds.includes(id)).map(([, , needs]) => needs), mayHave = (plain: string) => (query.trim() !== "" && mayHold(plain, query)) || needed.some((needs) => needs.test(plain));
    let alive = true;
    // One page at a time: nothing waits for a search that is no longer wanted.
    void (async () => {
      const all = new Map<number, Match[]>(), unsure: number[] = [], pictures: number[] = [], recognized: number[] = [];
      for (let page = 0, shown = performance.now(); page < count && alive; page++) {
        await editor.loadIf(page, mayHave);
        if (redacting) {
          const { found, isUnsure, isPicture, isRecognized } = await editor.find(page, query, kinds);
          if (isUnsure) unsure.push(page + 1);
          if (isPicture) pictures.push(page + 1);
          if (isRecognized) recognized.push(page + 1);
          all.set(page, found.map(({ word, text, areas, bars, isKind }): Match => {
            const at = Math.max(0, text.indexOf(word.trim()));
            return { page, id: `read ${word} ${Math.round(areas[0]!.x)} ${Math.round(areas[0]!.y)}`, start: 0, end: 0, text: word, before: text.slice(0, at), after: text.slice(at + word.trim().length), areas, bars, isKind };
          }));
        }
        if (!alive || (page < count - 1 && performance.now() - shown < 200)) continue;
        shown = performance.now();
        setOnPages({ count: page + 1, found: new Map(all), unsure: [...unsure], pictures: [...pictures], recognized: [...recognized] });
      }
    })();
    return () => { alive = false; setOnPages(NOTHING); };
  }, [editor, query, redacting, kinds]);

  // The pages that did not change since are not searched again.
  const known = useRef<{ key: string; pages: Map<number, { from: unknown[]; found: Match[] }> }>({ key: "", pages: new Map() });
  const all = useMemo(() => {
    const patterns = [...(query.trim() ? [new RegExp(escape(query.trim()).replace(/\s+/g, "\\s+"), matchCase ? "gu" : "giu")] : [])].map((pattern) => ({ pattern, sure: (_: string): boolean => true }));
    if (redacting) for (const [id, , , pattern, sure] of KINDS) if (kinds.includes(id)) patterns.push({ pattern, sure: sure ?? (() => true) });
    const letters = (text: string) => text.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, ""), key = JSON.stringify([query, matchCase, kinds]);
    if (known.current.key !== key) known.current = { key, pages: new Map() };

    function search(page: number): Match[] {
      const found: Match[] = [], changed = editor.changedOn(page), seen = (onPages.found.get(page) ?? []).filter(({ text, areas, isKind }) => (isKind || !matchCase || letters(text).includes(letters(query))) && !changed.some((box) => areas!.some((area) => touches(area, box))));
      for (const [id, block] of editor.texts(page)) {
        if (block.locked) continue;
        const text = textOf(block);
        for (const { pattern, sure } of patterns) for (const { index, 0: hit } of text.matchAll(pattern)) {
          if (!hit || !sure(hit) || found.some((other) => other.id === id && other.start < index + hit.length && index < other.end)) continue;
          const places = seen.length ? areasOf(block, index, index + hit.length) : [], known = seen.filter(({ areas }) => areas!.some((other) => places.some((area) => touches(area, other)))), [only] = known;
          if (known.length > 1 || (only && !(only.isKind && letters(hit).length > letters(only.text).length && letters(hit).includes(letters(only.text))))) continue; // read on the page already
          if (only) seen.splice(seen.indexOf(only), 1); // the longer of the two
          found.push({ page, id, start: index, end: index + hit.length, text: hit, before: text.slice(Math.max(0, index - 24), index), after: text.slice(index + hit.length, index + hit.length + 24) });
        }
      }
      return [...seen, ...found];
    }
    return Array.from({ length: patterns.length ? onPages.count : 0 }, (_, page) => {
      const from = [editor.changes.pages[page], editor.contents.get(page), onPages.found.get(page)], before = known.current.pages.get(page);
      if (before?.from.every((part, index) => part === from[index])) return before.found;
      const found = search(page);
      known.current.pages.set(page, { from, found });
      return found;
    }).flat();
  }, [onPages, query, matchCase, kinds, editor.changes, redacting]);
  const matches = all.filter((match) => { const last = written.current.get(nameOfPlace(match)); return last?.block !== editor.object(match) || !last?.ranges.some(([start, end]) => start <= match.start && match.end <= end); });
  const searched = isAsked ? onPages.count : count, keyOf = ({ page, id, start }: Match) => `${page} ${id} ${start}`, chosen = matches.filter((match) => !out.has(keyOf(match)));
  const pagesOf = (pages: number[]) => `page${pages.length === 1 ? "" : "s"} ${listed(pages)}`;
  const status = searched < count ? `Reading page ${searched + 1} of ${count}` : isAsked ? `${matches.length} found` : "";
  const unsure = onPages.unsure.length > 0 && `Some words of ${pagesOf(onPages.unsure)} cannot be read for certain: look at ${onPages.unsure.length === 1 ? "it" : "them"} yourself.`;
  const pictures = onPages.pictures.length > 0 && `Words inside the pictures of ${pagesOf(onPages.pictures)} cannot be found: cover them yourself, or use OCR PDF first.`;
  const recognized = onPages.recognized.length > 0 && `The words of ${pagesOf(onPages.recognized)} come from text recognition, which can miss words or misread a letter or a digit: look at ${onPages.recognized.length === 1 ? "it" : "them"} yourself.`;
  const other = redacting && kinds.some((kind) => kind !== "email") && "Numbers written in other ways, or cut between two columns or pages, are not found: look at the pages yourself.";
  const isRead = redacting && isAsked && searched === count;
  useEffect(() => { if (isRead) editor.unread = { warnings: [unsure, pictures, recognized].filter((note) => note !== false), notes: other ? [other] : [] }; }, [isRead, unsure, pictures, recognized, other]);
  // What was found is told once the person stops typing, even when it is the same as before.
  useEffect(() => {
    if (!isAsked || searched < count) return;
    const later = setTimeout(() => say([`${status}.`, unsure, pictures, recognized, other].filter(Boolean).join(" ").replace(/\.$/, "")), 700);
    return () => clearTimeout(later);
  }, [query, matchCase, kinds, searched === count, status, unsure, pictures, recognized, other]);
  useTold(done);

  const areasIn = (match: Match): Box[] => match.areas ?? areasOf(editor.object(match) as TextBlock, match.start, match.end);

  function show(index: number): void {
    const match = matches[(index + matches.length) % matches.length];
    if (!match) return;
    setCurrent((index + matches.length) % matches.length);
    const [area] = areasIn(match);
    dispatchEvent(new CustomEvent("editor-show", { detail: { page: match.page, box: area } }));
  }

  /** The button that was pressed has nothing more to do. On a phone, the focus would open the keyboard. */
  const toFind = () => { if (editor.keys) input.current!.focus(); };

  async function replace(list: Match[]): Promise<void> {
    setBusy(true);
    const places = [...Map.groupBy(list, nameOfPlace)].map(([name, group]) => {
      const [first] = group, last = written.current.get(name), before = last?.block === editor.object(first!) ? last!.ranges : [];
      const moved = (at: number) => at + group.reduce((sum, { start, end }) => (start < at ? sum + words.length - (end - start) : sum), 0);
      return { name, first: first!, ranges: [...before.map(([start, end]): [number, number] => [moved(start), moved(end)]), ...group.map(({ start }): [number, number] => [moved(start), moved(start) + words.length])] };
    });
    const letters = await replaceMatches(editor, list, words);
    for (const { name, first, ranges } of places) written.current.set(name, { block: editor.object(first), ranges });
    setBusy(false);
    toFind();
    setDone(`${list.length} replaced.${letters ? ` This PDF does not have “${letters}”: a similar font draws it.` : ""}`);
  }

  function redact(list: Match[]): void {
    const pages: Record<number, PageChanges> = {};
    for (const match of list) pages[match.page] = { ...pages[match.page], [crypto.randomUUID()]: editor.held(match.page, { kind: "redact", ...(match.areas ? { areas: match.areas, bars: match.bars! } : redactionOver(spotsOf(editor.object(match) as TextBlock, match.start, match.end))), term: match.areas && !match.isKind ? query.trim() : match.text, texts: [], under: "", pictures: [] }) };
    editor.commit(pages);
    setOut(new Set([...out, ...list.map(keyOf)]));
    toFind();
    setDone(`${list.length} covered in black. Save the PDF to remove them from the file.`);
  }

  return (
    <aside className="find-panel" aria-label={redacting ? "Find and redact" : "Find and replace"}>
      <header><h2>{redacting ? "Find and redact" : "Find and replace"}</h2><button type="button" className="icon" aria-label="Close" onClick={() => editor.set({ panel: "" })}><X aria-hidden /></button></header>
      <form onSubmit={(event) => { event.preventDefault(); show(current + 1); }}>
        <input ref={input} type="text" aria-label="Find" placeholder="Find" value={query} onChange={(event) => { setQuery(event.target.value); written.current.clear(); setDone(""); setCurrent(0); }} />
        {!redacting && <input type="text" aria-label="Replace with" placeholder="Replace with" value={words} onChange={(event) => { setWords(event.target.value); written.current.clear(); setDone(""); }} />}
        {redacting && <details className="kinds"><summary><ChevronDown aria-hidden /> Other things to find{kinds.length > 0 && ` (${kinds.length} chosen)`}</summary>{KINDS.map(([id, name]) => <label key={id} className="ticked"><input type="checkbox" checked={kinds.includes(id)} onChange={(event) => { setKinds(event.target.checked ? [...kinds, id] : kinds.filter((other) => other !== id)); setDone(""); }} /> {name}</label>)}</details>}
        <label className="ticked"><input type="checkbox" checked={matchCase} onChange={(event) => setMatchCase(event.target.checked)} /> Same capital letters</label>
        <div className="row found">
          <span className="status">{status}</span>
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
      {unsure && <p className="unsure note">{unsure}</p>}
      {pictures && <p className="pictures note">{pictures}</p>}
      {recognized && <p className="recognized note">{recognized}</p>}
      <div className="panel-end">
        {other && <p className="other">{other}</p>}
        {done && <p className="note">{done}</p>}
        <button type="button" className="button primary" disabled={!chosen.length || busy || searched < count} onClick={() => (redacting ? redact(chosen) : void replace(chosen))}>{redacting ? "Redact" : "Replace"} {chosen.length || ""}</button>
      </div>
    </aside>
  );
}
