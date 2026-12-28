import * as Comlink from "comlink";
import { Copy, Download, RotateCcw, Send, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { engine, runTool } from "../engine/client";
import { stopFlag } from "../smart/client";
import { languageName, languageOf } from "../smart/language";
import { alone, WRITERS } from "../smart/models";
import { partsOf, passagesOf, relevant, searcher, type Passage } from "../smart/passages";
import { askMessages, finished, mapMessages, pointsMessages, readMap, wholeMessages, type Idea } from "../smart/study";
import { agrees, blanksOf, checkMessages, worded, wordingMessages, type Question } from "../smart/quiz";
import type { Message } from "../smart/worker";
import type { OutputFile, Tool } from "../types";
import { save } from "../ui/files";
import { go } from "../ui/router";
import type { OpenFile } from "../ui/useFiles";
import { MindMap } from "./MindMap";
import { WithModel, type Loaded } from "./Model";
import { OnePdf } from "./shared";
import { SidePage } from "./SidePage";
import "./Ask.css";

const MODES = [["chat", "Ask"], ["summary", "Summary"], ["quiz", "Quiz"], ["map", "Mind map"]] as const;
type Mode = (typeof MODES)[number][0];

/** What the four ways of working share: the document, and one model that does one thing at a time. */
interface Desk {
  name: string;
  passages: Passage[];
  language: string; // of the document
  room: number; // letters that the model reads well at once
  busy: Mode | null;
  write: (messages: Message[], longest: number, onText?: (soFar: string) => void) => Promise<string>;
  work: (mode: Mode, job: () => Promise<void>) => void;
  stopped: () => boolean;
  onPage: (page: number) => void; // from 1
}

export const toPdf = async (name: string, markdown: string): Promise<OutputFile> =>
  (await runTool("markdown-to-pdf", [{ name: `${name}.md`, bytes: new TextEncoder().encode(markdown) }], {}, () => {}, new AbortController().signal)).files[0]!;

function PageLink({ page, onPage }: { page: number; onPage: (page: number) => void }) {
  return <button type="button" className="page-link" onClick={() => onPage(page)}>page {page}</button>;
}

const CITATION = /\[\s*(?:pages?|pp?|S|стр)\.?\s*(\d+(?:\s*[,;-]\s*(?:pp?\.\s*)?\d+)*)\s*\]/gi;

/** Text written by a model: paragraphs, points, bold, and pages that open. */
function Written({ text, pages, onPage }: { text: string; pages?: Set<number>; onPage: (page: number) => void }) {
  const inline = (line: string): ReactNode[] => line.split(/(\*\*[^*]+\*\*|\[[^\]]{1,30}\])/).map((piece, index) => {
    if (piece.startsWith("**")) return <b key={index}>{piece.slice(2, -2)}</b>;
    const cited = [...piece.matchAll(CITATION)][0];
    if (!cited) return piece;
    // A page that the model was not given is not a source.
    return cited[1]!.match(/\d+/g)!.map(Number).filter((page) => pages?.has(page)).map((page) => <PageLink key={`${index}-${page}`} page={page} onPage={onPage} />);
  });
  const groups: { points: boolean; lines: string[] }[] = [];
  for (const line of text.split("\n").filter((one) => one.trim())) {
    const points = /^\s*([-*•]|\d+[.)])\s/.test(line);
    if (groups.at(-1)?.points !== points) groups.push({ points, lines: [] });
    groups.at(-1)!.lines.push(line.replace(/^\s*([-*•]|\d+[.)]|#+)\s*/, ""));
  }
  return <div className="written">{groups.map(({ points, lines }, index) => (points ? <ul key={index}>{lines.map((line, at) => <li key={at}>{inline(line)}</li>)}</ul> : lines.map((line, at) => <p key={`${index}-${at}`}>{inline(line)}</p>)))}</div>;
}

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return <button type="button" className="button" onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); }}><Copy aria-hidden /> {copied ? "Copied" : "Copy"}</button>;
}

interface Exchange { question: string; answer: string; done: boolean; sources: number[]; read: Set<number> }

