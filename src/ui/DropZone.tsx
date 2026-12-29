import { FileUp, TriangleAlert } from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { GivenFile } from "../types";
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
  onFiles: (files: GivenFile[]) => void;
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

/** The files that a page got before the code of its tool, which the box of the tool takes when it comes. */
export interface Early { files: File[]; take: ((files: File[]) => void) | null }
export const EarlyContext = createContext<Early>({ files: [], take: null });

interface BoxProps extends Pick<Props, "accept" | "multiple" | "compact" | "label"> {
  onChosen: (files: File[]) => void;
  children?: ReactNode;
}

/** Takes files from the picker, from a drop anywhere on the page, or pasted. */
export function FileBox({ accept, multiple, compact = false, label = "Add files", onChosen, children }: BoxProps) {
  const input = useRef<HTMLInputElement>(null), button = useRef<HTMLButtonElement>(null), words = compact ? label : multiple ? "Choose files" : "Choose a file";
  const [ready, setReady] = useState(false);
  const [over, setOver] = useState(false);
  const shown = useShown();
  const latest = useRef(onChosen);
  latest.current = onChosen;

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
      latest.current(Array.from(event.dataTransfer!.files));
    };
    const paste = (event: ClipboardEvent) => { if (event.clipboardData?.files.length) latest.current(Array.from(event.clipboardData.files)); };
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
  // It is required so that the styles know when it has a file, and show its name.
  useLayoutEffect(() => {
    const own = input.current!;
    const take = () => {
      const files = Array.from(own.files!);
      own.value = "";
      if (files.length) latest.current(files);
    };
    const isUsed = document.activeElement === own || own.files!.length > 0;
    setReady(true);
    own.hidden = true; // the button shows again, and can take the focus
    if (isUsed) button.current!.focus();
    own.addEventListener("change", take); // not by React, which hears nothing of an input whose box was replaced while the person chose
    take();
  }, []);

  return (
    <div className={`drop ${compact ? "compact" : ""} ${over ? "over" : ""}`}>
      <button ref={button} type="button" tabIndex={ready ? undefined : -1} aria-hidden={!ready || undefined} className={compact ? "button" : "button primary large"} onClick={() => input.current!.click()}>
        <FileUp aria-hidden /> {words}
      </button>
      {!compact && <p>or drop {multiple ? "them" : "it"} anywhere on this page</p>}
      <input ref={input} type="file" required={!ready} aria-invalid="false" hidden={ready} aria-label={words} autoComplete="off" multiple={multiple} accept={accept.join(",")} data-testid="file-input" />
      {children}
    </div>
  );
}

/** The box of a tool, which tells what it cannot take. */
export function DropZone({ accept, multiple, compact, label, room = multiple ? Infinity : 1, onFiles, onLeftOut }: Props) {
  const [refused, setRefused] = useState<LeftOut | null>(null), early = useContext(EarlyContext);

  async function choose(all: File[]): Promise<void> {
    const good = all.filter((file) => accepts(accept, file.name));
    const bad = all.filter((file) => !good.includes(file));
    const extra = good.slice(room);
    const message = [
      bad.length ? `${named(bad)} cannot be used here. This tool takes ${kinds(accept)}.` : "",
      extra.length ? `${named(extra)} left out: there is room for ${room === 1 ? "one file" : `${room} files`}.` : "",
    ].filter(Boolean).join(" ");
    (onLeftOut ?? setRefused)(message ? { message, files: bad } : null);
    if (!good.length) return;
    onFiles(await readFiles(good.slice(0, room)));
    // The work comes first: the page goes to it, and nothing in it moves. The editor covers the page.
    if (!compact) document.querySelector("main.tool:not([hidden], .screen-editor) > header h1")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }

  const latest = useRef(choose);
  latest.current = choose;
  useEffect(() => {
    early.take = (files) => void latest.current(files);
    if (early.files.length) early.take(early.files.splice(0));
    return () => { early.take = null; };
  }, []);

  return <FileBox accept={accept} multiple={multiple} compact={compact} label={label} onChosen={(files) => void choose(files)}>{refused && <Refused leftOut={refused} />}</FileBox>;
}
