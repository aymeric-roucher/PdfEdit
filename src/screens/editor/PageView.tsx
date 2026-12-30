import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { arrowPath, boxOf, cornersOfBox, contains, ellipse, extentOf, keptLines, rectangle, redactionOver, smooth, SOFT_HYPHEN, stampText, symbolPath, textOf, touches, type Box, type EditorObject, type FieldObject, type FieldType, type Fragment, type Hidden, type HiddenLetter, type Segment, type TextBlock } from "../../engine/edit-types";
import { areasOf, spotsOf } from "./FindPanel";
import { around, canMove, canResize, frameOf, gripPlace, keepsShape, move, nameOf, reframe, selectText } from "./objects";
import { say } from "../../ui/live";
import { FILLING, nameOfPlace, type Editor, type Place, type ToolName } from "./store";
import { TextBoxElement } from "./text";

const toSvg = (path: Segment[]): string => path.map(([name, ...values]) => name + values.map((value) => +value.toFixed(2)).join(" ")).join("");
const DRAGGED: ToolName[] = ["pen", "highlight", "underline", "strike", "rectangle", "ellipse", "line", "arrow", "cover", "link", "redact", "redact-text"];
const LINE = 20; // the least height of what is dragged along words that cannot be read
const MARKING: ToolName[] = ["highlight", "underline", "strike", "redact-text"], MARKED: Partial<Record<ToolName, string>> = { highlight: "Highlighted", underline: "Underlined", strike: "Struck out", "redact-text": "Black box over" };
export const isDrawing = (tool: ToolName): boolean => DRAGGED.includes(tool) || tool.startsWith("form-");

function Letters({ editor, block, fragments }: { editor: Editor; block: TextBlock; fragments: Fragment[] }) {
  const { x, y, w, h } = extentOf(block);
  return (
    <g transform={block.angle ? `rotate(${block.angle})` : undefined}>
      {block.background && <rect x={x - 2} y={y} width={w + 4} height={h} fill={block.background} />}
      {fragments.map(({ text, xs, right, line, style }, index) => {
        const baseline = block.baseline + line * block.leading, { underline } = style;
        return (
          <g key={index} opacity={style.opacity}>
            <text x={xs.join(" ")} y={baseline - style.rise} fontFamily={editor.fonts.css(style.font)} fontSize={style.size} fill={style.color} stroke={style.stroke ? style.color : undefined} strokeWidth={style.stroke || undefined}>{text}</text>
            {underline && text.trim() && <rect x={xs[0]} y={baseline + underline.place - underline.width / 2} width={(text.endsWith(" ") ? xs[text.trimEnd().length]! : right) - xs[0]!} height={underline.width} fill={underline.color} />}
          </g>
        );
      })}
    </g>
  );
}

function OriginalPicture({ editor, place, box: { x, y, w, h } }: { editor: Editor; place: Place; box: Box }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let made = "";
    void editor.engine.editPicture(editor.key, place.page, place.id, 3).then((bytes) => { made = URL.createObjectURL(new Blob([bytes as BlobPart])); setUrl(made); });
    return () => URL.revokeObjectURL(made);
  }, [editor, place.page, place.id]);
  return url ? <image href={url} x={x} y={y} width={w} height={h} preserveAspectRatio="none" /> : null;
}

/** An object as it will be in the PDF. */
export function Shown({ editor, place, object }: { editor: Editor; place: Place; object: EditorObject }) {
  switch (object.kind) {
    case "text": {
      const before = editor.original(place), kept = before?.kind === "text" ? keptLines(before, object) : new Set<number>();
      return <Letters editor={editor} block={object} fragments={object.fragments.filter(({ line }) => !kept.has(line))} />;
    }
    case "picture": {
      const { box: { x, y, w, h }, image } = object, picture = editor.pictures[image];
      return picture ? <image href={picture.url} x={x} y={y} width={w} height={h} preserveAspectRatio="none" /> : <OriginalPicture editor={editor} place={place} box={object.box} />;
    }
    case "shape": {
      const { shape, color, fill, width, opacity } = object, ends = object.points as [[number, number], [number, number]];
      const path = shape === "rectangle" ? rectangle(boxOf(ends)) : shape === "ellipse" ? ellipse(boxOf(ends)) : shape === "arrow" ? arrowPath(ends, width) : ([["M", ...ends[0]], ["L", ...ends[1]]] as Segment[]);
      return <path d={toSvg(path)} stroke={color} strokeWidth={width} fill={(shape === "rectangle" || shape === "ellipse") && fill ? fill : "none"} opacity={opacity} />;
    }
    case "ink": return <path d={object.strokes.map((stroke) => toSvg(smooth(stroke))).join("")} stroke={object.color} strokeWidth={object.width} opacity={object.opacity} fill="none" strokeLinecap="round" strokeLinejoin="round" />;
    case "mark": return <>{object.areas.map(({ x, y, w, h }, index) => (object.mark === "highlight"
      ? <path key={index} style={{ mixBlendMode: "multiply" }} fill={object.color} d={`M${x} ${y + h}C${x - 0.236 * h} ${y + 0.764 * h} ${x - 0.236 * h} ${y + 0.236 * h} ${x} ${y}L${x + w} ${y}C${x + w + 0.236 * h} ${y + 0.236 * h} ${x + w + 0.236 * h} ${y + 0.764 * h} ${x + w} ${y + h}Z`} />
      : <path key={index} stroke={object.color} strokeWidth={h / 16} d={`M${x} ${y + (object.mark === "underline" ? 6 / 7 : 4 / 7) * h}h${w}`} />))}</>;
    case "symbol": { const { path, width } = symbolPath(object); return <path d={toSvg(path)} fill={width ? "none" : object.color} stroke={width ? object.color : "none"} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />; }
    case "cover": { const { x, y, w, h } = object.box; return <rect x={x} y={y} width={w} height={h} fill={object.color} />; }
    case "note": { const { x, y, w, h } = object.box; return <g><rect x={x} y={y} width={w} height={h} rx={2} fill={object.color} stroke="#00000055" strokeWidth={0.8} /><path d={`M${x + 4} ${y + 6}h${w - 8}M${x + 4} ${y + 10}h${w - 8}M${x + 4} ${y + 14}h${w - 12}`} stroke="#000000aa" strokeWidth={1.2} /></g>; }
    case "stamp": {
      const { box: { x, y, w, h }, color } = object, line = 0.07 * h, words = stampText(object);
      return <g><rect x={x + line} y={y + line} width={w - 2 * line} height={h - 2 * line} fill="none" stroke={color} strokeWidth={line} strokeLinejoin="round" /><Letters editor={editor} block={words} fragments={words.fragments} /></g>;
    }
    case "redact": return <>{(object.bars ?? object.areas.map(cornersOfBox)).map((corners, index) => <polygon key={index} points={corners.join(" ")} className="zone" />)}</>;
    case "link": return <>{object.areas.map(({ x, y, w, h }, index) => <rect key={index} x={x} y={y} width={w} height={h} className="link-zone" />)}</>;
    case "annotation": { const { x, y, w, h } = object.box; return <rect x={x} y={y} width={w} height={h} fill="transparent" />; }
    case "field": return null;
  }
}

