import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, Calendar, Check, CheckSquare, Circle, CircleDot, Copy, CopyPlus, Droplet, Eraser, FormInput, Highlighter, Image as ImageIcon, Italic, Link2, List, ListChecks, Minus, MoreHorizontal, MousePointer2, MoveUpRight, Palette, PenLine, Plus, Search, Shapes, ShieldOff, Signature, Square, Stamp, StickyNote, Strikethrough, TextSelect, Trash2, Type, Underline, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { EditorObject, FieldObject, TextBlock } from "../../engine/edit-types";
import { say, useSaid } from "../../ui/live";
import { Working } from "../../ui/Working";
import { LANGUAGE } from "../../tools";
import { FILLING, type Editor, type ToolName } from "./store";

interface Entry {
  tool: ToolName;
  name: string;
  icon: LucideIcon;
  group: ToolName[]; // the tools that it stands for
}

const MARKERS: ToolName[] = ["highlight", "underline", "strike"], SHAPES: ToolName[] = ["rectangle", "ellipse", "line", "arrow"];
const FORMS: ToolName[] = ["form-text", "form-check", "form-radio", "form-combo", "form-list", "form-date", "form-signature"];
const MAIN: Entry[] = [
  { tool: "edit", name: "Edit", icon: MousePointer2, group: ["edit"] },
  { tool: "text", name: "Text", icon: Type, group: ["text"] },
  { tool: "image", name: "Image", icon: ImageIcon, group: ["image"] },
  { tool: "sign", name: "Sign", icon: Signature, group: ["sign", "place"] },
  { tool: "date", name: "Date", icon: Calendar, group: ["date"] },
  { tool: "highlight", name: "Highlight", icon: Highlighter, group: MARKERS },
  { tool: "pen", name: "Draw", icon: PenLine, group: ["pen"] },
  { tool: "rectangle", name: "Shapes", icon: Shapes, group: SHAPES },
];
/** The same bar while a form is filled. */
const FORM: Entry[] = [
  { tool: "fill", name: "Text", icon: Type, group: ["fill"] },
  { tool: "check", name: "Check", icon: Check, group: ["check"] },
  ...MAIN.filter(({ tool }) => tool === "date" || tool === "sign").reverse(),
  { tool: "cross", name: "Cross", icon: X, group: ["cross"] },
  { tool: "dot", name: "Dot", icon: CircleDot, group: ["dot"] },
  { tool: "edit", name: "Edit", icon: MousePointer2, group: ["edit"] },
];
const MORE: Entry[] = [
  { tool: "fill", name: "Fill a form", icon: CheckSquare, group: [] },
  { tool: "cover", name: "Whiteout", icon: Eraser, group: ["cover"] },
  { tool: "note", name: "Note", icon: StickyNote, group: ["note"] },
  { tool: "stamp", name: "Stamp", icon: Stamp, group: ["stamp"] },
  { tool: "link", name: "Links", icon: Link2, group: ["link"] },
  { tool: "form-text", name: "Form fields", icon: FormInput, group: FORMS },
  { tool: "redact", name: "Redact", icon: ShieldOff, group: ["redact", "redact-text"] },
];

/** Buttons do not take the cursor out of the text being typed. */
const keepFocus = (event: React.PointerEvent | React.MouseEvent) => event.preventDefault();

