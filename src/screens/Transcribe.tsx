import * as Comlink from "comlink";
import { Download, Mic, RotateCcw, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { languageName } from "../smart/language";
import { LISTENERS } from "../smart/models";
import { cutSound, paragraphsFrom, RATE, shortClock, soundOf, subtitles } from "../smart/sound";
import type { Heard } from "../smart/worker";
import type { InputFile, Tool } from "../types";
import { DropZone } from "../ui/DropZone";
import { save } from "../ui/files";
import { CopyButton, toPdf } from "./Ask";
import { WithModel, type Loaded } from "./Model";
import { asTold } from "../ui/live";
import { Problem } from "../ui/Problem";
import "./Transcribe.css";

const LANGUAGES = ["en", "fr", "es", "de", "it", "pt", "nl", "sv", "pl", "cs", "ru", "uk", "tr", "ar", "hi", "zh", "ja", "ko"];

function Recorder({ onRecorded }: { onRecorded: (file: InputFile) => void }) {
  const [recorder, setRecorder] = useState<MediaRecorder | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (!recorder) return;
    const timer = setInterval(() => setSeconds((sum) => sum + 1), 1000);
    return () => { clearInterval(timer); for (const track of recorder.stream.getTracks()) track.stop(); };
  }, [recorder]);

  async function start(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((error: DOMException) => { setProblem(error.name === "NotFoundError" ? "No microphone was found." : "The browser did not allow the microphone."); return null; });
    if (!stream) return;
    const made = new MediaRecorder(stream), parts: Blob[] = [];
    made.ondataavailable = ({ data }) => parts.push(data);
    made.onstop = async () => { setRecorder(null); onRecorded({ name: "recording.webm", bytes: new Uint8Array(await new Blob(parts).arrayBuffer()) }); };
    made.start();
    setSeconds(0);
    setProblem("");
    setRecorder(made);
  }
  return (
    <div className="recorder">
      {recorder ? <button type="button" className="button primary large" onClick={() => recorder.stop()}><Square aria-hidden /> Stop, {shortClock(seconds)}</button> : <button type="button" className="button large" onClick={() => void start()}><Mic aria-hidden /> Record</button>}
      {problem && <p role="alert" className="error">{problem}</p>}
    </div>
  );
}

function Hearing({ file, loaded: { api }, onAgain }: { file: InputFile; loaded: Loaded; onAgain: () => void }) {
  const [heard, setHeard] = useState<Heard[]>([]);
  const [asked, setAsked] = useState(""); // nothing to let the model find the language
  const [language, setLanguage] = useState("");
  const [share, setShare] = useState(0);
  const [length, setLength] = useState(0);
  const [state, setState] = useState<"working" | "done" | "unreadable">("working"), [problem, setProblem] = useState(""), [tries, setTries] = useState(0);
  const [url, setUrl] = useState("");
  const player = useRef<HTMLAudioElement>(null);
  const name = file.name.replace(/\.[^.]+$/, "");

  useEffect(() => {
    const made = URL.createObjectURL(new Blob([file.bytes as BlobPart]));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);

  useEffect(() => {
    let alive = true, until = 0;
    (async () => {
      setProblem(""); setHeard([]); setShare(0); setState("working");
      const sound = await soundOf(file.bytes).catch((error: DOMException) => { if (error.name !== "EncodingError") throw error; return null; });
      if (!alive) return;
      if (!sound) { setState("unreadable"); return; }
      setLength(sound.length / RATE);
      const pieces = cutSound(sound), first = pieces[0];
      const spoken = asked || (first ? await api.hearLanguage(sound.slice(first.start, first.end)) : "en");
      if (!alive) return;
      setLanguage(spoken);
      for (const { start, end } of pieces) {
        const found = await api.hear(sound.slice(start, end), spoken);
        if (!alive) return;
        setHeard((all) => [...all, ...found.map(({ from, to, text }) => ({ text, from: from + start / RATE, to: to + start / RATE }))]);
        setShare(end / sound.length);
        until = end / RATE;
      }
      setState("done");
    })().catch((error: Error) => {
      if (!alive) return;
      setProblem(until ? `The transcription stopped at ${shortClock(until)}: ${error.message}. What comes after is missing below.` : `The transcription stopped: ${error.message}`);
      setState("done");
      throw asTold(error);
    });
    return () => { alive = false; };
  }, [file, asked, tries]);

  if (state === "unreadable") return <div className="model"><p role="alert" className="error">This browser cannot read the sound of {file.name}.</p><button type="button" className="button" onClick={onAgain}>Choose another file</button></div>;
  const paragraphs = paragraphsFrom(heard), text = paragraphs.map((one) => one.text).join("\n\n");
  const encoded = (content: string) => new TextEncoder().encode(content);
  return (
    <section className="ask transcript">
      <div className="row"><b>{file.name}</b><button type="button" className="button quiet" onClick={onAgain}><RotateCcw aria-hidden /> Another recording</button></div>
      {url && <audio ref={player} controls src={url} />}
      <label className="wanted">Language <select value={asked} onChange={(event) => setAsked(event.target.value)}><option value="">{language && !asked ? `Found: ${languageName(language)}` : "Find it"}</option>{LANGUAGES.map((code) => <option key={code} value={code}>{languageName(code)}</option>)}</select></label>
      {state === "working" && <div className="progress" role="status"><progress value={share || undefined} max={1} /><span>{share ? `${shortClock(share * length)} of ${shortClock(length)}` : "Listening"}</span></div>}
      {problem && <Problem text={problem}><button type="button" className="button" onClick={() => setTries(tries + 1)}>Try again</button></Problem>}
      {state === "done" && !problem && !heard.length && <p role="status" className="note">No words were heard in this recording.</p>}
      {state === "done" && heard.length > 0 && (
        <div className="row">
          <CopyButton text={text} />
          <button type="button" className="button" onClick={() => save({ name: `${name}.txt`, bytes: encoded(text), type: "text/plain" })}><Download aria-hidden /> Text</button>
          <button type="button" className="button" onClick={async () => save(await toPdf(name, `# ${name}\n\n${text}`))}><Download aria-hidden /> PDF</button>
          <button type="button" className="button" onClick={() => save({ name: `${name}.srt`, bytes: encoded(subtitles(heard)), type: "application/x-subrip" })}><Download aria-hidden /> Subtitles</button>
        </div>
      )}
      <div className="heard" aria-live="polite">{paragraphs.map(({ from, text: words }) => <p key={from}><button type="button" className="to-page" aria-label={`Listen from ${shortClock(from)}`} onClick={() => { player.current!.currentTime = from; void player.current!.play(); }}>{shortClock(from)}</button> {words}</p>)}</div>
      {heard.length > 0 && <small className="reminder">Names and figures can be misheard. Check them.</small>}
    </section>
  );
}

export default function Transcribe({ tool }: { tool: Tool }) {
  const [file, setFile] = useState<InputFile | null>(null);
  return (
    <>
      {!file && <><DropZone accept={tool.accept} multiple={false} onFiles={([first]) => setFile(first!)} /><Recorder onRecorded={setFile} /></>}
      {file && <WithModel models={LISTENERS} load={(api, model, report) => api.loadListener(model, Comlink.proxy(report))}>{(loaded) => <Hearing file={file} loaded={loaded} onAgain={() => setFile(null)} />}</WithModel>}
    </>
  );
}