/** A text to click and type in. It is invisible until it is edited: the image of the page shows it. */
const TextBox = memo(function TextBox({ editor, place, block, open, active, marking }: { editor: Editor; place: Place; block: TextBlock; open: boolean; active: boolean; marking: boolean }) {
  const host = useRef<HTMLDivElement>(null), end = useRef<HTMLSpanElement>(null), isMarking = useRef(marking), name = nameOf(block, () => ""), element = useRef<TextBoxElement | null>(null);
  const at = nameOfPlace(place), typing = nameOfPlace(editor.typing) === at, editable = active || marking ? "plaintext-only" : "false";
  isMarking.current = marking;

  useLayoutEffect(() => {
    if (element.current?.block === block) return; // it comes from here
    const before = element.current, focused = before && document.activeElement === before.box, made = new TextBoxElement(editor.fonts, block);
    const range = focused ? before.selection() : null, { box } = made; // where the cursor is now: `editor.range` is told later
    element.current = made;
    editor.boxes.set(at, made);
    box.contentEditable = editable;
    box.spellcheck = false;
    box.dataset.text = place.id;
    box.setAttribute("role", "textbox");
    box.setAttribute("aria-multiline", "true");
    listen(made);
    host.current!.replaceChildren(made.area);
    if (focused) box.focus({ preventScroll: true });
    if (range) made.select(...range);
  }, [block]);

  function listen(made: TextBoxElement): void {
    const { box } = made;
    box.addEventListener("focus", () => { if (!isMarking.current) editor.set({ typing: place, selected: place, range: null }); });
    box.addEventListener("blur", () => {
      if (element.current !== made) return; // it was replaced while typing
      const now = editor.object(place);
      if (box.contains(getSelection()!.anchorNode)) getSelection()!.removeAllRanges(); // it would stay blue
      if (nameOfPlace(editor.typing) === at) editor.set({ typing: null, message: "" });
      if (now?.kind === "text" && now.spans && !now.spans.some(({ text }) => text.trim())) editor.leaveEmpty(place);
    });
    box.addEventListener("keydown", (event) => { 
      if (event.key === "Escape") { event.stopPropagation(); box.blur(); end.current?.focus({ preventScroll: true }); } // Tab goes on from there
      if (event.key === "Enter" && isMarking.current) { event.preventDefault(); mark(made); }
    });
    box.addEventListener("beforeinput", (event) => { if (isMarking.current || event.inputType === "historyUndo" || event.inputType === "historyRedo") event.preventDefault(); });
    box.addEventListener("input", () => {
      made.settle();
      editor.typed(place, made);
      void editor.during(() => checkLetters(made));
    });
  }

  /** Highlight or redact the selected words, or the whole text. */
  function mark(made: TextBoxElement): void {
    const text = made.spans().map((span) => span.text).join(""), range = made.selection(), [start, stop] = range && range[0] < range[1] ? range : [0, text.length];
    const plain = (at: number): number => text.slice(0, at).replaceAll(SOFT_HYPHEN, "").length;
    const words = textOf(made.block).slice(plain(start), plain(stop));
    editor.add(place.page, editor.marked(areasOf(made.block, plain(start), plain(stop)), words, redactionOver(spotsOf(made.block, plain(start), plain(stop)))));
    say(`${MARKED[editor.tool]}: ${words.trim()}`);
  }

  /** Letters that the font does not have are drawn by the closest one. The person is told once for each font, if one can see it. */
  async function checkLetters(made: TextBoxElement): Promise<void> {
    const messages: string[] = [], gone = new Set<string>(), waited: string[] = [];
    let changed = false;
    for (const { text, style } of made.spans()) {
      const before = editor.fonts.ready.get(style.font), font = await editor.fonts.load(style.font, text);
      changed ||= before !== font;
      const letters = [...new Set(text)].filter((letter) => letter.trim() && !/\p{Cf}|\p{M}/u.test(letter)), lacking = letters.filter((letter) => !font.all.includes(letter)), late = lacking.filter((letter) => font.late.includes(letter)), none = lacking.filter((letter) => !late.includes(letter));
      if (none.length) { for (const letter of none) gone.add(letter); messages.push(`“${none.join("")}” cannot be written in a PDF.`); }
      waited.push(...late);
      const missing = letters.filter((letter) => !font.own.includes(letter) && !lacking.includes(letter));
      if (!missing.length || font.isAlike || editor.told.has(style.font)) continue;
      editor.told.add(style.font);
      messages.push(`This PDF does not have all the letters of ${style.name}: ${font.substitute} draws “${missing.join("")}”, and the others that are missing.`);
    }
    if (changed || gone.size) editor.settle(place, made, gone);
    if (messages.length) editor.set({ message: messages.join(" ") });
    if (!waited.length) return editor.isThere(`text ${at}`);
    editor.setLate(`text ${at}`, {
      text: `The font for “${waited.join("")}” did not arrive. Check your connection: the file can be saved once it is there.`,
      isTrue: () => { const now = editor.object(place); return now?.kind === "text" && waited.some((letter) => textOf(now).includes(letter)); },
      again: () => editor.during(() => checkLetters(element.current ?? made)),
    });
  }

  useEffect(() => { if (element.current) element.current.box.contentEditable = editable; }, [editable]);
  useEffect(() => { const { box } = element.current!; if (!typing || !box.hasAttribute("aria-label")) { box.setAttribute("aria-label", name); box.ariaReadOnly = marking ? "true" : null; } }, [name, typing, marking, block]);
  useEffect(() => { if (typing && element.current && document.activeElement !== element.current.box) element.current.box.focus({ preventScroll: true }); }, [typing]);
  useEffect(() => () => { editor.boxes.delete(at); }, []);
  return <><div ref={host} className={`text-host ${open ? "open" : ""} ${active ? "active" : ""} ${marking ? "marking" : ""}`} /><span ref={end} className="text-end" tabIndex={-1} role="group" aria-label={name} /></>;
});

