import { FileUp, TriangleAlert } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { InputFile } from "../types";
import { maxFiles, toolById, TOOLS } from "../tools";
import { accepts, kinds, readFiles } from "./files";
import { useSaid } from "./live";
import { go, useShown } from "./router";

/** Files that a tool cannot take. */
export interface LeftOut {
  message: string;
  files: File[]; // those of the wrong kind
}

interface Props {
  accept: string[];
  multiple: boolean;
  compact?: boolean; // once files are there
  label?: string; // of the button, instead of "Add files"
  room?: number; // how many more files fit
  onFiles: (files: InputFile[]) => void;
  onLeftOut?: (leftOut: LeftOut | null) => void; // for a page that removes this area once it has files
}

const named = (files: File[]): string => files.map((file) => file.name).join(", ");

const TO_PDF = TOOLS.filter(({ group }) => group === "Convert to PDF").flatMap(({ accept }) => accept);
/** What else to do with a file, in words, the most usual first. */
const WAYS: [tool: string, words: (it: string) => string][] = [
  ["convert-to-pdf", (it) => `Turn ${it} into a PDF`],
  ["compress-images", (it) => `Make ${it} lighter`],
  ["pdf-to-word", (it) => `Turn ${it} into Word`],
  ["pdf-to-jpg", (it) => `Turn ${it} into pictures`],
  ["edit-pdf", (it) => `Edit ${it}`],
  ["csv-to-excel", (it) => `Turn ${it} into Excel`],
  ["speech-to-text", (it) => `Write down what ${it} says`],
];
const waysFor = (files: File[]) => WAYS.filter(([id]) => {
  const tool = toolById.get(id)!, kinds = tool.accept.length ? tool.accept : TO_PDF;
  return files.length > 0 && files.length <= maxFiles(tool) && files.every(({ name }) => accepts(kinds, name));
});

/** Why files were left out, and the tools that take them, which open with them. */
export function Refused({ leftOut: { message, files } }: { leftOut: LeftOut }) {
  useSaid(message);
  const ways = waysFor(files);
  return (
    <div role="group" aria-label="Problem" className="problem"><TriangleAlert aria-hidden /><p>{message}</p>
      {ways.length > 0 && <div className="row ways">{ways.map(([id, words]) => <button key={id} type="button" className="button" onClick={async () => go(`/${id}`, await readFiles(files))}>{words(files.length > 1 ? "them" : "it")}</button>)}</div>}
    </div>
  );
}

/** Takes files from the picker, from a drop anywhere on the page, or pasted. */
export function DropZone({ accept, multiple, compact = false, label = "Add files", room = multiple ? Infinity : 1, onFiles, onLeftOut }: Props) {
  const input = useRef<HTMLInputElement>(null), button = useRef<HTMLButtonElement>(null), words = compact ? label : multiple ? "Choose files" : "Choose a file";
  const [ready, setReady] = useState(false);
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState<LeftOut | null>(null);
  const shown = useShown();
  const latest = useRef<(files: Iterable<File>) => void>(() => {});

  latest.current = async (files) => {
    const all = Array.from(files);
    const good = all.filter((file) => accepts(accept, file.name));
    const bad = all.filter((file) => !good.includes(file));
    const extra = good.slice(room);
    const message = [
      bad.length ? `${named(bad)} cannot be used here. This tool takes ${kinds(accept)}.` : "",
      extra.length ? `${named(extra)} left out: there is room for ${room === 1 ? "one file" : `${room} files`}.` : "",
    ].filter(Boolean).join(" ");
    (onLeftOut ?? setRefused)(message ? { message, files: bad } : null);
    if (good.length) onFiles(await readFiles(good.slice(0, room)));
  };

  useEffect(() => {
    if (!shown) return;
    let depth = 0;
    const isFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files");
    const enter = (event: DragEvent) => { if (isFiles(event)) { depth++; setOver(true); } };
    const leave = (event: DragEvent) => { if (isFiles(event) && --depth <= 0) setOver(false); };
    const drag = (event: DragEvent) => { if (isFiles(event)) event.preventDefault(); };
    const drop = (event: DragEvent) => {
      if (!isFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setOver(false);
      latest.current(event.dataTransfer!.files);
    };
    const paste = (event: ClipboardEvent) => { if (event.clipboardData?.files.length) latest.current(event.clipboardData.files); };
    addEventListener("dragenter", enter);
    addEventListener("dragleave", leave);
    addEventListener("dragover", drag);
    addEventListener("drop", drop);
    addEventListener("paste", paste);
    return () => {
      removeEventListener("dragenter", enter);
      removeEventListener("dragleave", leave);
      removeEventListener("dragover", drag);
      removeEventListener("drop", drop);
      removeEventListener("paste", paste);
    };
  }, [shown]);

  // In the page written in advance, the file input itself lies over the button, since it works without a script. It keeps what it got until here.
  useLayoutEffect(() => {
    const early = input.current!;
    setReady(true);
    if (document.activeElement === early) button.current!.focus();
    if (early.files!.length) latest.current(Array.from(early.files!));
    early.value = "";
  }, []);

  return (
    <div className={`drop ${compact ? "compact" : ""} ${over ? "over" : ""}`}>
      <button ref={button} type="button" tabIndex={ready ? undefined : -1} aria-hidden={!ready || undefined} className={compact ? "button" : "button primary large"} onClick={() => input.current!.click()}>
        <FileUp aria-hidden /> {words}
      </button>
      {!compact && <p>or drop {multiple ? "them" : "it"} anywhere on this page</p>}
      <input ref={input} type="file" hidden={ready} aria-label={words} autoComplete="off" multiple={multiple} accept={accept.join(",")} data-testid="file-input"
        onChange={(event) => { latest.current(Array.from(event.target.files!)); event.target.value = ""; }} />
      {refused && <Refused leftOut={refused} />}
    </div>
  );
}