function Chat({ desk }: { desk: Desk }) {
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [question, setQuestion] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const change = (values: Partial<Exchange>) => setExchanges((all) => all.with(-1, { ...all.at(-1)!, ...values }));
  useEffect(() => { if (exchanges.length) end.current!.scrollIntoView({ block: "nearest" }); }, [exchanges]);

  const ask = (asked: string) => desk.work("chat", async () => {
    setQuestion("");
    setExchanges((all) => [...all, { question: asked, answer: "", done: false, sources: [], read: new Set() }]);
    const language = languageOf(asked, desk.language);
    // A question in another language than the document finds nothing there, so it is translated first.
    const sought = language === desk.language ? asked : `${asked} ${await desk.write([{ role: "user", content: `Translate this question into ${languageName(desk.language)}. Write only the translation.\n\n${asked}` }], 80)}`;
    const history = exchanges.filter(({ done, answer }) => done && answer).slice(-2);
    const passages = relevant(desk.passages, [history.at(-1)?.question, sought].filter(Boolean).join(" "), desk.room);
    const read = new Set(passages.map(({ page }) => page));
    change({ read });
    const said = await desk.write(askMessages(passages, history, asked, languageName(language)), 500, (soFar) => change({ answer: soFar }));
    const answer = said.replace(/\s*\[[^\]\d]+\]$/, ""); // "[N/A]" where a page would be
    const cited = [...answer.matchAll(CITATION)].flatMap((match) => match[1]!.match(/\d+/g)!.map(Number)).filter((page) => read.has(page));
    // An answer without a page gets the ones that say the same.
    const closest = searcher(passages)(answer).slice(0, 2).map(({ passage }) => passage.page);
    change({ answer, done: true, sources: cited.length ? [] : [...new Set(closest)] });
  });

  return (
    <section className="chat-list">
      {!exchanges.length && <div className="starters">{["What is this document about?", "What are the important dates and figures?", "What does it ask me to do?"].map((one) => <button key={one} type="button" className="button" disabled={desk.busy !== null} onClick={() => ask(one)}>{one}</button>)}</div>}
      {exchanges.map(({ question: asked, answer, done, sources, read }, index) => (
        <article key={index}>
          <p className="asked">{asked}</p>
          {answer ? <Written text={answer} pages={read} onPage={desk.onPage} /> : <p role="status" className="muted">Reading the document</p>}
          {done && sources.length > 0 && <p className="muted">Closest passages: {sources.map((page) => <PageLink key={page} page={page} onPage={desk.onPage} />)}</p>}
        </article>
      ))}
      <div ref={end} />
      <form className="ask-bar" onSubmit={(event) => { event.preventDefault(); if (question.trim()) ask(question.trim()); }}>
        <input type="text" aria-label="Your question" placeholder="Ask about this PDF" value={question} onChange={(event) => setQuestion(event.target.value)} />
        <button className="button primary" aria-label="Send" disabled={desk.busy !== null || !question.trim()}><Send aria-hidden /></button>
      </form>
    </section>
  );
}

interface Notes { from: number; to: number; text: string }

/** What a long document says, part by part. A short one is read at once. */
async function takeNotes(desk: Desk, onNotes: (notes: Notes[], count: number) => void): Promise<string> {
  const parts = partsOf(desk.passages, desk.room);
  if (parts.length === 1) return parts[0]!.map(({ text }) => text).join("\n");
  const notes: Notes[] = [];
  onNotes(notes, parts.length);
  for (const part of parts) {
    const text = finished(await desk.write(pointsMessages(part, languageName(desk.language), "4"), 300));
    if (desk.stopped()) return "";
    notes.push({ from: part[0]!.page, to: part.at(-1)!.page, text });
    onNotes([...notes], parts.length);
  }
  // The notes of a very long document are themselves too long, so they are shortened until they can be read at once.
  let texts = notes.map(({ text }) => text);
  while (texts.join("\n").length > desk.room && !desk.stopped()) {
    const groups = partsOf(texts.map((text, page) => ({ page, text })), desk.room);
    if (groups.length === texts.length) break;
    const shorter: string[] = [];
    for (const group of groups) shorter.push(await desk.write(pointsMessages(group, languageName(desk.language), "5"), 350));
    texts = shorter;
  }
  return texts.join("\n").slice(0, desk.room * 1.5);
}

