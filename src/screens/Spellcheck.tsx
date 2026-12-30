import { Check, Download, EyeOff, Undo2 } from "lucide-react";
import type { Hunspell } from "hunspell-wasm";
import { useEffect, useMemo, useState } from "react";
import { textOf, type TextBlock } from "../engine/edit-types";
import { isForeign, languageName, mainLanguage } from "../smart/language";
import { around, DICTIONARIES, loadDictionary, mistakesIn } from "../smart/spelling";
import type { Tool } from "../types";
import { known } from "../ui/Boundary";
import { asTold } from "../ui/live";
import { Problem } from "../ui/Problem";
import { ResultView } from "../ui/ResultView";
import { mayGoOn, startAgain, useResult } from "../ui/router";
import type { OpenFile } from "../ui/useFiles";
import { NoText } from "./Ask";
import { areasOf, replaceMatches } from "./editor/FindPanel";
import type { Editor } from "./editor/store";
import { notSaved, OnePdf } from "./shared";
import { SidePage } from "./SidePage";
import { hasText, useTexts, useVersion, allTexts } from "./texts";
import "./Spellcheck.css";

interface Found { page: number; id: string; start: number; end: number; context: [before: string, after: string] }
interface Word { word: string; name: boolean; places: Found[] }

function wordsOf(editor: Editor, dictionary: Hunspell, language: string): { words: Word[]; foreign: number } {
  const words = new Map<string, Word>();
  let foreign = 0; // paragraphs in another language
  for (const page of editor.sizes.keys()) for (const [id, block] of editor.texts(page)) {
    if (block.locked) continue;
    const text = textOf(block);
    if (isForeign(text, language.slice(0, 2))) { foreign++; continue; }
    for (const { word, name, start, end } of mistakesIn(text, dictionary)) {
      if (!words.has(word)) words.set(word, { word, name: true, places: [] });
      const known = words.get(word)!;
      known.name &&= name;
      known.places.push({ page, id, start, end, context: around(text, start, end) });
    }
  }
  return { words: [...words.values()], foreign };
}

/** A word to look at, with what it could be. */
function Row({ dictionary, item: { word, places }, isFixing, onSee, onIgnore, onReplace }: { dictionary: Hunspell; item: Word; isFixing: boolean; onSee: (place: Found) => void; onIgnore: () => void; onReplace: (by: string) => void }) {
  const [own, setOwn] = useState("");
  const [at, setAt] = useState(0);
  const suggestions = useMemo(() => dictionary.getSpellingSuggestions(word.replaceAll("’", "'")).slice(0, 4), [word]);
  const place = places[at % places.length]!;
  return (
    <li className="mistake">
      <button type="button" className="excerpt" onClick={() => { onSee(place); setAt(at + 1); }}><span>{place.context[0]}<mark>{word}</mark>{place.context[1]}</span><small>Page {place.page + 1}{places.length > 1 && `, ${places.length} times`}</small></button>
      <div className="row">
        {suggestions.map((one) => <button key={one} type="button" className="button" disabled={isFixing} onClick={() => onReplace(one)}>{one}</button>)}
        <form className="own" onSubmit={(event) => { event.preventDefault(); if (own.trim() && !isFixing) onReplace(own.trim()); }}><input type="text" aria-label={`Write ${word} otherwise`} placeholder="Other" value={own} onChange={(event) => setOwn(event.target.value)} />{own.trim() && <button className="icon" aria-label="Replace" disabled={isFixing}><Check /></button>}</form>
        <button type="button" className="button quiet" aria-label={`Ignore ${word}`} onClick={onIgnore}><EyeOff aria-hidden /> Ignore</button>
      </div>
    </li>
  );
}

const NO_DICTIONARY = "The dictionary could not be loaded. Check your connection, then try again.";
const SHOWN = 60; // finding suggestions takes time

