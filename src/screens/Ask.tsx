import * as Comlink from "comlink";
import { Check, Copy, Download, RotateCcw, Send, Square, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Box } from "../engine/edit-types";
import { engine, runTool } from "../engine/client";
import { stopFlag } from "../smart/client";
import { checked, finished, type Checked } from "../smart/facts";
import { languageName, languageOf, mainLanguage } from "../smart/language";
import { sizeForDevice, WRITER } from "../smart/models";
import { passagesOf, relevant, sentencesOf, type Passage, type Sentence } from "../smart/passages";
import { blanksOf, type Question } from "../smart/quiz";
import { keySentences, keyTerms, mapOf, quoteOf, quotesFor, type Idea, type Quote } from "../smart/quotes";
import { askMessages, summaryMessages } from "../smart/study";
import type { Message } from "../smart/worker";
import type { OutputFile, Tool } from "../types";
import { useFailure } from "../ui/Boundary";
import { save } from "../ui/files";
import { asTold } from "../ui/live";
import { go } from "../ui/router";
import type { OpenFile } from "../ui/useFiles";
import { MindMap } from "./MindMap";
import { WithModel, type Loaded } from "./Model";
import { OnePdf } from "./shared";
import { SidePage } from "./SidePage";
import "./Ask.css";

const MODES = [["chat", "Ask"], ["summary", "Summary"], ["quiz", "Quiz"], ["map", "Mind map"]] as const;
type Mode = (typeof MODES)[number][0];
const PRESS = matchMedia("(pointer: coarse)").matches ? "Tap" : "Click";
const ROOM = 9000; // letters that the model reads well at once

/** What the four ways of working share. */
interface Desk {
  file: OpenFile;
  name: string;
  passages: Passage[];
  sentences: Sentence[];
  language: string; // of the document
  busy: boolean;
  /** Runs the model, and gives what it wrote each time a sentence is done. Without the model, only the document is quoted. */
  write?: (messages: Message[], longest: number, onText?: (soFar: string) => unknown) => Promise<string>;
  work: (job: () => Promise<void>) => void;
  onPage: (page: number, text?: string) => void; // from 1, with the words to mark there
}

export const toPdf = async (name: string, markdown: string): Promise<OutputFile> =>
  (await runTool("markdown-to-pdf", [{ name: `${name}.md`, bytes: new TextEncoder().encode(markdown) }], {}, () => {}, new AbortController().signal)).files[0]!;

function PageLink({ page, text, onPage }: { page: number; text?: string; onPage: Desk["onPage"] }) {
  return <button type="button" className="to-page" onClick={() => onPage(page, text)}>page {page}</button>;
}

/** Sentences of the document, word for word, with the ones around them. */
const Quotes = ({ quotes, onPage }: { quotes: Quote[]; onPage: Desk["onPage"] }) => quotes.map(({ page, before, text, after }) => <blockquote key={text}><p>{before} <mark>{text}</mark> {after}</p><PageLink page={page} text={text} onPage={onPage} /></blockquote>);

/** What the model wrote and the document confirms. */
function Written({ written: { lines, dropped }, onPage }: { written: Checked; onPage: Desk["onPage"] }) {
  const line = ({ sentences }: Checked["lines"][number]) => sentences.map(({ text, source }, index) => <span key={index}>{text} {source && <PageLink page={source.page} text={source.text} onPage={onPage} />} </span>);
  return (
    <div className="answer">
      {lines.map((one, index) => <p key={index} className={one.point ? "point" : undefined}>{line(one)}</p>)}
      {dropped > 0 && <small>{dropped === 1 ? "1 sentence was" : `${dropped} sentences were`} left out: the document does not have {dropped === 1 ? "its" : "their"} figures as written.</small>}
    </div>
  );
}

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return <button type="button" className="button" onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); }}><Copy aria-hidden /> {copied ? "Copied" : "Copy"}</button>;
}

interface Exchange { question: string; written?: Checked; quotes: Quote[]; done: boolean }

/** Has the model write, and stops it once enough sentences are confirmed by the document. */
async function writeChecked(write: NonNullable<Desk["write"]>, messages: Message[], sentences: Sentence[], language: string, most: number, show: (written: Checked) => void): Promise<Checked> {
  const check = (text: string): Checked => {
    const written = checked(finished(text), sentences, language, most);
    if (written.lines.flatMap((line) => line.sentences).length === most) Atomics.store(stopFlag, 0, 1);
    show(written);
    return written;
  };
  return check(await write(messages, 500, check));
}

const plain = ({ lines }: Checked): string => lines.map(({ point, sentences }) => (point ? "- " : "") + sentences.map(({ text }) => text).join(" ")).join("\n");

