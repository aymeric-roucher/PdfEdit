import { ArrowLeft, ArrowRight, Lock, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { formatSize } from "./files";
import { FileImage } from "./Thumbnail";
import type { OpenFile } from "./useFiles";

export function Unlock({ name, onUnlock }: { name: string; onUnlock: (password: string) => Promise<boolean> }) {
  const [password, setPassword] = useState("");
  const [wrong, setWrong] = useState(false);
  return (
    <form className="unlock" onSubmit={async (event) => { event.preventDefault(); setWrong(!(await onUnlock(password))); }}>
      <Lock aria-hidden />
      <input type="password" autoFocus autoComplete="off" aria-label={`Password of ${name}`} placeholder="Password" value={password} onChange={(event) => setPassword(event.target.value)} />
      <button className="button">Open</button>
      {wrong && <small role="alert" className="error">Wrong password</small>}
    </form>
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
  const move = (from: number, to: number) => {
    if (to < 0 || to >= files.length) return;
    const order = [...files];
    order.splice(to, 0, ...order.splice(from, 1));
    onOrder(order);
  };
  return (
    <ul className={`files ${files.length === 1 ? "single" : ""}`}>
      {files.map((file, index) => (
        <li key={file.key} className={`${dragged === file.key ? "dragged" : ""} ${file.state}`} draggable={sortable && files.length > 1}
          onDragStart={(event) => { event.dataTransfer.setData("text/plain", file.name); setDragged(file.key); }} onDragEnd={() => setDragged(null)}
          onDragOver={(event) => { if (!dragged) return; event.preventDefault(); const from = files.findIndex(({ key }) => key === dragged); if (from !== index) move(from, index); }}>
          <div className="picture">{file.state === "locked" ? <Unlock name={file.name} onUnlock={(password) => onUnlock(file.key, password)} /> : preview ?? <FileImage file={file} pdf={file.state === "ready" && file.pages.length ? file.key : null} />}</div>
          <span className="file-name" title={file.name}>{file.name}</span>
          <small>{file.pages.length > 0 && `${file.pages.length} page${file.pages.length > 1 ? "s" : ""}, `}{formatSize(file.bytes.length)}{file.state === "opening" && ". Opening"}{file.state === "broken" && ", damaged"}</small>
          <button type="button" className="icon remove" aria-label={`Remove ${file.name}`} onClick={() => onRemove(file.key)}><X /></button>
          {sortable && files.length > 1 && (
            <span className="order">
              <button type="button" className="icon" aria-label={`Move ${file.name} earlier`} disabled={!index} onClick={() => move(index, index - 1)}><ArrowLeft /></button>
              <button type="button" className="icon" aria-label={`Move ${file.name} later`} disabled={index === files.length - 1} onClick={() => move(index, index + 1)}><ArrowRight /></button>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
