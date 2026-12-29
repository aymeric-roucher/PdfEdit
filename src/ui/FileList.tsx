import { ArrowDownAZ, ArrowLeft, ArrowLeftToLine, ArrowRight, ArrowRightToLine, Lock, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { formatSize } from "./files";
import { say } from "./live";
import { FileImage } from "./Thumbnail";
import type { OpenFile } from "./useFiles";

export function Unlock({ name, onUnlock }: { name: string; onUnlock: (password: string) => Promise<boolean> }) {
  const [password, setPassword] = useState("");
  const [wrong, setWrong] = useState(false);
  const open = async () => { const right = await onUnlock(password); setWrong(!right); if (!right) say("Wrong password"); };
  return ( // not a form, since it can be inside the one of a tool
    <div className="unlock">
      <Lock aria-hidden />
      <input type="password" autoFocus autoComplete="off" aria-label={`Password of ${name}`} placeholder="Password" value={password} onChange={(event) => setPassword(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void open(); } }} />
      <button type="button" className="button" onClick={() => void open()}>Open</button>
      {wrong && <small className="error">Wrong password</small>}
    </div>
  );
}

interface Props {
  files: OpenFile[];
  sortable: boolean;
  preview?: ReactNode; // shown in place of the page of the only file
  onOrder: (files: OpenFile[]) => void;
  onRemove: (key: string) => void;
  onUnlock: (key: string, password: string) => Promise<boolean>;
}

export function FileList({ files, sortable, preview, onOrder, onRemove, onUnlock }: Props) {
  const [dragged, setDragged] = useState<string | null>(null);
  const move = (from: number, to: number) => onOrder(files.toSpliced(from, 1).toSpliced(to, 0, files[from]!));
  const press = (from: number, to: number) => {
    say(`${files[from]!.name} is now ${to + 1} of ${files.length}`);
    move(from, to);
  };
  const sort = () => {
    const names = new Intl.Collator(undefined, { numeric: true });
    say("Files sorted by name");
    onOrder(files.toSorted((a, b) => names.compare(a.name, b.name)));
  };
  const many = files.length > 3;
  const arrow = (file: OpenFile, from: number, to: number, way: string, Icon: typeof ArrowLeft) => <button type="button" className={`icon ${way.startsWith("to ") ? "far" : ""}`} aria-label={`Move ${file.name} ${way}`} title={`Move ${way}`} disabled={from === to || to < 0 || to >= files.length} onClick={() => press(from, to)}><Icon aria-hidden /></button>;
  return (
    <>
    {sortable && many && <p className="row center sort"><button type="button" className="button" onClick={sort}><ArrowDownAZ aria-hidden /> Sort by name</button></p>}
    <ul aria-label="Files" className={`files ${files.length === 1 ? "single" : ""}`}>
      {files.map((file, index) => (
        <li key={file.key} className={`${dragged === file.key ? "dragged" : ""} ${file.state}`} draggable={sortable && files.length > 1}
          onDragStart={(event) => { event.dataTransfer.setData("text/plain", file.name); setDragged(file.key); }} onDragEnd={() => setDragged(null)}
          onDragOver={(event) => { if (!dragged) return; event.preventDefault(); const from = files.findIndex(({ key }) => key === dragged); if (from !== index) move(from, index); }}>
          <div className="picture">{file.state === "locked" ? <Unlock name={file.name} onUnlock={(password) => onUnlock(file.key, password)} /> : preview ?? <FileImage file={file} pdf={file.state === "ready" && file.pages.length ? file.key : null} />}</div>
          <span className="file-name" title={file.name}>{file.name}</span>
          <small>{file.pages.length > 0 && `${file.pages.length} page${file.pages.length > 1 ? "s" : ""}, `}{formatSize(file.bytes.length)}{file.state === "opening" && ". Opening"}{file.state === "broken" && ", damaged"}</small>
          <button type="button" className="icon remove" aria-label={`Remove ${file.name}`} onClick={() => { say(`${file.name} removed`); onRemove(file.key); }}><X aria-hidden /></button>
          {sortable && files.length > 1 && (
            <span className="order">
              {many && arrow(file, index, 0, "to the start", ArrowLeftToLine)}
              {arrow(file, index, index - 1, "earlier", ArrowLeft)}
              {arrow(file, index, index + 1, "later", ArrowRight)}
              {many && arrow(file, index, files.length - 1, "to the end", ArrowRightToLine)}
            </span>
          )}
        </li>
      ))}
    </ul>
    </>
  );
}
