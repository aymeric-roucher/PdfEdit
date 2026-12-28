import { Search } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { entryOf } from "../catalog";
import type { search } from "../search";
import type { InputFile, Tool } from "../types";
import { Links } from "./Links";
import { say } from "./live";
import { go } from "./router";

interface Props {
  id?: string;
  title: string; // of what is there before a search
  query: string;
  onQuery: (query: string) => void;
  files?: InputFile[]; // to open in the tool
  fits?: (tool: Tool) => boolean;
  children: ReactNode; // what is there before a search
}

/** A box that finds a tool. Its words are loaded when it is used, since most visits do not need them. */
export function ToolSearch({ id, title, query, onQuery, files, fits, children }: Props) {
  const [find, setFind] = useState<typeof search>();
  const load = async () => (await import("../search")).search;
  const found = query.trim() ? find?.(query, fits) : undefined;
  const heading = !query.trim() ? title : !found ? "Searching" : found.isGuess ? "No tool has these words" : found.tools.length === 1 ? "1 tool found" : `${found.tools.length} tools found`;
  useEffect(() => {
    if (!found) return;
    const settled = setTimeout(() => say(heading), 500); // once, when the person stops typing
    return () => clearTimeout(settled);
  }, [query, heading]);

  async function open(): Promise<void> {
    if (!query.trim()) return;
    const { tools: [first], isGuess } = (await load())(query, fits);
    if (first && !isGuess) go(`/${first.id}`, files);
  }

  return (
    <section id={id}>
      <div className="section-head">
        <h2>{heading}</h2>
        <form role="search" className="search" onSubmit={(event) => { event.preventDefault(); void open(); }}>
          <label><Search aria-hidden /><input type="search" enterKeyHint="go" placeholder="Search all the tools" aria-label="Search all the tools" value={query} onFocus={async () => { const loaded = await load(); setFind(() => loaded); }} onChange={(event) => onQuery(event.target.value)} /></label>
        </form>
      </div>
      {found?.isGuess && <p className="closest">{found.tools.length ? "One of these may be what you want." : "No tool can take these files."}</p>}
      {!query.trim() ? children : found && <Links items={found.tools.map(({ id: tool, name, short, blurb }) => { const { icon, color } = entryOf.get(tool)!; return { href: `/${tool}`, name: short ?? name, blurb, icon, color }; })} files={files} />}
    </section>
  );
}
