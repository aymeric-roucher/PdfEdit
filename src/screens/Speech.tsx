import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { textOf, type TextBlock } from "../engine/edit-types";
import { languageOf } from "../smart/language";
import type { Tool } from "../types";
import type { OpenFile } from "../ui/useFiles";
import { NoText } from "./Ask";
import { areasOf } from "./editor/FindPanel";
import type { Editor } from "./editor/store";
import { OnePdf } from "./shared";
import { SidePage } from "./SidePage";
import { hasText, useTexts, wholeText } from "./texts";
import "./Speech.css";

interface Sentence { page: number; id: string; start: number; end: number; text: string }

function sentencesOf(editor: Editor, language: string): Sentence[] {
  const cutter = new Intl.Segmenter(language, { granularity: "sentence" });
  return [...editor.sizes.keys()].flatMap((page) => editor.texts(page).flatMap(([id, block]) => [...cutter.segment(textOf(block))]
    .map(({ segment, index }) => ({ page, id, start: index, end: index + segment.trimEnd().length, text: segment.trim() })).filter(({ text }) => /[\p{L}\d]/u.test(text))));
}

/** The voices of the device. The others send the text to a company, so they are left out. */
function useVoices(language: string): SpeechSynthesisVoice[] | null {
  const [all, setAll] = useState<SpeechSynthesisVoice[]>(() => speechSynthesis.getVoices());
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const read = () => setAll(speechSynthesis.getVoices());
    speechSynthesis.addEventListener("voiceschanged", read);
    const timer = setTimeout(() => setWaited(true), 2000);
    return () => { speechSynthesis.removeEventListener("voiceschanged", read); clearTimeout(timer); };
  }, []);
  const voices = all.filter(({ lang, localService }) => localService && lang.toLowerCase().startsWith(language));
  // First the voices of the person's country, or of the one that gave its name to the language, then the plain ones: the names in brackets are for fun.
  const rank = ({ lang, name }: SpeechSynthesisVoice) => (lang === navigator.language ? 4 : 0) + (lang.toLowerCase() === `${language}-${language}` ? 2 : 0) + (name.includes("(") ? 0 : 1);
  return voices.length || waited ? voices.sort((a, b) => rank(b) - rank(a)) : null;
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

function Player({ file, editor }: { file: OpenFile; editor: Editor }) {
  const language = useMemo(() => languageOf(wholeText(editor)), [editor]);
  const sentences = useMemo(() => sentencesOf(editor, language), [editor]);
  const voices = useVoices(language);
  const [chosen, setChosen] = useState("");
  const [speed, setSpeed] = useState(1);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [page, setPage] = useState<number | null>(null);
  const [problem, setProblem] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const voice = voices?.find(({ voiceURI }) => voiceURI === chosen) ?? voices?.[0];
  const now = sentences[at]!;

  // Each sentence is said apart, so that a change of voice, speed or place is heard at once.
  useEffect(() => {
    if (!playing || !voice) return;
    const words = Object.assign(new SpeechSynthesisUtterance(now.text), { voice, lang: voice.lang, rate: speed });
    let current = true;
    words.onend = () => { if (!current) return; if (at + 1 < sentences.length) setAt(at + 1); else { setPlaying(false); setAt(0); } };
    words.onerror = ({ error }) => { if (current) { setPlaying(false); setProblem(`The voice stopped: ${error}`); } };
    speechSynthesis.speak(words);
    return () => { current = false; speechSynthesis.cancel(); };
  }, [playing, at, speed, voice]);

  useEffect(() => {
    if (page !== null || matchMedia("(min-width: 861px)").matches) setPage(now.page);
    list.current!.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const marks = useMemo(() => areasOf(editor.object(now) as TextBlock, now.start, now.end), [now]);
  const go = (to: number) => setAt(Math.max(0, Math.min(sentences.length - 1, to)));
  return (
    <div className="beside">
      <div className="ask">
        <div className="player">
          <button type="button" className="icon" aria-label="Previous sentence" onClick={() => go(at - 1)}><SkipBack /></button>
          <button type="button" className="button primary large" disabled={!voice} onClick={() => { setProblem(""); setPlaying(!playing); }}>{playing ? <><Pause aria-hidden /> Pause</> : <><Play aria-hidden /> Listen</>}</button>
          <button type="button" className="icon" aria-label="Next sentence" onClick={() => go(at + 1)}><SkipForward /></button>
        </div>
        <div className="row center">
          <label className="wanted">Speed <select value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>{SPEEDS.map((one) => <option key={one} value={one}>{one}×</option>)}</select></label>
          {voices && voices.length > 1 && <label className="wanted">Voice <select value={voice?.voiceURI} onChange={(event) => setChosen(event.target.value)}>{voices.map(({ voiceURI, name }) => <option key={voiceURI} value={voiceURI}>{name}</option>)}</select></label>}
        </div>
        {voices?.length === 0 && <p role="alert" className="note">This device has no voice for the language of this PDF. You can add one in its settings, under accessibility or speech.</p>}
        {problem && <p role="alert" className="error">{problem}</p>}
        <div className="said" ref={list}>
          {sentences.map((sentence, index) => sentence.page === now.page && <button key={index} type="button" aria-current={index === at || undefined} onClick={() => setAt(index)}>{sentence.text}</button>)}
        </div>
      </div>
      <SidePage file={file} page={page} marks={page === now.page ? marks : []} onClose={() => setPage(null)} onPage={(next) => { const first = sentences.findIndex((sentence) => sentence.page >= next); setPage(next); if (first >= 0 && sentences[first]!.page === next) setAt(first); }} />
    </div>
  );
}

function Reading({ file }: { file: OpenFile }) {
  const editor = useTexts(file);
  if (!editor) return <p role="status" className="muted center-text">Reading {file.name}</p>;
  return hasText(editor) ? <Player file={file} editor={editor} /> : <NoText file={file} />;
}

export default function Speech({ tool }: { tool: Tool }) {
  return <OnePdf tool={tool}>{(file) => <Reading key={file.key} file={file} />}</OnePdf>;
}