function NotesProgress({ notes, count }: { notes: Notes[]; count: number }) {
  const times = useRef<number[]>([]);
  if (times.current.length <= notes.length) times.current.push(performance.now());
  const [first, last] = [times.current[0]!, times.current.at(-1)!];
  const minutes = Math.ceil((((last - first) / (notes.length || 1)) * (count - notes.length)) / 60_000);
  return <div className="progress" role="status"><progress value={notes.length / count} max={1} /><span>{notes.length} of {count} parts read{notes.length > 0 && notes.length < count && `, about ${minutes} minute${minutes > 1 ? "s" : ""} left`}</span></div>;
}

function Summary({ desk }: { desk: Desk }) {
  const [notes, setNotes] = useState<Notes[]>([]);
  const [count, setCount] = useState(0);
  const [text, setText] = useState("");
  const [done, setDone] = useState(false);
  const mine = desk.busy === "summary";
  const start = () => desk.work("summary", async () => {
    setNotes([]); setCount(0); setText(""); setDone(false);
    const source = await takeNotes(desk, (all, total) => { setNotes(all); setCount(total); });
    if (desk.stopped()) return;
    setText(finished(await desk.write(wholeMessages(source, languageName(desk.language)), 500, setText)));
    setDone(true);
  });
  const written = [text, ...notes.map((note) => `## ${note.from === note.to ? `Page ${note.from}` : `Pages ${note.from} to ${note.to}`}\n\n${note.text}`)].filter(Boolean).join("\n\n");
  if (!mine && !text && !notes.length) return <Start label="Summarize" busy={desk.busy !== null} onStart={start}>The main points, then the detail of each part when the document is long.</Start>;
  return (
    <section className="study">
      {mine && !text && (count ? <NotesProgress notes={notes} count={count} /> : <p role="status" className="muted">Reading the document</p>)}
      {text && <Written text={text} onPage={desk.onPage} />}
      {done && <div className="row"><CopyButton text={written} /><button type="button" className="button" onClick={async () => save(await toPdf(`${desk.name}-summary`, `# ${desk.name}\n\n${written}`))}><Download aria-hidden /> PDF</button><Again busy={desk.busy !== null} onClick={start} /></div>}
      {notes.map((note) => <article key={note.from + note.text}><h3><button type="button" className="page-link" onClick={() => desk.onPage(note.from)}>{note.from === note.to ? `Page ${note.from}` : `Pages ${note.from} to ${note.to}`}</button></h3><Written text={note.text} onPage={desk.onPage} /></article>)}
    </section>
  );
}

const Again = ({ busy, onClick }: { busy: boolean; onClick: () => void }) => <button type="button" className="button quiet" disabled={busy} onClick={onClick}><RotateCcw aria-hidden /> Again</button>;

function Start({ label, busy, onStart, children }: { label: string; busy: boolean; onStart: () => void; children: ReactNode }) {
  return <section className="start"><p className="muted">{children}</p><button type="button" className="button primary large" disabled={busy} onClick={onStart}>{label}</button></section>;
}

function quizText(name: string, questions: Question[]): string {
  const letters = "ABCD";
  return [
    `# ${name}`, ...questions.map(({ question, choices }, index) => `**${index + 1}. ${question}**\n\n${choices.map((choice, at) => `- ${letters[at]}. ${choice}`).join("\n")}`),
    "## Answers", ...questions.map(({ choices, answer, quote, page }, index) => `${index + 1}. **${letters[answer]}. ${choices[answer]}** (page ${page}): ${quote}`),
  ].join("\n\n");
}