function Field({ editor, place, field, active, changed }: { editor: Editor; place: Place; field: FieldObject; active: boolean; changed: boolean }) {
  const { type, name, box, options, choice, readOnly, required, multiline, maxLength } = field, value = editor.value(name, place.page);
  const style = { left: `calc(var(--pt) * ${box.x})`, top: `calc(var(--pt) * ${box.y})`, width: `calc(var(--pt) * ${box.w})`, height: `calc(var(--pt) * ${box.h})`, "--size": field.size || Math.min(12, 0.7 * box.h) };
  const fill = (next: string) => editor.commit({}, { [name]: next }, `field ${name}`);
  const common = { style, disabled: !active || readOnly, "aria-label": name, "aria-required": required, title: name, "data-field": name, className: `field-box ${type} ${changed ? "changed" : ""} ${required && !value ? "required" : ""}` };
  if (type === "check") return <input type="checkbox" {...common} checked={value === choice} onChange={(event) => fill(event.target.checked ? choice : "")} />;
  if (type === "radio") return <input type="radio" {...common} name={`${editor.key} ${name}`} checked={value === choice} onChange={() => fill(choice)} />;
  if (type === "combo" || type === "list") return <select {...common} size={type === "list" ? Math.max(2, options.length) : undefined} value={value} onChange={(event) => fill(event.target.value)}>{!options.includes("") && <option value="" />}{options.map((option) => <option key={option}>{option}</option>)}</select>;
  if (type === "signature") return <button type="button" {...common} onClick={() => { editor.signing = place; editor.set({ panel: "sign", pending: null, selected: null }); }}>{Object.entries(editor.changes.pages[place.page] ?? {}).some(([id, object]) => object && id !== place.id && object.kind !== "field" && touches(frameOf(object), box)) ? "" : "Sign here"}</button>;
  if (type === "button") return null;
  return multiline ? <textarea {...common} maxLength={maxLength || undefined} value={value} onChange={(event) => fill(event.target.value)} /> : <input type="text" {...common} maxLength={maxLength || undefined} value={value} onChange={(event) => fill(event.target.value)} />;
}

const EDGE = 56; // how close to the edge of the view a dragged object scrolls it, in pixels

