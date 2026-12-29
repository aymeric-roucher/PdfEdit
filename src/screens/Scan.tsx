import { ArrowLeft, ArrowRight, Camera, Check, Crop, Images, RotateCw, Scan as ScanIcon, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { engine, runTool } from "../engine/client";
import { paperSize, type Corners, type Look, type Point } from "../engine/scan-image";
import type { InputFile, Tool } from "../types";
import { DropZone } from "../ui/DropZone";
import { readFiles } from "../ui/files";
import { useSaid } from "../ui/live";
import { useCarried } from "../ui/router";
import { ActionBar, Done, ToolButton, useRun, useWidth } from "./shared";
import "./Scan.css";

const LARGEST = 2800; // the longest side kept of a photo
const LOOKS: [Look, string][] = [["color", "Color"], ["gray", "Gray"], ["black", "Black and white"], ["photo", "Photo, not cleaned"]];
const PAPERS = [["a4", "A4"], ["letter", "US Letter"], ["fit", "As it is"]] as const;
const PROPORTION: Record<string, number> = { a4: 841.89 / 595.28, letter: 792 / 612 };
const CORNER_NAMES = ["Top left", "Top right", "Bottom right", "Bottom left"];
const WHOLE: Corners = [[0, 0], [1, 0], [1, 1], [0, 1]];

interface Shot { id: string; photo: HTMLCanvasElement; corners: Corners }

/** A phone or a tablet has a good camera: it comes first there. */
const TOUCH = matchMedia("(pointer: coarse)").matches;
const pixels = (canvas: HTMLCanvasElement) => canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);

function drawn(source: CanvasImageSource, width: number, height: number, largest: number): HTMLCanvasElement {
  const scale = Math.min(1, largest / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext("2d", { willReadFrequently: true })!.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}
async function shotOf(photo: HTMLCanvasElement): Promise<Shot> {
  return { id: crypto.randomUUID(), photo, corners: await engine().findPaper(pixels(drawn(photo, photo.width, photo.height, 320))) };
}
/** Any picture the site knows, opened the same way as for a PDF. */
async function photoOf(file: InputFile): Promise<HTMLCanvasElement> {
  const key = crypto.randomUUID();
  const { pages } = await engine().open(key, await engine().imageToPdf(file));
  const { width, height } = pages[0]!;
  const bitmap = await engine().render(key, 0, LARGEST / Math.max(width, height));
  await engine().close(key);
  const canvas = drawn(bitmap, bitmap.width, bitmap.height, LARGEST);
  bitmap.close();
  return canvas;
}
/** The straightened page, at most `largest` pixels on its long side. */
async function flatten({ photo, corners }: Shot, look: Look, paper: string, largest: number): Promise<HTMLCanvasElement> {
  const small = drawn(photo, photo.width, photo.height, Math.min(LARGEST, largest * 1.6));
  const size = paperSize(corners, small, PROPORTION[paper] ?? null);
  const scale = Math.min(1, largest / Math.max(size.width, size.height));
  const image = await engine().straighten(pixels(small), corners, Math.max(1, Math.round(size.width * scale)), Math.max(1, Math.round(size.height * scale)), look);
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext("2d")!.putImageData(image, 0, 0);
  return canvas;
}

const CAMERA_PROBLEMS: Record<string, string> = {
  NotAllowedError: "The camera is blocked for this site. Allow it in the settings of your browser, or take photos with your camera app and add them here.",
  NotFoundError: "No camera was found on this device. You can add photos instead.",
  NotReadableError: "The camera is used by another program. Close it and try again, or add photos instead.",
  OverconstrainedError: "This camera cannot be used here. You can add photos instead.",
};

function Finder({ count, onPhoto, onClose }: { count: number; onPhoto: (photo: HTMLCanvasElement) => void; onClose: (problem?: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  const [flash, setFlash] = useState(0);
  useSaid(!live && "Starting the camera");
  useEffect(() => {
    let stream: MediaStream | undefined;
    let alive = true;
    if (!navigator.mediaDevices) { onClose("This browser gives no access to the camera. You can add photos instead."); return; }
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } } }).then((opened) => {
      if (!alive) return opened.getTracks().forEach((track) => track.stop());
      stream = opened;
      video.current!.srcObject = opened;
    }, (error: DOMException) => {
      const problem = CAMERA_PROBLEMS[error.name];
      if (!problem) throw error;
      if (alive) onClose(problem);
    });
    document.body.style.overflow = "hidden";
    return () => { alive = false; document.body.style.overflow = ""; stream?.getTracks().forEach((track) => track.stop()); };
  }, []);
  return (
    <div className="finder-screen" role="dialog" aria-label="Camera" onKeyDown={(event) => { if (event.key === "Escape") onClose(); }}>
      <video ref={video} autoPlay playsInline muted onPlaying={() => setLive(true)} />
      {flash > 0 && <span key={flash} className="flash" />}
      {!live && <p>Starting the camera</p>}
      <div className="finder-bar">
        <button type="button" className="button" onClick={() => onClose()}><X aria-hidden /> Close</button>
        <button type="button" className="shutter" autoFocus aria-label="Take the photo" disabled={!live} onClick={() => { const { current } = video; setFlash(flash + 1); onPhoto(drawn(current!, current!.videoWidth, current!.videoHeight, LARGEST)); }}><Camera aria-hidden /></button>
        <button type="button" className="button primary" disabled={!count} onClick={() => onClose()}><Check aria-hidden /> Done{count > 0 && ` (${count})`}</button>
      </div>
    </div>
  );
}

