import { ArrowDown, ArrowUp, Indent, ListPlus, Outdent, Sparkles, Trash2, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { engine, runTool } from "../engine/client";
import type { Bookmark } from "../engine/views";
import type { Tool } from "../types";
import { useFailure } from "../ui/Boundary";
import { useSaid } from "../ui/live";
import type { OpenFile } from "../ui/useFiles";
import { ActionBar, Done, LivePage, OnePdf, Pager, ToolButton, useRun, useWidth } from "./shared";
import "./Bookmarks.css";

/** The tree as a list, each row knowing how deep it is. */
interface Row { id: string; title: string; page: number; uri: string; depth: number }

const flatten = (items: Bookmark[], depth = 0): Row[] => items.flatMap(({ title, page, uri, children }) => [{ id: crypto.randomUUID(), title, page, uri, depth }, ...flatten(children, depth + 1)]);

function nest(rows: Row[]): Bookmark[] {
  const root: Bookmark[] = [];
  const open: Bookmark[][] = [root];
  for (const { title, page, uri, depth } of rows) {
    const bookmark: Bookmark = { title, page, uri, children: [] };
    open.length = depth + 1;
    open[depth]!.push(bookmark);
    open.push(bookmark.children);
  }
  return root;
}

/** A row is at most one step deeper than the one before. */
function settle(rows: Row[]): Row[] {
  let before = -1;
  return rows.map((row) => { before = Math.min(row.depth, before + 1); return before === row.depth ? row : { ...row, depth: before }; });
}

function Editor({ tool, file }: { tool: Tool; file: OpenFile }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [past, setPast] = useState<Row[][]>([]);
  const [at, setAt] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [note, setNote] = useState("");
  useSaid(note);
  const [stage, width] = useWidth<HTMLDivElement>();
  const list = useRef<HTMLOListElement>(null);
  const run = useRun();
  const fail = useFailure();
  useEffect(() => { engine().bookmarks(file.key).then((items) => setRows(flatten(items))).catch(fail); }, [file.key]);

  if (!rows) return <p className="muted center-text">Reading the bookmarks</p>;
  if (run.result) return <Done run={run} />;

  const change = (next: Row[]) => { setPast([...past, rows]); setRows(settle(next)); setNote(""); };
  const index = rows.findIndex(({ id }) => id === at);
  const row = rows[index];
  /** The end of a row and of everything under it. */
  const endOf = (start: number) => { const next = rows.findIndex(({ depth }, position) => position > start && depth <= rows[start]!.depth); return next < 0 ? rows.length : next; };
  const edit = (id: string, values: Partial<Row>) => setRows(rows.map((each) => (each.id === id ? { ...each, ...values } : each)));
  const focus = (id: string) => requestAnimationFrame(() => list.current!.querySelector<HTMLInputElement>(`[data-id="${id}"] input`)!.focus());

  function add(): void {
    const fresh: Row = { id: crypto.randomUUID(), title: `Page ${page + 1}`, page, uri: "", depth: row?.depth ?? 0 };
    change(rows!.toSpliced(row ? endOf(index) : rows!.length, 0, fresh));
    setAt(fresh.id);
    requestAnimationFrame(() => list.current!.querySelector<HTMLInputElement>(`[data-id="${fresh.id}"] input`)!.select());
  }
  function move(by: -1 | 1): void {
    const end = endOf(index);
    const block = rows!.slice(index, end);
    let to = index - 1;
    if (by < 0) while (rows![to]!.depth > row!.depth) to--;
    else to = (rows![end]!.depth === row!.depth ? endOf(end) : end + 1) - block.length;
    change(rows!.toSpliced(index, block.length).toSpliced(to, 0, ...block));
    focus(row!.id);
  }
  function shift(by: -1 | 1): void {
    const end = endOf(index);
    change(rows!.map((each, position) => (position >= index && position < end ? { ...each, depth: Math.max(0, each.depth + by) } : each)));
    focus(row!.id);
  }
  async function find(): Promise<void> {
    const found = flatten(await engine().headings(file.key));
    if (!found.length) return setNote("No heading was found. The text may all be the same size, or the pages may be pictures.");
    change(found);
    setNote(`${found.length} heading${found.length > 1 ? "s" : ""} found.`);
  }
  function key(event: KeyboardEvent): void {
    if (event.key === "Tab" && row && event.altKey) { event.preventDefault(); shift(event.shiftKey ? -1 : 1); }
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) { event.preventDefault(); if (event.key === "ArrowUp" ? index > 0 : endOf(index) < rows!.length) move(event.key === "ArrowUp" ? -1 : 1); }
    if (event.key === "Enter") { event.preventDefault(); add(); }
  }

  const size = file.pages[page]!;
  return (
    <div className="work bookmarks-work">
      <div className="panel outline">
        <div className="row edit-row">
          <ToolButton icon={ListPlus} label="Add" title="Add a bookmark to the page shown" onClick={add} />
          <ToolButton icon={Outdent} label="Outer" disabled={!row?.depth} onClick={() => shift(-1)} />
          <ToolButton icon={Indent} label="Inner" disabled={!row || !index || row.depth > rows[index - 1]!.depth} onClick={() => shift(1)} />
          <ToolButton icon={ArrowUp} label="Up" disabled={!row || !index} onClick={() => move(-1)} />
          <ToolButton icon={ArrowDown} label="Down" disabled={!row || endOf(index) === rows.length} onClick={() => move(1)} />
          <ToolButton icon={Trash2} label="Delete" disabled={!row} onClick={() => change(rows.toSpliced(index, 1))} />
          <ToolButton icon={Undo2} label="Undo" disabled={!past.length} onClick={() => { setRows(past.at(-1)!); setPast(past.slice(0, -1)); }} />
        </div>
        {rows.length === 0 && <p className="muted">This PDF has no bookmarks. Go to a page and press Add, or let the headings make them.</p>}
        {note && <p className="muted">{note}</p>}
        <ol ref={list} className="rows" onKeyDown={key}>
          {rows.map((each) => (
            <li key={each.id} data-id={each.id} data-depth={each.depth} className={each.id === at ? "current" : ""} style={{ paddingLeft: Math.min(each.depth, 5) * 18 }}>
              <input type="text" aria-label="Title" value={each.title} onFocus={() => { setAt(each.id); if (each.page >= 0) setPage(each.page); }} onChange={(event) => edit(each.id, { title: event.target.value })} />
              <label><span>page</span> <input type="number" aria-label={`Page of ${each.title}`} min={1} max={file.pages.length} value={each.page < 0 ? "" : each.page + 1}
                onChange={(event) => { const to = event.target.valueAsNumber - 1; if (to >= 0 && to < file.pages.length) { edit(each.id, { page: to, uri: "" }); setPage(to); } }} /></label>
            </li>
          ))}
        </ol>
        <button type="button" className="button" onClick={find}><Sparkles aria-hidden /> {rows.length ? "Replace with the headings" : "Make from the headings"}</button>
        <ActionBar run={run} label={tool.action} disabled={rows.some(({ title }) => !title.trim())} onAction={() => run.run((report, signal) => runTool(tool.id, [{ name: file.name, bytes: file.bytes }], { tree: JSON.stringify(nest(rows)) }, report, signal))} />
      </div>
      <div className="stage">
        <Pager page={page} count={file.pages.length} onPage={setPage} />
        <div ref={stage} className="shown">{width > 0 && <LivePage key={page} pdf={file.key} page={page} size={size} width={Math.min(width, 620)} label={`Page ${page + 1}`} />}</div>
      </div>
    </div>
  );
}

export default function Bookmarks({ tool }: { tool: Tool }) {
  return <OnePdf tool={tool}>{(file) => <Editor key={file.key} tool={tool} file={file} />}</OnePdf>;
}
