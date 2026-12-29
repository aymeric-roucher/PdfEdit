import { ArrowLeft, ArrowRight, Copy, Ellipsis, FilePlus, FileUp, MousePointerClick, Redo2, RotateCcw, RotateCw, Scissors, Trash2, Undo2, type LucideIcon } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { engine, runTool } from "../engine/client";
import { parsePages } from "../engine/pages";
import type { PlannedPage } from "../ops/organize";
import { UserError, type GivenFile, type Tool } from "../types";
import { DropZone } from "../ui/DropZone";
import { extension, readFiles } from "../ui/files";
import { say } from "../ui/live";
import { useFiles, type OpenFile } from "../ui/useFiles";
import { ActionBar, Done, LivePage, ToolButton, useRun, useWidth, Waiting } from "./shared";
import "./Organize.css";

interface Item {
  id: string;
  file: string | null; // the key of its file, or null for a blank page
  page: number;
  size: { width: number; height: number };
  turn: number;
  deleted: boolean; // crossed out, and left behind when saving
}

/** What a click on a page does. */
type Click = "select" | "delete" | "turn";
const CLICKS: [Click, string, LucideIcon][] = [["select", "Select", MousePointerClick], ["delete", "Delete", Trash2], ["turn", "Turn", RotateCw]];
const TOUCH = matchMedia("(pointer: coarse)").matches;
const PRESS = TOUCH ? "Tap" : "Click";
const HINTS: Record<Click, string> = {
  select: `${PRESS} pages to select them. ${TOUCH ? "Hold one, then drag it" : "Drag"} to move ${TOUCH ? "it" : "them"}.`,
  delete: `${PRESS} the pages to delete. ${PRESS} again to keep one.`,
  turn: `${PRESS} a page to turn it.`,
};
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const turned = (item: Item, by: number): Item => ({ ...item, turn: (((item.turn + by) % 360) + 360) % 360 });

interface TileProps {
  item: Item;
  index: number;
  width: number;
  chosen: boolean;
  click: Click;
  drop: "before" | "after" | null;
  onPress: (id: string, range: boolean) => void;
}

const Tile = memo(function Tile({ item, index, width, chosen, click, drop, onPress }: TileProps) {
  const { width: w, height: h } = item.size;
  const sideways = item.turn % 180 !== 0;
  const fit = Math.min(width / (sideways ? h : w), (width * 1.35) / (sideways ? w : h));
  const pressed = { select: chosen, delete: item.deleted, turn: undefined }[click];
  return (
    <li className={`tile ${chosen ? "chosen" : ""} ${item.deleted ? "deleted" : ""} ${drop ? `drop-${drop}` : ""}`} data-index={index} data-id={item.id}>
      <button type="button" className="sheet" aria-pressed={pressed} aria-label={`Page ${index + 1}${item.file ? "" : ", blank"}${item.turn ? `, turned ${item.turn} degrees` : ""}${item.deleted ? ", deleted" : ""}`}
        style={{ height: width * 1.35 }} onClick={(event) => onPress(item.id, event.shiftKey)}>
        <span className="turning" aria-hidden style={{ rotate: `${item.turn}deg` }}>
          {item.file ? <LivePage pdf={item.file} page={item.page} size={item.size} width={Math.floor(w * fit)} label="" /> : <span className="live-page" style={{ width: Math.floor(w * fit), height: Math.floor(h * fit) }} />}
        </span>
        {item.deleted && <span className="mark"><Trash2 aria-hidden /> Deleted</span>}
      </button>
      <div className="under">{index + 1}</div>
    </li>
  );
});