function Preview({ shot, look, paper }: { shot: Shot; look: Look; paper: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let alive = true;
    void flatten(shot, look, paper, 700).then((flat) => {
      if (!alive) return;
      canvas.current!.width = flat.width;
      canvas.current!.height = flat.height;
      canvas.current!.getContext("2d")!.drawImage(flat, 0, 0);
      canvas.current!.dataset.drawn = "true";
    });
    return () => { alive = false; };
  }, [shot, look, paper]);
  return <canvas ref={canvas} />;
}

function CornerEditor({ shot, onDone, onCancel }: { shot: Shot; onDone: (corners: Corners) => void; onCancel: () => void }) {
  const [corners, setCorners] = useState(shot.corners);
  const [attach, room] = useWidth<HTMLDivElement>();
  const picture = useRef<HTMLCanvasElement>(null);
  const loupe = useRef<HTMLCanvasElement>(null);
  const [held, setHeld] = useState<number | null>(null);
  const grip = useRef<{ x: number; y: number; from: Point } | null>(null);
  const { photo } = shot;
  const scale = Math.min(room / photo.width, (innerHeight * 0.62) / photo.height);
  const [width, height] = [photo.width * scale, photo.height * scale];
  useEffect(() => {
    if (!room) return;
    picture.current!.width = width * devicePixelRatio;
    picture.current!.height = height * devicePixelRatio;
    picture.current!.getContext("2d")!.drawImage(photo, 0, 0, picture.current!.width, picture.current!.height);
  }, [room]);
  // The finger hides the corner, so it is shown larger beside it.
  useEffect(() => {
    if (held === null) return;
    const [x, y] = corners[held]!;
    const context = loupe.current!.getContext("2d")!;
    const reach = photo.width / 14;
    context.fillStyle = "#000";
    context.fillRect(0, 0, 220, 220);
    context.drawImage(photo, x * photo.width - reach, y * photo.height - reach, reach * 2, reach * 2, 0, 0, 220, 220);
    context.strokeStyle = "#1a56ff";
    context.lineWidth = 3;
    context.beginPath();
    context.moveTo(110, 70); context.lineTo(110, 150); context.moveTo(70, 110); context.lineTo(150, 110);
    context.stroke();
  }, [held, corners]);

  const place = (index: number, x: number, y: number) => setCorners((all) => all.map((corner, each) => (each === index ? [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))] : corner)) as Corners);
  function pull(event: PointerEvent): void {
    if (held === null || !grip.current) return;
    place(held, grip.current.from[0] + (event.clientX - grip.current.x) / width, grip.current.from[1] + (event.clientY - grip.current.y) / height);
  }
  function nudge(event: KeyboardEvent, index: number): void {
    const step = event.shiftKey ? 0.02 : 0.003;
    const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!by) return;
    event.preventDefault();
    place(index, corners[index]![0] + by[0]!, corners[index]![1] + by[1]!);
  }
  return (
    <div className="corner-editor">
      <p className="center-text">Drag the four corners to the corners of the paper.</p>
      <div ref={attach} className="corner-room">
        {room > 0 && (
          <div className="corner-photo" style={{ width, height }} onPointerMove={pull} onPointerUp={() => setHeld(null)} onPointerCancel={() => setHeld(null)}>
            <canvas ref={picture} style={{ width, height }} />
            <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden><path fillRule="evenodd" d={`M0 0H1V1H0Z M${corners.map((corner) => corner.join(" ")).join("L")}Z`} /><polygon points={corners.map((corner) => corner.join(",")).join(" ")} /></svg>
            {corners.map(([x, y], index) => (
              <button key={index} type="button" className="corner" aria-label={`${CORNER_NAMES[index]} corner. The arrows move it.`} style={{ left: x * width, top: y * height }} onKeyDown={(event) => nudge(event, index)}
                onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); grip.current = { x: event.clientX, y: event.clientY, from: corners[index]! }; setHeld(index); }} />
            ))}
            {held !== null && <canvas ref={loupe} width={220} height={220} className={`loupe ${corners[held]![0] < 0.5 && corners[held]![1] < 0.5 ? "right" : ""}`} />}
          </div>
        )}
      </div>
      <div className="row center">
        <button type="button" className="button quiet" onClick={onCancel}>Cancel</button>
        <button type="button" className="button" onClick={() => setCorners(WHOLE)}>Whole photo</button>
        <button type="button" className="button primary" onClick={() => onDone(corners)}><Check aria-hidden /> Use these corners</button>
      </div>
    </div>
  );
}

