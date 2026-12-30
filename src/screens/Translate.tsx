import * as Comlink from "comlink";
import { Eye, Languages, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { countLines, extentOf, textOf, type TextBlock } from "../engine/edit-types";
import { isForeign, languageName, mainLanguage } from "../smart/language";
import { READ, translatorsFor, WRITTEN } from "../smart/models";
import { hasWords, keepCodes, piecesOf, spansFrom, uncut } from "../smart/translate";
import type { Tool } from "../types";
import { known } from "../ui/Boundary";
import { asTold, say } from "../ui/live";
import { Problem } from "../ui/Problem";
import { ResultView } from "../ui/ResultView";
import { mayGoOn, startAgain, useResult } from "../ui/router";
import type { OpenFile } from "../ui/useFiles";
import { NoText } from "./Ask";
import type { Editor } from "./editor/store";
import { layOut, restyle, spansOf } from "./editor/text";
import { WithModel, type Loaded } from "./Model";
import { notSaved, OnePdf } from "./shared";
import { SidePage } from "./SidePage";
import { hasText, useTexts, useVersion, allTexts } from "./texts";

const SMALLEST = 0.6; // of the size of the original letters

/** The height that a paragraph can take: its own, and a part of the empty space under it. */
function roomFor(block: TextBlock, others: TextBlock[]): number {
  const mine = extentOf(block);
  const below = others.filter((other) => other !== block && other.angle === block.angle).map(extentOf).filter(({ x, y, w }) => y > mine.y + mine.h - 1 && x < mine.x + mine.w && mine.x < x + w).map(({ y }) => y - mine.y - mine.h);
  return mine.h + (countLines(block) > 1 ? Math.max(0, Math.min(block.leading, Math.min(...below) - 0.5 * block.leading)) : 0);
}

/** Two lines that end together, the first a little further in, are the start of a justified paragraph more often than a text on the right. */
function straight(block: TextBlock): TextBlock {
  const long = textOf(block).length > 40 * countLines(block); // an address on the right has short lines
  if (block.align !== "right" || !(block.wraps || long)) return block;
  const starts = Array.from({ length: countLines(block) }, (_, line) => Math.min(...block.fragments.filter((fragment) => fragment.line === line).map(({ xs }) => xs[0]!)));
  const left = Math.min(...starts), indent = starts[0]! - left;
  return indent > 0 && indent < 4 * block.fragments[0]!.style.size && starts.slice(1).every((start) => start - left < 1) ? { ...block, align: "justify", wraps: true, left, indent } : block;
}

const linesOf = (block: TextBlock): string[] => Array.from({ length: countLines(block) }, (_, line) => block.fragments.filter((fragment) => fragment.line === line).map(({ text }) => text).join(""));

/** Lays out the translation in the place of the original, with smaller letters when it is longer. */
async function fit(editor: Editor, block: TextBlock, others: TextBlock[]): Promise<TextBlock> {
  const room = roomFor(block, others);
  let laid = block;
  for (let scale = 1; scale >= SMALLEST - 0.01; scale -= 0.05) {
    const spans = restyle(block.spans!, (style) => ({ ...style, size: style.size * scale, spacing: style.spacing * scale }));
    laid = await layOut(editor.fonts, { ...block, spans, leading: block.leading * scale });
    if (extentOf(laid).h <= room + 0.5) break;
  }
  return laid;
}

function Work({ editor, loaded: { api }, from, stopped, start, onDone, onFail }: { editor: Editor; loaded: Loaded; from: string; stopped: { current: boolean }; start: number; onDone: () => void; onFail: (error: Error) => void }) {
  const [done, setDone] = useState(0);
  const started = useRef(performance.now());
  const total = useMemo(() => allTexts(editor).filter((text) => !isForeign(text, from)).join("").length, []);

  async function translatePage(page: number): Promise<void> {
    const originals = editor.texts(page).filter(([, block]) => !block.locked), blocks = originals.map(([, block]) => block);
    await editor.fonts.loadFor(blocks);
    const work = originals.filter(([, block]) => hasWords(textOf(block)) && !isForeign(textOf(block), from)).map(([id, original]) => {
      const block = straight(original), spans = uncut(spansOf(editor.fonts, original), linesOf(original));
      return { id, block, pieces: piecesOf(block === original ? spans : spans.map((span) => ({ ...span, text: span.text.replaceAll("\n", " ") })), from) };
    });
    const texts = new Set(work.flatMap(({ pieces }) => pieces.flatMap(({ text, others }) => [text, ...others.map((other) => other.text)])).filter(hasWords));
    const known = new Map<string, string>();
    for (const text of texts) {
      known.set(text, keepCodes(text, await api.translate(text)));
      if (stopped.current) return;
      setDone((sum) => sum + text.length);
    }
    for (const { id, block, pieces } of work) editor.change({ page, id }, await fit(editor, { ...block, spans: spansFrom(pieces, (text) => known.get(text) ?? text) }, blocks));
  }

  useEffect(() => {
    (async () => {
      for (let page = start; page < editor.sizes.length && !stopped.current; page++) { editor.set({ page }); await translatePage(page); }
      onDone();
    })().catch(onFail);
  }, []);

  const share = Math.min(1, done / total), seconds = (performance.now() - started.current) / 1000, minutes = Math.ceil((seconds * (1 - share)) / share / 60);
  return (
    <div className="progress" role="status">
      <progress value={share} max={1} />
      <span>Translating page {editor.page + 1} of {editor.sizes.length}{share > 0.03 && `, about ${minutes} minute${minutes > 1 ? "s" : ""} left`}</span>
      <button type="button" className="button quiet" onClick={() => { stopped.current = true; }}><Square aria-hidden /> Stop here</button>
    </div>
  );
}

function Translation({ file, editor }: { file: OpenFile; editor: Editor }) {
  useVersion(editor);
  const guessed = useMemo(() => mainLanguage(allTexts(editor)), [editor]);
  const mine = navigator.language.slice(0, 2);
  const [from, setFrom] = useState(READ.includes(guessed) ? guessed : "en");
  const [to, setTo] = useState([mine, "en", "fr"].find((code) => WRITTEN.includes(code) && code !== guessed)!);
  const foreign = useMemo(() => allTexts(editor).filter((text) => isForeign(text, from)).length, [from]);
  const [step, setStep] = useState<"choose" | "work" | "failed" | "saving" | "done">("choose");
  const [result, setResult] = useResult();
  const [problem, setProblem] = useState({ text: "", isSave: false }), [start, setStart] = useState(0);
  const [page, setPage] = useState<number | null>(null);
  const [original, setOriginal] = useState(false);
  const stopped = useRef(false), isCut = useRef(false); // stopped by the person, or by the model
  useEffect(() => { if (step === "work" && page !== null) setPage(editor.page); }, [editor.page]);
  const models = useMemo(() => { const all = from === to ? [] : translatorsFor(from, to); return { large: all, small: all }; }, [from, to]);

  // Back from the result, the texts are as they were, for another language.
  useEffect(() => {
    if (result || step !== "done") return;
    while (editor.canUndo) editor.undo();
    stopped.current = isCut.current = false;
    setStart(0);
    setStep("choose");
  }, [result, step]);

  /** What is translated stays: the person can go on from there, or save it. */
  function fail(text: string, isSave: boolean, error: Error): void {
    setProblem({ text, isSave });
    setStart(editor.page);
    setStep("failed");
    if (known(error) === null) throw asTold(error);
  }
  async function finish(): Promise<void> {
    if (stopped.current && !editor.canUndo) { // nothing is translated
      stopped.current = false;
      say("Stopped");
      return setStep("choose");
    }
    setStep("saving");
    await editor.save().then(finished).catch((error: Error) => fail(notSaved(error), true, error));
  }
  function finished({ bytes, notes, warnings }: Awaited<ReturnType<Editor["save"]>>): void {
    if (isCut.current) warnings.unshift(`The translation stopped at page ${editor.page + 1}. That page ${editor.page + 1 < editor.sizes.length ? "and the next ones " : ""}may still be in the original language.`);
    else if (stopped.current) notes.unshift(`You stopped the translation at page ${editor.page + 1}.`);
    setResult({ files: [{ name: file.name.replace(/(\.pdf)?$/i, `-${to}.pdf`), bytes, type: "application/pdf" }], notes: [...notes, "A model made this translation. Have it checked before you rely on it."], warnings });
    setStep("done");
  }

  return (
    <div className="beside">
      <div className="ask">
        {step === "choose" && !result && (
          <form className="panel" onSubmit={(event) => { event.preventDefault(); if (mayGoOn()) setStep("work"); }}>
            <label>From <select value={from} onChange={(event) => { const next = event.target.value; setFrom(next); if (next === to) setTo(WRITTEN.includes(from) ? from : WRITTEN.find((code) => code !== next)!); }}>{READ.map((code) => <option key={code} value={code}>{languageName(code)}</option>)}</select></label>
            <label>To <select value={to} onChange={(event) => setTo(event.target.value)}>{WRITTEN.filter((code) => code !== from).map((code) => <option key={code} value={code}>{languageName(code)}</option>)}</select></label>
            {foreign > 0 && <p className="muted">{foreign === 1 ? "1 paragraph is" : `${foreign} paragraphs are`} in another language, and will stay as {foreign === 1 ? "it is" : "they are"}.</p>}
            {models.large.length > 1 && <p className="muted">This goes through English, so it is less exact.</p>}
            <button className="button primary large" disabled={from === to}><Languages aria-hidden /> Translate</button>
          </form>
        )}
        {step === "work" && <WithModel models={models} load={(api, model, report) => api.loadTranslator(model, Comlink.proxy(report))}>{(loaded) => <Work editor={editor} loaded={loaded} from={from} stopped={stopped} start={start} onDone={() => void finish()} onFail={(error) => fail(`The translation stopped at page ${editor.page + 1}: ${known(error) ?? error.message}`, false, error)} />}</WithModel>}
        {step === "failed" && <Problem text={problem.text}>
          <button type="button" className="button primary" onClick={() => { if (problem.isSave) void finish(); else setStep("work"); }}>Try again</button>
          {!problem.isSave && editor.canUndo && <button type="button" className="button" onClick={() => { isCut.current = true; void finish(); }}>Save what is translated</button>}
        </Problem>}
        {step === "saving" && <p role="status" className="muted">Saving the PDF</p>}
        {result && <ResultView result={result} onAgain={startAgain} />}
        {step !== "choose" && <div className="row center"><button type="button" className="button see-page" onClick={() => setPage(editor.page)}><Eye aria-hidden /> See the page</button><label className="ticked"><input type="checkbox" checked={original} onChange={(event) => setOriginal(event.target.checked)} /> Show the original</label></div>}
      </div>
      <SidePage file={file} page={page} onPage={setPage} onClose={() => setPage(null)} editor={original ? undefined : editor} />
    </div>
  );
}

function Reading({ file }: { file: OpenFile }) {
  const editor = useTexts(file);
  if (!editor) return <p role="status" className="muted center-text">Reading {file.name}</p>;
  return hasText(editor) ? <Translation file={file} editor={editor} /> : <NoText file={file} />;
}

export default function Translate({ tool }: { tool: Tool }) {
  return <OnePdf tool={tool}>{(file) => <Reading key={file.key} file={file} />}</OnePdf>;
}