/** Drag an object with the pointer. Near an edge of the view the pages scroll, and the object goes from one page to the next. */
function carry(event: { pointerId: number; timeStamp: number; clientX: number; clientY: number }, editor: Editor, from: Place, least = 0): void {
  const view = document.querySelector<HTMLElement>(".sheets")!, start = editor.object(from)!, box = frameOf(start), key = `drag ${event.timeStamp}`, original = editor.original(from);
  const sheets = [...view.querySelectorAll<HTMLElement>(".sheet")], at = (page: number, x: number, y: number): [number, number] => { const { left, top } = sheets[page]!.getBoundingClientRect(); return [(x - left) / editor.zoom, (y - top) / editor.zoom]; };
  const [x0, y0] = at(from.page, event.clientX, event.clientY);
  let place = from, pointer: [number, number] = [event.clientX, event.clientY], frame = 0;
  if (original?.kind === "picture") void editor.engine.editPicture(editor.key, from.page, from.id, 3).then((bytes) => editor.keepPicture(`${from.page} ${from.id}`, bytes));
  view.setPointerCapture(event.pointerId); // the frame of the object is drawn again on another page
  const follow = () => {
    let page = place.page;
    if (editor.canCross(place)) while (page + 1 < sheets.length && pointer[1] > sheets[page]!.getBoundingClientRect().bottom) page++;
    if (editor.canCross(place)) while (page > 0 && pointer[1] < sheets[page]!.getBoundingClientRect().top) page--;
    const size = editor.sizes[page]!, [x, y] = at(page, ...pointer), within = (value: number, before: number, length: number, room: number, whole: number) => (before >= 0 && before + length <= whole ? Math.min(Math.max(value, 0), Math.max(0, room - length)) : value);
    const home = editor.sizes[from.page]!, next = { ...box, x: within(box.x + x - x0, box.x, box.w, size.width, home.width), y: within(box.y + y - y0, box.y, box.h, size.height, home.height) };
    const moved = (object: EditorObject) => move(object, next.x - box.x, next.y - box.y);
    if (page === place.page) editor.change(place, moved(place.page === from.page && place.id === from.id ? start : editor.free(start, from)), key);
    else place = editor.cross(place, page, moved(editor.free(start, from)), key);
  };
  const scroll = () => {
    const { top, bottom, left, right } = view.getBoundingClientRect(), [x, y] = pointer, speed = (low: number, high: number, value: number) => (value < low + EDGE ? Math.max(-1, (value - low - EDGE) / EDGE) : value > high - EDGE ? Math.min(1, (value - high + EDGE) / EDGE) : 0) * 14;
    const before = [view.scrollLeft, view.scrollTop];
    view.scrollBy(speed(left, right, x), speed(top, bottom, y));
    if (view.scrollLeft !== before[0] || view.scrollTop !== before[1]) follow();
    frame = requestAnimationFrame(scroll);
  };
  const go = (next: PointerEvent) => {
    pointer = [next.clientX, next.clientY];
    if (!editor.dragging && Math.hypot(pointer[0] - event.clientX, pointer[1] - event.clientY) <= least) return;
    if (!editor.dragging) { editor.dragging = true; frame = requestAnimationFrame(scroll); }
    follow();
  };
  const stop = () => { cancelAnimationFrame(frame); editor.dragging = false; view.removeEventListener("pointermove", go); for (const name of ["pointerup", "pointercancel"] as const) view.removeEventListener(name, stop); };
  view.addEventListener("pointermove", go);
  for (const name of ["pointerup", "pointercancel"] as const) view.addEventListener(name, stop);
}

const HANDLES = [["nw", 0, 0], ["ne", 1, 0], ["sw", 0, 1], ["se", 1, 1]] as const;