/** Dragging tiles with the mouse, or with a finger after a long press. */
function useTileDrag(grid: RefObject<HTMLUListElement | null>, onDrop: (id: string, place: number) => void) {
  const [drag, setDrag] = useState<{ id: string; place: number } | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const dragged = useRef(false); // the click that ends a drag is not a click
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  function start(event: PointerEvent): void {
    dragged.current = false;
    const tile = (event.target as Element).closest<HTMLElement>("[data-id]");
    if (!tile || event.button) return;
    const id = tile.dataset.id!;
    const touch = event.pointerType !== "mouse";
    const from = { x: event.clientX, y: event.clientY };
    let at = from;
    let place = Number(tile.dataset.index);
    let active = false;
    let frame = 0;

    const follow = () => {
      const over = document.elementsFromPoint(at.x, at.y).map((element) => element.closest<HTMLElement>("[data-id]")).find((element) => element && grid.current!.contains(element));
      if (over) {
        const box = over.getBoundingClientRect();
        place = Number(over.dataset.index) + (at.x > box.left + box.width / 2 ? 1 : 0);
        setDrag((old) => (old?.id === id && old.place === place ? old : { id, place }));
      }
      if (ghost.current) ghost.current.style.translate = `${at.x + 12}px ${at.y - 44}px`;
      const edge = 110;
      const speed = at.y < edge ? at.y - edge : at.y > innerHeight - edge ? at.y - innerHeight + edge : 0;
      if (speed) scrollBy({ top: speed / 5, behavior: "instant" });
      frame = requestAnimationFrame(follow);
    };
    const begin = () => {
      active = true;
      dragged.current = true;
      setDrag({ id, place });
      if (touch) navigator.vibrate?.(15);
      follow();
    };
    const timer = touch ? setTimeout(begin, 350) : 0;
    const move = (moved: globalThis.PointerEvent) => {
      at = { x: moved.clientX, y: moved.clientY };
      if (active) return;
      const far = Math.hypot(at.x - from.x, at.y - from.y);
      if (touch && far > 10) end();
      if (!touch && far > 6) begin();
    };
    const hold = (moved: TouchEvent) => { if (active) moved.preventDefault(); };
    const end = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", end);
      removeEventListener("touchmove", hold);
      stop.current = null;
      setDrag(null);
    };
    const up = () => { end(); if (active) onDrop(id, place); };
    stop.current = end;
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", end);
    addEventListener("touchmove", hold, { passive: false });
  }
  return { drag, ghost, start, dragged };
}