function Quiz({ desk }: { desk: Desk }) {
  const [wanted, setWanted] = useState(8);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [given, setGiven] = useState<Record<number, number>>({});
  const [cards, setCards] = useState(false);
  const [short, setShort] = useState(false);
  const mine = desk.busy === "quiz";
  const start = () => desk.work("quiz", async () => {
    setQuestions([]); setGiven({}); setShort(false);
    const kept: Question[] = [];
    for (const blank of blanksOf(desk.passages, desk.language, wanted)) {
      if (desk.stopped()) break;
      const question = worded(await desk.write(wordingMessages(blank, languageName(desk.language)), 80), blank, desk.language);
      // The model must find the answer of its own question. Otherwise the sentence is shown with a blank.
      const good = question && agrees(await desk.write(checkMessages(question, blank.quote), 40), blank);
      kept.push(good ? { ...blank, question } : blank);
      setQuestions([...kept]);
    }
    setShort(kept.length < wanted && !desk.stopped());
  });
  if (!mine && !questions.length) {
    return (
      <Start label="Create the quiz" busy={desk.busy !== null} onStart={start}>
        {short ? "This text has too few facts for a quiz. " : "Questions on the figures, names and words of the document, also as flashcards. "}
        <label className="wanted">Questions <select value={wanted} onChange={(event) => setWanted(Number(event.target.value))}>{[5, 8, 12, 20].map((count) => <option key={count}>{count}</option>)}</select></label>
      </Start>
    );
  }
  const right = questions.filter(({ answer }, index) => given[index] === answer).length;
  return (
    <section className="study">
      {mine && <div className="progress" role="status"><progress value={questions.length / wanted} max={1} /><span>{questions.length} of {wanted} questions ready</span></div>}
      {short && <p className="muted">The text only gave {questions.length} question{questions.length > 1 ? "s" : ""}.</p>}
      <div className="row"><nav className="segments" aria-label="Show as"><button type="button" aria-pressed={!cards} onClick={() => setCards(false)}>Quiz</button><button type="button" aria-pressed={cards} onClick={() => setCards(true)}>Flashcards</button></nav>
        {!mine && <><button type="button" className="button" onClick={async () => save(await toPdf(`${desk.name}-quiz`, quizText(desk.name, questions)))}><Download aria-hidden /> PDF</button><Again busy={desk.busy !== null} onClick={start} /></>}</div>
      {cards ? <Cards questions={questions} onPage={desk.onPage} /> : (
        <ol className="questions">
          {questions.map(({ question, choices, answer, quote, page }, index) => (
            <li key={index}><fieldset><legend>{index + 1}. {question}</legend>
              {choices.map((choice, at) => {
                const chosen = given[index], state = chosen === undefined ? "" : at === answer ? "right" : at === chosen ? "wrong" : "";
                return <button key={at} type="button" className={`choice ${state}`} disabled={chosen !== undefined} onClick={() => setGiven({ ...given, [index]: at })}><span>{choice}</span>{state === "right" && <small>Right answer</small>}{state === "wrong" && <small>Your answer</small>}</button>;
              })}
              {given[index] !== undefined && <p className="muted">"{quote}" <PageLink page={page} onPage={desk.onPage} /></p>}
            </fieldset></li>
          ))}
        </ol>
      )}
      {!cards && Object.keys(given).length > 0 && <p role="status"><b>{right} right out of {Object.keys(given).length}</b></p>}
    </section>
  );
}

function Cards({ questions, onPage }: { questions: Question[]; onPage: (page: number) => void }) {
  const [at, setAt] = useState(0);
  const [turned, setTurned] = useState(false);
  const card = questions[at];
  const move = (next: number) => { setAt((next + questions.length) % questions.length); setTurned(false); };
  if (!card) return null;
  return (
    <div className="cards">
      <button type="button" className="card" aria-live="polite" onClick={() => setTurned(!turned)}><span>{turned ? card.choices[card.answer] : card.question}</span><small>{turned ? "Answer" : "Click to see the answer"}</small></button>
      <div className="row center"><button type="button" className="button" onClick={() => move(at - 1)}>Previous</button><span className="muted">{at + 1} of {questions.length}</span><button type="button" className="button" onClick={() => move(at + 1)}>Next</button><PageLink page={card.page} onPage={onPage} /></div>
    </div>
  );
}

function Ideas({ desk }: { desk: Desk }) {
  const [map, setMap] = useState<Idea | null>(null);
  const [notes, setNotes] = useState<{ all: Notes[]; count: number }>({ all: [], count: 0 });
  const find = useMemo(() => searcher(desk.passages), [desk.passages]);
  const start = () => desk.work("map", async () => {
    setMap(null); setNotes({ all: [], count: 0 });
    const source = await takeNotes(desk, (all, count) => setNotes({ all, count }));
    if (desk.stopped()) return;
    const drawn = (text: string) => { const read = readMap(text, desk.name); if (read.children.length) setMap(read); };
    drawn(await desk.write(mapMessages(source, languageName(desk.language)), 600, (soFar) => drawn(soFar.slice(0, soFar.lastIndexOf("\n") + 1))));
  });
  if (desk.busy !== "map" && !map) return <Start label="Draw the map" busy={desk.busy !== null} onStart={start}>The ideas of the document and how they hold together. Click one to see its page.</Start>;
  return (
    <section className="study">
      {!map && (notes.count ? <NotesProgress notes={notes.all} count={notes.count} /> : <p role="status" className="muted">Reading the document</p>)}
      {map && <MindMap map={map} name={desk.name} onIdea={(idea) => { const best = find(idea.text)[0]; if (best) desk.onPage(best.passage.page); }} />}
      {desk.busy !== "map" && <div className="row"><Again busy={desk.busy !== null} onClick={start} /></div>}
    </section>
  );
}