function turned(shot: Shot): Shot {
  const { photo, corners } = shot;
  const canvas = document.createElement("canvas");
  canvas.width = photo.height;
  canvas.height = photo.width;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.translate(photo.height, 0);
  context.rotate(Math.PI / 2);
  context.drawImage(photo, 0, 0);
  const [a, b, c, d] = corners.map(([x, y]): Point => [1 - y, x]) as Corners;
  return { ...shot, photo: canvas, corners: [d, a, b, c] };
}

export default function Scan({ tool }: { tool: Tool }) {
  const [shots, setShots] = useState<Shot[]>([]);
  const [look, setLook] = useState<Look>("color");
  const [paper, setPaper] = useState<string>(navigator.language === "en-US" ? "letter" : "a4");
  const [camera, setCamera] = useState(false);
  const [problem, setProblem] = useState("");
  useSaid(problem);
  const [editing, setEditing] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const run = useRun();

  const addFiles = (files: InputFile[]) => run.run(async (report) => {
    for (const [index, file] of files.entries()) {
      report((index + 0.5) / files.length, `Looking for the paper in ${file.name}`);
      const shot = await shotOf(await photoOf(file));
      setShots((all) => [...all, shot]);
    }
    return null;
  });
  const takeCarried = useCarried();
  useEffect(() => { const carried = takeCarried(); if (carried.length) void addFiles(carried); }, []);
  const replace = (id: string, change: (shot: Shot) => Shot) => setShots(shots.map((shot) => (shot.id === id ? change(shot) : shot)));
  const move = (from: number, to: number) => setShots(shots.toSpliced(from, 1).toSpliced(to, 0, shots[from]!));

  const save = () => run.run(async (report, signal) => {
    const images: InputFile[] = [];
    for (const [index, shot] of shots.entries()) {
      report((index / shots.length) * 0.9, `Page ${index + 1} of ${shots.length}`);
      const flat = await flatten(shot, look, paper, 2339); // A4 at 200 pixels per inch
      signal.throwIfAborted();
      const blob = await new Promise<Blob | null>((resolve) => flat.toBlob(resolve, look === "black" ? "image/png" : "image/jpeg", 0.85));
      images.push({ name: `page-${index + 1}`, bytes: new Uint8Array(await blob!.arrayBuffer()) });
    }
    return runTool(tool.id, images, { paper }, (fraction, label) => report(0.9 + fraction / 10, label), signal);
  });

  if (run.result) return <Done run={run} onAgain={() => setShots([])} />;
  const edited = shots.find(({ id }) => id === editing);
  if (edited) return <CornerEditor key={edited.id} shot={edited} onCancel={() => setEditing(null)} onDone={(corners) => { replace(edited.id, (shot) => ({ ...shot, corners })); setEditing(null); }} />;

  return (
    <>
      {camera && <Finder count={shots.length} onPhoto={async (photo) => { const shot = await shotOf(photo); setShots((all) => [...all, shot]); }} onClose={(why = "") => { setCamera(false); setProblem(why); }} />}
      {problem && <p className="note scan-problem">{problem}</p>}
      {!shots.length ? (
        <div className={`scan-start ${TOUCH ? "drop" : ""}`}>
          {!TOUCH && <DropZone accept={tool.accept} multiple onFiles={addFiles} />}
          <button type="button" className={`button ${TOUCH ? "primary large" : ""}`} onClick={() => { setProblem(""); setCamera(true); }}><Camera aria-hidden /> Use the camera</button>
          {TOUCH && <DropZone compact label="Add photos" accept={tool.accept} multiple onFiles={addFiles} />}
          {run.progress && <p className="muted">{run.progress.label}</p>}
          {run.problem && <p className="error">{run.problem}</p>}
        </div>
      ) : (
        <div className="work">
          <div className="stage">
            <ul className="shots">
              {shots.map((shot, index) => (
                <li key={shot.id}>
                  <button type="button" className="flat" aria-label={`Adjust the corners of page ${index + 1}`} onClick={() => setEditing(shot.id)}><Preview shot={shot} look={look} paper={paper} /></button>
                  <span className="muted">Page {index + 1}</span>
                  <div className="shot-tools">
                    <ToolButton icon={Crop} label="Corners" onClick={() => setEditing(shot.id)} />
                    <ToolButton icon={RotateCw} label="Turn" onClick={() => replace(shot.id, turned)} />
                    <ToolButton icon={Trash2} label="Delete" onClick={() => setShots(shots.filter(({ id }) => id !== shot.id))} />
                    {shots.length > 1 && <>
                      <ToolButton icon={ArrowLeft} label="Earlier" disabled={!index} onClick={() => move(index, index - 1)} />
                      <ToolButton icon={ArrowRight} label="Later" disabled={index === shots.length - 1} onClick={() => move(index, index + 1)} />
                    </>}
                  </div>
                </li>
              ))}
            </ul>
            <div className="row center scan-more">
              <button type="button" className="button" onClick={() => { setProblem(""); setCamera(true); }}><ScanIcon aria-hidden /> Scan another page</button>
              <button type="button" className="button" onClick={() => picker.current!.click()}><Images aria-hidden /> Add photos</button>
              <input ref={picker} type="file" hidden multiple accept={tool.accept.join(",")} data-testid="more-input" onChange={async (event) => { const files = await readFiles(event.target.files!); event.target.value = ""; await addFiles(files); }} />
            </div>
          </div>
          <div className="panel">
            <div className="field"><span id="look-label"><b>Look</b></span><span role="radiogroup" aria-labelledby="look-label" className="choices">{LOOKS.map(([key, name]) => <label key={key} className={look === key ? "chosen" : ""}><input type="radio" name="look" checked={look === key} onChange={() => setLook(key)} />{name}</label>)}</span></div>
            <div className="field"><label htmlFor="scan-paper">Paper</label><select id="scan-paper" value={paper} onChange={(event) => setPaper(event.target.value)}>{PAPERS.map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></div>
            <ActionBar run={run} label={tool.action} onAction={save} />
          </div>
        </div>
      )}
    </>
  );
}