/** Around the selected object: drag it, or pull its corners. */
function Frame({ editor, place, object, point }: { editor: Editor; place: Place; object: EditorObject; point: (event: PointerEvent) => [number, number] }) {
  const frame = frameOf(object), line = object.kind === "shape" && (object.shape === "line" || object.shape === "arrow"), text = object.kind === "text";
  const at = (x: number, y: number) => ({ left: `calc(var(--pt) * ${x})`, top: `calc(var(--pt) * ${y})` });

  const grip = useRef<ReturnType<typeof gripPlace> | null>(null), others = text ? Object.entries(editor.objects(place.page)).filter(([id]) => id !== place.id).map(([, other]) => other) : [];
  const { width, height } = editor.sizes[place.page]!, [view, setView] = useState<Box>({ x: 0, y: 0, w: width * editor.zoom, h: height * editor.zoom }), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!text) return;
    const sheets = document.querySelector<HTMLElement>(".sheets, .side-stage")!, look = () => {
      const { left, top, right, bottom } = box.current!.closest(".sheet")!.getBoundingClientRect(), seen = sheets.getBoundingClientRect(), x = Math.max(0, seen.left - left), y = Math.max(0, seen.top - top);
      setView({ x, y, w: Math.min(right, seen.right) - left - x, h: Math.min(bottom, seen.bottom) - top - y });
    }, observer = new ResizeObserver(look);
    observer.observe(sheets);
    sheets.addEventListener("scroll", look, { passive: true });
    return () => { observer.disconnect(); sheets.removeEventListener("scroll", look); };
  }, [text, editor.zoom]);
  if (text && !(editor.dragging && grip.current)) grip.current = gripPlace(frame, others, view, editor.zoom, matchMedia("(max-width: 1099px), (pointer: coarse)").matches); // under the pointer it stays

  /** Follow the pointer, and undo the whole gesture at once. */
  function follow(event: ReactPointerEvent, change: (x: number, y: number) => EditorObject | Promise<void>): void {
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLElement, key = `drag ${event.timeStamp}`;
    target.setPointerCapture(event.pointerId);
    const go = (next: PointerEvent) => { const changed = change(...point(next)); if (!(changed instanceof Promise)) editor.change(place, changed, key); };
    const stop = () => { target.removeEventListener("pointermove", go); target.removeEventListener("pointerup", stop); target.removeEventListener("pointercancel", stop); };
    target.addEventListener("pointermove", go);
    target.addEventListener("pointerup", stop);
    target.addEventListener("pointercancel", stop);
  }

  const drag = (event: ReactPointerEvent) => { event.preventDefault(); event.stopPropagation(); carry(event, editor, place); };

  function resize(event: ReactPointerEvent, right: number, bottom: number): void {
    const start = frameOf(editor.object(place)!), whole = editor.object(place)!, fixed = [start.x + (right ? 0 : start.w), start.y + (bottom ? 0 : start.h)] as const, ratio = start.h / start.w;
    follow(event, (x, y) => {
      let w = Math.max(6, right ? x - fixed[0] : fixed[0] - x), h = Math.max(6, bottom ? y - fixed[1] : fixed[1] - y);
      if (keepsShape(whole)) { w = Math.max(w, h / ratio); h = w * ratio; }
      return reframe(whole, { x: right ? fixed[0] : fixed[0] - w, y: bottom ? fixed[1] : fixed[1] - h, w, h });
    });
  }

  function widen(event: ReactPointerEvent, right: boolean): void {
    let latest = 0;
    const start = object as TextBlock, x0 = point(event.nativeEvent)[0], from = extentOf(start);
    follow(event, async (x) => {
      const turn = ++latest;
      await new Promise(requestAnimationFrame);
      if (turn === latest) await editor.relay(place, () => (right ? { left: start.wraps ? start.left : from.x, right: Math.max(from.x + 20, (start.wraps ? start.right : from.x + from.w) + x - x0), wraps: true } : { left: Math.min(from.x + from.w - 20, (start.wraps ? start.left : from.x) + x - x0), right: start.wraps ? start.right : from.x + from.w, wraps: true }));
    });
  }

  return (
    <div ref={box} className={`frame ${text ? "around-text" : ""} ${canMove(object) ? "" : "still"}`} data-frame style={{ ...at(frame.x, frame.y), width: `calc(var(--pt) * ${frame.w})`, height: `calc(var(--pt) * ${frame.h})` }}
      onPointerDown={canMove(object) && !text ? drag : undefined}>
      {text && <button type="button" tabIndex={-1} className="grip" style={grip.current!} aria-label="Move this text" title="Drag to move" onPointerDown={drag}><svg viewBox="0 0 24 24" aria-hidden><path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" /></svg></button>}
      {text && !object.angle && [false, true].map((right) => <span key={String(right)} className={`handle side ${right ? "e" : "w"}`} onPointerDown={(event) => widen(event, right)} />)}
      {text && !object.angle && !object.wraps && <span className="handle corner" title="Drag to make it larger or smaller" onPointerDown={(event) => resize(event, 1, 1)} />}
      {line ? object.points.map(([x, y], index) => <span key={index} className="handle" style={{ left: `calc(var(--pt) * ${x - frame.x})`, top: `calc(var(--pt) * ${y - frame.y})` }}
        onPointerDown={(event) => follow(event, (nx, ny) => ({ ...object, points: object.points.map((other, end) => (end === index ? [nx, ny] : other)) }))} />)
        : canResize(object) && !(object.kind === "redact" && object.areas.length > 1) && HANDLES.map(([name, right, bottom]) => <span key={name} className={`handle ${name}`} style={{ left: `${100 * right}%`, top: `${100 * bottom}%` }} onPointerDown={(event) => resize(event, right, bottom)} />)}
    </div>
  );
}

/** The image of a page. It says what it leaves out, once it is shown. */
function Raster({ editor, page, hidden, onShown }: { editor: Editor; page: number; hidden: Hidden; onShown: (hidden: Hidden) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null), turn = useRef(0), { width, height } = editor.sizes[page]!;
  const scale = Math.min(editor.zoom * devicePixelRatio, Math.sqrt(16e6 / (width * height))), key = JSON.stringify(hidden);
  useEffect(() => {
    const mine = ++turn.current, soon = setTimeout(async () => {
      const bitmap = await editor.engine.editRender(editor.key, page, scale, hidden);
      if (mine !== turn.current || !canvas.current) return; // a newer image is on its way
      canvas.current.width = bitmap.width;
      canvas.current.height = bitmap.height;
      canvas.current.getContext("bitmaprenderer")!.transferFromImageBitmap(bitmap);
      onShown(hidden);
    }, canvas.current!.dataset.scale === String(scale) || !canvas.current!.dataset.scale ? 0 : 150);
    canvas.current!.dataset.scale = String(scale);
    return () => clearTimeout(soon);
  }, [scale, key]);
  useEffect(() => () => { turn.current = -1; }, []);
  return <canvas ref={canvas} className="raster" role="img" aria-label={`Page ${page + 1}`} />;
}

/** What Tab goes through on a page. */
export const REACHABLE = ".text-box[contenteditable=plaintext-only], .field-box:not(:disabled), .stop, .read-line";

/** The tools with which Tab goes through the texts or the fields of the PDF. */
export const hasStops = (tool: ToolName): boolean => tool === "edit" || tool === "fill" || tool === "link" || tool.startsWith("redact") || tool.startsWith("form-") || MARKING.includes(tool);