function Checking({ file, editor }: { file: OpenFile; editor: Editor }) {
  const version = useVersion(editor);
  const [language, setLanguage] = useState(() => {
    const guessed = mainLanguage(allTexts(editor));
    return DICTIONARIES.includes(guessed) ? guessed : /^en-(?!US)/.test(navigator.language) ? "en-GB" : "en-US";
  });
  const [loaded, setLoaded] = useState<{ language: string; dictionary: Hunspell } | null>(null);
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const [place, setPlace] = useState<Found | null>(null);
  const [page, setPage] = useState<number | null>(null);
  const [problem, setProblem] = useState(""), [tries, setTries] = useState(0);
  const [saving, setSaving] = useState(false), [isFixing, setFixing] = useState(false), [result, setResult] = useResult();
  const dictionary = loaded?.language === language ? loaded.dictionary : null;
  useEffect(() => {
    let alive = true;
    setProblem("");
    loadDictionary(language).then((made) => { if (alive) setLoaded({ language, dictionary: made }); }, () => { if (alive) setProblem(NO_DICTIONARY); });
    return () => { alive = false; };
  }, [language, tries]);
  useEffect(() => () => loaded?.dictionary.dispose(), [loaded]);

  const { words, foreign } = useMemo(() => (dictionary ? wordsOf(editor, dictionary, language) : { words: [], foreign: 0 }), [dictionary, editor.changes]);
  const left = words.filter(({ word }) => !ignored.has(word)), sure = left.filter(({ name }) => !name), names = left.filter(({ name }) => name);
  const marks = useMemo(() => { const block = place && editor.object(place); return block?.kind === "text" && place!.page === (page ?? 0) ? areasOf(block as TextBlock, place!.start, place!.end) : []; }, [place, page, version]);

  /** One correction at a time: each one reads the paragraph that the one before has written. */
  async function replace(places: Found[], by: string): Promise<void> {
    setPlace(null);
    setFixing(true);
    await replaceMatches(editor, places, by).finally(() => setFixing(false));
  }
  async function download(): Promise<void> {
    if (!mayGoOn()) return;
    setSaving(true);
    setProblem("");
    await editor.save().then(({ bytes, ...said }) => {
      setResult({ files: [{ name: file.name.replace(/(\.pdf)?$/i, "-corrected.pdf"), bytes, type: "application/pdf" }], ...said, page: editor.changedPage });
    }).catch((error: Error) => {
      setProblem(notSaved(error));
      if (known(error) === null) throw asTold(error);
    }).finally(() => setSaving(false));
  }
  const list = (items: Word[]) => <ul className="mistakes">{items.slice(0, SHOWN).map((item) => <Row key={item.word} dictionary={dictionary!} item={item} isFixing={isFixing} onSee={(seen) => { setPlace(seen); setPage(seen.page); }} onIgnore={() => setIgnored(new Set([...ignored, item.word]))} onReplace={(by) => void replace(item.places, by)} />)}</ul>;
  if (result) return <ResultView result={result} onAgain={startAgain} />;
  return (
    <div className="beside">
      <div className="ask">
        <div className="row"><label className="wanted">Language <select value={language} onChange={(event) => { setPlace(null); setLanguage(event.target.value); }}>{DICTIONARIES.map((code) => <option key={code} value={code}>{languageName(code)}</option>)}</select></label>
          {editor.canUndo && <><button type="button" className="button" disabled={isFixing} onClick={() => editor.undo()}><Undo2 aria-hidden /> Undo</button><button type="button" className="button primary" disabled={saving || isFixing} onClick={() => void download()}><Download aria-hidden /> {saving ? "Saving" : "Save PDF"}</button></>}</div>
        {problem && <Problem text={problem}>{problem === NO_DICTIONARY && <button type="button" className="button" onClick={() => setTries(tries + 1)}>Try again</button>}</Problem>}
        {!problem && editor.notice && <Problem text={editor.notice} />}
        {problem === NO_DICTIONARY ? null : !dictionary ? <p role="status" className="muted">Loading the dictionary</p> : <p role="status"><b>{sure.length ? `${sure.length} word${sure.length > 1 ? "s" : ""} to check` : "No spelling mistake found"}</b></p>}
        {dictionary && list(sure)}
        {sure.length > SHOWN && <p className="muted">The first {SHOWN} are shown. The others follow as you go.</p>}
        {names.length > 0 && <details className="unknown-names"><summary>{names.length} unknown name{names.length > 1 ? "s" : ""}</summary>{list(names)}</details>}
        {foreign > 0 && <p className="muted">{foreign === 1 ? "1 paragraph is" : `${foreign} paragraphs are`} in another language, and not checked. Change the language above to check {foreign === 1 ? "it" : "them"}.</p>}
        <small>This finds words that are not in the dictionary, not grammar mistakes.</small>
      </div>
      <SidePage file={file} page={page} onPage={(next) => { setPlace(null); setPage(next); }} onClose={() => setPage(null)} marks={marks} editor={editor} />
    </div>
  );
}

function Reading({ file }: { file: OpenFile }) {
  const editor = useTexts(file);
  if (!editor) return <p role="status" className="muted center-text">Reading {file.name}</p>;
  return hasText(editor) ? <Checking file={file} editor={editor} /> : <NoText file={file} />;
}

export default function Spellcheck({ tool }: { tool: Tool }) {
  return <OnePdf tool={tool}>{(file) => <Reading key={file.key} file={file} />}</OnePdf>;
}
