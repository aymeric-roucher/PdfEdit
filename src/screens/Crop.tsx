import { Expand, Shrink } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { engine, runTool } from "../engine/client";
import type { Box } from "../engine/views";
import { UserError, type Tool } from "../types";
import type { OpenFile } from "../ui/useFiles";
import { ActionBar, Done, LivePage, OnePdf, Pager, ToolButton, useRun, useWidth } from "./shared";
import "./Crop.css";

const HANDLES = [["nw", "Top left corner"], ["n", "Top side"], ["ne", "Top right corner"], ["e", "Right side"], ["se", "Bottom right corner"], ["s", "Bottom side"], ["sw", "Bottom left corner"], ["w", "Left side"]] as const;
const SMALLEST = 12;
const UNITS = { mm: 72 / 25.4, in: 72, pt: 1 };
type Unit = keyof typeof UNITS;

const between = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Move the sides named by a handle, or the whole frame, without leaving the page. */
function moved([x0, y0, x1, y1]: Box, handle: string, dx: number, dy: number, width: number, height: number): Box {
  if (handle === "move") {
    const [x, y] = [between(dx, -x0, width - x1), between(dy, -y0, height - y1)];
    return [x0 + x, y0 + y, x1 + x, y1 + y];
  }
  return [
    handle.includes("w") ? between(x0 + dx, 0, x1 - SMALLEST) : x0,
    handle.includes("n") ? between(y0 + dy, 0, y1 - SMALLEST) : y0,
    handle.includes("e") ? between(x1 + dx, x0 + SMALLEST, width) : x1,
    handle.includes("s") ? between(y1 + dy, y0 + SMALLEST, height) : y1,
  ];
}

