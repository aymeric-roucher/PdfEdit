import { useEffect, useState } from "react";
import { engine, runTool } from "../engine/client";
import type { Properties } from "../engine/views";
import type { Tool } from "../types";
import { useFailure } from "../ui/Boundary";
import type { OpenFile } from "../ui/useFiles";
import { ActionBar, Done, OnePdf, useRun } from "./shared";
import { isoDate, updateXmp } from "./xmp";
import "./Metadata.css";

type Key = Exclude<keyof Properties, "xmp">;
const MAIN: [Key, string, string?][] = [["title", "Title"], ["author", "Author"], ["subject", "Subject"], ["keywords", "Keywords", "Separated by commas"]];
const LANGUAGES = [["en", "English"], ["fr", "French"], ["es", "Spanish"], ["de", "German"], ["it", "Italian"], ["pt", "Portuguese"], ["nl", "Dutch"], ["pl", "Polish"], ["ru", "Russian"], ["uk", "Ukrainian"], ["tr", "Turkish"], ["ar", "Arabic"], ["hi", "Hindi"], ["ja", "Japanese"], ["ko", "Korean"], ["zh", "Chinese"]];

const two = (value: number) => String(value).padStart(2, "0");
/** A date as the PDF writes it, at the hour of this computer. */
export function pdfDate(date: Date): string {
  const zone = -date.getTimezoneOffset();
  return `D:${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}${zone < 0 ? "-" : "+"}${two(Math.floor(Math.abs(zone) / 60))}'${two(Math.abs(zone) % 60)}'`;
}
/** What a date field shows: the hour of this computer. */
function fieldDate(date: string): string {
  const time = new Date(isoDate(date));
  return Number.isNaN(time.getTime()) ? "" : `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())}T${two(time.getHours())}:${two(time.getMinutes())}`;
}

function Form({ tool, file, close }: { tool: Tool; file: OpenFile; close: () => void }) {
  const [properties, setProperties] = useState<Properties | null>(null);
  const [now, setNow] = useState(true);
  const run = useRun();
  const fail = useFailure();
  useEffect(() => { engine().properties(file.key).then(setProperties, fail); }, [file.key]);
  if (!properties) return <p className="muted center-text">Reading the details</p>;
  if (run.result) return <Done run={run} />;

  const set = (key: Key, value: string) => setProperties({ ...properties, [key]: value });
  const text = ([key, label, help]: [Key, string, string?]) => (
    <div key={key} className="field"><label htmlFor={`meta-${key}`}>{label}</label><input id={`meta-${key}`} type="text" value={properties[key]} onChange={(event) => set(key, event.target.value)} />{help && <small>{help}</small>}</div>
  );
  const date = (key: "created" | "modified", label: string) => (
    <div className="field"><label htmlFor={`meta-${key}`}>{label}</label><input id={`meta-${key}`} type="datetime-local" value={fieldDate(properties[key])} onChange={(event) => set(key, event.target.value && pdfDate(new Date(event.target.value)))} /></div>
  );
  function save(): void {
    void run.run((report, signal) => {
      const { xmp, ...written } = { ...properties!, modified: now ? pdfDate(new Date()) : properties!.modified };
      return runTool(tool.id, [{ name: file.name, bytes: file.bytes }], { ...written, xmp: updateXmp(xmp, written) }, report, signal);
    });
  }
  const known = LANGUAGES.some(([code]) => code === properties.language);
  return (
    <div className="panel metadata">
      <p className="muted file-name">{file.name}</p>
      <div className="fields">
        {MAIN.map(text)}
        <details>
          <summary>More</summary>
          <div className="fields">
            <div className="field"><label htmlFor="meta-language">Language</label>
              <select id="meta-language" value={properties.language} onChange={(event) => set("language", event.target.value)}>
                <option value="">Not set</option>
                {!known && properties.language && <option value={properties.language}>{properties.language}</option>}
                {LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </select>
              <small>Screen readers use it to pronounce the text.</small>
            </div>
            {text(["creator", "Made with"])}
            {text(["producer", "PDF written by"])}
            {date("created", "Created")}
            <div className="field toggle"><label htmlFor="meta-now">Set the change date to now</label><input id="meta-now" type="checkbox" role="switch" checked={now} onChange={(event) => setNow(event.target.checked)} /></div>
            {!now && date("modified", "Changed")}
          </div>
        </details>
      </div>
      <ActionBar run={run} label={tool.action} onAction={save}><button type="button" className="button quiet" onClick={close}>Another file</button></ActionBar>
    </div>
  );
}

export default function Metadata({ tool }: { tool: Tool }) {
  return <OnePdf tool={tool}>{(file, close) => <Form key={file.key} tool={tool} file={file} close={close} />}</OnePdf>;
}
