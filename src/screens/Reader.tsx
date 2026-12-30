import { BookOpen, ChevronDown, ChevronUp, Ellipsis, Moon, PanelLeft, Presentation, Printer, Search, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { engine } from "../engine/client";
import type { Bookmark, Box } from "../engine/views";
import type { Tool } from "../types";
import { useSaid } from "../ui/live";
import type { OpenFile } from "../ui/useFiles";
import { PageLinks, PageText } from "./PageText";
import { LivePage, OnePdf, Pager, ToolButton, useWidth } from "./shared";
import "./Reader.css";

const GAP = 14;
interface Hit { page: number; boxes: Box[] }

function Tree({ items, onPage }: { items: Bookmark[]; onPage: (page: number) => void }) {
  return <ul>{items.map((item, index) => <li key={index}><button type="button" disabled={item.page < 0} onClick={() => onPage(item.page)}><span>{item.title}</span>{item.page >= 0 && <small>{item.page + 1}</small>}</button>{item.children.length > 0 && <Tree items={item.children} onPage={onPage} />}</li>)}</ul>;
}

/** One page at a time, as large as the screen. */
function Show({ file, start, onClose }: { file: OpenFile; start: number; onClose: (page: number) => void }) {
  const [page, setPage] = useState(start);
  const [screen, setScreen] = useState({ width: innerWidth, height: innerHeight });
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(page);
  latest.current = page;
  const go = (by: number) => setPage((old) => Math.max(0, Math.min(file.pages.length - 1, old + by)));
  useEffect(() => {
    const resize = () => setScreen({ width: innerWidth, height: innerHeight });
    let wasFull = false;
    const full = () => { if (document.fullscreenElement) wasFull = true; else if (wasFull) onClose(latest.current); };
    addEventListener("resize", resize);
    document.addEventListener("fullscreenchange", full);
    root.current!.focus();
    if (document.fullscreenEnabled) void root.current!.requestFullscreen();
    return () => {
      removeEventListener("resize", resize);
      document.removeEventListener("fullscreenchange", full);
      if (document.fullscreenElement) void document.exitFullscreen();
    };
  }, []);
  function key(event: KeyboardEvent): void {
    const by = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, " ": 1, Enter: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[event.key];
    if (by) { event.preventDefault(); go(by); }
    if (event.key === "Home") setPage(0);
    if (event.key === "End") setPage(file.pages.length - 1);
    if (event.key === "Escape") onClose(page);
  }
  const size = file.pages[page]!;
  const scale = Math.min(screen.width / size.width, screen.height / size.height);
  return createPortal(
    <div ref={root} className="reader-show" tabIndex={-1} role="dialog" aria-label="Presentation" onKeyDown={key} onClick={(event) => go(event.clientX < innerWidth / 3 ? -1 : 1)}>
      <LivePage key={page} pdf={file.key} page={page} size={size} width={Math.floor(size.width * scale)} label={`Page ${page + 1}`} />
      <button type="button" className="button" onClick={(event) => { event.stopPropagation(); onClose(page); }}><X aria-hidden /> {page + 1} / {file.pages.length}</button>
    </div>, document.body);
}

/** Every page as a picture, for the printer: it works the same in all browsers. */
function Print({ file, onDone }: { file: OpenFile; onDone: () => void }) {
  const [urls, setUrls] = useState<string[]>([]);
  const count = file.pages.length;
  useSaid("Preparing the pages");
  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    (async () => {
      const canvas = document.createElement("canvas");
      for (let page = 0; page < count && alive; page++) {
        const bitmap = await engine().render(file.key, page, 150 / 72);
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext("bitmaprenderer")!.transferFromImageBitmap(bitmap);
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
        made.push(URL.createObjectURL(blob!));
        if (alive) setUrls([...made]);
      }
    })().catch((error: Error) => { if (alive) onDone(); throw error; });
    return () => { alive = false; for (const url of made) URL.revokeObjectURL(url); };
  }, []);
  const images = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (urls.length < count) return;
    addEventListener("afterprint", onDone, { once: true });
    void Promise.all([...images.current!.querySelectorAll("img")].map((image) => image.decode())).then(() => print()).catch((error: Error) => { onDone(); throw error; });
    return () => removeEventListener("afterprint", onDone);
  }, [urls.length]);
  const sizes = new Map(file.pages.map(({ width, height }) => [`p${Math.round(width)}x${Math.round(height)}`, { width, height }]));
  return createPortal(
    <>
      <style>{[...sizes].map(([name, { width, height }]) => `@page ${name} { size: ${width}pt ${height}pt; margin: 0; }`).join("\n")}</style>
      <div ref={images} className="reader-print">{urls.map((url, page) => <img key={url} src={url} alt="" style={{ page: `p${Math.round(file.pages[page]!.width)}x${Math.round(file.pages[page]!.height)}` }} />)}</div>
      {urls.length < count && <div className="reader-preparing panel"><p>Preparing page {urls.length + 1} of {count}</p><progress value={urls.length} max={count} /><button type="button" className="button" onClick={onDone}>Cancel</button></div>}
    </>, document.body);
}

