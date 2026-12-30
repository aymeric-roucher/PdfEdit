import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, Ellipsis, FilePlus2, Image, Italic, Link, List, ListOrdered, Redo2, SeparatorHorizontal, Table, Trash2, Underline, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import { runTool } from "../engine/client";
import type { Tool } from "../types";
import { ActionBar, Done, ToolButton, useRun } from "./shared";
import { keep, load } from "./storage";
import { useFailure } from "../ui/Boundary";
import "./Write.css";

const BLOCKS = [["p", "Text"], ["h1", "Title"], ["h2", "Heading"], ["h3", "Small heading"], ["blockquote", "Quote"]] as const;
const PAPERS = [["A4", "A4"], ["Letter", "US Letter"], ["Legal", "US Legal"], ["A5", "A5"], ["A3", "A3"]] as const;
const BREAK = '<hr class="page-break">';
const DOCUMENT_STYLE = `
  body { font: 11pt/1.5 Helvetica, Arial, sans-serif; color: #1f1d1a; margin: 0; overflow-wrap: anywhere; }
  h1 { font-size: 24pt; line-height: 1.2; margin: 0 0 12pt; } h2 { font-size: 16pt; line-height: 1.3; margin: 16pt 0 6pt; } h3 { font-size: 12.5pt; margin: 12pt 0 4pt; }
  p, div { margin: 0 0 8pt; } ul, ol { margin: 0 0 8pt; padding-left: 22pt; } blockquote { margin: 0 0 8pt; padding-left: 12pt; border-left: 2pt solid #b9b2a5; color: #55504a; }
  a { color: #1a56ff; } img { max-width: 100%; }
  table { border-collapse: collapse; width: 100%; margin: 0 0 10pt; } td, th { border: 0.75pt solid #b9b2a5; padding: 4pt 6pt; vertical-align: top; text-align: left; }`;

const KEPT = new Set(["P", "H1", "H2", "H3", "BLOCKQUOTE", "B", "STRONG", "I", "EM", "U", "S", "SUB", "SUP", "UL", "OL", "LI", "A", "IMG", "TABLE", "THEAD", "TBODY", "TR", "TD", "TH", "BR", "HR", "DIV", "SPAN"]);
const DROPPED = new Set(["SCRIPT", "STYLE", "META", "LINK", "TITLE", "IFRAME", "OBJECT", "TEMPLATE", "SVG", "HEAD"]);

/** What comes from another page or program, reduced to what this editor can write. */
function clean(html: string): string {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  for (const element of [...body.querySelectorAll("*")]) {
    if (DROPPED.has(element.tagName.toUpperCase())) { element.remove(); continue; }
    if (/^H[4-6]$/.test(element.tagName)) { const heading = body.ownerDocument.createElement("h3"); heading.append(...element.childNodes); element.replaceWith(heading); continue; }
    if (!KEPT.has(element.tagName)) { element.replaceWith(...element.childNodes); continue; }
    const align = (element as HTMLElement).style.textAlign;
    const [href, src] = [element.getAttribute("href") ?? "", element.getAttribute("src") ?? ""];
    const spans = ["colspan", "rowspan"].map((name) => [name, element.getAttribute(name)] as const);
    for (const { name } of [...element.attributes]) element.removeAttribute(name);
    if (align) (element as HTMLElement).style.textAlign = align;
    if (/^(https?|mailto|tel):/i.test(href)) element.setAttribute("href", href);
    for (const [name, value] of spans) if (value) element.setAttribute(name, value);
    if (element.tagName === "IMG") { if (src.startsWith("data:image/")) element.setAttribute("src", src); else element.remove(); }
  }
  return body.innerHTML;
}

