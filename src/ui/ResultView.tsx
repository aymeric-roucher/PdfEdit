import { ArrowRight, Check, Download, RotateCcw, Share2, TriangleAlert, Undo2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { TOOLS } from "../tools";
import type { OutputFile, Result } from "../types";
import { extension, formatSize, nameOfAll, save, zip } from "./files";
import { asTold, inSentences, say, useSaid } from "./live";
import { go, useAsker, useHadPassword } from "./router";
import { PdfImage } from "./Thumbnail";

// At most six are shown: two or three in a row leave none alone.
const NEXT = ["compress-pdf", "merge-pdf", "edit-pdf", "sign-pdf", "protect-pdf", "organize-pdf", "pdf-to-word"];

const shows = (file: OutputFile): boolean => file.type.startsWith("image/") && file.type !== "image/tiff";

function Preview({ file }: { file: OutputFile }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const made = URL.createObjectURL(new Blob([file.bytes as BlobPart], { type: file.type }));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return url ? <img src={url} alt={file.name} /> : null;
}

const TOO_LARGE = "These files are too large for one ZIP. Save them one by one below.";

/** The results that went to the downloads: coming back to one does not send it again. */
const sent = new WeakSet<Result>();

/** The end of every tool: the file goes to the downloads by itself, then one can share it, go on with it, or come back to change something. */
export function ResultView({ result, before = 0, onAgain }: { result: Result; before?: number; onAgain: () => void }) {
  const { files, warnings, quiet, details, report } = result, hadPassword = useHadPassword() && files.length > 0 && !/^\/(un)?(lock|protect)-pdf/.test(location.pathname);
  const notes = [...(result.notes ?? []), ...(hadPassword ? ["The new file has no password. Use Protect PDF to give it one again."] : [])];
  const total = files.reduce((sum, file) => sum + file.bytes.length, 0);
  const asker = useAsker(), pdfs = files.filter((file) => extension(file.name) === ".pdf"), further = pdfs.map((file) => ({ ...file, hadPassword }));
  const shareable = useMemo(() => files.map((file) => new File([file.bytes as BlobPart], file.name, { type: file.type })), [files]);
  const canShare = files.length > 0 && Boolean(navigator.canShare?.({ files: shareable }));
  const size = `${formatSize(total)}${before > 0 && total < before ? `, ${Math.round(100 - (100 * total) / before)}% smaller` : ""}`;
  const [packing, setPacking] = useState(false), [failed, setFailed] = useState(false), [waited, setWaited] = useState(false);
  useEffect(() => { const later = setTimeout(() => setWaited(true), 6000); return () => clearTimeout(later); }, []);
  const name = files.length > 1 ? nameOfAll(files.map((file) => file.name)) : files[0]?.name;
  async function download(): Promise<void> {
    if (files.length === 1) return save(files[0]!);
    if (packing) return;
    setPacking(true);
    setFailed(false);
    save(await zip(name!, files).catch((error: Error) => { setFailed(true); throw asTold(error); }).finally(() => setPacking(false)));
  }
  const tell = () => say(inSentences(["Done", ...(name ? [`${name} sent to your downloads`, size] : []), ...(warnings?.length ? ["Check before you share", ...warnings] : []), ...notes, ...(quiet ?? [])]));
  // It follows a press on the main button. A browser can still refuse it or ask first, without telling the page.
  useEffect(() => {
    if (sent.has(result)) return;
    sent.add(result);
    if (files.length) void download().then(tell); else tell();
  }, [result]);
  useSaid(failed && TOO_LARGE);
  return (
    <section className="result">
      {files.length > 0 && (
        <>
          {files.length === 1 && pdfs.length === 1 && <PdfImage file={files[0]!} width={260} page={result.page} />}
          {files.length === 1 && shows(files[0]!) && <Preview file={files[0]!} />}
          <h2><Check aria-hidden /> Your {files.length > 1 ? `${files.length} files are` : "file is"} ready</h2>
          {failed
            ? <p className="error">{TOO_LARGE}</p>
            : <p className="sent">{packing ? "Preparing" : "Sent to your downloads as"} <b>{name}</b> <span className="muted">({size})</span></p>}
          {waited && !packing && !failed && <small className="muted">Not there? Press Download again.</small>}
          {asker && <div className="row center"><button type="button" className="button primary large" onClick={() => go(`/${asker.id}`, further)}>Go on with {asker.name} <ArrowRight aria-hidden /></button></div>}
          <div className="row center">
            <button type="button" className="button large" onClick={() => void download()}><Download aria-hidden /> {packing ? "Preparing the ZIP" : "Download again"}</button>
            {canShare && <button type="button" className="button large" onClick={() => navigator.share({ files: shareable }).catch((error: Error) => { if (error.name !== "AbortError") throw error; })}><Share2 aria-hidden /> Share</button>}
          </div>
        </>
      )}
      {warnings && warnings.length > 0 && (
        <div className="warning"><h3><TriangleAlert aria-hidden /> Check before you share</h3><ul>{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></div>
      )}
      {notes.map((note) => <p key={note} className="note">{note}</p>)}
      {quiet && quiet.length > 0 && <p className="limits">{quiet.join(" ")}</p>}
      {details && details.length > 0 && <details className="searched"><summary>What was removed, and what was not searched</summary>{details.map((detail) => <p key={detail}>{detail}</p>)}</details>}
      {report?.map(({ title, rows }) => (
        <div key={title} className="report"><h3>{title}</h3><dl>{rows.map(([name, value], index) => <div key={index}><dt>{name}</dt><dd>{value}</dd></div>)}</dl></div>
      ))}
      {files.length > 1 && (
        <ul className="outputs">
          {files.map((file, index) => (
            <li key={index}>{shows(file) && files.length <= 60 && <Preview file={file} />}<span className="file-name">{file.name}</span><small>{formatSize(file.bytes.length)}</small><button type="button" className="icon" aria-label={`Download ${file.name}`} onClick={() => save(file)}><Download aria-hidden /></button></li>
          ))}
        </ul>
      )}
      <div className="row center again">
        <button type="button" className="button quiet" onClick={() => history.back()}><Undo2 aria-hidden /> Change something</button>
        <button type="button" className="button quiet" onClick={onAgain}><RotateCcw aria-hidden /> Start over</button>
      </div>
      {pdfs.length > 0 && (
        <nav className="next" aria-label="Continue with this file"><h3>Continue with {pdfs.length > 1 ? "these files" : "this file"}</h3>
          <div className="choices-next">{NEXT.toSorted((a, b) => (location.pathname === "/ocr-pdf" ? Number(b === "pdf-to-word") - Number(a === "pdf-to-word") : 0)).map((id) => TOOLS.find((tool) => tool.id === id)!).filter((tool) => tool !== asker && location.pathname !== `/${tool.id}`).slice(0, 6).map((tool) => <button key={tool.id} type="button" className="button" onClick={() => go(`/${tool.id}`, further)}>{tool.name}</button>)}</div>
        </nav>
      )}
    </section>
  );
}