/** The objects, other than the texts and fields to fill, that Tab goes to with a tool: the ones that a click selects. */
const isStop = (tool: ToolName, object: EditorObject): boolean => { const { kind } = object; return !(kind === "redact" && !object.areas.length) && (tool === "edit" ? !["text", "field", "link"].includes(kind) : tool.startsWith("form-") ? kind === "field" : tool === "link" ? kind === "link" : tool.startsWith("redact") && kind === "redact"); };

/** Whether a page has something that Tab goes to, even if it is not drawn yet. */
export function isReachable(editor: Editor, page: number): boolean {
  const { tool } = editor;
  if (MARKING.includes(tool) && editor.readLines(page).length) return true;
  return Object.entries(editor.objects(page)).some(([id, object]) => isStop(tool, object) || (object.kind === "text" ? (tool === "edit" || tool === "fill" || MARKING.includes(tool)) && !object.locked && (tool !== "fill" || !editor.original({ page, id }))
    : object.kind === "field" && (tool === "edit" || tool === "fill") && !object.readOnly && object.type !== "button"));
}

/** Where the keyboard selects an object. Those who point click on the object itself. */
const Stop = memo(function Stop({ editor, page, id, object, isSelected }: { editor: Editor; page: number; id: string; object: EditorObject; isSelected: boolean }) {
  const { x, y, w, h } = frameOf(object);
  return <button type="button" className="stop" data-stop={id} aria-pressed={isSelected} aria-label={nameOf(object, (box) => editor.wordsUnder(page, box))} style={{ left: `calc(var(--pt) * ${x})`, top: `calc(var(--pt) * ${y})`, width: `calc(var(--pt) * ${w})`, height: `calc(var(--pt) * ${h})` }} onClick={() => editor.set({ selected: { page, id } })} />;
});

/** A line of a scan that the keyboard marks whole. */
function ReadLine({ editor, page, line }: { editor: Editor; page: number; line: HiddenLetter[] }) {
  const { x, y, w, h } = around(line.map(({ box }) => box)), words = line.map(({ text }) => text).join("").trim();
  const mark = () => { editor.add(page, editor.marked([{ x, y, w, h }], words, redactionOver([line]))); say(`${MARKED[editor.tool]}: ${words}`); };
  return <button type="button" className="read-line" aria-label={words} style={{ left: `calc(var(--pt) * ${x})`, top: `calc(var(--pt) * ${y})`, width: `calc(var(--pt) * ${w})`, height: `calc(var(--pt) * ${h})` }} onClick={mark} />;
}

/** The order in which Tab goes through a page: an object comes after the text it is on, or before the first one under it. */
function inOrder(inputs: (readonly [string, EditorObject])[], stops: (readonly [string, EditorObject])[]): string[] {
  const texts = inputs.filter(([, object]) => object.kind === "text" && object.fragments.length).map(([id, object]) => ({ id, frame: frameOf(object) })), order = inputs.map(([id]) => id);
  for (const [id, object] of stops.toSorted(([, a], [, b]) => frameOf(a).y - frameOf(b).y)) {
    const frame = frameOf(object), on = texts.findLast((text) => touches(text.frame, frame)), below = texts.find((text) => text.frame.y > frame.y);
    let at = on ? order.indexOf(on.id) + 1 : below ? order.indexOf(below.id) : order.length;
    while (on && at < order.length && stops.some(([other]) => other === order[at])) at++; // after the ones that were put there before
    order.splice(at, 0, id);
  }
  return order;
}

type Draft = { object: EditorObject; text?: string } | null;

