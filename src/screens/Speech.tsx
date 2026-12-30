import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { engine } from "../engine/client";
import type { Box } from "../engine/edit-types";
import { isForeign, languageName, languageOf, mainLanguage } from "../smart/language";
import { READ } from "../smart/models";
import { sentencesToSay, type Sentence } from "../smart/speech";
import type { Tool } from "../types";
import { useFailure } from "../ui/Boundary";
import { useShown } from "../ui/router";
import type { OpenFile } from "../ui/useFiles";
import { NoText } from "./Ask";
import { OnePdf } from "./shared";
import { SidePage } from "./SidePage";
import "./Speech.css";

/** The voices of the device. The others send the text to a company, so they are left out. */
function useVoices(): SpeechSynthesisVoice[] | null {
  const [all, setAll] = useState<SpeechSynthesisVoice[]>(() => speechSynthesis.getVoices());
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const read = () => setAll(speechSynthesis.getVoices());
    speechSynthesis.addEventListener("voiceschanged", read);
    const timer = setTimeout(() => setWaited(true), 2000);
    return () => { speechSynthesis.removeEventListener("voiceschanged", read); clearTimeout(timer); };
  }, []);
  return all.length || waited ? all.filter(({ localService }) => localService) : null;
}

/** The voices of a language: first those of the person's country, or of the one that gave its name to the language, then the plain ones, because the names in brackets are for fun. */
function voicesFor(voices: SpeechSynthesisVoice[], language: string): SpeechSynthesisVoice[] {
  const rank = ({ lang, name }: SpeechSynthesisVoice) => (lang === navigator.language ? 4 : 0) + (lang.toLowerCase() === `${language}-${language}` ? 2 : 0) + (name.includes("(") ? 0 : 1);
  return voices.filter(({ lang }) => lang.toLowerCase().startsWith(language)).sort((a, b) => rank(b) - rank(a));
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

function Player({ file, sentences }: { file: OpenFile; sentences: Sentence[] }) {
  const found = useMemo(() => mainLanguage([...new Set(sentences.map(({ paragraph }) => paragraph))]), [sentences]);
  const [language, setLanguage] = useState(found);
  const all = useVoices();
  const [chosen, setChosen] = useState("");
  const [speed, setSpeed] = useState(1);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false), shown = useShown();
  useEffect(() => { if (!shown) setPlaying(false); }, [shown]);
  const [page, setPage] = useState<number | null>(null);
  const [marks, setMarks] = useState<Box[]>([]);
  const [problem, setProblem] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const now = sentences[at]!;
  const voices = all && voicesFor(all, language), main = voices?.find(({ voiceURI }) => voiceURI === chosen) ?? voices?.[0];
  // A paragraph in another language gets a voice of its own.
  const voice = (all && isForeign(now.paragraph, language) && voicesFor(all, languageOf(now.paragraph, language))[0]) || main;
  const languages = READ.filter((code) => code === found || code === language || (all && voicesFor(all, code).length));

  // Each sentence is said apart, so that a change of voice, speed or place is heard at once.
  useEffect(() => {
    if (!playing || !voice) return;
    const words = Object.assign(new SpeechSynthesisUtterance(now.text), { voice, lang: voice.lang, rate: speed });
    let current = true;
    words.onend = () => { if (!current) return; if (at + 1 < sentences.length) setAt(at + 1); else { setPlaying(false); setAt(0); } };
    words.onerror = ({ error }) => { if (current) { setPlaying(false); setProblem(`The voice stopped: ${error}`); } };
    speechSynthesis.speak(words);
    return () => { current = false; speechSynthesis.cancel(); };
  }, [playing, at, speed, voice?.voiceURI]); // the browser may list the same voices anew

  useEffect(() => {
    if (page !== null || matchMedia("(min-width: 861px)").matches) setPage(now.parts[0]!.page);
    list.current!.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [at]);

  // The same words can be at several places of a page: those of this paragraph are marked, or all of it when a line cuts a word in a way that the search does not know.
  useEffect(() => {
    let alive = true;
    void Promise.all(now.parts.filter((part) => part.page === page).map(async ({ page: on, box: [left, top, right, bottom], text }) => {
      const places = await engine().find(file.key, on, text);
      return places.find(([[x0, y0, x1, y1]]) => { const x = (x0 + x1) / 2, y = (y0 + y1) / 2; return x > left - 2 && x < right + 2 && y > top - 2 && y < bottom + 2; }) ?? [[left, top, right, bottom] as const];
    })).then((boxes) => { if (alive) setMarks(boxes.flat().map(([left, top, right, bottom]) => ({ x: left, y: top, w: right - left, h: bottom - top }))); });
    return () => { alive = false; };
  }, [now, page]);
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
          <label className="wanted">Language <select value={language} onChange={(event) => { setChosen(""); setLanguage(event.target.value); }}>{languages.map((code) => <option key={code} value={code}>{languageName(code)}</option>)}</select></label>
          <label className="wanted">Speed <select value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>{SPEEDS.map((one) => <option key={one} value={one}>{one}×</option>)}</select></label>
          {voices && voices.length > 1 && <label className="wanted">Voice <select value={main?.voiceURI} onChange={(event) => setChosen(event.target.value)}>{voices.map(({ voiceURI, name }) => <option key={voiceURI} value={voiceURI}>{name}</option>)}</select></label>}
        </div>
        {voices?.length === 0 && <p role="alert" className="note">This device has no voice for this language. You can add one in its settings, under accessibility or speech.</p>}
        {problem && <p role="alert" className="error">{problem}</p>}
        <div className="said" ref={list}>
          {sentences.map((sentence, index) => sentence.parts[0]!.page === now.parts[0]!.page && <button key={index} type="button" aria-current={index === at || undefined} onClick={() => setAt(index)}>{sentence.text}</button>)}
        </div>
      </div>
      <SidePage file={file} page={page} marks={marks} onClose={() => setPage(null)} onPage={(next) => { const first = sentences.findIndex(({ parts }) => parts[0]!.page >= next); setPage(next); if (first >= 0 && sentences[first]!.parts[0]!.page === next) setAt(first); }} />
    </div>
  );
}

function Reading({ file }: { file: OpenFile }) {
  const [sentences, setSentences] = useState<Sentence[] | null>(null);
  const fail = useFailure();
  useEffect(() => { engine().paragraphs(file.key).then((paragraphs) => setSentences(sentencesToSay(paragraphs))).catch(fail); }, [file.key]);
  if (!sentences) return <p role="status" className="muted center-text">Reading {file.name}</p>;
  return sentences.length ? <Player file={file} sentences={sentences} /> : <NoText file={file} />;
}

export default function Speech({ tool }: { tool: Tool }) {
  return <OnePdf tool={tool}>{(file) => <Reading key={file.key} file={file} />}</OnePdf>;
}
