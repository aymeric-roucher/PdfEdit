import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Trace } from "../../engine/edit-traces";

/** The words that were redacted are also in other places of the file: the person says which ones go too. */
export function RedactReview({ traces, onClose, onSave }: { traces: Trace[]; onClose: () => void; onSave: (chosen: string[]) => void }) {
  const dialog = useRef<HTMLDialogElement>(null), [chosen, setChosen] = useState(new Set(traces.filter(({ usual }) => usual).map(({ id }) => id)));
  useEffect(() => { dialog.current!.showModal(); }, []);
  const toggle = (id: string) => { const next = new Set(chosen); if (!next.delete(id)) next.add(id); setChosen(next); };
  return (
    <dialog ref={dialog} className="sign-dialog redact-review" aria-label="The same words elsewhere" onClose={onClose}>
      <header><h2>The same words are elsewhere in this file</h2><button type="button" className="icon" aria-label="Close" onClick={() => dialog.current!.close()}><X aria-hidden /></button></header>
      <p>Your zones will be removed. Check the other places to clean too.</p>
      <label className="ticked"><input type="checkbox" checked={chosen.size === traces.length} onChange={() => setChosen(new Set(chosen.size === traces.length ? [] : traces.map(({ id }) => id)))} /> <b>All of them</b></label>
      <ul>
        {traces.map(({ id, where, text, effect }) => (
          <li key={id}><label className="ticked"><input type="checkbox" checked={chosen.has(id)} onChange={() => toggle(id)} /><span>{where}<small>{text}</small>{effect && <small>{effect}</small>}</span></label></li>
        ))}
      </ul>
      <button type="button" className="button primary large" onClick={() => onSave([...chosen])}>{chosen.size ? `Clean ${chosen.size} and save` : "Save without cleaning them"}</button>
    </dialog>
  );
}