function Cropper({ tool, file }: { tool: Tool; file: OpenFile }) {
  const [page, setPage] = useState(0);
  const [together, setTogether] = useState(true); // one frame for all the pages
  const [shared, setShared] = useState<[left: number, top: number, right: number, bottom: number]>([0, 0, 0, 0]); // what to cut on each side
  const [own, setOwn] = useState<Record<number, Box>>({});
  const [remove, setRemove] = useState(false);
  const [unit, setUnit] = useState<Unit>("mm");
  const [area, areaWidth] = useWidth<HTMLDivElement>();
  const run = useRun();
  const size = file.pages[page]!;
  const whole: Box = [0, 0, size.width, size.height];

  /** The frame of a page. A shared frame cuts the same margins everywhere, whatever the size of each page. */
  function frameOf(index: number): Box {
    const { width, height } = file.pages[index]!;
    if (!together) return own[index] ?? [0, 0, width, height];
    const [left, top, right, bottom] = shared;
    const [x, y] = [Math.min(left, width - SMALLEST), Math.min(top, height - SMALLEST)];
    return [x, y, Math.max(x + SMALLEST, width - right), Math.max(y + SMALLEST, height - bottom)];
  }
  const frame = frameOf(page);
  const setFrame = (box: Box) => {
    if (together) setShared([box[0], box[1], size.width - box[2], size.height - box[3]]);
    else setOwn((all) => ({ ...all, [page]: box }));
  };

  const scale = between(Math.min((areaWidth - 28) / size.width, (innerHeight * 0.55) / size.height), 0.05, 2);
  const place = { left: frame[0] * scale, top: frame[1] * scale, width: (frame[2] - frame[0]) * scale, height: (frame[3] - frame[1]) * scale };
  const drag = useRef<{ handle: string; x: number; y: number; frame: Box } | null>(null);
  function grab(event: PointerEvent<HTMLElement>, handle: string): void {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { handle, x: event.clientX, y: event.clientY, frame };
  }
  function pull(event: PointerEvent): void {
    if (!drag.current) return;
    const { handle, x, y, frame: from } = drag.current;
    setFrame(moved(from, handle, (event.clientX - x) / scale, (event.clientY - y) / scale, size.width, size.height));
  }
  function nudge(event: KeyboardEvent, handle: string): void {
    const step = event.shiftKey ? 10 : 1;
    const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!by) return;
    event.preventDefault();
    event.stopPropagation();
    setFrame(moved(frame, handle, by[0]!, by[1]!, size.width, size.height));
  }

  /** Leave the same small margin around what is printed. With one frame for all, it keeps what is printed on every page. */
  const trim = () => run.run(async (report) => {
    const margin = 6;
    const boxes: (Box | null)[] = [];
    for (const [index, { width, height }] of file.pages.entries()) {
      report(index / file.pages.length, "Looking for the margins");
      const ink = await engine().inkBox(file.key, index);
      boxes.push(ink && [Math.max(0, ink[0] - margin), Math.max(0, ink[1] - margin), Math.min(width, ink[2] + margin), Math.min(height, ink[3] + margin)]);
    }
    if (together) {
      const cut = boxes.flatMap((box, index) => (box ? [[box[0], box[1], file.pages[index]!.width - box[2], file.pages[index]!.height - box[3]]] : []));
      if (cut.length) setShared([0, 1, 2, 3].map((side) => Math.min(...cut.map((sides) => sides[side]!))) as Box);
    } else setOwn(Object.fromEntries(boxes.flatMap((box, index) => (box ? [[index, box]] : []))));
    return null;
  });

  function crop(): void {
    if (!changed) return void run.run(async () => { throw new UserError("Drag the frame around what you want to keep, or press Trim white margins."); });
    const frames = file.pages.map(({ width, height }, index) => {
      const box = frameOf(index);
      return box[0] > 0.01 || box[1] > 0.01 || box[2] < width - 0.01 || box[3] < height - 0.01 ? box : null;
    });
    void run.run((report, signal) => runTool(tool.id, [{ name: file.name, bytes: file.bytes }], { frames: JSON.stringify(frames), remove }, report, signal));
  }

  const sides = [["Left", frame[0]], ["Top", frame[1]], ["Right", size.width - frame[2]], ["Bottom", size.height - frame[3]]] as const;
  function cutSide(index: number, value: number): void {
    if (Number.isNaN(value)) return;
    const points = Math.max(0, value * UNITS[unit]);
    const next: Box = [...frame];
    if (index === 0) next[0] = Math.min(points, frame[2] - SMALLEST);
    if (index === 1) next[1] = Math.min(points, frame[3] - SMALLEST);
    if (index === 2) next[2] = Math.max(size.width - points, frame[0] + SMALLEST);
    if (index === 3) next[3] = Math.max(size.height - points, frame[1] + SMALLEST);
    setFrame(next);
  }
  const shown = (points: number) => Number((points / UNITS[unit]).toFixed(unit === "in" ? 2 : 1));
  const changed = together ? shared.some((side) => side > 0.01) : Object.keys(own).length > 0;

  if (run.result) return <Done run={run} />;
  return (
      <div className="work">
        <div className="stage crop-stage">
          <Pager page={page} count={file.pages.length} onPage={setPage} />
          <div ref={area} className="crop-area">
            {areaWidth > 0 && (
              <div className="crop-page" onPointerMove={pull} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
                <LivePage key={page} pdf={file.key} page={page} size={size} width={size.width * scale} label={`Page ${page + 1}`} />
                <div className="crop-shade"><div style={place} /></div>
                <div className="crop-frame" tabIndex={0} role="group" aria-label="What to keep. The arrows move it." style={place}
                  onPointerDown={(event) => grab(event, "move")} onKeyDown={(event) => nudge(event, "move")}>
                  {HANDLES.map(([handle, label]) => <button key={handle} type="button" className={`handle ${handle}`} aria-label={`${label}. The arrows move it.`} onPointerDown={(event) => grab(event, handle)} onKeyDown={(event) => nudge(event, handle)} />)}
                </div>
              </div>
            )}
          </div>
        </div>
        <div className="panel">
          <div className="row">
            <ToolButton icon={Shrink} label="Trim white margins" onClick={trim} />
            <ToolButton icon={Expand} label="Whole page" disabled={!changed} onClick={() => setFrame(whole)} />
          </div>
          {file.pages.length > 1 && (
            <div className="choices" role="radiogroup" aria-label="Pages">
              <label className={together ? "chosen" : ""}><input type="radio" name="together" checked={together} onChange={() => { setTogether(true); setShared([frame[0], frame[1], size.width - frame[2], size.height - frame[3]]); }} />Same frame on all {file.pages.length} pages</label>
              <label className={together ? "" : "chosen"}><input type="radio" name="together" checked={!together} onChange={() => { setOwn(Object.fromEntries(file.pages.map((_, index) => [index, frameOf(index)]))); setTogether(false); }} />A frame for each page</label>
            </div>
          )}
          <details>
            <summary>More</summary>
            <fieldset className="sides">
              <legend>Cut on each side</legend>
              {sides.map(([label, points], index) => <label key={label}>{label}<input type="number" inputMode="decimal" min={0} step={unit === "in" ? 0.1 : 1} value={shown(points)} onChange={(event) => cutSide(index, event.target.valueAsNumber)} /></label>)}
              <label className="wide">Unit<select value={unit} onChange={(event) => setUnit(event.target.value as Unit)}><option value="mm">Millimeters</option><option value="in">Inches</option><option value="pt">Points</option></select></label>
            </fieldset>
            <div className="field toggle"><label htmlFor="crop-remove">Really delete what is outside</label><input id="crop-remove" type="checkbox" role="switch" checked={remove} onChange={(event) => setRemove(event.target.checked)} /><small>Otherwise it is only hidden, and another program can bring it back.</small></div>
          </details>
          <ActionBar run={run} label={tool.action} onAction={crop} />
        </div>
      </div>
  );
}

export default function Crop({ tool }: { tool: Tool }) {
  return <OnePdf tool={tool}>{(file) => <Cropper key={file.key} tool={tool} file={file} />}</OnePdf>;
}
