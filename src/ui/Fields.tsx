import { Eye, EyeOff } from "lucide-react";
import { useId, useState } from "react";
import type { Field, InputFile, Options, Value } from "../types";
import { engine, openFile } from "../engine/client";
import { extension, readFiles } from "./files";
import { Unlock } from "./FileList";

export const defaults = (fields: Field[] = []): Options => Object.fromEntries(fields.map((field) => [field.id, field.default]));

const IN_INCHES = /-(US|LR|MM)$/.test(globalThis.navigator?.language ?? ""); // the page is also prepared where there is no browser

const POSITIONS = ["top", "middle", "bottom"].flatMap((row) => ["left", "center", "right"].map((column) => `${row}-${column}`));

function Password({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const [shown, setShown] = useState(false);
  return (
    <span className="with-button">
      <input id={id} type={shown ? "text" : "password"} autoComplete="new-password" value={value} onChange={(event) => onChange(event.target.value)} />
      <button type="button" className="icon" aria-label={shown ? "Hide the password" : "Show the password"} onClick={() => setShown(!shown)}>{shown ? <EyeOff /> : <Eye />}</button>
    </span>
  );
}

/** A file among the options. A PDF with a password asks for it here. */
function FileField({ id, accept, value, onChange }: { id: string; accept: string[]; value: InputFile | null; onChange: (value: InputFile | null) => void }) {
  const [locked, setLocked] = useState<InputFile | null>(null);
  async function choose(chosen: FileList): Promise<void> {
    const file = (await readFiles(chosen))[0] ?? null, key = crypto.randomUUID();
    const isLocked = file !== null && extension(file.name) === ".pdf" && await openFile(key, file.bytes).then(({ locked }) => locked, () => false); // the tool will say that it is damaged
    void engine().close(key);
    setLocked(isLocked ? file : null);
    onChange(isLocked ? null : file);
  }
  async function unlock(password: string): Promise<boolean> {
    const bytes = await engine().unlock(locked!.bytes, password);
    if (!bytes) return false;
    onChange({ name: locked!.name, bytes });
    setLocked(null);
    return true;
  }
  return (
    <span className="file-field">
      <input id={id} type="file" accept={accept.join(",")} onChange={(event) => void choose(event.target.files!)} />
      {locked && <><small>{locked.name} needs its password.</small><Unlock name={locked.name} onUnlock={unlock} /></>}
      {value && <small>{value.name}</small>}
    </span>
  );
}

function Control({ field, id, value, onChange }: { field: Field; id: string; value: Value; onChange: (value: Value) => void }) {
  switch (field.kind) {
    case "choice":
      if (field.choices.length <= 4 || field.open) {
        return (
          <span role="radiogroup" aria-labelledby={`${id}-label`} className={`choices ${field.choices.length === 2 && field.choices.every(([, label]) => label.length <= 14) ? "pair" : ""}`}>
            {field.choices.map(([key, label]) => (
              <label key={key} className={value === key ? "chosen" : ""}><input type="radio" name={id} checked={value === key} onChange={() => onChange(key)} />{label}</label>
            ))}
          </span>
        );
      }
      return <select id={id} value={value as string} onChange={(event) => onChange(event.target.value)}>{field.choices.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>;
    case "number":
      return <span className="with-unit"><input id={id} type="number" inputMode="decimal" min={field.min} max={field.max} step={field.step ?? 1} value={Number.isNaN(value) ? "" : (value as number)} onChange={(event) => onChange(event.target.valueAsNumber)} />{field.unit}</span>;
    case "length": {
      const [unit, points, digits] = IN_INCHES ? ["inches", 72, 2] as const : ["mm", 72 / 25.4, 1] as const;
      return <span className="with-unit"><input id={id} type="number" inputMode="decimal" min={0} max={+(field.max / points).toFixed(digits)} step="any" value={Number.isNaN(value) ? "" : +((value as number) / points).toFixed(digits)} onChange={(event) => onChange(event.target.valueAsNumber * points)} />{unit}</span>;
    }
    case "slider":
      return <span className="with-unit"><input id={id} type="range" min={field.min} max={field.max} step={field.step} value={value as number} onChange={(event) => onChange(event.target.valueAsNumber)} /><output>{value as number}{field.unit}</output></span>;
    case "text":
      return field.long
        ? <textarea id={id} rows={5} placeholder={field.placeholder} value={value as string} onChange={(event) => onChange(event.target.value)} />
        : <input id={id} type="text" placeholder={field.placeholder} value={value as string} onChange={(event) => onChange(event.target.value)} />;
    case "pages":
      return <input id={id} type="text" inputMode="text" placeholder="1-3, 7" value={value as string} onChange={(event) => onChange(event.target.value)} />;
    case "password":
      return <Password id={id} value={value as string} onChange={onChange} />;
    case "color":
      return <input id={id} type="color" value={value as string} onChange={(event) => onChange(event.target.value)} />;
    case "position":
      return (
        <span role="radiogroup" aria-labelledby={`${id}-label`} className="positions">
          {POSITIONS.map((key) => <label key={key} title={key.replace("-", " ")}><input type="radio" name={id} aria-label={key.replace("-", " ")} checked={value === key} onChange={() => onChange(key)} /></label>)}
        </span>
      );
    case "file":
      return <FileField id={id} accept={field.accept} value={value as InputFile | null} onChange={onChange} />;
    case "toggle":
      return <input id={id} type="checkbox" role="switch" checked={Boolean(value)} onChange={(event) => onChange(event.target.checked)} />;
  }
}

export function Fields({ fields, options, onChange }: { fields: Field[]; options: Options; onChange: (options: Options) => void }) {
  const prefix = useId();
  const all = fields.filter(({ when }) => !when || when.slice(1).includes(options[when[0]]!));
  const usual = all.filter(({ more }) => !more), first = usual.length < all.length || all.length <= 5 ? usual : all.slice(0, 3); // the usual choices come first in src/tools.ts
  const others = all.filter((field) => !first.includes(field));
  const show = (some: Field[]) => some.map((field) => {
        const id = `${prefix}${field.id}`;
        return (
          <div key={field.id} className={`field ${field.kind}`}>
            <label id={`${id}-label`} htmlFor={id}>{field.label}</label>
            <Control field={field} id={id} value={options[field.id]!} onChange={(value) => onChange({ ...options, [field.id]: value })} />
            {field.help && <small>{field.help}</small>}
          </div>
        );
      });
  return (
    <div className="fields">
      {show(first)}
      {others.length > 0 && <details className="more"><summary>More options</summary><div className="fields">{show(others)}</div></details>}
    </div>
  );
}