function Work({ file, passages, language, loaded: { api, size }, start }: { file: OpenFile; passages: Passage[]; language: string; loaded: Loaded; start: Mode }) {
  const [mode, setMode] = useState(start);
  const [busy, setBusy] = useState<Mode | null>(null);
  const [page, setPage] = useState<number | null>(null);
  const [problem, setProblem] = useState("");
  const stop = useRef(false);
  const desk: Desk = {
    name: file.name.replace(/\.[^.]+$/, ""), passages, language, room: size === "large" ? 9000 : 5000, busy,
    write: (messages, longest, onText) => {
      let soFar = "";
      return api.write(messages, longest, Comlink.proxy((text: string) => { soFar += text; onText?.(soFar); }));
    },
    work: (which, job) => {
      setBusy(which);
      setProblem("");
      stop.current = false;
      void job().catch((error: Error) => { setProblem(`The model stopped: ${error.message}`); throw error; }).finally(() => setBusy(null));
    },
    stopped: () => stop.current,
    onPage: (next) => setPage(next - 1),
  };
  const views: Record<Mode, ReactNode> = { chat: <Chat desk={desk} />, summary: <Summary desk={desk} />, quiz: <Quiz desk={desk} />, map: <Ideas desk={desk} /> };
  return (
    <div className="beside">
      <div className="ask">
        <nav className="segments" role="tablist" aria-label="What to do">{MODES.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={mode === id} onClick={() => setMode(id)}>{label}</button>)}</nav>
        {MODES.map(([id, label]) => <div key={id} role="tabpanel" aria-label={label} hidden={mode !== id}>{views[id]}</div>)}
        {problem && <p role="alert" className="error">{problem}</p>}
        {busy && <div className="row center"><button type="button" className="button" onClick={() => { stop.current = true; Atomics.store(stopFlag, 0, 1); }}><Square aria-hidden /> Stop</button></div>}
        <small className="warning">{size === "large" ? "Answers can be wrong. Check what matters on the page." : "This small model makes things up when it does not know. Check every answer on the page."}</small>
      </div>
      <SidePage file={file} page={page} onPage={setPage} onClose={() => setPage(null)} />
    </div>
  );
}

/** The text of a PDF, page by page. */
export function usePages(file: OpenFile): string[] | null {
  const [pages, setPages] = useState<string[] | null>(null);
  useEffect(() => { void (async () => { const all: string[] = []; for (const index of file.pages.keys()) all.push(await engine().text(file.key, index)); setPages(all); })(); }, [file.key]);
  return pages;
}

export function NoText({ file }: { file: OpenFile }) {
  return <div className="model"><p>This PDF has no text, only pictures of pages. Its text must be recognized first.</p><button type="button" className="button primary large" onClick={() => go("/ocr-pdf", [{ name: file.name, bytes: file.bytes }])}>Recognize its text</button></div>;
}

function Reading({ file, start }: { file: OpenFile; start: Mode }) {
  const pages = usePages(file);
  const [passages, language] = useMemo(() => (pages ? [passagesOf(pages), languageOf(pages.join("\n"))] : [[], "en"]), [pages]);
  if (!pages) return <p role="status" className="muted center-text">Reading {file.name}</p>;
  if (!passages.length) return <NoText file={file} />;
  return (
    <WithModel models={alone(WRITERS)} load={(api, model, report) => api.loadWriter(model, Comlink.proxy(report), stopFlag)}>
      {(loaded) => <Work file={file} passages={passages} language={language} loaded={loaded} start={start} />}
    </WithModel>
  );
}

export default function Ask({ tool }: { tool: Tool }) {
  return <OnePdf tool={tool}>{(file, close) => <><p className="file-line"><b>{file.name}</b> <button type="button" className="button quiet" onClick={close}>Change</button></p><Reading key={file.key} file={file} start={tool.mode as Mode} /></>}</OnePdf>;
}