function Chat({ desk }: { desk: Desk }) {
  const { sentences, language: own, write } = desk;
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [question, setQuestion] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const terms = useMemo(() => keyTerms(sentences, 4), [sentences]);
  const change = (values: Partial<Exchange>) => setExchanges((all) => all.with(-1, { ...all.at(-1)!, ...values }));
  useEffect(() => { if (exchanges.length) end.current!.scrollIntoView({ block: "nearest" }); }, [exchanges]);

  async function answer(asked: string, writer: NonNullable<Desk["write"]>): Promise<void> {
    const language = languageOf(asked, own);
    // A question in another language than the document finds nothing there, so it is translated first.
    const sought = language === own ? asked : `${asked} ${await writer([{ role: "user", content: `Translate this question into ${languageName(own)}. Write only the translation.\n\n${asked}` }], 80)}`;
    const history = exchanges.filter(({ written }) => written?.lines.length).slice(-2).map((one) => ({ question: one.question, answer: plain(one.written!) }));
    const passages = relevant(desk.passages, [history.at(-1)?.question, sought].filter(Boolean).join(" "), ROOM), given = sentencesOf(passages);
    const written = await writeChecked(writer, askMessages(passages, history, language === own ? asked : `${asked}\n\n(Answer in ${languageName(language)}.)`, languageName(language)), given, own, 2, (soFar) => change({ written: soFar })), sources = new Set(written.lines.flatMap((line) => line.sentences.flatMap(({ source }) => source ?? [])));
    change({ written, quotes: sources.size ? [...sources].map((source) => quoteOf(given, source)) : quotesFor(sentences, sought), done: true });
  }
  function ask(asked: string): void {
    setQuestion("");
    setExchanges((all) => [...all, { question: asked, quotes: write ? [] : quotesFor(sentences, asked), done: !write }]);
    if (write) desk.work(() => answer(asked, write));
  }

  return (
    <section className="chat-list">
      {!exchanges.length && <div className="starters">{(write ? ["What is this document about?", "What are the important dates and figures?"] : terms).map((one) => <button key={one} type="button" className="button" disabled={desk.busy} onClick={() => ask(one)}>{one}</button>)}</div>}
      {exchanges.map(({ question: asked, written, quotes, done }, index) => (
        <article key={index}>
          <p className="asked">{asked}</p>
          {written && <Written written={written} onPage={desk.onPage} />}
          {!done && !written && <p role="status" className="muted">Reading the document</p>}
          {done && <small>{quotes.length ? "In the document:" : `The document does not have these words. Try others, in ${languageName(own)}.`}</small>}
          <Quotes quotes={quotes} onPage={desk.onPage} />
        </article>
      ))}
      <div ref={end} />
      <form className="ask-bar" onSubmit={(event: FormEvent) => { event.preventDefault(); if (question.trim()) ask(question.trim()); }}>
        <input type="text" aria-label="Your question" placeholder="Ask about this PDF" value={question} onChange={(event) => setQuestion(event.target.value)} />
        <button className="button primary" aria-label="Send" disabled={desk.busy || !question.trim()}><Send aria-hidden /></button>
      </form>
    </section>
  );
}

const pagesOf = (part: Sentence[]): string => (part[0]!.page === part.at(-1)!.page ? `Page ${part[0]!.page}` : `Pages ${part[0]!.page} to ${part.at(-1)!.page}`);

function Summary({ desk: { sentences, passages, language, name, file, write, busy, work, onPage } }: { desk: Desk }) {
  const [written, setWritten] = useState<Checked | null>(null);
  const parts = useMemo(() => keySentences(sentences, Math.min(8, Math.ceil(file.pages.length / 2)), 4), [sentences]);
  const start = (writer: NonNullable<Desk["write"]>) => work(async () => {
    setWritten({ lines: [], dropped: 0 });
    // The model reads a short document whole, and the main sentences of a long one.
    const whole = passages.map(({ text }) => text).join("\n"), read = whole.length <= ROOM ? sentences : keySentences(sentences, 8, 6).flat();
    await writeChecked(writer, summaryMessages(whole.length <= ROOM ? whole : read.map(({ text }) => text).join("\n"), languageName(language)), read, language, 7, setWritten);
  });
  if (!parts.length) return <p className="muted">This document has no whole sentences to quote.</p>;
  const text = [written && plain(written), ...parts.map((part) => `## ${pagesOf(part)}\n\n${part.map((one) => `- ${one.text}`).join("\n")}`)].filter(Boolean).join("\n\n");
  return (
    <section className="study">
      {write && !busy && <div className="row"><button type="button" className="button primary" onClick={() => start(write)}>{written ? "Write it again" : "Write a summary"}</button></div>}
      {written && (written.lines.length || !busy ? <Written written={written} onPage={onPage} /> : <p role="status" className="muted">Reading the document</p>)}
      <small>The main sentences of the document, word for word:</small>
      {parts.map((part) => <article key={part[0]!.text}><h3>{pagesOf(part)}</h3><ul>{part.map((one) => <li key={one.text}>{one.text} <PageLink page={one.page} text={one.text} onPage={onPage} /></li>)}</ul></article>)}
      <div className="row"><CopyButton text={text} /><button type="button" className="button" onClick={async () => save(await toPdf(`${name}-summary`, `# ${name}\n\n${text}`))}><Download aria-hidden /> PDF</button></div>
    </section>
  );
}

