import { Plus, ScanText, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { runTool } from "../engine/client";
import { maxFiles } from "../tools";
import type { Field, Tool } from "../types";
import { known } from "./Boundary";
import { DropZone, Refused, type LeftOut } from "./DropZone";
import { defaults, Fields } from "./Fields";
import { FileList } from "./FileList";
import { canPreview, LivePreview } from "./LivePreview";
import { accepts, arePictures, shorten } from "./files";
import { asTold, say, useSaid } from "./live";
import { ResultView } from "./ResultView";
import { go, mayGoOn, startAgain, useAsker, useResult, useShown } from "./router";
import { useFiles } from "./useFiles";
import { Working } from "./Working";

/** Files are cut by chapter when they have some. */
const withoutChapters = (field: Field): Field => (field.kind === "choice" ? { ...field, choices: field.choices.filter(([value]) => value !== "bookmarks"), help: "By chapter is not here, because this file has none marked." } : field);

/** Files, options, a button, a result: what most tools are. When another variant is chosen, the files stay. */
export function GenericTool({ tool }: { tool: Tool }) {
  const { files, setFiles, add, remove, unlock } = useFiles();
  const [options, setOptions] = useState(() => defaults(tool.fields));
  const [progress, setProgress] = useState<{ fraction: number; label?: string } | null>(null);
  const [result, setResult] = useResult(), here = useShown();
  const [problem, setProblem] = useState("");
  useSaid(problem);
  const [stopped, setStopped] = useState(false);
  const [leftOut, setLeftOut] = useState<LeftOut | null>(null);
  const running = useRef<AbortController | null>(null);
  const [shown, setShown] = useState(tool);
  if (shown !== tool) {
    setShown(tool);
    setOptions(defaults(tool.fields));
    setProblem("");
    setLeftOut(null);
    setFiles(files.filter((file) => accepts(tool.accept, file.name)).slice(0, maxFiles(tool)));
  }
  useEffect(() => () => running.current?.abort(), [tool, here]);

  const max = maxFiles(tool), asker = useAsker();
  const isAboutFile = files.some(({ name }) => problem.includes(name)) || /^(This|These) (PDF|file)/.test(problem); // the others are about what was written or chosen
  useEffect(() => { if (problem && !isAboutFile) document.querySelector(".fields")?.scrollIntoView({ block: "nearest" }); }, [problem]);
  const scan = / is a scan: /.test(problem) ? files.find(({ name }) => problem.startsWith(name)) : undefined;
  const missing = max === 0 ? 0 : Math.max(0, (tool.min ?? 1) - files.length);
  // Pictures go together into one PDF, unless one says otherwise. Documents stay apart.
  const pictures = arePictures(files), given = options.together === null ? { ...options, together: pictures && files.length > 1 } : options;
  const fields = tool.fields?.filter((field) => !field.many || files.length > 1).map((field) => (field.id === "together" ? { ...field, label: `One PDF with your ${files.length} ${pictures ? "pictures" : "files"}` } : tool.id === "split-pdf" && field.id === "by" && files.every(({ state, chapters }) => state !== "opening" && !chapters) ? withoutChapters(field) : field));
  const waiting = files.some((file) => file.state === "opening"), locked = files.find((file) => file.state === "locked");

  async function run(): Promise<void> {
    if (!mayGoOn()) return;
    setProblem("");
    setStopped(false);
    setProgress({ fraction: 0 });
    say("Working");
    const current = running.current = new AbortController();
    try {
      setResult(await runTool(tool.id, files.map(({ name, bytes }) => ({ name, bytes })), given, (fraction, label) => { if (running.current === current) setProgress({ fraction, label }); }, current.signal));
    } catch (error) {
      // The person decided to stop, or can act on the message. Anything else is a bug, and shows as one.
      if (current.signal.aborted) { setStopped(true); return say("Stopped"); }
      const words = known(error);
      setProblem(words ?? `Something went wrong with this file: ${(error as Error).message}`);
      if (words === null) throw asTold(error as Error);
    } finally {
      if (running.current === current) {
        running.current = null; // what the worker still had to say comes too late
        setProgress(null);
      }
    }
  }

  if (result) return <ResultView result={result} before={tool.id.startsWith("compress") ? files.reduce((sum, file) => sum + file.bytes.length, 0) : 0} onAgain={startAgain} />;

  const said = leftOut && <Refused leftOut={leftOut} />;
  if (max > 0 && !files.length) return <><DropZone accept={tool.accept} multiple={max > 1} room={max} onFiles={add} onLeftOut={setLeftOut} />{said}</>;

  return (
    <div className={`work ${fields?.length ? "" : "plain"}`}>
      {max > 0 && (
        <div className="stage">
          {asker && <p className="note">Once the text is recognized, one press takes the result back to {asker.name}.</p>}
          <FileList files={files} sortable preview={canPreview(tool, files) ? <LivePreview tool={tool} file={files[0]!} options={options} /> : undefined} onOrder={setFiles} onRemove={remove} onUnlock={unlock} />
          {files.length < max && <DropZone compact accept={tool.accept} multiple={max > 1} room={max - files.length} onFiles={add} onLeftOut={setLeftOut} />}
          {said}
        </div>
      )}
      <form className="panel" onSubmit={(event) => { event.preventDefault(); if (!missing) void run(); }}>
        {fields && <Fields fields={fields} options={given} onChange={setOptions} />}
        <div className={max > 0 ? "action-bar" : ""}>
          {problem && (
            <div role="group" aria-label="Problem" className="problem"><TriangleAlert aria-hidden /><p>{problem}</p>
              {scan && <div className="row ways"><button type="button" className="button primary" onClick={() => go("/ocr-pdf", [scan])}><ScanText aria-hidden /> Recognize its text</button></div>}
              {isAboutFile && <button type="button" className="link" onClick={() => { setProblem(""); for (const file of files) remove(file.key); setFiles([]); }}>Choose another file</button>}
            </div>
          )}
          {stopped && <p className="row center muted">Stopped</p>}
          {progress ? (
            <Working progress={progress} onStop={() => running.current!.abort()} />
          ) : missing ? (
            <div className="row"><button type="button" className="button large" onClick={() => document.querySelector<HTMLInputElement>("main:not([hidden]) .drop input")!.click()}><Plus aria-hidden /> Add {missing > 1 ? `${missing} more files` : "one more file"}</button></div>
          ) : locked ? (
            <p className="row center muted">Write the password of {shorten(locked.name)} to go on</p>
          ) : (
            <div className="row"><button className={`button large ${scan ? "" : "primary"}`} disabled={waiting}>{tool.action}</button></div>
          )}
        </div>
      </form>
    </div>
  );
}
