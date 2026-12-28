import { Copy, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { Field, Tool } from "../types";
import { defaults, Fields } from "../ui/Fields";

const FIELDS: Field[] = [
  { id: "length", label: "Length", kind: "slider", default: 20, min: 8, max: 64, step: 1 },
  { id: "symbols", label: "Symbols", kind: "toggle", default: true },
];

function generate(length: number, symbols: boolean): string {
  const letters = `abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789${symbols ? "!#$%&*+-=?@_" : ""}`;
  const limit = 256 - (256 % letters.length); // so that every letter is as likely
  let password = "";
  while (password.length < length) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    if (byte! < limit) password += letters[byte! % letters.length];
  }
  return password;
}

export default function Password(_: { tool: Tool }) {
  const [options, setOptions] = useState(() => defaults(FIELDS));
  const [password, setPassword] = useState(() => generate(20, true));
  const [copied, setCopied] = useState(false);
  const renew = (next = options) => { setPassword(generate(next.length as number, next.symbols as boolean)); setCopied(false); };
  return (
    <div className="panel narrow">
      <output className="generated-password">{password}</output>
      <div className="row center">
        <button type="button" className="button primary" onClick={async () => { await navigator.clipboard.writeText(password); setCopied(true); }}><Copy aria-hidden /> {copied ? "Copied" : "Copy"}</button>
        <button type="button" className="button" onClick={() => renew()}><RefreshCw aria-hidden /> Another one</button>
      </div>
      <Fields fields={FIELDS} options={options} onChange={(next) => { setOptions(next); renew(next); }} />
    </div>
  );
}