const Again = ({ onClick }: { onClick: () => void }) => <button type="button" className="button quiet" onClick={onClick}><RotateCcw aria-hidden /> Again</button>;

function Start({ label, onStart, children }: { label: string; onStart: () => void; children: ReactNode }) {
  return <section className="start"><p className="muted">{children}</p><button type="button" className="button primary large" onClick={onStart}>{label}</button></section>;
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
  const start = () => { const made = blanksOf(desk.sentences, wanted); setQuestions(made); setGiven({}); setShort(made.length < wanted); };
  if (!questions.length) {
    return (
      <Start label="Create the quiz" onStart={start}>
        {short ? "This text has too few facts for a quiz. " : "Sentences of the document with a missing name, figure or word, also as flashcards. "}
        <label className="wanted">Questions <select value={wanted} onChange={(event) => setWanted(Number(event.target.value))}>{[5, 8, 12, 20].map((count) => <option key={count}>{count}</option>)}</select></label>
      </Start>
    );
  }
  const right = questions.filter(({ answer }, index) => given[index] === answer).length;
  return (
    <section className="study">
      {short && <p className="muted">The text only gave {questions.length} question{questions.length > 1 ? "s" : ""}.</p>}
      <div className="row"><nav className="segments" aria-label="Show as"><button type="button" aria-pressed={!cards} onClick={() => setCards(false)}>Quiz</button><button type="button" aria-pressed={cards} onClick={() => setCards(true)}>Flashcards</button></nav>
        <button type="button" className="button" onClick={async () => save(await toPdf(`${desk.name}-quiz`, quizText(desk.name, questions)))}><Download aria-hidden /> PDF</button><Again onClick={() => setQuestions([])} /></div>
      {cards ? <Cards questions={questions} onPage={desk.onPage} /> : (
        <ol className="questions">
          {questions.map(({ question, choices, answer, quote, page }, index) => (
            <li key={index}><fieldset><legend>{index + 1}. {question}</legend>
              {choices.map((choice, at) => {
                const chosen = given[index], state = chosen === undefined ? "" : at === answer ? "is-right" : at === chosen ? "is-wrong" : "";
                return <button key={at} type="button" className={`choice ${state}`} disabled={chosen !== undefined} onClick={() => setGiven({ ...given, [index]: at })}><span>{choice}</span>{state === "is-right" && <small><Check aria-hidden /> Right answer</small>}{state === "is-wrong" && <small><X aria-hidden /> Your answer</small>}</button>;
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
      <button type="button" className="flashcard" aria-live="polite" onClick={() => setTurned(!turned)}><span>{turned ? card.choices[card.answer] : card.question}</span><small>{turned ? "Answer" : `${PRESS} to see the answer`}</small></button>
      <div className="row center"><button type="button" className="button" onClick={() => move(at - 1)}>Previous</button><span className="muted">{at + 1} of {questions.length}</span><button type="button" className="button" onClick={() => move(at + 1)}>Next</button><PageLink page={card.page} onPage={onPage} /></div>
    </div>
  );
}

function Ideas({ desk: { file, sentences, name, onPage } }: { desk: Desk }) {
  const [map, setMap] = useState<Idea | null>(null);
  const fail = useFailure();
  useEffect(() => { engine().headings(file.key).then((headings) => setMap(mapOf(headings, sentences, name))).catch(fail); }, [sentences]);
  if (!map) return <p role="status" className="muted">Reading the document</p>;
  if (!map.children.length) return <p className="muted">This document is too short for a map.</p>;
  return <section className="study"><small>The titles and key terms of the document. {PRESS} one to see its page.</small><MindMap map={map} name={name} onIdea={({ page, text }) => onPage(page, text)} /></section>;
}

/** Tells its parent when the model is there. */
function Ready({ loaded, onChange }: { loaded: Loaded; onChange: (loaded: Loaded | null) => void }) {
  useEffect(() => { onChange(loaded); return () => onChange(null); }, []);
  return null;
}

function Work({ file, pages, start }: { file: OpenFile; pages: string[]; start: Mode }) {
  const [mode, setMode] = useState(start);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState<number | null>(null);
  const [marks, setMarks] = useState<Box[]>([]);
  const [problem, setProblem] = useState("");
  const [able, setAble] = useState(false); // to run the model
  const [writing, setWriting] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const passages = useMemo(() => passagesOf(pages), [pages]), sentences = useMemo(() => sentencesOf(passages), [passages]), language = useMemo(() => mainLanguage(pages.flatMap((text) => text.split(/\n[ \t]*\n/))), [pages]);
  useEffect(() => { void sizeForDevice().then((size) => setAble(size === "large")); }, []);
  if (!passages.length) return <NoText file={file} />;

  const desk: Desk = {
    file, name: file.name.replace(/\.[^.]+$/, ""), passages, sentences, language, busy,
    write: loaded ? (messages, longest, onText) => {
      let soFar = "";
      // Only when a new sentence starts: before that, the last one cannot be compared with the document.
      return loaded.api.write(messages, longest, Comlink.proxy((text: string) => { soFar += text; if (/([.!?。]["”»)*]*\s+\S*|\n)$/.test(soFar)) onText?.(soFar); }));
    } : undefined,
    work: (job) => {
      setBusy(true);
      setProblem("");
      void job().catch((error: Error) => { setProblem(`The model stopped: ${error.message}`); throw asTold(error); }).finally(() => setBusy(false));
    },
    onPage: async (number, text) => {
      setPage(number - 1);
      const [boxes = []] = text ? await engine().find(file.key, number - 1, text) : [];
      setMarks(boxes.map(([left, top, right, bottom]) => ({ x: left, y: top, w: right - left, h: bottom - top })));
    },
  };
  const views: Record<Mode, ReactNode> = { chat: <Chat desk={desk} />, summary: <Summary desk={desk} />, quiz: <Quiz desk={desk} />, map: <Ideas desk={desk} /> };
  return (
    <div className="beside">
      <div className="ask">
        <nav className="segments" role="tablist" aria-label="What to do">{MODES.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={mode === id} onClick={() => setMode(id)}>{label}</button>)}</nav>
        {able && (mode === "chat" || mode === "summary") && <label className="wanted">Answers <select value={writing ? "write" : "quote"} disabled={busy} onChange={(event) => setWriting(event.target.value === "write")}><option value="quote">Quote the document</option><option value="write">Written by a model (1.1 GB)</option></select></label>}
        {writing && <WithModel models={WRITER} load={(api, model, report) => api.loadWriter(model, Comlink.proxy(report), stopFlag)}>{(ready) => <Ready loaded={ready} onChange={setLoaded} />}</WithModel>}
        {MODES.map(([id, label]) => <div key={id} role="tabpanel" aria-label={label} hidden={mode !== id}>{views[id]}</div>)}
        {problem && <p role="alert" className="error">{problem}</p>}
        {busy && <div className="row center"><button type="button" className="button" onClick={() => Atomics.store(stopFlag, 0, 1)}><Square aria-hidden /> Stop</button></div>}
        <small className="reminder">{loaded ? "The model can misread the document. Check what matters in the passages." : "These are the document's own words."}</small>
      </div>
      <SidePage file={file} page={page} marks={marks} onPage={(next) => { setMarks([]); setPage(next); }} onClose={() => setPage(null)} />
    </div>
  );
}

/** The text of a PDF, page by page. */
export function usePages(file: OpenFile): string[] | null {
  const [pages, setPages] = useState<string[] | null>(null);
  const fail = useFailure();
  useEffect(() => { (async () => { const all: string[] = []; for (const index of file.pages.keys()) all.push(await engine().text(file.key, index)); setPages(all); })().catch(fail); }, [file.key]);
  return pages;
}

export function NoText({ file }: { file: OpenFile }) {
  return <div className="model"><p>This PDF has no text, only pictures of pages. Its text must be recognized first.</p><button type="button" className="button primary large" onClick={() => go("/ocr-pdf", [file])}>Recognize its text</button></div>;
}

function Reading({ file, start }: { file: OpenFile; start: Mode }) {
  const pages = usePages(file);
  return pages ? <Work file={file} pages={pages} start={start} /> : <p role="status" className="muted center-text">Reading {file.name}</p>;
}

export default function Ask({ tool }: { tool: Tool }) {
  return <OnePdf tool={tool}>{(file, close) => <><p className="file-line"><b>{file.name}</b> <button type="button" className="button quiet" onClick={close}>Change</button></p><Reading key={file.key} file={file} start={tool.mode as Mode} /></>}</OnePdf>;
}
