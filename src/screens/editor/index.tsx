import { Minus, Plus, Redo2, Undo2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { engine, isUserError } from "../../engine/client";
import type { Box } from "../../engine/edit-types";
import type { Trace } from "../../engine/edit-traces";
import type { Result, Tool } from "../../types";
import { useFailure } from "../../ui/Boundary";
import { DropZone } from "../../ui/DropZone";
import { FileList } from "../../ui/FileList";
import { asTold, say } from "../../ui/live";
import { ResultView } from "../../ui/ResultView";
import { leaveUnsaved, mayGoOn, startAgain, useOwnStep, useResult, useShown, useUnsaved, whatIsAhead } from "../../ui/router";
import { PageImage } from "../../ui/Thumbnail";
import { useFiles, type OpenFile } from "../../ui/useFiles";
import { KeyHint, MoreMenu, OptionBar, StyleSheet, ToolBar, useTold } from "./Bars";
import "./editor.css";
import { FindPanel } from "./FindPanel";
import { frameOf, nameOf } from "./objects";
import { hasStops, isReachable, PageView, REACHABLE } from "./PageView";
import { RedactReview } from "./RedactReview";
import { SignDialog } from "./SignDialog";
import { Editor, hasCopied, nameOfPlace } from "./store";
import { notSaved } from "../shared";

const FIRST: Record<string, Partial<Editor>> = {
  annotate: { tool: "highlight" }, text: { tool: "text" }, image: { tool: "image" }, whiteout: { tool: "cover" }, fill: { tool: "fill", filling: true }, form: { tool: "form-text" },
  link: { tool: "link" }, sign: { tool: "sign", panel: "sign", filling: true }, redact: { tool: "redact" }, replace: { panel: "find" },
};

export default function EditorScreen({ tool }: { tool: Tool }) {
  const { files, setFiles, add, remove, unlock } = useFiles(), [file] = files;
  const [editor, setEditor] = useState<Editor | null>(null), [result, setResult] = useResult(), shown = useShown();
  const ready = file?.state === "ready" ? file.key : "", fail = useFailure();
  useEffect(() => {
    if (!ready) return;
    let made: Editor | null = null, alive = true;
    engine().editOpen(ready, file!.bytes).then((sizes) => {
      made = new Editor(ready, file!.name, file!.bytes, sizes, engine());
      Object.assign(made, FIRST[tool.mode ?? ""], { keys: keys.current });
      if (alive) setEditor(made); else made.close();
    }).catch(fail);
    return () => { alive = false; made?.close(); setEditor(null); };
  }, [ready]);

  // The keyboard is in use from the first Tab, or the first button pressed with it, until a pointer is.
  const keys = useRef(false);
  useEffect(() => {
    const hand = (event: Event) => {
      const { key } = event as KeyboardEvent, now = event.type === "keydown" && (keys.current || key === "Tab" || (/^(Enter| |Arrow.*)$/.test(key) && document.activeElement!.matches("button, a")));
      if (now === keys.current) return;
      keys.current = now;
      editor?.set({ keys: now });
    };
    addEventListener("keydown", hand, true);
    addEventListener("pointerdown", hand, true);
    return () => { removeEventListener("keydown", hand, true); removeEventListener("pointerdown", hand, true); };
  }, [editor]);

  useEffect(() => {
    const title = result && document.querySelector<HTMLElement>(".result h2");
    if (!title) return;
    title.tabIndex = -1;
    title.focus();
  }, [result]);

  const startOver = () => { for (const { key } of files) remove(key); setFiles([]); };
  const ahead = whatIsAhead();
  if (!file) return <>{ahead && <p className="row center go-back"><button type="button" className="button primary large" onClick={() => history.forward()}><Redo2 aria-hidden /> Go back to {ahead}</button></p>}<DropZone accept={tool.accept} multiple={false} onFiles={add} /></>;
  if (file.state === "broken") return <div className="panel narrow"><p className="error">This PDF is damaged and cannot be opened here. The tool <a href="/repair-pdf">Repair PDF</a> may save it.</p><button type="button" className="button" onClick={startOver}>Choose another file</button></div>;
  if (!editor) return file.state === "locked" ? <div className="panel narrow"><FileList files={files} sortable={false} onOrder={setFiles} onRemove={remove} onUnlock={unlock} /></div> : <p className="muted opening">Opening {file.name}</p>;
  return (
    <>
      {result && <ResultView result={result} onAgain={startAgain} />}
      <Workspace editor={editor} file={file} away={!shown || result !== undefined} onClose={startOver} onSaved={setResult} />
    </>
  );
}

function Workspace({ editor, file, away, onClose, onSaved }: { editor: Editor; file: OpenFile; away: boolean; onClose: () => void; onSaved: (result: Result) => void }) {
  const version = useSyncExternalStore(editor.subscribe, () => editor.version);
  const shell = useRef<HTMLDivElement>(null), scroller = useRef<HTMLDivElement>(null), anchor = useRef<{ x: number; y: number; sheet: Element; across: number; down: number } | null>(null), pageBox = useRef<HTMLInputElement>(null);
  const [near, setNear] = useState<Set<number>>(new Set([0])), [saving, setSaving] = useState(false), [problem, setProblem] = useState(""), [traces, setTraces] = useState<Trace[] | null>(null);
  const { sizes, zoom, count, notice } = editor, changed = count ? `${count} change${count > 1 ? "s" : ""}${editor.unsaved ? "" : ", saved"}` : "", open = editor.object(editor.selected ?? editor.typing);

  // The count of changes waits, and is not told over the name of the next text or field.
  useEffect(() => {
    if (!changed || away || editor.panel.includes("find")) return; // the result and the search have their own words
    const later = setTimeout(() => { if (!document.activeElement!.closest(".field-box, .text-box")) say(changed); }, 1000);
    return () => clearTimeout(later);
  }, [changed, away]);
  const undo = () => { if (editor.canUndo) { editor.undo(); say("Undone"); } };
  const redo = () => { if (editor.canRedo) { editor.redo(); say("Redone"); } };
  const moved = useRef(0);
  /** Tell what the arrows did once they rest: a key can be held. */
  const tellMove = (words: string) => { clearTimeout(moved.current); moved.current = window.setTimeout(() => say(words), 400); };
  function remove(): void {
    const place = editor.selected!, object = editor.object(place);
    if (object) { clearTimeout(moved.current); say(`${editor.signatures.has(place.id) ? "Signature" : nameOf(object, (box) => editor.wordsUnder(place.page, box))} removed`); }
    editor.remove();
  }
  useTold(problem || notice);

  async function save(chosen?: string[]): Promise<void> {
    if (saving || !mayGoOn()) return;
    (document.activeElement as HTMLElement | null)?.blur();
    setSaving(true);
    setProblem("");
    setTraces(null);
    await (chosen ? Promise.resolve([]) : editor.traces()).then(async (found) => {
      if (found.length) { setTraces(found); return; }
      const { bytes, ...told } = await editor.save(chosen);
      if (editor.isClosed) return;
      const saved = { name: file.name.replace(/(\.pdf)?$/i, `${editor.suffix}.pdf`), bytes, type: "application/pdf" };
      onSaved({ files: [saved], ...told, page: editor.changedPage });
    }).catch((error: Error) => {
      if (editor.isClosed) return;
      setProblem(notSaved(error));
      if (!isUserError(error)) throw asTold(error);
    }).finally(() => setSaving(false));
  }

  useEffect(() => {
    const again = () => void editor.retry();
    addEventListener("online", again);
    return () => removeEventListener("online", again);
  }, [editor]);

  // The focus is never nowhere: it goes to the pages, where the keys act on what is selected.
  useEffect(() => { if (document.activeElement === document.body) scroller.current!.focus({ preventScroll: true }); }, [editor]);
  useEffect(() => {
    if (!editor.keys || away) return;
    const later = setTimeout(() => { if (!editor.typing && document.activeElement === document.body) scroller.current!.focus({ preventScroll: true }); }); // not while it goes from one text to the next
    return () => clearTimeout(later);
  });

  const prepare = (page: number) => { if (sizes[page]) setNear((before) => (before.has(page) ? before : new Set(before).add(page))); };

  /** Tab goes on to the next page that has something to change, even if that page is not drawn yet. */
  function tab(event: KeyboardEvent): void {
    const view = scroller.current!, active = document.activeElement!, step = event.shiftKey ? -1 : 1, sheet = active.closest<HTMLElement>(".sheet");
    if (!view.contains(active) || (!sheet && step < 0) || !hasStops(editor.tool)) return;
    const isBeside = (other: Element) => other !== active && !(active.matches("[type=radio]") && active.getAttribute("name") === other.getAttribute("name")) && Boolean(active.compareDocumentPosition(other) & (step > 0 ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING));
    if (sheet && [...sheet.querySelectorAll(REACHABLE)].some(isBeside)) { prepare(Number(sheet.dataset.page) + step); return; }
    let page = (sheet ? Number(sheet.dataset.page) : editor.page - 1) + step;
    while (sizes[page] && editor.contents.has(page) && !isReachable(editor, page)) page += step;
    if (!sizes[page]) return;
    event.preventDefault();
    void (async () => {
      for (; sizes[page]; page += step) {
        await editor.load(page);
        if (!isReachable(editor, page)) continue;
        prepare(page);
        editor.set({ aim: { page, last: step < 0 } });
        return;
      }
      (step > 0 ? shell.current!.querySelector<HTMLElement>(".find-panel input, .page-number input") : view)?.focus();
    })();
  }

  editor.visible = (page) => {
    const view = scroller.current!.getBoundingClientRect(), sheet = scroller.current!.querySelector(`[data-page="${page}"]`)!.getBoundingClientRect(), left = Math.max(sheet.left, view.left), top = Math.max(sheet.top, view.top);
    return { x: (left - sheet.left) / editor.zoom, y: (top - sheet.top) / editor.zoom, w: (Math.min(sheet.right, view.right) - left) / editor.zoom, h: (Math.min(sheet.bottom, view.bottom) - top) / editor.zoom };
  };
  /** Enter does what a click in the middle of the page on screen would do. */
  function put(): void {
    const { x, y, w, h } = editor.visible(editor.page);
    void editor.putByKeys(editor.page, x + w / 2, y + h / 2);
  }

  // A key has no pointer to follow: the signature goes to the middle of the page on screen, ready to be moved. A finger says where.
  useEffect(() => {
    if (editor.tool !== "place") return;
    if (editor.keys) put(); else if (matchMedia("(pointer: coarse)").matches) say("Tap where to put your signature, on any page"); // the bar shows it
  }, [editor.tool]);

  const leave = () => !editor.unsaved || leaveUnsaved();
  useUnsaved(() => editor.unsaved, () => `${file.name}${editor.count ? `, ${editor.count} change${editor.count > 1 ? "s" : ""}` : ""}`);

  // The page behind does not scroll. On a phone the keyboard takes a part of the screen: the editor fits in what is left.
  useEffect(() => {
    if (away) return;
    const { visualViewport: view } = window, root = document.documentElement;
    root.classList.add("editing");
    const place = () => { shell.current!.style.height = `${view!.height}px`; shell.current!.style.top = `${view!.offsetTop}px`; };
    place();
    view!.addEventListener("resize", place);
    view!.addEventListener("scroll", place);
    return () => { root.classList.remove("editing"); view!.removeEventListener("resize", place); view!.removeEventListener("scroll", place); };
  }, [away]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (editor.unsaved) event.preventDefault(); };
    const follow = (event: MouseEvent) => {
      if (away) return;
      const link = (event.target as Element).closest("a");
      if (link?.origin === location.origin && !link.target && !link.download && !leave()) event.preventDefault();
    };
    addEventListener("beforeunload", warn);
    document.addEventListener("click", follow, true);
    return () => { removeEventListener("beforeunload", warn); document.removeEventListener("click", follow, true); };
  }, [editor, away]);

  useOwnStep(onClose);

  useLayoutEffect(() => {
    const { clientWidth } = scroller.current!, widest = Math.max(...sizes.map(({ width }) => width)), room = clientWidth - (clientWidth < 700 ? 16 : 64);
    editor.set({ zoom: Math.min(room / widest, 1.6) });
  }, [editor]);

  useEffect(() => {
    const observer = new IntersectionObserver((entries) => setNear((before) => {
      const next = new Set(before);
      for (const { target, isIntersecting } of entries) { const page = Number((target as HTMLElement).dataset.page); if (isIntersecting) next.add(page); else if (!target.contains(document.activeElement)) next.delete(page); }
      return next;
    }), { root: scroller.current, rootMargin: "80% 0px" });
    for (const sheet of scroller.current!.querySelectorAll(".sheet")) observer.observe(sheet);
    return () => observer.disconnect();
  }, [editor]);

  const tellPage = () => { if (pageBox.current) pageBox.current.value = String(editor.page + 1); };
  useEffect(() => { if (document.activeElement !== pageBox.current) tellPage(); }, [editor.page]); // not under the fingers of who writes 12, which goes by page 1
  useEffect(() => { shell.current!.querySelector(".thumbs [aria-current]")?.scrollIntoView({ block: "nearest" }); }, [editor.page]);

  /** In a very small window the bars scroll away: the name and Save come back when one goes up. Elsewhere there is nothing to scroll. */
  const showBars = (isShown: boolean) => { shell.current!.scrollTop = shell.current!.querySelector<HTMLElement>(isShown ? ".editor-top" : ".editor-middle")!.offsetTop; };
  useEffect(() => showBars(true), [editor.tool]);

  /** Change the size of the pages around a point of the screen, which stays in place. */
  function zoomTo(next: number, x?: number, y?: number): void {
    const view = scroller.current!, sheets = [...view.querySelectorAll(".sheet")], { left, top } = view.getBoundingClientRect(), at = { x: x ?? left + view.clientWidth / 2, y: y ?? top + view.clientHeight / 2 };
    const sheet = sheets.find((each) => each.getBoundingClientRect().bottom > at.y) ?? sheets.at(-1)!, from = sheet.getBoundingClientRect();
    anchor.current = { ...at, sheet, across: (at.x - from.left) / editor.zoom, down: (at.y - from.top) / editor.zoom };
    editor.set({ zoom: Math.min(6, Math.max(0.2, next)) });
  }
  useLayoutEffect(() => {
    if (!anchor.current) return;
    const { x, y, sheet, across, down } = anchor.current, { left, top } = sheet.getBoundingClientRect();
    anchor.current = null;
    scroller.current!.scrollBy(left + across * zoom - x, top + down * zoom - y);
  }, [zoom]);

  useEffect(() => {
    const view = scroller.current!;
    const wheel = (event: WheelEvent) => { if (event.ctrlKey || event.metaKey) { event.preventDefault(); zoomTo(editor.zoom * Math.exp(-event.deltaY * (event.deltaMode ? 0.05 : 0.006)), event.clientX, event.clientY); } };
    let pinch: { distance: number; zoom: number } | null = null;
    const apart = ([a, b]: TouchList) => Math.hypot(a!.clientX - b!.clientX, a!.clientY - b!.clientY);
    const touch = (event: TouchEvent) => {
      if (event.touches.length !== 2) { pinch = null; return; }
      event.preventDefault();
      if (event.type === "touchstart") pinch = { distance: apart(event.touches), zoom: editor.zoom };
      else if (pinch) zoomTo((pinch.zoom * apart(event.touches)) / pinch.distance, (event.touches[0]!.clientX + event.touches[1]!.clientX) / 2, (event.touches[0]!.clientY + event.touches[1]!.clientY) / 2);
    };
    let above = 0;
    const scroll = () => {
      if (above !== view.scrollTop) showBars(view.scrollTop < above);
      above = view.scrollTop;
      const middle = view.getBoundingClientRect().top + view.clientHeight / 2, sheets = [...view.querySelectorAll<HTMLElement>(".sheet")];
      let low = 0, high = sheets.length - 1;
      while (low < high) { const half = (low + high) >> 1; if (sheets[half]!.getBoundingClientRect().bottom < middle) low = half + 1; else high = half; }
      if (low !== editor.page) editor.set({ page: low });
    };
    view.addEventListener("wheel", wheel, { passive: false });
    view.addEventListener("touchstart", touch, { passive: false });
    view.addEventListener("touchmove", touch, { passive: false });
    view.addEventListener("touchend", touch);
    view.addEventListener("scroll", scroll, { passive: true });
    return () => { view.removeEventListener("wheel", wheel); view.removeEventListener("touchstart", touch); view.removeEventListener("touchmove", touch); view.removeEventListener("touchend", touch); view.removeEventListener("scroll", scroll); };
  }, [editor]);

  const goTo = (page: number, box?: Box) => {
    const sheet = scroller.current!.querySelector<HTMLElement>(`[data-page="${page}"]`)!, view = scroller.current!;
    const from = sheet.getBoundingClientRect(), { left, top } = view.getBoundingClientRect();
    view.scrollBy({ top: from.top - top + (box ? box.y * editor.zoom - view.clientHeight / 3 : -12), left: box ? from.left - left + (box.x + box.w / 2) * editor.zoom - view.clientWidth / 2 : 0 });
  };

  /** The arrows go from page to page in their list, which is one stop for Tab. */
  function turn(event: React.KeyboardEvent): void {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key], next = step && shell.current!.querySelector<HTMLElement>(`.thumbs button:nth-child(${editor.page + 1 + step})`);
    if (!next) return;
    event.preventDefault();
    goTo(editor.page + step);
    next.focus();
  }

  // On a phone the letters of a page are too small to put a cursor between them: the page grows while one types.
  const smaller = useRef<{ before: number; now: number } | null>(null);
  useEffect(() => {
    if (!matchMedia("(pointer: coarse)").matches) return;
    const typing = editor.typing, box = typing && editor.boxes.get(nameOfPlace(typing))?.box.getBoundingClientRect(), size = editor.currentStyle()?.size ?? 12;
    if (typing && box && size * editor.zoom < 12) {
      const caret = getSelection()?.rangeCount ? getSelection()!.getRangeAt(0).getClientRects()[0] : undefined, before = smaller.current?.before ?? editor.zoom, now = Math.min(15 / size, 3 * before);
      if (now > editor.zoom) { zoomTo(now, caret?.left ?? box.left, caret?.top ?? box.top); smaller.current = { before, now }; }
    }
    if (typing) return;
    const back = setTimeout(() => { if (smaller.current?.now === editor.zoom) zoomTo(smaller.current.before); smaller.current = null; }, 250);
    return () => clearTimeout(back);
  }, [nameOfPlace(editor.typing)]);

  // What is typed or selected stays in view, above the keyboard.
  useEffect(() => {
    const place = editor.typing ?? editor.selected, view = scroller.current!;
    if (!place || editor.dragging) return;
    // A scroll after which it is out of view is one of the person, who went elsewhere: the view is theirs until they come back to it.
    let from = view.scrollTop, height = view.clientHeight, isLeft = false;
    const reveal = (event?: Event) => {
      const object = editor.object(place), sheet = view.querySelector<HTMLElement>(`[data-page="${place.page}"]`)!;
      if (!object || !sheet) return;
      const over = shell.current!.querySelector(".style-sheet")?.getBoundingClientRect();
      const caret = editor.typing && getSelection()?.rangeCount ? getSelection()!.getRangeAt(0).getClientRects()[0] : undefined, { top, bottom: end } = view.getBoundingClientRect(), frame = frameOf(object), sheetTop = sheet.getBoundingClientRect().top;
      const high = caret?.top ?? sheetTop + frame.y * editor.zoom, low = caret?.bottom ?? sheetTop + Math.min(frame.y + frame.h, frame.y + 60) * editor.zoom;
      const bottom = over && over.bottom > end ? over.top : end; // on a phone the sheet covers the end of the page
      if (view.scrollTop !== from && view.clientHeight === height) isLeft = low < top || high > end;
      if (isLeft || event?.type === "scroll") { from = view.scrollTop; height = view.clientHeight; return; }
      if (low > bottom - 16) view.scrollTop += low - bottom + 40;
      else if (high < top + 8) view.scrollTop -= top - high + 40;
      from = view.scrollTop;
      height = view.clientHeight;
    };
    const later = setTimeout(reveal, 60);
    visualViewport!.addEventListener("resize", reveal);
    view.addEventListener("scroll", reveal, { passive: true });
    return () => { clearTimeout(later); visualViewport!.removeEventListener("resize", reveal); view.removeEventListener("scroll", reveal); };
  }, [nameOfPlace(editor.typing), nameOfPlace(editor.selected), editor.panel === "style"]);

  useEffect(() => {
    if (away) return;
    const typingElsewhere = () => Boolean(document.activeElement?.closest("input:not([type=checkbox]):not([type=radio]), textarea, select, dialog"));
    const onPage = (withStops = false) => document.activeElement === document.body || Boolean(document.activeElement?.matches(`.sheets, .text-end, ${withStops ? ".stop, .read-line" : ".stop[aria-pressed=true]"}`)); // on a button, keys act on the button
    const key = (event: KeyboardEvent) => {
      const command = event.metaKey || event.ctrlKey, letter = event.key.toLowerCase();
      if (command && letter === "s") { event.preventDefault(); void save(); return; }
      if (command && letter === "f") { event.preventDefault(); editor.set({ panel: "find" }); return; }
      if (command && (letter === "z" || letter === "y")) { event.preventDefault(); if (letter === "y" || event.shiftKey) redo(); else undo(); return; }
      if (command && (letter === "=" || letter === "+" || letter === "-")) { event.preventDefault(); zoomTo(editor.zoom * (letter === "-" ? 1 / 1.2 : 1.2)); return; }
      if (event.key === "Tab" && !command && !event.altKey) { tab(event); return; }
      if (event.key === "Escape" && document.activeElement?.closest(".option-bar")) { (scroller.current!.querySelector<HTMLElement>(".stop[aria-pressed=true]") ?? scroller.current!).focus({ preventScroll: true }); return; }
      const inField = Boolean(document.activeElement?.closest(".field-box"));
      // With the keyboard, Escape leaves the pages for the tools: at once, or after it stopped the writing or let go of an object.
      if (event.key === "Escape" && editor.keys && !editor.panel && !editor.typing && (inField || (onPage(true) && (!editor.selected || document.activeElement!.matches(".text-end"))))) {
        editor.set({ selected: null });
        shell.current!.querySelector<HTMLElement>(".tool-button[aria-pressed=true]")!.focus();
        return;
      }
      if (editor.typing || typingElsewhere()) return;
      if (event.key === "Escape") { if (editor.panel) editor.set({ panel: "" }); else if (editor.selected) editor.set({ selected: null }); else editor.choose("edit"); return; }
      const stop = document.activeElement!.closest<HTMLElement>(".stop");
      if (stop && (event.key === "Delete" || event.key === "Backspace")) {
        event.preventDefault();
        if (event.repeat) return; // one press, one object
        const place = { page: Number(stop.closest<HTMLElement>(".sheet")!.dataset.page), id: stop.dataset.stop! };
        const before = [...scroller.current!.querySelectorAll<HTMLElement>(".text-end")].findLast((end) => end.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING);
        (before ?? scroller.current!).focus({ preventScroll: true }); // Tab goes on from there
        editor.set({ selected: place });
        remove();
        return;
      }
      if (!onPage()) return;
      if (!editor.selected) { if (event.key === "Enter" && editor.keys) { event.preventDefault(); put(); } return; }
      if (command && letter === "d") { event.preventDefault(); void editor.duplicate(); }
      else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        if (editor.object(editor.selected)?.kind !== "text" || editor.signatures.has(editor.selected.id)) remove();
        else { editor.remove(); editor.set({ message: "The whole text was removed. Undo brings it back." }); }
      } else if (event.key === "Enter" && editor.object(editor.selected)?.kind === "text") { event.preventDefault(); editor.set({ typing: editor.selected }); }
      else if (event.key.startsWith("Arrow")) {
        event.preventDefault();
        const isSize = event.shiftKey && editor.keys, step = isSize ? 5 : event.shiftKey ? 10 : event.repeat && editor.keys ? 4 : 1, [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key] as [number, number];
        if (isSize) editor.grow(dx, dy); else editor.nudge(dx, dy);
        tellMove(isSize ? (dx + dy > 0 ? "Larger" : "Smaller") : `Moved ${event.key.slice(5).toLowerCase()}`);
      }
    };
    const copy = (event: ClipboardEvent) => {
      if (!editor.selected || editor.typing || typingElsewhere() || !getSelection()?.isCollapsed) return;
      event.preventDefault();
      event.clipboardData!.setData("text/plain", "");
      editor.copy();
      if (event.type === "cut") remove();
    };
    const paste = (event: ClipboardEvent) => {
      if (editor.typing || typingElsewhere()) return;
      const picture = [...event.clipboardData!.files].find(({ type }) => type.startsWith("image/"));
      if (picture) { event.preventDefault(); void editor.addPicture(picture); }
      else if (hasCopied()) { event.preventDefault(); void editor.paste(); }
    };
    const select = () => {
      const box = editor.typing && editor.boxes.get(nameOfPlace(editor.typing)), range = box?.selection();
      if (range && range.join() !== editor.range?.join()) editor.set({ range });
    };
    const drag = (event: DragEvent) => event.preventDefault();
    const drop = (event: DragEvent) => {
      event.preventDefault();
      const picture = [...event.dataTransfer!.files].find(({ type }) => type.startsWith("image/")), sheet = (event.target as Element).closest<HTMLElement>(".sheet");
      if (!picture) return;
      const { left, top } = sheet?.getBoundingClientRect() ?? { left: 0, top: 0 };
      void editor.addPicture(picture, sheet ? Number(sheet.dataset.page) : editor.page, sheet ? [(event.clientX - left) / editor.zoom, (event.clientY - top) / editor.zoom] : undefined);
    };
    const show = (event: Event) => { const { page, box } = (event as CustomEvent<{ page: number; box: Box }>).detail; goTo(page, box); setFound({ page, box }); };
    const all: [string, EventListener][] = [["keydown", key as EventListener], ["copy", copy as EventListener], ["cut", copy as EventListener], ["paste", paste as EventListener], ["dragover", drag as EventListener], ["drop", drop as EventListener], ["editor-show", show]];
    for (const [name, listener] of all) addEventListener(name, listener);
    document.addEventListener("selectionchange", select);
    return () => { for (const [name, listener] of all) removeEventListener(name, listener); document.removeEventListener("selectionchange", select); };
  });

  const [found, setFound] = useState<{ page: number; box: Box } | null>(null);
  useEffect(() => { if (!editor.panel.includes("find")) setFound(null); }, [editor.panel]);

  return (
    <div ref={shell} className={`editor-shell ${open ? "has-object" : ""} ${editor.keys ? "keys" : ""}`} hidden={away}
      onMouseDown={(event) => { if (!editor.typing && document.activeElement?.matches("body, .sheets") && (event.target as Element).closest("button")) event.preventDefault(); /* a mouse leaves the keys to the selected object */ }}>
      <header className="editor-top">
        <button type="button" className="icon" aria-label="Close the editor" title="Close" onClick={() => { if (leave()) onClose(); }}><X aria-hidden /></button>
        <span className="document-name"><b role="heading" aria-level={1}>{editor.name}</b><small>{changed || "No changes yet"}</small></span>
        <span className="group">
          <button type="button" className="icon" aria-label="Undo" title="Undo" disabled={!editor.canUndo} onPointerDown={(event) => event.preventDefault()} onClick={undo}><Undo2 aria-hidden /></button>
          <button type="button" className="icon" aria-label="Redo" title="Redo" disabled={!editor.canRedo} onPointerDown={(event) => event.preventDefault()} onClick={redo}><Redo2 aria-hidden /></button>
        </span>
        <span className="group zoom">
          <button type="button" className="icon" aria-label="Zoom out" title="Zoom out" onClick={() => zoomTo(zoom / 1.2)}><Minus aria-hidden /></button>
          <span>{Math.round(zoom * 75)}%</span>
          <button type="button" className="icon" aria-label="Zoom in" title="Zoom in" onClick={() => zoomTo(zoom * 1.2)}><Plus aria-hidden /></button>
        </span>
        <button type="button" className="button primary" disabled={saving} onClick={() => void save()}>{saving ? "Saving" : <span>Save<span className="wide"> PDF</span></span>}</button>
      </header>
      <ToolBar editor={editor} />
      {editor.panel === "more" && <MoreMenu editor={editor} />}
      <OptionBar editor={editor} />
      {editor.panel === "style" && <StyleSheet editor={editor} />}
      <div className="editor-middle">
        {sizes.length > 1 && <nav className="thumbs" aria-label="Pages" onKeyDown={turn}>{sizes.map(({ width, height }, page) => <button key={page} type="button" aria-current={page === editor.page ? "page" : undefined} tabIndex={page === editor.page ? 0 : -1} aria-label={`Go to page ${page + 1}`} onClick={() => goTo(page)}><span style={{ aspectRatio: `${width} / ${height}` }}><PageImage pdf={file.key} page={page} width={110} label={`Small picture of page ${page + 1}`} /></span>{page + 1}</button>)}</nav>}
        <div ref={scroller} className="sheets" tabIndex={-1} role="region" aria-label={`Pages of ${editor.name}`}
          onFocus={({ target }) => { const sheet = target.closest<HTMLElement>(".sheet"); if (sheet) prepare(Number(sheet.dataset.page)); } /* it may have just been told to go away, as too far */}>
          {sizes.map((_, page) => <div key={page} className="sheet-place"><PageView editor={editor} page={page} near={near.has(page)} zoom={zoom} version={near.has(page) ? version : 0} />{found?.page === page && <div className="found-box" style={{ left: found.box.x * zoom, top: found.box.y * zoom, width: found.box.w * zoom, height: found.box.h * zoom }} />}</div>)}
        </div>
        {(editor.panel === "find" || editor.panel === "redact-find") && <FindPanel key={editor.panel} editor={editor} redacting={editor.panel === "redact-find"} />}
        <KeyHint editor={editor} isQuiet={saving || away} />
      </div>
      {sizes.length > 1 && <label className="page-number">Page <input ref={pageBox} type="number" min={1} max={sizes.length} defaultValue={1} aria-label="Go to page" onBlur={tellPage} onChange={(event) => { const page = Number(event.target.value) - 1; if (sizes[page]) goTo(page); }} /> of {sizes.length}</label>}
      {(notice || problem) && <p className={`editor-message ${problem ? "error" : ""}`}><span>{problem || notice}</span><button type="button" className="icon" aria-label="Close this message" onClick={() => { setProblem(""); editor.closeNotice(); }}><X aria-hidden /></button></p>}
      {traces && <RedactReview traces={traces} onClose={() => setTraces(null)} onSave={(chosen) => void save(chosen)} />}
      {editor.panel === "sign" && <SignDialog editor={editor} />}
    </div>
  );
}
