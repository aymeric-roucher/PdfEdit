import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { Box } from "../engine/edit-types";
import type { OpenFile } from "../ui/useFiles";
import { PageView } from "./editor/PageView";
import type { Editor } from "./editor/store";
import { LivePage, Pager, useWidth } from "./shared";
import "./SidePage.css";

interface SidePageProps {
  file: OpenFile;
  page: number | null; // from 0. Null shows the first one, or nothing on a phone
  onPage: (page: number) => void;
  onClose: () => void;
  marks?: Box[];
  editor?: Editor; // to show the page with its changes
}

/** A page of the PDF beside the work. On a phone it covers the screen, and can be closed. */
export function SidePage({ file, page, onPage, onClose, marks = [], editor }: SidePageProps) {
  const [stage, width] = useWidth<HTMLDivElement>();
  const mark = useRef<HTMLSpanElement>(null);
  const shown = page ?? 0, size = file.pages[shown]!, scale = width / size.width;
  const place = marks[0] && `${shown} ${marks[0].x} ${marks[0].y}`;
  useEffect(() => { mark.current?.scrollIntoView({ block: "center" }); }, [place, width]);
  useEffect(() => { if (editor && width) editor.set({ zoom: scale }); }, [editor, scale]);
  useEffect(() => {
    if (page === null) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [page === null]);
  const drawn = marks.map(({ x, y, w, h }, index) => <span key={index} ref={index ? undefined : mark} className="found" style={{ left: x * scale, top: y * scale, width: w * scale, height: h * scale }} />);
  return (
    <aside className={`side-page ${page === null ? "" : "open"}`} aria-label="Page of the document">
      <div className="row"><Pager page={shown} count={file.pages.length} onPage={onPage} /><button type="button" className="icon close" aria-label="Close the page" onClick={onClose}><X /></button></div>
      <div className="side-stage" ref={stage}>
        {width > 0 && (editor
          ? <div className="edited"><PageView key={shown} editor={editor} page={shown} near zoom={editor.zoom} version={editor.version} />{drawn}</div>
          : <LivePage key={shown} pdf={file.key} page={shown} size={size} width={width} label={`Page ${shown + 1}`}>{drawn}</LivePage>)}
      </div>
    </aside>
  );
}
