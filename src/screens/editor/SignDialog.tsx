import { Plus, Trash2, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { extentOf, smooth, type InkObject, type TextBlock } from "../../engine/edit-types";
import { frameOf } from "./objects";
import type { Editor } from "./store";
import { layOut } from "./text";

type Saved = { kind: "drawn"; strokes: [number, number][][]; color: string } | { kind: "typed"; text: string; font: string; color: string } | { kind: "picture"; data: string };

const KEY = "signatures", INKS = [["#0f1420", "Black"], ["#1f3f8c", "Blue"]] as const, WIDTH = 150; // of a signature on the page, in points
const HANDS = [["Caveat", "Handwriting"], ["DancingScript", "Brush"], ["GreatVibes", "Calligraphy"], ["Sacramento", "Thin pen"], ["HomemadeApple", "Notebook"]] as const;

const kept = (): Saved[] => JSON.parse(localStorage.getItem(KEY) ?? "[]") as Saved[];
const pathOf = (strokes: [number, number][][]): string => strokes.map((stroke) => smooth(stroke).map(([name, ...values]) => name + values.join(" ")).join("")).join("");

function Drawn({ strokes, color }: { strokes: [number, number][][]; color: string }) {
  const { x, y, w, h } = frameOf({ kind: "ink", strokes, color, width: 1, opacity: 1, content: true });
  return <svg viewBox={`${x - 4} ${y - 4} ${w + 8} ${h + 8}`} aria-hidden><path d={pathOf(strokes)} fill="none" stroke={color} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** The white paper around a signature becomes transparent, and the picture is cut around it. */
async function withoutPaper(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file), scale = Math.min(1, 1200 / bitmap.width), canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const image = context.getImageData(0, 0, canvas.width, canvas.height), { data } = image;
  let [left, top, right, bottom] = [canvas.width, canvas.height, 0, 0];
  for (let at = 0; at < data.length; at += 4) {
    const light = Math.min(data[at]!, data[at + 1]!, data[at + 2]!);
    data[at + 3] = Math.min(data[at + 3]!, Math.max(0, Math.min(255, (225 - light) * 4)));
    if (data[at + 3]! < 40) continue;
    const x = (at / 4) % canvas.width, y = Math.floor(at / 4 / canvas.width);
    [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
  }
  if (right <= left) return "";
  canvas.width = right - left + 1;
  canvas.height = bottom - top + 1;
  context.putImageData(image, -left, -top);
  return canvas.toDataURL("image/png");
}

export function SignDialog({ editor }: { editor: Editor }) {
  const dialog = useRef<HTMLDialogElement>(null), pad = useRef<SVGSVGElement>(null), file = useRef<HTMLInputElement>(null);
  const [way, setWay] = useState<"draw" | "type" | "picture">("draw"), [saved, setSaved] = useState(kept), [keep, setKeep] = useState(false), [fresh, setFresh] = useState(false), isNew = fresh || !saved.length;
  const [strokes, setStrokes] = useState<[number, number][][]>([]), [color, setColor] = useState<string>(INKS[0][0]), [text, setText] = useState(""), [font, setFont] = useState<string>(HANDS[0][0]), [picture, setPicture] = useState(""), [problem, setProblem] = useState("");
  useEffect(() => { dialog.current!.showModal(); dialog.current!.focus(); }, []);
  useEffect(() => { if (fresh) dialog.current!.querySelector<HTMLElement>("[role=tab]")!.focus(); }, [fresh]);
  useEffect(() => { if (way === "type") for (const [hand] of HANDS) void editor.during(async () => { await editor.fonts.load(`site:${hand}-Regular`); editor.notify(); }); }, [way]);
  const store = (list: Saved[]) => { setSaved(list); if (list.length) localStorage.setItem(KEY, JSON.stringify(list)); else localStorage.removeItem(KEY); };

  const made: Saved | null = way === "draw" ? (strokes.length ? { kind: "drawn", strokes, color } : null) : way === "type" ? (text.trim() ? { kind: "typed", text: text.trim(), font, color } : null) : picture ? { kind: "picture", data: picture } : null;

  async function use(signature: Saved): Promise<void> {
    if (signature.kind === "drawn") {
      const object: InkObject = { kind: "ink", strokes: signature.strokes, color: signature.color, width: 3, opacity: 1, content: true }, { w, h } = frameOf(object), scale = Math.min(WIDTH / w, 60 / h);
      editor.hold(() => ({ object, box: { x: 0, y: 0, w: w * scale, h: h * scale } }));
    } else if (signature.kind === "typed") {
      const style = { ...editor.look.text, font: `site:${signature.font}-Regular`, name: signature.font, size: 30, color: signature.color };
      const block: TextBlock = { kind: "text", left: 0, right: 2000, baseline: 30, leading: 38, indent: 0, angle: 0, align: "left", wraps: false, fragments: [], endings: [""], spans: [{ text: signature.text, style, stretch: 0 }], background: "", locked: false };
      await editor.during(async () => { const object = await layOut(editor.fonts, block); editor.hold(() => ({ object, box: extentOf(object) })); });
    } else {
      const image = crypto.randomUUID(), bytes = new Uint8Array(await (await fetch(signature.data)).arrayBuffer()), { width, height } = await editor.keepPicture(image, bytes), scale = Math.min(WIDTH / width, 70 / height), box = { x: 0, y: 0, w: width * scale, h: height * scale };
      editor.hold(() => ({ object: { kind: "picture", box, image }, box }));
    }
  }

  function start(event: React.PointerEvent): void {
    const { left, top, width } = pad.current!.getBoundingClientRect(), scale = 400 / width, target = event.currentTarget;
    const at = ({ clientX, clientY }: { clientX: number; clientY: number }): [number, number] => [(clientX - left) * scale, (clientY - top) * scale];
    target.setPointerCapture(event.pointerId);
    let stroke: [number, number][] = [at(event)];
    setStrokes((all) => [...all, stroke]);
    const go = (next: Event) => {
      const pointer = next as PointerEvent;
      for (const each of pointer.getCoalescedEvents().length ? pointer.getCoalescedEvents() : [pointer]) { const place = at(each), last = stroke.at(-1)!; if (Math.hypot(place[0] - last[0], place[1] - last[1]) > 2.5) stroke = [...stroke, place]; }
      setStrokes((all) => [...all.slice(0, -1), stroke]);
    };
    const stop = () => { target.removeEventListener("pointermove", go); target.removeEventListener("pointerup", stop); target.removeEventListener("pointercancel", stop); };
    target.addEventListener("pointermove", go);
    target.addEventListener("pointerup", stop);
    target.addEventListener("pointercancel", stop);
  }

  const inks = <span className="colors" role="group" aria-label="Ink">{INKS.map(([ink, name]) => <button key={ink} type="button" className="swatch" aria-label={name} aria-pressed={color === ink} style={{ "--swatch": ink } as React.CSSProperties} onClick={() => setColor(ink)} />)}</span>;
  return (
    <dialog ref={dialog} tabIndex={-1} className="sign-dialog" aria-label="Your signature" onClose={() => { editor.signing = null; editor.set({ panel: "", ...(editor.tool === "sign" ? { tool: editor.after } : {}) }); }}>
      <header><h2>{isNew ? "Your signature or initials" : `Your saved signature${saved.length > 1 ? "s" : ""}`}</h2><button type="button" className="icon" aria-label="Close" onClick={() => dialog.current!.close()}><X aria-hidden /></button></header>
      <div className="dialog-body">
        {!isNew && (
          <ul className="signatures" aria-label="Kept on this device">
            {saved.map((signature, index) => (
              <li key={index}>
                <button type="button" className="signature" aria-label={`Use signature ${index + 1}`} onClick={() => void use(signature)}>
                  {signature.kind === "drawn" ? <Drawn strokes={signature.strokes} color={signature.color} /> : signature.kind === "picture" ? <img src={signature.data} alt="" /> : <Typed editor={editor} {...signature} />}
                </button>
                <button type="button" className="icon" aria-label={`Forget signature ${index + 1}`} onClick={() => store(saved.filter((_, other) => other !== index))}><Trash2 aria-hidden /></button>
              </li>
            ))}
          </ul>
        )}
        {isNew && <div className="tabs" role="tablist">{([["draw", "Draw"], ["type", "Type"], ["picture", "Picture"]] as const).map(([name, label]) => <button key={name} type="button" role="tab" aria-selected={way === name} onClick={() => setWay(name)}>{label}</button>)}</div>}
        {isNew && way === "draw" && (
          <>
            <svg ref={pad} className="pad" viewBox="0 0 400 160" onPointerDown={start} data-testid="signature-pad"><path d="M30 125H370" className="rule" /><path d={pathOf(strokes)} fill="none" stroke={color} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" /></svg>
            <div className="row">{inks}<button type="button" className="button quiet" disabled={!strokes.length} onClick={() => setStrokes([])}>Clear</button></div>
          </>
        )}
        {isNew && way === "type" && (
          <>
            <div className="row"><input type="text" autoFocus aria-label="Your name" placeholder="Your name" value={text} onChange={(event) => setText(event.target.value)} />{inks}</div>
            <div className="hands">{HANDS.map(([hand, name]) => <button key={hand} type="button" aria-label={name} aria-pressed={font === hand} onClick={() => setFont(hand)} style={{ fontFamily: `"${editor.fonts.css(`site:${hand}-Regular`)}"`, color }}>{text || "Your name"}</button>)}</div>
          </>
        )}
        {isNew && way === "picture" && (
          <div className="from-picture">
            {picture && <img src={picture} alt="Your signature" />}
            <button type="button" className="button" onClick={() => file.current!.click()}><Upload aria-hidden /> {picture ? "Another picture" : "Choose a photo of your signature"}</button>
            <small>The white paper becomes transparent.</small>
            {problem && <p role="alert" className="error">{problem}</p>}
            <input ref={file} type="file" hidden accept="image/*" data-testid="signature-input" onChange={async (event) => { const [chosen] = event.target.files!; event.target.value = ""; if (!chosen) return; const cut = await withoutPaper(chosen); setPicture(cut); setProblem(cut ? "" : "This picture is all white: no signature was found in it."); }} />
          </div>
        )}
        {isNew && <label className="ticked"><input type="checkbox" checked={keep} onChange={(event) => setKeep(event.target.checked)} /> Keep it on this device for next time</label>}
      </div>
      {!isNew ? <button type="button" className="button large" onClick={() => setFresh(true)}><Plus aria-hidden /> New signature</button> : <button type="button" className="button primary large" disabled={!made} onClick={() => { if (keep) store([...saved, made!]); void use(made!); }}>Place it on the page</button>}
    </dialog>
  );
}

function Typed({ editor, text, font, color }: { editor: Editor; text: string; font: string; color: string }) {
  useEffect(() => { void editor.during(async () => { await editor.fonts.load(`site:${font}-Regular`); editor.notify(); }); }, [font]);
  return <span style={{ fontFamily: `"${editor.fonts.css(`site:${font}-Regular`)}"`, color, fontSize: 28 }}>{text}</span>;
}