export default function Organize({ tool }: { tool: Tool }) {
  const extracting = tool.mode === "extract";
  const [click, setClick] = useState<Click>(tool.mode === "delete" ? "delete" : tool.mode === "rotate" ? "turn" : "select");
  const [more, setMore] = useState(false);
  const { files, setFiles, add, unlock } = useFiles();
  const [items, setItems] = useState<Item[]>([]);
  const [past, setPast] = useState<Item[][]>([]);
  const [future, setFuture] = useState<Item[][]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [range, setRange] = useState("");
  const [each, setEach] = useState(false);
  const last = useRef<string | null>(null); // where a Shift click starts from
  const placed = useRef(new Set<string>()); // the files whose pages are already in the grid
  const insertAt = useRef<string | null>(null); // new pages go after this one
  const picker = useRef<HTMLInputElement>(null);
  const [attach, gridWidth, grid] = useWidth<HTMLUListElement>();
  const run = useRun();

  const latest = useRef(items);
  latest.current = items;
  const change = useCallback((next: Item[], said: string) => {
    say(said);
    const before = latest.current;
    setPast((all) => [...all, before]);
    setFuture([]);
    setItems(next);
  }, []);

  useEffect(() => {
    const ready = files.filter((file) => file.state === "ready" && !placed.current.has(file.key));
    if (!ready.length) return;
    const fresh = ready.flatMap((file) => { placed.current.add(file.key); return file.pages.map((size, page): Item => ({ id: `${file.key}-${page}`, file: file.key, page, size, turn: 0, deleted: false })); });
    if (!items.length) return setItems(fresh);
    const at = insertAt.current ? items.findIndex(({ id }) => id === insertAt.current) + 1 : items.length;
    change(items.toSpliced(at, 0, ...fresh), `${plural(fresh.length, "page")} added`);
  }, [files]);

  async function addFiles(added: GivenFile[]): Promise<void> {
    await run.run(async (report) => {
      const pdfs: GivenFile[] = [];
      for (const [index, file] of added.entries()) {
        report(index / added.length, `Opening ${file.name}`);
        pdfs.push(extension(file.name) === ".pdf" ? file : { ...file, name: file.name.replace(/\.[^.]+$/, ".pdf"), bytes: await engine().imageToPdf(file) });
      }
      add(pdfs);
      return null; // nothing to download yet
    });
  }

  function pick(after: string | null): void {
    insertAt.current = after;
    picker.current!.click();
  }
  function choose(ids: string[]): void {
    setChosen(new Set(ids));
    setRange("");
  }
  const press = useCallback((id: string, extend: boolean) => {
    if (dragged.current) return;
    const all = latest.current;
    const at = all.findIndex((item) => item.id === id), page = `Page ${at + 1}`;
    if (click === "turn") return change(all.with(at, turned(all[at]!, 90)), `${page} turned right`);
    if (click === "delete") return change(all.with(at, { ...all[at]!, deleted: !all[at]!.deleted }), `${page} ${all[at]!.deleted ? "kept" : "deleted"}`);
    setRange("");
    setChosen((old) => {
      const next = new Set(old);
      const from = all.findIndex((item) => item.id === last.current);
      const to = all.findIndex((item) => item.id === id);
      if (extend && from >= 0) for (const item of all.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(item.id);
      else if (!next.delete(id)) next.add(id);
      return next;
    });
    if (!extend) last.current = id;
  }, [click]);

  const isChosen = (item: Item) => chosen.has(item.id);
  const count = items.filter(isChosen).length;
  /** "Page 3", or "4 pages". */
  const named = (some: Item[]): string => (some.length === 1 ? `Page ${items.indexOf(some[0]!) + 1}` : plural(some.length, "page"));
  const alter = (some: Item[], how: (item: Item) => Item, said: string) => change(items.map((item) => (some.includes(item) ? how(item) : item)), `${named(some)} ${said}`);
  const turn = (by: number, some = count ? items.filter(isChosen) : items) => alter(some, (item) => turned(item, by), by < 0 ? "turned left" : "turned right");
  const erase = (some: Item[]) => alter(some, (item) => ({ ...item, deleted: true }), "deleted");
  const lastChosen = items.findLastIndex(isChosen);
  const place = lastChosen < 0 ? items.length : lastChosen + 1; // new pages go after the selection

  function moveTo(moving: Set<string>, to: number): void {
    const before = items.slice(0, to).filter(({ id }) => !moving.has(id));
    const after = items.slice(to).filter(({ id }) => !moving.has(id));
    const moved = items.filter(({ id }) => moving.has(id)), next = [...before, ...moved, ...after];
    if (next.some((item, index) => item !== items[index])) change(next, `${named(moved)} moved to place ${before.length + 1} of ${items.length}`);
  }
  const { drag, ghost, start, dragged } = useTileDrag(grid, (id, to) => moveTo(chosen.has(id) ? chosen : new Set([id]), to));
  const step = (by: -1 | 1) => {
    const first = items.findIndex(isChosen);
    moveTo(chosen, by < 0 ? Math.max(0, first - 1) : Math.min(items.length, lastChosen + 2));
  };
  function remove(): void {
    erase(items.filter(isChosen));
    choose([]);
  }
  function duplicate(): void {
    const copies = items.filter(isChosen).map((item) => ({ ...item, id: crypto.randomUUID() }));
    change(items.toSpliced(place, 0, ...copies), `${named(items.filter(isChosen))} duplicated`);
    choose(copies.map(({ id }) => id));
  }
  function blank(): void {
    const size = items[Math.max(0, place - 1)]?.size ?? { width: 595, height: 842 };
    change(items.toSpliced(place, 0, { id: crypto.randomUUID(), file: null, page: 0, size, turn: 0, deleted: false }), `Blank page added at place ${place + 1}`);
  }
  const travel = (from: Item[][], setFrom: typeof setPast, setTo: typeof setPast) => {
    setFrom(from.slice(0, -1));
    setTo((all) => [...all, items]);
    setItems(from.at(-1)!);
  };
  const undo = () => { if (past.length) { travel(past, setPast, setFuture); say("Undone"); } };
  const redo = () => { if (future.length) { travel(future, setFuture, setPast); say("Redone"); } };

  const [rangeProblem, setRangeProblem] = useState("");
  function writeRange(text: string): void {
    setRange(text);
    setRangeProblem("");
    if (!text.trim()) return setChosen(new Set());
    try {
      setChosen(new Set(parsePages(text, items.length).map((index) => items[index]!.id)));
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      setRangeProblem(error.message);
    }
  }

  function key(event: KeyboardEvent): void {
    if ((event.target as Element).matches("input")) return;
    const control = event.metaKey || event.ctrlKey;
    if (control && event.key.toLowerCase() === "z") { event.preventDefault(); return event.shiftKey ? redo() : undo(); }
    if (control && event.key.toLowerCase() === "a") { event.preventDefault(); return choose(items.map(({ id }) => id)); }
    const tile = (event.target as Element).closest<HTMLElement>("[data-id]");
    if (!tile) return;
    const index = Number(tile.dataset.index);
    const jump = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key];
    if (jump) {
      event.preventDefault();
      const to = Math.max(0, Math.min(items.length - 1, index + jump));
      if (event.altKey) moveTo(new Set([tile.dataset.id!]), to > index ? to + 1 : to);
      requestAnimationFrame(() => grid.current!.querySelector<HTMLElement>(`[data-index="${to}"] .sheet`)!.focus());
    }
    const aimed = count ? items.filter(isChosen) : [items[index]!];
    if (event.key === "Delete" || event.key === "Backspace") erase(aimed);
    if (event.key.toLowerCase() === "r" && !control) turn(90, aimed);
  }

  const kept = items.filter((item) => !item.deleted);
  const selected = kept.filter(isChosen);
  /** What the name of the extracted pages says: which one, or from which to which. */
  const suffixOf = (wanted: Item[]): string => {
    const numbers = wanted.map(({ page }) => page + 1), [first] = numbers, isInOrder = files.length === 1 && wanted.every(({ file }, index) => file && numbers[index] === first! + index);
    return !isInOrder ? "-pages" : wanted.length > 1 ? `-pages-${first}-${numbers.at(-1)}` : `-page-${first}`;
  };
  function make(wanted: Item[], suffix: string, apart: boolean): void {
    void run.run(async (report, signal) => {
      const used = files.filter((file) => file === files[0] || wanted.some((item) => item.file === file.key));
      const plan = wanted.map(({ file, page, size, turn }): PlannedPage => (file ? { file: used.findIndex(({ key }) => key === file), page, turn } : { ...size, turn }));
      return runTool(tool.id, used.map(({ name, bytes }) => ({ name, bytes })), { plan: JSON.stringify(plan), each: apart, suffix }, report, signal);
    });
  }
  function again(): void {
    setFiles([]);
    setItems([]);
    setPast([]);
    setFuture([]);
    choose([]);
    placed.current.clear();
  }

  const removed = items.length - kept.length;
  const columns = Math.max(2, Math.floor((gridWidth + 12) / 172));
  const width = Math.max(0, Math.floor((gridWidth - (columns - 1) * 12) / columns) - 18);
  const waiting = files.filter((file) => file.state !== "ready");

  if (run.result) return <Done run={run} />;
  return (
    <div className="organize-screen" onKeyDown={key}>
      {!files.length && <DropZone accept={tool.accept} multiple onFiles={addFiles} />}
      {waiting.map((file: OpenFile) => <Waiting key={file.key} file={file} onUnlock={(password) => unlock(file.key, password)} />)}
      {!files.length && run.problem && <p className="error center-text">{run.problem}</p>}
      {waiting.some((file) => file.state === "broken") && !items.length && <div className="row center"><button type="button" className="button" onClick={again}>Choose another file</button></div>}
      <div hidden={!items.length && !past.length}>
        <div className="tool-bar" role="toolbar" aria-label="Pages">
          <div className="clicks" role="radiogroup" aria-label={`${PRESS} on a page`}>
            <span className="muted">{PRESS} to</span>
            {CLICKS.map(([key, word, Icon]) => <label key={key} className={click === key ? "chosen" : ""}><input type="radio" name="click" checked={click === key} onChange={() => setClick(key)} /><Icon aria-hidden /> {word}</label>)}
          </div>
          <div className="acts">
            <ToolButton icon={RotateCcw} label={count ? "Turn left" : "All left"} onClick={() => turn(-90)} />
            <ToolButton icon={RotateCw} label={count ? "Turn right" : "All right"} onClick={() => turn(90)} />
            {count > 0 && <ToolButton icon={Trash2} label={`Delete ${count}`} title="Delete the selected pages" onClick={remove} />}
            <ToolButton icon={Undo2} label="Undo" disabled={!past.length} onClick={undo} />
            <ToolButton icon={Ellipsis} label="More" pressed={more} onClick={() => setMore(!more)} />
          </div>
          {more && (
            <div className="acts wide">
              <ToolButton icon={FileUp} label="Insert files" title={count ? "After the selection" : "At the end"} onClick={() => pick(items[lastChosen]?.id ?? null)} />
              <ToolButton icon={Copy} label="Duplicate" disabled={!count} onClick={duplicate} />
              <ToolButton icon={ArrowLeft} label="Earlier" disabled={!count} onClick={() => step(-1)} />
              <ToolButton icon={ArrowRight} label="Later" disabled={!count} onClick={() => step(1)} />
              <ToolButton icon={FilePlus} label="Blank page" title={count ? "After the selection" : "At the end"} onClick={blank} />
              <ToolButton icon={Redo2} label="Redo" disabled={!future.length} onClick={redo} />
            </div>
          )}
          {more && <p className="muted keys">With the keyboard: arrows go from page to page, Space selects, Alt and an arrow moves, R turns, Delete deletes.</p>}
          {(more || extracting) && (
            <div className="choose">
              <button type="button" className="button" onClick={() => choose(items.map(({ id }) => id))}>All</button>
              <button type="button" className="button" onClick={() => choose(items.filter((_, index) => index % 2 === 0).map(({ id }) => id))}>Odd</button>
              <button type="button" className="button" onClick={() => choose(items.filter((_, index) => index % 2).map(({ id }) => id))}>Even</button>
              <button type="button" className="button" disabled={!count} onClick={() => choose([])}>None</button>
              <input type="text" aria-label="Pages to select" placeholder="1-3, 7" value={range} onChange={(event) => writeRange(event.target.value)} />
            </div>
          )}
        </div>
        <input ref={picker} type="file" hidden multiple accept={tool.accept.join(",")} data-testid="insert-input" onChange={async (event) => { const added = await readFiles(event.target.files!); event.target.value = ""; await addFiles(added); }} />
        <p className="muted hint" aria-live="polite">{rangeProblem ? <span className="error">{rangeProblem}</span> : count ? `${count} of ${plural(items.length, "page")} selected.` : HINTS[click]}</p>
        <ul ref={attach} className={`tiles ${drag ? "dragging" : ""}`} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} onPointerDown={start} onContextMenu={(event) => { if (drag) event.preventDefault(); }}>
          {width > 0 && items.map((item, index) => (
            <Tile key={item.id} item={item} index={index} width={width} click={click} chosen={isChosen(item)} onPress={press}
              drop={!drag ? null : drag.place === index ? "before" : drag.place === items.length && index === items.length - 1 ? "after" : null} />
          ))}
          {width > 0 && <li className="add"><button type="button" style={{ minHeight: width * 1.35 }} onClick={() => pick(null)}><FileUp aria-hidden /> Add files</button></li>}
        </ul>
        <ActionBar run={run} label={extracting ? (selected.length ? `Extract ${plural(selected.length, "page")}` : "Choose pages to extract") : removed ? `Save without ${plural(removed, "page")}` : tool.action}
          disabled={extracting ? !selected.length : !kept.length} onAction={() => (extracting ? make(selected, suffixOf(selected), each) : make(kept, "-organized", false))}>
          {selected.length > 1 && <label className="apart"><input type="checkbox" checked={each} onChange={(event) => setEach(event.target.checked)} /> One file per page</label>}
          {!extracting && selected.length > 0 && <button type="button" className="button large" onClick={() => make(selected, suffixOf(selected), each)}><Scissors aria-hidden /> Extract {plural(selected.length, "page")}</button>}
        </ActionBar>
      </div>
      {drag && <div ref={ghost} className="ghost">{plural(chosen.has(drag.id) ? count : 1, "page")}</div>}
    </div>
  );
}
