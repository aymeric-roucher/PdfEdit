import { ArrowLeft, ArrowRight, type LucideIcon } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { engine } from "../engine/client";
import type { Result, Tool } from "../types";
import { known } from "../ui/Boundary";
import { DropZone } from "../ui/DropZone";
import { Unlock } from "../ui/FileList";
import { asTold, say, useSaid } from "../ui/live";
import { ResultView } from "../ui/ResultView";
import { goOn, mayGoOn, startAgain, useResult, useShown } from "../ui/router";
import { useFiles, type OpenFile } from "../ui/useFiles";
import { Working } from "../ui/Working";
import "./shared.css";

const LARGEST_CANVAS = 16_000_000;

interface LivePageProps {
  pdf: string;
  page: number;
  size: { width: number; height: number };
  width: number; // on the screen
  label: string;
  children?: ReactNode; // drawn over the page
}

/** A page that is drawn when it comes near the screen, and forgotten when it leaves, so that long documents stay light. */
export const LivePage = memo(function LivePage({ pdf, page, size, width, label, children }: LivePageProps) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const height = (width * size.height) / size.width;

  useEffect(() => {
    const observer = new IntersectionObserver((entries) => setNear(entries.at(-1)!.isIntersecting), { root: frame.current!.closest("[data-scroller]"), rootMargin: "600px" });
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!near || !width) return;
    let alive = true;
    // A short wait, so that pages passed quickly are not drawn.
    const timer = setTimeout(async () => {
      const scale = Math.min((width * devicePixelRatio) / size.width, Math.sqrt(LARGEST_CANVAS / (size.width * size.height)));
      const bitmap = await engine().render(pdf, page, scale);
      const target = canvas.current;
      if (!alive || !target) return bitmap.close();
      target.width = bitmap.width;
      target.height = bitmap.height;
      target.getContext("bitmaprenderer")!.transferFromImageBitmap(bitmap);
      target.dataset.drawn = "true";
    }, 60);
    return () => { alive = false; clearTimeout(timer); };
  }, [near, pdf, page, width, size.width, size.height]);

  return (
    <div ref={frame} className="live-page" style={{ width, height }}>
      {near && <canvas ref={canvas} role="img" aria-label={label} />}
      {near && children}
    </div>
  );
});

/** The width of an element, kept up to date. The first value goes in its `ref`. */
export function useWidth<T extends HTMLElement>() {
  const element = useRef<T>(null);
  const [width, setWidth] = useState(0);
  const attach = useCallback((attached: T) => {
    element.current = attached;
    const { paddingLeft, paddingRight } = getComputedStyle(attached);
    setWidth(Math.floor(attached.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight))); // before the first image of the screen, so that nothing under it moves
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(attached);
    return () => observer.disconnect();
  }, []);
  return [attach, width, element] as const;
}

type Report = (fraction: number, label?: string) => void;

/** What to tell when a PDF is not made. */
export const notSaved = (error: Error): string => `The PDF could not be saved: ${known(error) ?? error.message}`;

/** Do the work of a screen, showing how far it is, what went wrong, or the result. */
export function useRun() {
  const [progress, setProgress] = useState<{ fraction: number; label?: string } | null>(null);
  const [result, setResult] = useResult(), shown = useShown();
  const [problem, setProblem] = useState("");
  const [stopped, setStopped] = useState(false), running = useRef<AbortController | null>(null);
  useSaid(problem);
  useEffect(() => () => running.current?.abort(), [shown]);

  async function run(work: (report: Report, signal: AbortSignal) => Promise<Result | null>): Promise<void> {
    if (!mayGoOn()) return;
    setProblem("");
    setStopped(false);
    setProgress({ fraction: 0 });
    say("Working");
    const current = running.current = new AbortController();
    try {
      const done = await work((fraction, label) => { if (running.current === current) setProgress({ fraction, label }); }, current.signal);
      if (done) setResult(done);
    } catch (error) {
      // The person decided to stop, or can act on the message. Anything else is a bug, and shows as one.
      if (current.signal.aborted) { setStopped(true); return say("Stopped"); }
      const words = known(error);
      setProblem(words ?? `Something went wrong: ${(error as Error).message}`);
      if (words === null) throw asTold(error as Error);
    } finally {
      if (running.current === current) {
        running.current = null; // what the worker still had to say comes too late
        setProgress(null);
      }
    }
  }
  return { run, progress, problem, stopped, result, stop: () => running.current?.abort() };
}
export type Run = ReturnType<typeof useRun>;