export function ToolBar({ editor }: { editor: Editor }) {
  const bar = useRef<HTMLElement>(null), { tool, panel, filling } = editor, hidden = MORE.find(({ group }) => group.includes(tool));
  useEffect(() => { bar.current!.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [tool]); // on a phone the bar scrolls sideways
  const button = ({ tool: name, name: words, icon: Icon, group }: Entry) => (
    <button key={name} type="button" className="tool-button" aria-pressed={group.includes(tool)} onClick={() => editor.choose(name)}><Icon aria-hidden /><span>{words}</span></button>
  );
  return (
    <nav ref={bar} className="tool-bar" aria-label="Tools">
      <div className="tool-strip">
        {(filling ? FORM : MAIN).map(button)}
        {hidden && button(hidden)}
      </div>
      <button type="button" className="tool-button" aria-expanded={panel === "more"} aria-haspopup="menu" onClick={() => editor.set({ panel: panel === "more" ? "" : "more" })}><MoreHorizontal aria-hidden /><span>More</span></button>
    </nav>
  );
}

export function MoreMenu({ editor }: { editor: Editor }) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => { menu.current!.querySelector("button")!.focus(); }, []);
  function key(event: React.KeyboardEvent): void {
    const items = [...menu.current!.querySelectorAll("button")], at = items.indexOf(document.activeElement as HTMLButtonElement), to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[event.key];
    if (to !== undefined) { event.preventDefault(); items.at(to % items.length)!.focus(); }
    if (event.key !== "Escape" && event.key !== "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    editor.set({ panel: "" });
    document.querySelector<HTMLElement>(".tool-button[aria-haspopup]")!.focus();
  }
  return (
    <>
      <div className="backdrop" onClick={() => editor.set({ panel: "" })} />
      <div ref={menu} className="more-menu" role="menu" aria-label="More tools" onKeyDown={key}>
        {(editor.filling ? [...MAIN.filter(({ tool }) => !FILLING.includes(tool) && tool !== "edit" && tool !== "text"), ...MORE.slice(1)] : MORE).map(({ tool, name, icon: Icon }) => <button key={tool} type="button" role="menuitem" tabIndex={-1} onClick={() => editor.choose(tool)}><Icon aria-hidden /> {name}</button>)}
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => editor.set({ panel: "find" })}><Search aria-hidden /> Find and replace</button>
      </div>
    </>
  );
}

const COLORS: [string, string][] = [["#0f1420", "Black"], ["#1f4e8c", "Blue"], ["#c0392b", "Red"], ["#1f7a4d", "Green"], ["#d97a1d", "Orange"], ["#ffffff", "White"]];
const MARKER_COLORS: [string, string][] = [["#ffd84d", "Yellow"], ["#9be39b", "Green"], ["#8fd3ff", "Blue"], ["#ffb3b8", "Pink"], ["#ffc48a", "Orange"]];

function Colors({ value, onChange, colors = COLORS, label = "Color" }: { value: string; onChange: (color: string) => void; colors?: [string, string][]; label?: string }) {
  const isOther = value !== "" && !colors.some(([color]) => color === value);
  return (
    <span className="colors" role="group" aria-label={label}>
      {colors.map(([color, name]) => <button key={color} type="button" className="swatch" aria-label={name} title={name} aria-pressed={value === color} style={{ "--swatch": color } as React.CSSProperties} onMouseDown={keepFocus} onClick={() => onChange(color)} />)}
      <label className="swatch other" title="Another color" data-chosen={isOther} style={{ "--swatch": value || "transparent" } as React.CSSProperties}><Plus aria-hidden /><input type="color" aria-label={isOther ? "Another color, chosen" : "Another color"} value={value || "#ffffff"} onChange={(event) => onChange(event.target.value)} /></label>
    </span>
  );
}

function Toggle({ on, label, icon: Icon, onClick }: { on: boolean; label: string; icon: LucideIcon; onClick: () => void }) {
  return <button type="button" className="icon" aria-label={label} title={label} aria-pressed={on} onMouseDown={keepFocus} onClick={onClick}><Icon aria-hidden /></button>;
}

const Action = ({ icon: Icon, label, onClick, className = "" }: { icon: LucideIcon; label: string; onClick: () => void; className?: string }) => (
  <button type="button" className={`action ${className}`} onMouseDown={keepFocus} onClick={onClick}><Icon aria-hidden /> <span>{label}</span></button>
);

function Width({ value, onChange }: { value: number; onChange: (width: number) => void }) {
  return <label className="width">Width <input type="range" min={0.5} max={12} step={0.5} value={value} onChange={(event) => onChange(Number(event.target.value))} /></label>;
}

const SITE_FONTS: [string, string][] = [["LiberationSans", "Arial"], ["LiberationSerif", "Times"], ["LiberationMono", "Courier"], ["Carlito", "Calibri"], ["Caladea", "Cambria"], ["Gelasio", "Georgia"], ["Caveat", "Handwriting"], ["DancingScript", "Brush"], ["GreatVibes", "Calligraphy"]];
const familyOf = (font: string): string => /^site:(.+)-/.exec(font)?.[1] ?? "";