const asDataUrl = (file: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

interface Draft { title: string; html: string; paper: string }

export default function Write({ tool }: { tool: Tool }) {
  const page = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const caret = useRef<Range | null>(null); // where to insert, after a dialog took the focus
  const [title, setTitle] = useState("");
  const [more, setMore] = useState(false); // the rare buttons, on a phone
  const [paper, setPaper] = useState("A4");
  const [ready, setReady] = useState<Draft | null>(null);
  const [state, setState] = useState({ block: "p", bold: false, italic: false, underline: false, bullets: false, numbers: false, align: "left" });
  const [cell, setCell] = useState<HTMLTableCellElement | null>(null);
  const [picture, setPicture] = useState<HTMLImageElement | null>(null);
  const [address, setAddress] = useState<string | null>(null); // the link being written
  const [empty, setEmpty] = useState(true);
  const run = useRun();

  const fail = useFailure();
  useEffect(() => { load<Draft>("draft").then((draft) => { const found = draft ?? { title: "", html: "", paper: navigator.language === "en-US" ? "Letter" : "A4" }; setTitle(found.title); setPaper(found.paper); setReady(found); }).catch(fail); }, []);
  // Written once: afterwards the page belongs to the person typing.
  useEffect(() => {
    if (!ready || run.result) return;
    page.current!.innerHTML = ready.html || "<p><br></p>";
    document.execCommand("defaultParagraphSeparator", false, "p");
    setEmpty(!page.current!.textContent!.trim() && !page.current!.querySelector("img, table, hr"));
  }, [ready, run.result]);

  const saving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const current = useRef<Draft>({ title, html: "", paper });
  function changed(values: Partial<Draft> = {}): void {
    current.current = { title, paper, ...values, html: page.current!.innerHTML };
    setEmpty(!page.current!.textContent!.trim() && !page.current!.querySelector("img, table, hr"));
    clearTimeout(saving.current);
    saving.current = setTimeout(() => void keep("draft", current.current), 400);
  }

  useEffect(() => {
    const look = () => {
      const selection = getSelection();
      if (!selection?.rangeCount || !page.current?.contains(selection.anchorNode)) return;
      caret.current = selection.getRangeAt(0).cloneRange();
      const parent = (selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode!.parentElement)!;
      const is = (command: string) => document.queryCommandState(command);
      setState({
        block: parent.closest("h1, h2, h3, blockquote")?.tagName.toLowerCase() ?? "p", bold: is("bold"), italic: is("italic"), underline: is("underline"),
        bullets: is("insertUnorderedList"), numbers: is("insertOrderedList"), align: is("justifyCenter") ? "center" : is("justifyRight") ? "right" : is("justifyFull") ? "full" : "left",
      });
      setCell(parent.closest("td, th"));
    };
    document.addEventListener("selectionchange", look);
    return () => document.removeEventListener("selectionchange", look);
  }, []);

  function back(): void {
    page.current!.focus();
    if (!caret.current) return;
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(caret.current);
  }
  // execCommand is old, but it is what every browser has, and it keeps the undo history of the browser.
  function command(name: string, value?: string): void {
    back();
    document.execCommand(name, false, value);
    changed();
  }
  const insert = (html: string) => command("insertHTML", html);

  async function insertPictures(files: Iterable<File>): Promise<void> {
    for (const file of files) insert(`<img src="${await asDataUrl(file)}" alt="">`);
  }
  function paste(event: ClipboardEvent): void {
    const pictures = [...event.clipboardData.files].filter(({ type }) => type.startsWith("image/"));
    const html = event.clipboardData.getData("text/html");
    if (!html && !pictures.length) return; // plain text: the browser does it well
    event.preventDefault();
    event.stopPropagation();
    if (html) insert(clean(html));
    else void insertPictures(pictures);
  }
  function link(event: React.FormEvent): void {
    event.preventDefault();
    const text = address!.trim();
    setAddress(null);
    if (!text) return command("unlink");
    const url = /^[a-z]+:/i.test(text) ? text : text.includes("@") ? `mailto:${text}` : `https://${text}`;
    const escaped = new Option(text).innerHTML;
    if (caret.current?.collapsed ?? true) insert(`<a href="${url.replaceAll('"', "%22")}">${escaped}</a>&nbsp;`);
    else command("createLink", url);
  }
  function table(work: (cell: HTMLTableCellElement, row: HTMLTableRowElement, table: HTMLTableElement) => void): void {
    const row = cell!.closest("tr")!;
    const whole = cell!.closest("table")!;
    work(cell!, row, whole);
    if (!whole.rows.length || !whole.rows[0]!.cells.length) whole.remove();
    if (!cell!.isConnected) setCell(null);
    changed();
  }
  const addRow = () => table((_, row, whole) => { const fresh = whole.insertRow(row.rowIndex + 1); for (let index = 0; index < row.cells.length; index++) fresh.insertCell().innerHTML = "<br>"; });
  const addColumn = () => table((here, _, whole) => { const at = here.cellIndex + 1; for (const each of whole.rows) each.insertCell(Math.min(at, each.cells.length)).innerHTML = "<br>"; });
  const deleteColumn = () => table((here, _, whole) => { const at = here.cellIndex; for (const each of whole.rows) if (at < each.cells.length) each.deleteCell(at); });

  function save(): void {
    void run.run(async (report, signal) => {
      const body = page.current!.cloneNode(true) as HTMLElement;
      for (const rule of body.querySelectorAll("hr.page-break")) rule.outerHTML = '<div style="break-after: page; margin: 0"></div>';
      const name = title.trim() || page.current!.querySelector("h1, h2, h3")?.textContent!.trim() || "document";
      const html = `<!doctype html><html lang="${navigator.language}"><head><meta charset="utf-8"><title>${new Option(name).innerHTML}</title><style>@page { size: ${paper}; margin: 2cm; }${DOCUMENT_STYLE}</style></head><body>${body.innerHTML}</body></html>`;
      const draft = { title, paper, html: page.current!.innerHTML };
      setReady(draft);
      await keep("draft", draft);
      return runTool("html-to-pdf", [{ name: `${name.replace(/[\\/:*?"<>|]/g, " ").slice(0, 80)}.html`, bytes: new TextEncoder().encode(html) }], { paper: paper.toLowerCase() }, report, signal);
    });
  }
  function fresh(): void {
    if (!empty && !confirm("Start a new document? The present one will be erased.")) return;
    clearTimeout(saving.current);
    setTitle("");
    setReady({ title: "", html: "", paper });
    void keep("draft", { title: "", html: "", paper });
  }

  if (run.result) return <Done run={run} onAgain={() => {}} />;
  if (!ready) return <p className="space muted center-text">Opening your draft</p>;
  return (
    <div className="write">
      <div className="tool-bar" role="toolbar" aria-label="Writing" onMouseDown={(event) => { if ((event.target as Element).closest("button")) event.preventDefault(); }}>
        <select aria-label="Style" value={state.block} onChange={(event) => command("formatBlock", event.target.value)}>{BLOCKS.map(([tag, name]) => <option key={tag} value={tag}>{name}</option>)}</select>
        <ToolButton icon={Bold} label="Bold" pressed={state.bold} onClick={() => command("bold")} />
        <span className={`rare usual ${more ? "open" : ""}`}>
          <ToolButton icon={Italic} label="Italic" pressed={state.italic} onClick={() => command("italic")} />
          <ToolButton icon={Underline} label="Underline" pressed={state.underline} onClick={() => command("underline")} />
        </span>
        <ToolButton icon={List} label="List" pressed={state.bullets} onClick={() => command("insertUnorderedList")} />
        <span className={`rare ${more ? "open" : ""}`}>
          <ToolButton icon={ListOrdered} label="Numbers" pressed={state.numbers} onClick={() => command("insertOrderedList")} />
          <ToolButton icon={AlignLeft} label="Left" pressed={state.align === "left"} onClick={() => command("justifyLeft")} />
          <ToolButton icon={AlignCenter} label="Center" pressed={state.align === "center"} onClick={() => command("justifyCenter")} />
          <ToolButton icon={AlignRight} label="Right" pressed={state.align === "right"} onClick={() => command("justifyRight")} />
          <ToolButton icon={AlignJustify} label="Justify" pressed={state.align === "full"} onClick={() => command("justifyFull")} />
          <ToolButton icon={Link} label="Link" onClick={() => setAddress(caret.current?.startContainer.parentElement?.closest("a")?.href ?? "")} />
          <ToolButton icon={Image} label="Picture" onClick={() => picker.current!.click()} />
          <ToolButton icon={Table} label="Table" onClick={() => insert(`<table><tbody>${`<tr>${"<td><br></td>".repeat(3)}</tr>`.repeat(3)}</tbody></table><p><br></p>`)} />
          <ToolButton icon={SeparatorHorizontal} label="New page" onClick={() => insert(`${BREAK}<p><br></p>`)} />
        </span>
        <ToolButton icon={Undo2} label="Undo" onClick={() => command("undo")} />
        <span className={`rare usual ${more ? "open" : ""}`}>
          <ToolButton icon={Redo2} label="Redo" onClick={() => command("redo")} />
        </span>
        <span className="only-small"><ToolButton icon={Ellipsis} label="More" pressed={more} onClick={() => setMore(!more)} /></span>
        {address !== null && (
          <form className="context" onSubmit={link}><input type="text" inputMode="url" autoFocus aria-label="Address of the link" placeholder="https://example.com" value={address} onChange={(event) => setAddress(event.target.value)} /><button className="button primary">Add link</button><button type="button" className="button quiet" onClick={() => setAddress(null)}>Cancel</button></form>
        )}
        {cell && <div className="context"><button type="button" className="button" onClick={addRow}>Add row</button><button type="button" className="button" onClick={addColumn}>Add column</button><button type="button" className="button" onClick={() => table((_, row, whole) => whole.deleteRow(row.rowIndex))}>Delete row</button><button type="button" className="button" onClick={deleteColumn}>Delete column</button><button type="button" className="button" onClick={() => table((_, __, whole) => whole.remove())}>Delete table</button></div>}
        {picture && <div className="context"><span className="muted">Picture</span>{([["25%", "Small"], ["50%", "Medium"], ["100%", "Full width"]] as const).map(([width, name]) => <button key={width} type="button" className="button" onClick={() => { picture.style.width = width; changed(); }}>{name}</button>)}<button type="button" className="button" onClick={() => { picture.remove(); setPicture(null); changed(); }}><Trash2 aria-hidden /> Delete</button></div>}
      </div>
      <input ref={picker} type="file" hidden multiple accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" data-testid="picture-input" onChange={async (event) => { const files = [...event.target.files!]; event.target.value = ""; await insertPictures(files); }} />
      <div className="desk">
        <div ref={page} className={`written ${empty ? "empty" : ""}`} data-paper={paper} contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label="Your document" spellCheck
          onInput={() => changed()} onPaste={paste} onClick={(event) => setPicture(event.target instanceof HTMLImageElement ? event.target : null)}
          onDrop={(event) => { const pictures = [...event.dataTransfer.files].filter(({ type }) => type.startsWith("image/")); if (pictures.length) { event.preventDefault(); void insertPictures(pictures); } }} />
      </div>
      <p className="muted center-text saved">Your draft is kept on this device.</p>
      <ActionBar run={run} label={tool.action} disabled={empty} onAction={save}>
        <label><span>Name</span> <input type="text" placeholder="Name of the file" value={title} onChange={(event) => { setTitle(event.target.value); changed({ title: event.target.value }); }} /></label>
        <label><span>Paper</span> <select value={paper} onChange={(event) => { setPaper(event.target.value); changed({ paper: event.target.value }); }}>{PAPERS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
        <button type="button" className="button quiet" onClick={fresh}><FilePlus2 aria-hidden /> New</button>
      </ActionBar>
    </div>
  );
}