function Viewer({ file, close }: { file: OpenFile; close: () => void }) {
  const count = file.pages.length;
  const [panel, setPanel] = useState<"bookmarks" | "pages" | null>(null);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [zoom, setZoom] = useState(1); // 1 fits the width
  const [two, setTwo] = useState(false);
  const [dark, setDark] = useState(false);
  const [more, setMore] = useState(false);
  const [page, setPage] = useState(0);
  const [showing, setShowing] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [attach, room, scroller] = useWidth<HTMLDivElement>();

  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [hit, setHit] = useState(0);
  const [looked, setLooked] = useState(count); // pages already searched
  const search = useRef(0);

  useEffect(() => { void engine().bookmarks(file.key).then(setBookmarks); }, [file.key]);
  useEffect(() => { document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = ""; }; }, []);

  const rows = useMemo(() => {
    const list: number[][] = [];
    for (let index = 0; index < count; index += two ? 2 : 1) list.push(two && index + 1 < count ? [index, index + 1] : [index]);
    return list;
  }, [count, two]);
  const widest = useMemo(() => Math.max(...rows.map((row) => row.reduce((sum, index) => sum + file.pages[index]!.width, 0))), [rows]);
  const scale = Math.max(0.05, (Math.min(room - 24, two ? 1500 : 900) - (two ? GAP : 0)) / widest) * zoom;
  const tops = useMemo(() => {
    let top = GAP;
    return rows.map((row) => { const here = top; top += Math.max(...row.map((index) => file.pages[index]!.height)) * scale + GAP; return here; });
  }, [rows, scale]);
  const rowOf = (index: number) => Math.floor(index / (two ? 2 : 1));

  function goTo(index: number, y = 0): void {
    scroller.current!.scrollTo({ top: tops[rowOf(index)]! - 8 + Math.max(0, y * scale - scroller.current!.clientHeight / 3) });
    setPage(index);
    if (innerWidth <= 860) setPanel(null);
  }
  // The same place stays in view when the size changes.
  const place = useRef({ page: 0, part: 0 });
  useLayoutEffect(() => {
    if (!room) return;
    const row = rowOf(place.current.page);
    scroller.current!.scrollTop = tops[row]! + place.current.part * scale;
  }, [scale, two]);
  function scrolled(): void {
    const top = scroller.current!.scrollTop;
    let row = tops.findIndex((start) => start > top + 1) - 1;
    if (row === -2) row = tops.length - 1;
    row = Math.max(0, row);
    place.current = { page: rows[row]![0]!, part: (top - tops[row]!) / scale };
    // The page that counts is the one in the middle of the screen.
    let middle = tops.findIndex((start) => start > top + scroller.current!.clientHeight / 2) - 1;
    if (middle === -2) middle = tops.length - 1;
    setPage(rows[Math.max(0, middle)]![0]!);
  }

  async function find(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (hits?.length && looked === count) return step(1);
    const mine = ++search.current;
    const found: Hit[] = [];
    setHits([]);
    setHit(0);
    for (let index = 0; index < count; index++) {
      const places = await engine().find(file.key, index, query.trim());
      if (mine !== search.current) return;
      if (places.length && !found.length) goTo(index, places[0]![0]![1]);
      found.push(...places.map((boxes) => ({ page: index, boxes })));
      if (places.length || index % 20 === 0 || index === count - 1) { setHits([...found]); setLooked(index + 1); }
    }
  }
  function type(text: string): void {
    search.current++;
    setQuery(text);
    setHits(null);
    setLooked(count);
  }
  function step(by: number): void {
    const next = (hit + by + hits!.length) % hits!.length;
    setHit(next);
    goTo(hits![next]!.page, hits![next]!.boxes[0]![1]);
  }
  const zoomBy = (factor: number) => setZoom((old) => Math.max(0.25, Math.min(6, old * factor)));

  useEffect(() => {
    const element = scroller.current!;
    // Not passive, so that the browser does not zoom the whole site.
    const wheel = (event: WheelEvent) => { if (event.ctrlKey || event.metaKey) { event.preventDefault(); zoomBy(Math.exp(-event.deltaY / 200)); } };
    const key = (event: globalThis.KeyboardEvent) => {
      if (!element.checkVisibility()) return; // another page is shown
      const control = event.ctrlKey || event.metaKey;
      if (control && event.key.toLowerCase() === "f") { event.preventDefault(); setSearching(true); requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".finder input")!.select()); }
      if (control && event.key.toLowerCase() === "p") { event.preventDefault(); setPrinting(true); }
      if (control && (event.key === "+" || event.key === "=")) { event.preventDefault(); zoomBy(1.2); }
      if (control && event.key === "-") { event.preventDefault(); zoomBy(1 / 1.2); }
      if (control && event.key === "0") { event.preventDefault(); setZoom(1); }
    };
    element.addEventListener("wheel", wheel, { passive: false });
    addEventListener("keydown", key);
    element.focus();
    return () => { element.removeEventListener("wheel", wheel); removeEventListener("keydown", key); };
  }, []);

  const hitsOn = useMemo(() => Map.groupBy((hits ?? []).map((each, index) => ({ ...each, index })), (each) => each.page), [hits]);
  return (
    <div className={`reader ${dark ? "dark-pages" : ""}`}>
      <div className="reader-bar" role="toolbar" aria-label="Reader">
        <ToolButton icon={X} label="Close" onClick={close} />
        <ToolButton icon={PanelLeft} label="Contents" pressed={panel !== null} onClick={() => setPanel(panel ? null : bookmarks.length ? "bookmarks" : "pages")} />
        <ToolButton icon={Search} label="Search" pressed={searching} onClick={() => { setSearching(!searching); if (searching) type(""); }} />
        <ToolButton icon={ZoomOut} label="Smaller" onClick={() => zoomBy(1 / 1.2)} />
        <ToolButton icon={ZoomIn} label="Larger" onClick={() => zoomBy(1.2)} />
        <span className={`rare ${more ? "open" : ""}`}>
          <Pager page={page} count={count} onPage={goTo} />
          <ToolButton icon={BookOpen} label="Two pages" pressed={two} onClick={() => setTwo(!two)} />
          <ToolButton icon={Moon} label="Dark pages" pressed={dark} onClick={() => setDark(!dark)} />
          <ToolButton icon={Presentation} label="Present" onClick={() => setShowing(true)} />
          <ToolButton icon={Printer} label="Print" onClick={() => setPrinting(true)} />
        </span>
        <span className="only-phone"><ToolButton icon={Ellipsis} label="More" pressed={more} onClick={() => setMore(!more)} /></span>
        {searching && (
          <form className="finder" role="search" onSubmit={find}>
            <input type="search" autoFocus aria-label="Text to find" placeholder="Find in this PDF" value={query} onChange={(event) => type(event.target.value)} />
            {hits === null ? <button className="button primary" disabled={!query.trim()}>Find</button> : (
              <>
                <span role="status" className="muted">{hits.length ? `${hit + 1} of ${hits.length}${looked < count ? "+" : ""}` : looked < count ? `Page ${looked} of ${count}` : "Not found"}</span>
                <button type="button" className="icon" aria-label="Previous result" disabled={!hits.length} onClick={() => step(-1)}><ChevronUp /></button>
                <button type="button" className="icon" aria-label="Next result" disabled={!hits.length} onClick={() => step(1)}><ChevronDown /></button>
              </>
            )}
            {hits?.length === 0 && looked === count && <small>If the pages are pictures, <a href="/ocr-pdf">recognize their text</a> first.</small>}
          </form>
        )}
      </div>
      <div className="reader-body">
        {panel && (
          <aside className="reader-panel">
            <div className="tabs" role="tablist">
              <button type="button" role="tab" aria-selected={panel === "bookmarks"} onClick={() => setPanel("bookmarks")}>Bookmarks</button>
              <button type="button" role="tab" aria-selected={panel === "pages"} onClick={() => setPanel("pages")}>Pages</button>
            </div>
            {panel === "bookmarks" ? (bookmarks.length ? <nav className="tree" aria-label="Bookmarks"><Tree items={bookmarks} onPage={goTo} /></nav> : <p className="muted">This PDF has no bookmarks.</p>) : (
              <ul className="thumbs" data-scroller>{file.pages.map((size, index) => <li key={index}><button type="button" aria-label={`Go to page ${index + 1}`} aria-current={index === page} onClick={() => goTo(index)}><LivePage pdf={file.key} page={index} size={size} width={96} label="" />{index + 1}</button></li>)}</ul>
            )}
          </aside>
        )}
        <div ref={attach} className="scroller" data-scroller tabIndex={0} role="region" aria-label={`Pages of ${file.name}`} onScroll={scrolled}>
          {room > 0 && rows.map((row) => (
            <div key={row[0]} className="page-row" style={{ gap: GAP, marginBottom: GAP }}>
              {row.map((index) => {
                const size = file.pages[index]!;
                return (
                  <LivePage key={index} pdf={file.key} page={index} size={size} width={size.width * scale} label={`Page ${index + 1}`}>
                    {hitsOn.get(index)?.flatMap(({ boxes, index: number }) => boxes.map(([left, top, right, bottom], part) => <span key={`${number}-${part}`} className={`hit ${number === hit ? "current" : ""}`} style={{ left: left * scale, top: top * scale, width: (right - left) * scale, height: (bottom - top) * scale }} />))}
                    <PageText pdf={file.key} page={index} scale={scale} />
                    <PageLinks pdf={file.key} page={index} scale={scale} onPage={goTo} />
                  </LivePage>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <span className="page-badge only-phone">{page + 1} / {count}</span>
      {showing && <Show file={file} start={page} onClose={(last) => { setShowing(false); goTo(last); }} />}
      {printing && <Print file={file} onDone={() => setPrinting(false)} />}
    </div>
  );
}

export default function Reader({ tool }: { tool: Tool }) {
  return <OnePdf tool={tool}>{(file, close) => <Viewer key={file.key} file={file} close={close} />}</OnePdf>;
}
