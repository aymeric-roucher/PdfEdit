import { FileUp, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { InputFile } from "../types";
import { accepts, kinds, readFiles } from "./files";
import { useSaid } from "./live";

interface Props {
  accept: string[];
  multiple: boolean;
  compact?: boolean; // once files are there
  label?: string; // of the button, instead of "Add files"
  room?: number; // how many more files fit
  onFiles: (files: InputFile[]) => void;
  onLeftOut?: (message: string) => void; // for a page that removes this area once it has files
}

const named = (files: File[]): string => files.map((file) => file.name).join(", ");

export function Refused({ message }: { message: string }) {
  useSaid(message);
  return <div role="group" aria-label="Problem" className="problem"><TriangleAlert aria-hidden /><p>{message}</p></div>;
}

/** Takes files from the picker, from a drop anywhere on the page, or pasted. */
export function DropZone({ accept, multiple, compact = false, label = "Add files", room = multiple ? Infinity : 1, onFiles, onLeftOut }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState("");
  const latest = useRef<(files: Iterable<File>) => void>(() => {});

  latest.current = async (files) => {
    const all = Array.from(files);
    const good = all.filter((file) => accepts(accept, file.name));
    const bad = all.filter((file) => !good.includes(file));
    const extra = good.slice(room);
    (onLeftOut ?? setRefused)([
      bad.length ? `${named(bad)} cannot be used here. This tool takes ${kinds(accept)}.` : "",
      extra.length ? `${named(extra)} left out: there is room for ${room === 1 ? "one file" : `${room} files`}.` : "",
    ].filter(Boolean).join(" "));
    if (good.length) onFiles(await readFiles(good.slice(0, room)));
  };

  useEffect(() => {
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
  }, []);

  return (
    <div className={`drop ${compact ? "compact" : ""} ${over ? "over" : ""}`}>
      <button type="button" className={compact ? "button" : "button primary large"} onClick={() => input.current!.click()}>
        <FileUp aria-hidden /> {compact ? label : multiple ? "Choose files" : "Choose a file"}
      </button>
      {!compact && <p>or drop {multiple ? "them" : "it"} anywhere on this page</p>}
      <input ref={input} type="file" hidden multiple={multiple} accept={accept.join(",")} data-testid="file-input"
        onChange={(event) => { latest.current(Array.from(event.target.files!)); event.target.value = ""; }} />
      {refused && <Refused message={refused} />}
    </div>
  );
}