/** The button that does the work, always in reach at the bottom of the screen. */
export function ActionBar({ run, label, disabled = false, onAction, children }: { run: Run; label: string; disabled?: boolean; onAction: () => void; children?: ReactNode }) {
  return (
    <div className="action-bar">
      {run.problem && <p role="group" aria-label="Problem" className="error">{run.problem}</p>}
      {run.stopped && <p className="row center muted">Stopped</p>}
      {run.progress ? (
        <Working progress={run.progress} onStop={run.stop} />
      ) : (
        <div className="row center">{children}<button type="button" className="button primary large" disabled={disabled} onClick={onAction}>{label}</button></div>
      )}
    </div>
  );
}

/** The result of a screen, with a way back to what was being done. Starting over empties the tool, or does `onAgain`. */
export const Done = ({ run, onAgain }: { run: Run; onAgain?: () => void }) => <ResultView result={run.result!} onAgain={onAgain ? () => { if (!mayGoOn()) return; onAgain(); goOn(); } : startAgain} />;

/** An icon with its word below. */
export function ToolButton({ icon: Icon, label, title, onClick, disabled, pressed }: { icon: LucideIcon; label: string; title?: string; onClick: () => void; disabled?: boolean; pressed?: boolean }) {
  return <button type="button" className="tool-button" title={title} disabled={disabled} aria-pressed={pressed} onClick={onClick}><Icon aria-hidden /><span>{label}</span></button>;
}

/** Go from page to page. */
export function Pager({ page, count, onPage }: { page: number; count: number; onPage: (page: number) => void }) {
  return (
    <nav className="pager" aria-label="Page">
      <button type="button" className="icon" aria-label="Previous page" disabled={page <= 0} onClick={() => onPage(page - 1)}><ArrowLeft /></button>
      <label>Page <input type="number" min={1} max={count} value={page + 1} onChange={(event) => { const next = event.target.valueAsNumber; if (next >= 1 && next <= count) onPage(Math.floor(next) - 1); }} /> of {count}</label>
      <button type="button" className="icon" aria-label="Next page" disabled={page >= count - 1} onClick={() => onPage(page + 1)}><ArrowRight /></button>
    </nav>
  );
}

/** A file that cannot be shown yet: it needs its password, or it is damaged. */
export function Waiting({ file, onUnlock }: { file: OpenFile; onUnlock: (password: string) => Promise<boolean> }) {
  if (file.state === "locked") return <div className="panel narrow"><p><b>{file.name}</b> needs its password.</p><Unlock name={file.name} onUnlock={onUnlock} /></div>;
  if (file.state === "broken") return <p className="note">{file.name} is damaged and cannot be shown. <a href="/repair-pdf">Try to repair it</a>.</p>;
  return <p className="muted center-text">Opening {file.name}</p>;
}

/** For the screens that work on one PDF: ask for it, for its password, then show the screen. */
export function OnePdf({ tool, children }: { tool: Tool; children: (file: OpenFile, close: () => void) => ReactNode }) {
  const { files, add, remove, unlock } = useFiles();
  const file = files[0];
  if (!file) return <DropZone accept={tool.accept} multiple={false} onFiles={(added) => add(added.slice(0, 1))} />;
  const close = () => { for (const { key } of files) remove(key); };
  if (file.state !== "ready") return <><Waiting file={file} onUnlock={(password) => unlock(file.key, password)} /><div className="row center back"><button type="button" className="button quiet" onClick={close}>Choose another file</button></div></>;
  return <>{children(file, close)}</>;
}
