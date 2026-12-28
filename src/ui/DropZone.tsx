import { FileUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { InputFile } from "../types";
import { accepts, readFiles } from "./files";

interface Props {
  accept: string[];
  multiple: boolean;
  compact?: boolean; // once files are there
  onFiles: (files: InputFile[]) => void;
}

/** Takes files from the picker, from a drop anywhere on the page, or pasted. */
export function DropZone({ accept, multiple, compact = false, onFiles }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState("");
  const latest = useRef<(files: Iterable<File>) => void>(() => {});

  latest.current = async (files) => {
    const all = Array.from(files);
    const good = all.filter((file) => accepts(accept, file.name));
    const bad = all.filter((file) => !good.includes(file));
    setRefused(bad.length ? `${bad.map((file) => file.name).join(", ")} cannot be used here. This tool takes ${accept.join(", ")}.` : "");
    if (good.length) onFiles(await readFiles(multiple ? good : good.slice(0, 1)));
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
        <FileUp aria-hidden /> {compact ? "Add files" : multiple ? "Choose files" : "Choose a file"}
      </button>
      {!compact && <p>or drop {multiple ? "them" : "it"} anywhere on this page</p>}
      <input ref={input} type="file" hidden multiple={multiple} accept={accept.join(",")} data-testid="file-input"
        onChange={(event) => { latest.current(Array.from(event.target.files!)); event.target.value = ""; }} />
      {refused && <p role="alert" className="error">{refused}</p>}
    </div>
  );
}