export const PageView = memo(function PageView({ editor, page, near, zoom }: { editor: Editor; page: number; near: boolean; zoom: number; version: number }) {
  const { width, height } = editor.sizes[page]!, sheet = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<Hidden>({ objects: [], lines: {} }), [draft, setDraft] = useState<Draft>(null), [ready, setReady] = useState(false);
  const { tool } = editor;

  const late = `page ${page}`;
  useEffect(() => {
    if (!near) { setReady(false); return; }
    let alive = true;
    void editor.load(page).then(() => { if (alive) return editor.waitFor(page, async () => { await editor.fonts.loadFor(editor.texts(page).map(([, block]) => block)); if (alive) setReady(true); }); });
    return () => { alive = false; editor.isThere(late); };
  }, [near]);

  const point = (event: { clientX: number; clientY: number }): [number, number] => { const { left, top } = sheet.current!.getBoundingClientRect(); return [(event.clientX - left) / editor.zoom, (event.clientY - top) / editor.zoom]; };

  function draw(start: [number, number], points: [number, number][], event: PointerEvent): Draft {
    const { look } = editor, end = points.at(-1)!, box = boxOf([start, end]);
    if (event.shiftKey && (tool === "line" || tool === "arrow")) { if (Math.abs(end[0] - start[0]) > Math.abs(end[1] - start[1])) end[1] = start[1]; else end[0] = start[0]; }
    if (tool === "pen") return { object: { kind: "ink", strokes: [points], color: look.ink, width: look.width, opacity: 1, content: false } };
    if (tool === "rectangle" || tool === "ellipse" || tool === "line" || tool === "arrow") return { object: { kind: "shape", shape: tool, points: [start, end], color: look.shape, fill: look.fill, width: look.width, opacity: 1 } };
    if (tool === "cover") return { object: { kind: "cover", box, color: "#ffffff" } };
    if (tool === "link") return { object: { kind: "link", areas: [box], url: "https://", page: 0 } };
    if (tool === "redact") return { object: { kind: "redact", areas: [box], term: "", texts: [], under: "", pictures: [] } };
    if (tool === "highlight" || tool === "underline" || tool === "strike" || tool === "redact-text") {
      const { areas, text, zones } = selectText(editor.letters(page), start, end, tool === "redact-text"), h = Math.max(LINE, box.h), all = areas.length ? areas : [tool === "redact-text" ? { ...box, y: box.y + (box.h - h) / 2, h } : box];
      return { text, object: editor.marked(all, text, zones) };
    }
    return { object: { kind: "cover", box, color: "#00000022" } };
  }

  function start(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button || !ready) return;
    const target = event.target as Element, from = point(event.nativeEvent), wasTyping = editor.typing;
    if (target.closest("[data-frame], .field-box:not(:disabled), .text-host.active .text-box")) return;
    if (isDrawing(tool)) {
      const hit = target.closest<Element>("[data-id]")?.getAttribute("data-id"), object = hit ? editor.object({ page, id: hit }) : undefined;
      // A field or a link is changed with the tool that makes it.
      if (hit && ((object?.kind === "field" && tool.startsWith("form-")) || (object?.kind === "link" && tool === "link") || (object?.kind === "redact" && tool.startsWith("redact")))) { editor.set({ selected: { page, id: hit } }); return; }
      event.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur();
      const { currentTarget } = event, points: [number, number][] = [from];
      let latest: Draft = null;
      editor.set({ selected: null });
      currentTarget.setPointerCapture(event.pointerId);
      const go = (next: PointerEvent) => { for (const each of next.getCoalescedEvents().length ? next.getCoalescedEvents() : [next]) points.push(point(each)); latest = draw(from, tool === "pen" ? thin(points) : [...points], next); setDraft(latest); };
      const stop = (end: PointerEvent) => {
        for (const name of ["pointermove", "pointerup", "pointercancel"] as const) currentTarget.removeEventListener(name, name === "pointermove" ? go : stop);
        setDraft(null);
        if (end.type === "pointerup") finish(from, points, latest);
      };
      currentTarget.addEventListener("pointermove", go);
      currentTarget.addEventListener("pointerup", stop);
      currentTarget.addEventListener("pointercancel", stop);
      return;
    }
    if (tool === "edit" || FILLING.includes(tool)) { // on a form, only what was put on it is taken
      const id = target.closest("[data-id]")?.getAttribute("data-id");
      if (wasTyping) (document.activeElement as HTMLElement).blur();
      if (!id) { if (editor.selected) editor.set({ selected: null }); return; }
      const object = editor.object({ page, id })!;
      editor.set({ selected: { page, id } });
      if (canMove(object) && event.pointerType !== "touch") carry(event, editor, { page, id }, 3);
    }
  }

  function finish(from: [number, number], points: [number, number][], latest: Draft): void {
    const end = points.at(-1)!, distance = Math.hypot(end[0] - from[0], end[1] - from[1]) * editor.zoom;
    if (tool.startsWith("form-")) {
      editor.addField(page, tool.slice(5) as Exclude<FieldType, "button">, ...from, distance > 6 ? boxOf([from, end]) : undefined);
      return;
    }
    if (distance < 4 && tool !== "pen") { // a click takes what is there: a word, or an object made before
      const id = Object.entries(editor.objects(page)).filter(([, object]) => !["text", "picture", "field", "annotation"].includes(object.kind) && contains(frameOf(object), ...from)).at(-1)?.[0];
      if (id) editor.set({ selected: { page, id }, tool: "edit" });
      return;
    }
    const object = latest?.object ?? (tool === "pen" ? draw(from, points, new PointerEvent("pointerup"))!.object : null);
    if (!object) return;
    const place = editor.add(page, object);
    if (object.kind === "link" || object.kind === "shape") editor.set({ selected: place });
  }

  /** What a tool puts where one clicks. */
  function click(event: React.MouseEvent): void {
    if (!ready && editor.isLate(late)) { // this click also asks again for the font of the page
      const [x, y] = point(event);
      void editor.retry().then(() => { if (!editor.isLate(late)) return editor.put(page, x, y); });
      return;
    }
    if ((!ready && tool !== "place") || isTaken.current || (tool !== "place" && (event.target as Element).closest("[data-frame], .field-box:not(:disabled), .text-box"))) return;
    const [x, y] = point(event);
    void editor.put(page, x, y);
  }
  useEffect(() => {
    if (!ready || editor.aim?.page !== page) return;
    const inputs = sheet.current!.querySelectorAll<HTMLElement>(REACHABLE), aimed = inputs[editor.aim.last ? inputs.length - 1 : 0];
    editor.aim = null;
    aimed?.focus();
  });

  /** A signature follows the pointer until a click puts it. */
  const isPlacing = tool === "place" && editor.pending !== null;
  useEffect(() => { if (isPlacing) return () => setDraft(null); }, [isPlacing]);

  const isTaken = useRef(false); // this click only leaves the field being filled, or takes an object

  const objects = ready ? Object.entries(editor.objects(page)) : [], original = editor.contents.get(page)?.objects ?? {};
  // The texts and fields keep their order when they change: Tab follows it, and an element that moves loses the cursor.
  const inputs = ready ? Object.keys({ ...original, ...editor.changes.pages[page] }).flatMap((id) => { const object = editor.object({ page, id }); return object ? [[id, object] as const] : []; }) : [];
  // The order stays while the focus is on the page: an element that moves loses it.
  const base = [...inputs.filter(([, { kind }]) => kind === "text"), ...(tool.startsWith("form-") ? [] : inputs.filter(([, { kind }]) => kind === "field"))];
  const stops = objects.filter(([, object]) => isStop(tool, object)), order = useRef<string[]>([]), all = new Map([...base, ...stops]), known = new Set(order.current);
  if (!sheet.current?.contains(document.activeElement)) order.current = inOrder(base, stops);
  else order.current = [...order.current.filter((id) => all.has(id)), ...[...all.keys()].filter((id) => !known.has(id))];
  const typing = editor.typing?.page === page ? editor.typing.id : null;
  const selected = editor.selected?.page === page ? editor.selected : null, chosen = selected && editor.object(selected);
  const texts = tool === "edit", fields = tool === "edit" || tool === "fill", linkTool = tool === "link", isScan = ready && editor.isScan(page); // a click on a scan does not take the whole page
  return (
    <div ref={sheet} className={`sheet tool-${tool} ${isDrawing(tool) ? "drawing" : ""}`} data-page={page} style={{ width: width * zoom, height: height * zoom, "--pt": `${zoom}px` } as React.CSSProperties}
      onPointerDownCapture={(event) => { isTaken.current = tool !== "place" && Boolean(document.activeElement?.matches(".field-box:is(input, textarea)") || (event.target as Element).closest("[data-id]")); }} onPointerDown={start} onClick={click}
      onPointerMove={isPlacing ? (event) => setDraft({ object: editor.pending!(...point(event), page) }) : undefined} onPointerLeave={isPlacing ? () => setDraft(null) : undefined}>
      {near && <Raster editor={editor} page={page} hidden={editor.hidden(page)} onShown={setShown} />}
      {ready && (
        <>
          <svg className="layer" viewBox={`0 0 ${width} ${height}`} aria-hidden>
            {objects.map(([id, object]) => {
              const place = { page, id }, changed = object !== original[id];
              if (object.kind === "field" || (object.kind === "text" && (!changed || shown.objects.includes(id) || typing === id))) return null;
              if (object.kind === "link" && !linkTool && selected?.id !== id) return null;
              if (!changed && object.kind === "picture") { const { x, y, w, h } = object.box; return texts && !isScan ? <rect key={id} data-id={id} className="picture-zone" x={x} y={y} width={w} height={h} /> : null; }
              if (object.kind === "text") return <Shown key={id} editor={editor} place={place} object={object} />;
              return <g key={id} data-id={id} className={`object ${object.kind} ${selected?.id === id ? "chosen" : ""}`}>{object.kind === "symbol" && <rect x={object.box.x} y={object.box.y} width={object.box.w} height={object.box.h} fill="transparent" />}<Shown editor={editor} place={place} object={object} /></g>;
            })}
            {draft && <g className="draft"><Shown editor={editor} place={{ page, id: "draft" }} object={draft.object} /></g>}
          </svg>
          {order.current.map((id) => {
            const object = all.get(id)!;
            if (object.kind === "text") return !object.locked && <TextBox key={id} editor={editor} place={{ page, id }} block={object} open={original[id] ? shown.objects.includes(id) : typing === id} active={texts || (tool === "text" || FILLING.includes(tool)) && !original[id]} marking={editor.keys && MARKING.includes(tool)} />;
            if (object.kind === "field" && !tool.startsWith("form-")) return <Field key={id} editor={editor} place={{ page, id }} field={object} active={fields} changed={shown.objects.includes(id) || !original[id]} />;
            return isStop(tool, object) && <Stop key={`stop ${id}`} editor={editor} page={page} id={id} object={object} isSelected={selected?.id === id} />;
          })}
          {MARKING.includes(tool) && editor.readLines(page).map((line) => <ReadLine key={line[0]!.line} editor={editor} page={page} line={line} />)}
          {tool.startsWith("form-") && inputs.map(([id, object]) => object.kind === "field" && (
            <div key={id} data-id={id} className="field-outline" style={{ left: object.box.x * editor.zoom, top: object.box.y * editor.zoom, width: object.box.w * editor.zoom, height: object.box.h * editor.zoom }}><span>{object.type === "radio" ? object.choice : object.name}{object.required && " *"}</span></div>
          ))}
          {selected && chosen && <Frame editor={editor} place={selected} object={chosen} point={point} />}
        </>
      )}
      {ready && tool === "edit" && !objects.length && <p className="scan">No text to change on this page. You can still write and draw on it.</p>}
    </div>
  );
});

/** A hand draws more points than its line needs. */
function thin(points: [number, number][]): [number, number][] {
  const kept: [number, number][] = [points[0]!];
  points.forEach((next, index) => { const last = kept.at(-1)!; if (Math.hypot(next[0] - last[0], next[1] - last[1]) > 1.5 || index === points.length - 1) kept.push(next); });
  return kept;
}