function Size({ value, onChange }: { value: number; onChange: (size: number) => void }) {
  const rounded = Math.round(value * 10) / 10;
  return (
    <span className="size">
      <button type="button" className="icon" aria-label="Smaller" onMouseDown={keepFocus} onClick={() => onChange(Math.max(1, Math.ceil(value) - 1))}><Minus aria-hidden /></button>
      <input key={rounded} type="number" aria-label="Size" min={1} max={400} step={0.5} defaultValue={rounded} onChange={(event) => { const size = Number(event.target.value); if (size >= 4 && size <= 400) onChange(size); }} />
      <button type="button" className="icon" aria-label="Larger" onMouseDown={keepFocus} onClick={() => onChange(Math.floor(value) + 1)}><Plus aria-hidden /></button>
    </span>
  );
}

/** The options of a text, for the bar and for the sheet that has those that do not fit in the bar. */
function textParts(editor: Editor, block: TextBlock | null): Record<"size" | "weight" | "underlined" | "colors" | "font" | "alignment" | "background", ReactNode> {
  const style = (block && editor.currentStyle()) || editor.look.text, own = familyOf(style.font) ? null : style.name;
  const info = editor.fonts.ready.get(style.font), bold = info?.bold ?? style.font.includes("Bold"), italic = info?.italic ?? style.font.includes("Italic");
  const fonts = () => [...editor.fonts.ready].filter(([id]) => id.startsWith("doc:"));
  const setFont = async (font: string) => {
    const info = editor.engine.editFontInfo(editor.key, font);
    if (block) await editor.style(async (before) => ({ ...before, font, name: (await info).name })); else await editor.during(async () => { await editor.fonts.load(font); editor.setLook({ text: { ...editor.look.text, font, name: (await info).name } }); });
  };
  const variant = async (heavy: boolean, slanted: boolean) => {
    if (!block) { await setFont(await editor.engine.editVariant(editor.key, style.font, heavy, slanted)); return; }
    await editor.style(async (before) => {
      const { bold: wasBold, italic: wasItalic } = await editor.engine.editFontInfo(editor.key, before.font);
      const font = await editor.engine.editVariant(editor.key, before.font, heavy === bold ? wasBold : heavy, slanted === italic ? wasItalic : slanted);
      return { ...before, font, name: (await editor.engine.editFontInfo(editor.key, font)).name, stroke: heavy ? before.stroke : 0 };
    });
  };
  const setColor = (color: string) => (block ? void editor.style((before) => ({ ...before, color, underline: before.underline && { ...before.underline, color } })) : editor.setLook({ text: { ...style, color } }));
  const underline = () => void editor.style((before) => ({ ...before, underline: style.underline ? null : { place: 0.13 * before.size, width: 0.06 * before.size, color: before.color } }));
  const align = (to: TextBlock["align"]) => {
    void editor.relay(editor.selected ?? editor.typing!, ({ fragments, wraps }) => {
      const left = Math.min(...fragments.map(({ xs }) => xs[0]!)), right = Math.max(...fragments.map((fragment) => fragment.right));
      return { align: to, indent: 0, ...(wraps ? {} : { left, right: right + 0.5 }) };
    });
  };
  return {
    size: <Size value={style.size} onChange={(size) => (block ? void editor.resize(size) : editor.setLook({ text: { ...style, size } }))} />,
    weight: <><Toggle on={bold} label="Bold" icon={Bold} onClick={() => void variant(!bold, italic)} /><Toggle on={italic} label="Italic" icon={Italic} onClick={() => void variant(bold, !italic)} /></>,
    underlined: block && <Toggle on={Boolean(style.underline)} label="Underline" icon={Underline} onClick={underline} />,
    colors: <Colors value={style.color} onChange={setColor} />,
    font: (
      <select aria-label="Font" className="font" value={own ? style.font : familyOf(style.font)} onChange={(event) => void setFont(event.target.value.startsWith("doc:") ? event.target.value : `site:${event.target.value}-Regular`)}>
        {block && fonts().length > 0 && <optgroup label="In this PDF">{fonts().map(([id, { name }]) => <option key={id} value={id}>{name}</option>)}</optgroup>}
        <optgroup label="Other fonts">{SITE_FONTS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</optgroup>
      </select>
    ),
    alignment: block && <span className="toggles">{([["left", "Align left", AlignLeft], ["center", "Center", AlignCenter], ["right", "Align right", AlignRight], ["justify", "Justify", AlignJustify]] as const).map(([to, label, icon]) => <Toggle key={to} on={block.align === to} label={label} icon={icon} onClick={() => align(to)} />)}</span>,
    background: block && <label className="background" title="Background"><Droplet aria-hidden /><input type="color" aria-label="Background color" value={block.background || "#ffffff"} onChange={(event) => editor.change(editor.selected ?? editor.typing!, { ...block, background: event.target.value }, "background")} />{block.background && <button type="button" className="icon" aria-label="No background" onMouseDown={keepFocus} onClick={() => editor.change(editor.selected ?? editor.typing!, { ...block, background: "" })}><X aria-hidden /></button>}</label>,
  };
}

function TextOptions({ editor, block }: { editor: Editor; block: TextBlock | null }) {
  const { size, weight, underlined, colors, font, alignment, background } = textParts(editor, block), open = editor.panel === "style";
  return (
    <>
      {size}
      <span className={`toggles ${block ? "" : "from-tablet"}`}>{weight}<span className="from-tablet">{underlined}</span></span>
      <span className="from-laptop">{colors}</span>
      <span className="from-tablet">{font}</span>
      <span className="from-desktop">{alignment}{background}</span>
      <button type="button" className="action style" aria-expanded={open} aria-haspopup="dialog" onMouseDown={keepFocus} onClick={() => editor.set({ panel: open ? "" : "style" })}><Palette aria-hidden /> <span>Style</span></button>
    </>
  );
}

/** What does not fit in the bar. The page is not dimmed, to see what changes. */
export function StyleSheet({ editor }: { editor: Editor }) {
  const object = editor.object(editor.selected ?? editor.typing), block = object?.kind === "text" ? object : null;
  if (!block && editor.tool !== "text" && editor.tool !== "fill") return null;
  const { weight, underlined, colors, font, alignment, background } = textParts(editor, block);
  return (
    <>
      <div className="backdrop clear" onMouseDown={keepFocus} onClick={() => editor.set({ panel: "" })} />
      <div className="style-sheet" role="dialog" aria-label="Style">
        <span className="until-laptop">{colors}</span>
        <span className="until-tablet">{font}</span>
        {block ? <div className="row"><span className="until-tablet">{underlined}</span>{alignment}</div> : <span className="until-tablet"><span className="toggles">{weight}</span></span>}
        {block && <div className="row"><span className="muted">Background</span>{background}</div>}
        {block && <div className="row"><Copies editor={editor} object={block} /></div>}
      </div>
    </>
  );
}

function FieldOptions({ editor, field }: { editor: Editor; field: FieldObject }) {
  const place = editor.selected!, change = (next: Partial<FieldObject>) => editor.change(place, { ...field, ...next }, `field ${place.id}`);
  const taken = field.type !== "radio" && Object.entries(editor.objects(place.page)).some(([id, other]) => id !== place.id && other.kind === "field" && other.name === field.name);
  return (
    <>
      <label className="named">{field.type === "radio" ? "Question" : "Name"} <input type="text" value={field.name} onChange={(event) => event.target.value.trim() && change({ name: event.target.value })} /></label>
      {taken && <small className="error">Another field has this name</small>}
      {field.type === "radio" && <label className="named">Choice <input type="text" value={field.choice} onChange={(event) => event.target.value.trim() && change({ choice: event.target.value })} /></label>}
      {(field.type === "combo" || field.type === "list") && <label className="named">Choices, one per line <textarea rows={2} defaultValue={field.options.join("\n")} onChange={(event) => change({ options: event.target.value.split("\n").map((line) => line.trim()).filter(Boolean) })} /></label>}
      {field.type === "text" && <label className="ticked"><input type="checkbox" checked={field.multiline} onChange={(event) => change({ multiline: event.target.checked })} /> Several lines</label>}
      <label className="ticked"><input type="checkbox" checked={field.required} onChange={(event) => change({ required: event.target.checked })} /> Required</label>
    </>
  );
}

function PictureInput({ onFile, label, primary = false }: { onFile: (file: File) => void; label: string; primary?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={primary ? "button primary" : "action"} onClick={() => input.current!.click()}><ImageIcon aria-hidden /> <span>{label}</span></button>
      <input ref={input} type="file" hidden accept="image/*" data-testid="picture-input" onChange={(event) => { const [file] = event.target.files!; event.target.value = ""; if (file) onFile(file); }} />
    </>
  );
}

const canRepeat = ({ kind }: EditorObject): boolean => ["text", "picture", "ink", "stamp", "symbol", "shape", "cover"].includes(kind);

const Copies = ({ editor, object }: { editor: Editor; object: EditorObject }) => (
  <>
    {canRepeat(object) && editor.sizes.length > 1 && <Action icon={CopyPlus} label="On every page" onClick={() => void editor.toEveryPage()} />}
    {(canRepeat(object) || object.kind === "field") && <Action icon={Copy} label="Duplicate" onClick={() => void editor.duplicate()} />}
  </>
);

/** What can be changed in the selected object. */
function ObjectOptions({ editor, object }: { editor: Editor; object: EditorObject }) {
  const place = editor.selected ?? editor.typing!, set = (next: Partial<EditorObject>, merge = "") => editor.change(place, { ...object, ...next } as EditorObject, merge && `${merge} ${place.id}`);
  return (
    <>
      {object.kind === "text" && <TextOptions editor={editor} block={object} />}
      {object.kind === "picture" && <PictureInput label="Replace" onFile={(file) => void editor.replacePicture(file)} />}
      {(object.kind === "shape" || object.kind === "ink") && <><Colors value={object.color} onChange={(color) => set({ color }, "color")} /><Width value={object.width} onChange={(width) => set({ width }, "width")} /></>}
      {object.kind === "shape" && (object.shape === "rectangle" || object.shape === "ellipse") && <label className="ticked"><input type="checkbox" checked={Boolean(object.fill)} onChange={(event) => set({ fill: event.target.checked ? object.color : "" })} /> Filled</label>}
      {object.kind === "mark" && <Colors value={object.color} colors={object.mark === "highlight" ? MARKER_COLORS : COLORS} onChange={(color) => set({ color }, "color")} />}
      {(object.kind === "symbol" || object.kind === "stamp" || object.kind === "cover") && <Colors value={object.color} onChange={(color) => set({ color }, "color")} />}
      {(object.kind === "note" || (object.kind === "annotation" && object.type !== "Stamp")) && <label className="named note-text">Note <textarea rows={2} autoFocus={object.kind === "note"} value={object.text} onChange={(event) => set({ text: event.target.value }, "note")} /></label>}
      {object.kind === "link" && (
        <>
          <label className="named">Address <input type="text" inputMode="url" autoFocus placeholder="https://" value={object.url} onChange={(event) => set({ url: event.target.value }, "url")} /></label>
          <label className="named short">or page <input type="number" min={1} max={editor.sizes.length} value={object.url ? "" : object.page + 1} onChange={(event) => { const page = Number(event.target.value); if (page >= 1 && page <= editor.sizes.length) set({ url: "", page: page - 1 }); }} /></label>
        </>
      )}
      {object.kind === "field" && editor.tool.startsWith("form-") && <FieldOptions editor={editor} field={object} />}
      <span className="end">
        {object.kind === "text" ? <span className="from-desktop"><Copies editor={editor} object={object} /></span> : <Copies editor={editor} object={object} />}
        <Action icon={Trash2} label="Delete" className="delete" onClick={() => editor.remove()} />
      </span>
    </>
  );
}

function Choices({ editor, tools }: { editor: Editor; tools: [ToolName, string, LucideIcon][] }) {
  return <span className="choices-row" role="group">{tools.map(([tool, name, Icon]) => <button key={tool} type="button" className="action" aria-pressed={editor.tool === tool} onClick={() => editor.choose(tool)}><Icon aria-hidden /> <span>{name}</span></button>)}</span>;
}

/** Tell a sentence without its last point: what is told together is joined by points. */
export const useTold = (message: string | false): void => useSaid(message && message.replace(/\.$/, ""));

/** What the keys do now, for the person who uses them. It is told once for each tool. */
export function KeyHint({ editor, isQuiet }: { editor: Editor; isQuiet: boolean }) {
  const { tool, keys, typing } = editor, object = editor.object(editor.selected);
  const isRead = editor.contents.has(editor.page), isScan = isRead && editor.isScan(editor.page), isRecognized = editor.readLines(editor.page).length > 0, isMarker = [...MARKERS, "redact-text"].includes(tool);
  const hint = !keys || editor.reading ? "" : typing ? "Escape stops writing: then the arrows move this text, and Escape again goes back to the tools."
    : object ? `The arrows move it${object.kind === "note" ? "" : ", with Shift they change its size"}. ${object.kind === "text" && !editor.signatures.has(editor.selected!.id) ? "Enter to write in it, " : ""}Delete to remove it, Escape when done.`
      : !isRead && (tool === "edit" || isMarker) ? "" // it is not known yet what is there
      : isScan && !isRecognized && !editor.isRead && (tool === "edit" || isMarker) ? "This page is a picture. Press Recognize text to read it. Escape goes back to the tools."
      : isScan && isMarker ? (isRecognized ? "Tab to a line, then press Enter." : "No words were found in this picture.")
      : tool === "edit" ? "Tab goes to the next text, field or object. Escape goes back to the tools."
      : tool === "fill" ? "Tab goes to the next field or text. Enter writes in the middle of the page you see. Escape goes back to the tools."
        : tool === "pen" ? "Drawing needs a mouse or a finger."
          : isMarker ? "Tab to a text, choose words with Shift and the arrows, or none for the whole text, then press Enter."
            : tool === "image" || tool === "sign" ? "" : "Enter puts it in the middle of the page you see. Then the arrows move it.";
  const told = useRef(new Set<string>()), key = `${tool} ${hint}`;
  useEffect(() => {
    if (!hint || isQuiet || told.current.has(key)) return;
    const later = setTimeout(() => { told.current.add(key); say(hint.replace(/\.$/, "")); }, 300); // not what is only true between two texts
    return () => clearTimeout(later);
  }, [key, isQuiet]);
  return hint && <p className="key-hint">{hint}</p>;
}

const STAMPS = ["APPROVED", "DRAFT", "CONFIDENTIAL", "PAID", "FINAL", "COPY", "VOID", "URGENT"];

/** What one can do on a page that is a picture. */
function ScanOptions({ editor }: { editor: Editor }) {
  const [language, setLanguage] = useState(LANGUAGE.default), { reading } = editor;
  if (reading) return <Working progress={reading} onStop={() => reading.stop.abort()} />;
  if (editor.contents.get(editor.page)!.hidden.length) return <span className="hint">The words of this picture can be found, highlighted and redacted, not changed.</span>;
  if (editor.isRead) return <span className="hint">No words were found in this picture.</span>;
  return (
    <>
      <span className="hint scan-hint">This page is a picture. Recognize its text?</span>
      <select className="language" aria-label={LANGUAGE.label} value={language} onChange={(event) => setLanguage(event.target.value)}>{LANGUAGE.choices.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select>
      <button type="button" className="button primary scan-start" onClick={() => void editor.recognize(language)}>Recognize text</button>
    </>
  );
}

/** What the tool in hand does, and how. */
function ToolOptions({ editor }: { editor: Editor }) {
  const { tool, look } = editor, fingers = matchMedia("(pointer: coarse)").matches, click = fingers ? "Tap" : "Click";
  if (editor.reading || (tool === "edit" && editor.isScan(editor.page))) return <ScanOptions editor={editor} />;
  const isToRead = editor.isScan(editor.page) && !editor.isRead && !editor.contents.get(editor.page)!.hidden.length;
  if (tool === "edit") return <span className="hint">{click} any text to change it, or a field to fill it.</span>;
  if (tool === "fill") return <><TextOptions editor={editor} block={null} /><span className="hint">{fingers ? "Tap where to write." : "Click a line to write on it, or a field to fill it."}</span></>;
  if (tool === "text") return <><TextOptions editor={editor} block={null} /><span className="hint">{click} where to write.</span></>;
  if (tool === "image") return <><PictureInput primary label="Choose a picture" onFile={(file) => void editor.addPicture(file)} /><span className="hint">{fingers ? "It goes on the page you see." : "Or paste it, or drop it on a page."}</span></>;
  if (tool === "place") return <span className="hint">{fingers ? "Tap where to put your signature, on any page." : "Your signature follows the pointer. Click where it goes."}</span>;
  if (tool === "sign") return <Action icon={Signature} label="Choose a signature" onClick={() => editor.set({ panel: "sign" })} />;
  if (tool === "pen") return <><Colors value={look.ink} onChange={(ink) => editor.setLook({ ink })} /><Width value={look.width} onChange={(width) => editor.setLook({ width })} /></>;
  if (MARKERS.includes(tool)) return <><Choices editor={editor} tools={[["highlight", "Highlight", Highlighter], ["underline", "Underline", Underline], ["strike", "Strike out", Strikethrough]]} /><Colors colors={tool === "highlight" ? MARKER_COLORS : COLORS} value={tool === "highlight" ? look.marker : look.shape} onChange={(color) => editor.setLook(tool === "highlight" ? { marker: color } : { shape: color })} />{isToRead && <ScanOptions editor={editor} />}</>;
  if (SHAPES.includes(tool)) return <><Choices editor={editor} tools={[["rectangle", "Rectangle", Square], ["ellipse", "Ellipse", Circle], ["line", "Line", Minus], ["arrow", "Arrow", MoveUpRight]]} /><Colors value={look.shape} onChange={(shape) => editor.setLook({ shape, fill: look.fill && shape })} /><Width value={look.width} onChange={(width) => editor.setLook({ width })} />{(tool === "rectangle" || tool === "ellipse") && <label className="ticked"><input type="checkbox" checked={Boolean(look.fill)} onChange={(event) => editor.setLook({ fill: event.target.checked ? look.shape : "" })} /> Filled</label>}</>;
  if (tool === "date") return <span className="hint">{click} where to write the date of today.</span>;
  if (FILLING.includes(tool)) return <><Colors value={look.text.color} onChange={(color) => editor.setLook({ text: { ...look.text, color } })} /><span className="hint">{click} each place to mark.</span></>;
  if (tool === "cover") return <span className="hint">Drag over what to cover. To really remove it from the file, <button type="button" className="as-link" onClick={() => editor.choose("redact")}>redact it</button>.</span>;
  if (tool === "note") return <><Colors colors={MARKER_COLORS} value={look.note} onChange={(note) => editor.setLook({ note })} /><span className="hint">{click} where to leave a note.</span></>;
  if (tool === "stamp") return <><label className="named">Stamp <input type="text" list="stamps" value={look.stamp} onChange={(event) => editor.setLook({ stamp: event.target.value })} /><datalist id="stamps">{STAMPS.map((stamp) => <option key={stamp} value={stamp} />)}</datalist></label><Colors value={look.shape} onChange={(shape) => editor.setLook({ shape })} /><span className="hint">{click} where to stamp.</span></>;
  if (tool === "link") return <span className="hint">Drag over a zone to make a link, or {click.toLowerCase()} a link to change it.</span>;
  if (FORMS.includes(tool)) return <><Choices editor={editor} tools={[["form-text", "Text", FormInput], ["form-check", "Check box", CheckSquare], ["form-radio", "Choice", CircleDot], ["form-combo", "Dropdown", List], ["form-list", "List", ListChecks], ["form-date", "Date", Calendar], ["form-signature", "Signature", Signature]]} /><span className="hint">{click} or drag where the field goes.</span></>;
  return <><Choices editor={editor} tools={[["redact", "Black box", Square], ["redact-text", "Text", TextSelect]]} /><Action icon={Search} label="Find words" onClick={() => editor.set({ panel: "redact-find" })} />{isToRead ? <ScanOptions editor={editor} /> : <span className="hint">Black zones are removed from the file when you save.</span>}</>;
}

export function OptionBar({ editor }: { editor: Editor }) {
  const object = editor.object(editor.selected ?? editor.typing), bar = useRef<HTMLDivElement>(null), isReading = editor.reading !== null, wasReading = useRef(isReading);
  useEffect(() => { if (wasReading.current !== isReading && document.activeElement === document.body) bar.current!.querySelector<HTMLElement>(".progress button, .scan-start")?.focus(); wasReading.current = isReading; }, [isReading]); // the button that was pressed gave its place to the other
  return (
    <div ref={bar} className={`option-bar ${object ? "for-object" : ""} ${object?.kind === "text" ? "for-text" : ""}`} role="toolbar" aria-label={object ? "Selected object" : "Options"} onPointerDown={(event) => { if (!(event.target as Element).closest("input, select, textarea, label")) keepFocus(event); }}>
      {object && !(object.kind === "field" && !editor.tool.startsWith("form-")) ? <ObjectOptions editor={editor} object={object} /> : <ToolOptions editor={editor} />}
    </div>
  );
}
