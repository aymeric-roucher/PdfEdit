import { ArrowLeftRight, ChevronDown, ChevronUp, Columns2, Layers, List, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { engine } from "../engine/client";
import type { Comparison } from "../engine/views";
import type { Tool } from "../types";
import { useFailure } from "../ui/Boundary";
import { DropZone } from "../ui/DropZone";
import { useSaid } from "../ui/live";
import { useFiles, type OpenFile } from "../ui/useFiles";
import { LivePage, Pager, ToolButton, useWidth, Waiting } from "./shared";
import "./Reader.css";
import "./Compare.css";

const GAP = 14;
type Side = "before" | "after";
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

interface PaneProps {
  file: OpenFile;
  side: Side;
  comparison: Comparison;
  current: number;
  hidden: boolean;
  onChoose: (index: number) => void;
  onMove: (page: number, part: number) => void; // where the person has scrolled
  control: React.RefObject<((page: number, part: number) => void) | null>;
}

function Pane({ file, side, comparison, current, hidden, onChoose, onMove, control }: PaneProps) {
  const [attach, room, scroller] = useWidth<HTMLDivElement>();
  const mine = useRef(false); // whether the person moves this side, or it follows the other
  const scale = Math.max(0.05, Math.min(room - 20, 900) / Math.max(...file.pages.map(({ width }) => width)));
  const tops = useMemo(() => {
    let top = GAP;
    return file.pages.map(({ height }) => { const here = top; top += height * scale + GAP; return here; });
  }, [file.pages, scale]);
  control.current = (page, part) => { mine.current = false; scroller.current!.scrollTo({ top: tops[page]! + part * file.pages[page]!.height * scale }); };
  const take = () => { mine.current = true; };
  function scrolled(): void {
    if (!mine.current) return;
    const top = scroller.current!.scrollTop;
    let page = tops.findIndex((start) => start > top + 1) - 1;
    if (page === -2) page = tops.length - 1;
    page = Math.max(0, page);
    onMove(page, (top - tops[page]!) / (file.pages[page]!.height * scale));
  }
  const marks = useMemo(() => Map.groupBy(comparison.differences.flatMap((difference, index) => difference[side].boxes.map((box) => ({ ...box, index }))), ({ page }) => page), [comparison, side]);
  return (
    <section className={`pane ${side} ${hidden ? "away" : ""}`} aria-label={`${side === "before" ? "Before" : "After"}: ${file.name}`}>
      <h2><b>{side === "before" ? "Before" : "After"}</b> <span className="file-name">{file.name}</span></h2>
      <div ref={attach} className="scroller" data-scroller tabIndex={0} role="region" aria-label={`Pages ${side}: ${file.name}`} onScroll={scrolled} onWheel={take} onPointerDown={take} onTouchStart={take} onKeyDown={take}>
        {room > 0 && file.pages.map((size, page) => (
          <div key={page} className="page-row" style={{ marginBottom: GAP }}>
            <LivePage pdf={file.key} page={page} size={size} width={size.width * scale} label={`Page ${page + 1}`}>
              {marks.get(page)?.map(({ box: [left, top, right, bottom], index }, position) => <span key={position} aria-hidden className={`mark-${side} ${index === current ? "current" : ""}`} style={{ left: left * scale, top: top * scale, width: (right - left) * scale, height: (bottom - top) * scale }} onClick={() => onChoose(index)} />)}
            </LivePage>
          </div>
        ))}
      </div>
    </section>
  );
}

function Overlay({ before, after, steps }: { before: OpenFile; after: OpenFile; steps: [number, number][] }) {
  const [step, setStep] = useState(0);
  const [changed, setChanged] = useState<(number | undefined)[]>([]);
  const [attach, room] = useWidth<HTMLDivElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [first, second] = steps[step]!;
  const size = first >= 0 ? before.pages[first]! : after.pages[second]!;
  const width = Math.min(room, 900);
  useEffect(() => {
    if (!width) return;
    let alive = true;
    void engine().overlay(before.key, first, after.key, second, Math.min(3, (width * devicePixelRatio) / size.width)).then(({ image, changed: share }) => {
      if (!alive) return image.close();
      canvas.current!.width = image.width;
      canvas.current!.height = image.height;
      canvas.current!.getContext("bitmaprenderer")!.transferFromImageBitmap(image);
      setChanged((all) => { const next = [...all]; next[step] = share; return next; });
    });
    return () => { alive = false; };
  }, [step, width]);
  async function next(): Promise<void> {
    for (let index = step + 1; index < steps.length; index++) {
      const { image, changed: share } = await engine().overlay(before.key, steps[index]![0], after.key, steps[index]![1], 0.7);
      image.close();
      if (share > 0.00002) return setStep(index);
    }
    setStep(steps.length - 1);
  }
  const share = changed[step];
  const verdict = first < 0 ? "This page is new." : second < 0 ? "This page was removed." : share === undefined ? "Comparing" : share === 0 ? "No visible change." : `${share < 0.001 ? "Less than 0.1" : (share * 100).toFixed(1)}% of the page changed.`;
  useSaid(verdict);
  return (
    <div className="overlay">
      <div className="row center">
        <Pager page={step} count={steps.length} onPage={setStep} />
        <button type="button" className="button" disabled={step === steps.length - 1} onClick={next}>Next page with changes</button>
      </div>
      <p className="legend"><span className="gone">Only before</span> <span className="new">Only after</span> <span className="muted">{verdict}</span></p>
      <div ref={attach} className="over-page"><canvas ref={canvas} role="img" aria-label={`Changes on page ${step + 1}`} style={{ width }} /></div>
    </div>
  );
}

function Changes({ before, after, onSwap, onClose }: { before: OpenFile; after: OpenFile; onSwap: () => void; onClose: () => void }) {
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [current, setCurrent] = useState(-1);
  const [mode, setMode] = useState<"words" | "overlay">("words");
  const [side, setSide] = useState<Side>("after"); // the one shown on a phone
  const [listed, setListed] = useState(innerWidth > 860);
  const [shown, setShown] = useState(300);
  const controls = { before: useRef<((page: number, part: number) => void) | null>(null), after: useRef<((page: number, part: number) => void) | null>(null) };
  const fail = useFailure();
  useEffect(() => { engine().compare(before.key, after.key).then(setComparison, fail); }, [before.key, after.key]);
  useEffect(() => { document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = ""; }; }, []);

  const steps = useMemo(() => {
    if (!comparison) return [];
    const taken = new Set(comparison.pairs);
    const list: [number, number][] = comparison.pairs.map((second, first) => [first, second]);
    for (let page = 0; page < after.pages.length; page++) {
      if (taken.has(page)) continue;
      const place = list.findIndex(([, second]) => second > page);
      list.splice(place < 0 ? list.length : place, 0, [-1, page]);
    }
    return list;
  }, [comparison]);

  if (!comparison) return <p className="muted center-text">Comparing the two files</p>;
  const { differences, pairs } = comparison;

  function follow(from: Side, page: number, part: number): void {
    const last = (from === "before" ? after : before).pages.length - 1;
    let to = from === "before" ? pairs[page]! : pairs.indexOf(page);
    // A page that is only on one side: stay by its neighbor.
    for (let near = page - 1; to < 0 && near >= 0; near--) to = from === "before" ? pairs[near]! : pairs.indexOf(near);
    controls[from === "before" ? "after" : "before"].current!(Math.max(0, Math.min(to, last)), part);
  }
  function choose(index: number): void {
    setCurrent(index);
    for (const each of ["before", "after"] as const) {
      const file = each === "before" ? before : after;
      const box = differences[index]![each].boxes[0];
      if (box) controls[each].current!(box.page, (box.box[1] - 120) / file.pages[box.page]!.height);
      else {
        const other = differences[index]![each === "before" ? "after" : "before"].boxes[0]!;
        const page = each === "before" ? pairs.indexOf(other.page) : pairs[other.page]!;
        if (page >= 0) controls[each].current!(page, (other.box[1] - 120) / file.pages[page]!.height);
      }
    }
    if (innerWidth <= 860) {
      setListed(false);
      if (!differences[index]![side].boxes.length) setSide(side === "before" ? "after" : "before");
    }
  }
  const step = (by: number) => choose((current + by + differences.length) % differences.length);

  return (
    <div className="reader compare">
      <div className="reader-bar" role="toolbar" aria-label="Comparison">
        <ToolButton icon={X} label="Close" onClick={onClose} />
        <ToolButton icon={Columns2} label="Words" pressed={mode === "words"} onClick={() => setMode("words")} />
        <ToolButton icon={Layers} label="Overlay" title="The pages on top of each other" pressed={mode === "overlay"} onClick={() => setMode("overlay")} />
        <ToolButton icon={ArrowLeftRight} label="Swap" title="Exchange before and after" onClick={onSwap} />
        {mode === "words" && <>
          <ToolButton icon={List} label="List" pressed={listed} onClick={() => setListed(!listed)} />
          <span className="steps">
            <span role="status">{current >= 0 ? `Change ${current + 1} of ${differences.length}` : differences.length ? plural(differences.length, "change") : "The words are the same"}</span>
            <button type="button" className="icon" aria-label="Previous change" disabled={!differences.length} onClick={() => step(current < 0 ? 0 : -1)}><ChevronUp /></button>
            <button type="button" className="icon" aria-label="Next change" disabled={!differences.length} onClick={() => step(1)}><ChevronDown /></button>
          </span>
          <div className="sides-switch only-phone" role="radiogroup" aria-label="Version shown">
            {(["before", "after"] as const).map((each) => <label key={each} className={side === each ? "chosen" : ""}><input type="radio" name="side" checked={side === each} onChange={() => setSide(each)} />{each === "before" ? "Before" : "After"}</label>)}
          </div>
        </>}
      </div>
      {mode === "overlay" ? <Overlay before={before} after={after} steps={steps} /> : (
        <div className="reader-body">
          <Pane file={before} side="before" comparison={comparison} current={current} hidden={side !== "before"} onChoose={choose} control={controls.before} onMove={(page, part) => follow("before", page, part)} />
          <Pane file={after} side="after" comparison={comparison} current={current} hidden={side !== "after"} onChoose={choose} control={controls.after} onMove={(page, part) => follow("after", page, part)} />
          {listed && (
            <aside className="reader-panel changes" aria-label="Changes">
              {!differences.length && <p className="muted">No word was added or removed. "Overlay" shows what changed in the pictures and the layout.</p>}
              <ol>
                {differences.slice(0, shown).map(({ before: gone, after: fresh }, index) => (
                  <li key={index}><button type="button" aria-current={index === current} onClick={() => choose(index)}>
                    <small>Page {((fresh.boxes[0] ?? gone.boxes[0])?.page ?? 0) + 1}</small>
                    {gone.text && <del>{gone.text.slice(0, 200)}</del>}
                    {fresh.text && <ins>{fresh.text.slice(0, 200)}</ins>}
                  </button></li>
                ))}
              </ol>
              {shown < differences.length && <button type="button" className="button" onClick={() => setShown(shown + 1000)}>Show more</button>}
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

export default function Compare({ tool }: { tool: Tool }) {
  const { files, setFiles, add, remove, unlock } = useFiles();
  const [before, after] = files;
  const close = () => { for (const { key } of files) remove(key); };
  if (before?.state === "ready" && after?.state === "ready") return <Changes key={before.key + after.key} before={before} after={after} onSwap={() => setFiles([after, before])} onClose={close} />;
  return (
    <>
      {files.length > 0 && <div className="chosen-files">{files.map((file, index) => (file.state === "ready"
        ? <p key={file.key} className="note"><b>{index ? "After" : "Before"}</b> {file.name}</p>
        : <Waiting key={file.key} file={file} onUnlock={(password) => unlock(file.key, password)} />))}
        {files.length === 1 && <p className="center-text">Now the other version.</p>}
      </div>}
      {files.length < 2 && <DropZone accept={tool.accept} multiple={!files.length} onFiles={(added) => add(added.slice(0, 2 - files.length))} />}
      {!files.length && <p className="muted center-text compare-hint">Choose both files at once, or the older one first.</p>}
    </>
  );
}
