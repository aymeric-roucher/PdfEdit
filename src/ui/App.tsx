import { FilePen, Search } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { SCREENS } from "../screens";
import { SITE } from "../site";
import { CATALOG, entryOf, SECTIONS, type Entry } from "../catalog";
import { toolById } from "../tools";
import type { Tool } from "../types";
import { GenericTool } from "./GenericTool";
import { pageTitle } from "./head";
import { go, usePath } from "./router";

const COMMON = ["Edit PDF", "Merge PDF", "Compress PDF", "Sign PDF", "Convert a PDF"];
const address = (entry: Entry) => `/${entry.tools[0]!.id}`;
const words = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);
const has = (text: string[], wanted: string[]) => wanted.every((word) => text.join(" ").toLowerCase().includes(word));

/** The entries that match, each with the variant that matches best: "heic" finds "Convert to PDF" and opens HEIC to PDF. */
function search(query: string): { entry: Entry; tool: Tool }[] {
  const wanted = words(query);
  return CATALOG.flatMap((entry) => {
    const tool = has([entry.name, entry.blurb], wanted) ? entry.tools[0] : entry.tools.find((one) => has([one.name, ...(one.also ?? []), ...one.accept], wanted)) ?? entry.tools.find((one) => has([one.name, one.blurb], wanted));
    return tool ? [{ entry, tool }] : [];
  });
}

function Links({ items }: { items: { href: string; name: string; blurb: string; icon: Entry["icon"] }[] }) {
  return <ul className="tools">{items.map(({ href, name, blurb, icon: Icon }) => <li key={href}><a href={href}><Icon aria-hidden className="tool-icon" /><span><b>{name}</b><small>{blurb}</small></span></a></li>)}</ul>;
}

const entryLinks = (entries: Entry[]) => entries.map((entry) => ({ href: address(entry), name: entry.name, blurb: entry.blurb, icon: entry.icon }));

function Home() {
  const [query, setQuery] = useState("");
  const found = search(query);
  return (
    <main className="home">
      <h1>Every PDF tool, free</h1>
      <p className="lead">No account, no limits, no watermark. Your files stay on your device.</p>
      <label className="search"><Search aria-hidden /><input type="search" placeholder="What do you want to do?" aria-label="Search the tools" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {query.trim() ? (
        <section>
          <h2>{found.length ? "Tools found" : "No tool found"}</h2>
          <Links items={found.map(({ entry, tool }) => ({ href: `/${tool.id}`, name: tool === entry.tools[0] ? entry.name : tool.name, blurb: tool === entry.tools[0] ? entry.blurb : tool.blurb, icon: entry.icon }))} />
          {!found.length && <p>Try a simpler word, like "sign" or "word".</p>}
        </section>
      ) : SECTIONS.map((section) => <section key={section}><h2>{section}</h2><Links items={entryLinks(CATALOG.filter((entry) => entry.section === section))} /></section>)}
    </main>
  );
}

function Variants({ entry, tool }: { entry: Entry; tool: Tool }) {
  if (entry.tools.length <= 6) {
    return <nav className="variants" aria-label={entry.choice}>{entry.tools.map((one) => <a key={one.id} href={`/${one.id}`} aria-current={one === tool ? "page" : undefined}>{one.name}</a>)}</nav>;
  }
  return <label className="variants">{entry.choice} <select value={tool.id} onChange={(event) => go(`/${event.target.value}`)}>{entry.tools.map((one) => <option key={one.id} value={one.id}>{one.name.replace("PDF to ", "")}</option>)}</select></label>;
}

function ToolPage({ tool, entry }: { tool: Tool; entry: Entry }) {
  const Screen = tool.screen ? SCREENS[tool.screen] : undefined;
  if (tool.screen && !Screen) throw new Error(`The screen ${tool.screen} does not exist`);
  const [ready, setReady] = useState(false); // tools need a browser, so the page prepared in advance only has their text
  useEffect(() => setReady(true), []);
  const main = tool === entry.tools[0];
  return (
    <main className={`tool ${tool.screen ?? ""}`}>
      <header><h1>{main ? entry.name : tool.name}</h1><p className="lead">{main && !entry.choice ? entry.blurb : tool.blurb}</p></header>
      {entry.choice && <Variants entry={entry} tool={tool} />}
      {ready ? <Suspense fallback={<p role="status" className="muted">Loading</p>}>{Screen ? <Screen key={tool.id} tool={tool} /> : <GenericTool tool={tool} />}</Suspense> : <div className="drop" />}
      <aside className="related"><h2>More tools</h2><Links items={entryLinks(CATALOG.filter((other) => other.section === entry.section && other !== entry).slice(0, 6))} /></aside>
    </main>
  );
}

function NotFound() {
  return <main className="home"><h1>This page does not exist</h1><p className="lead"><a href="/">See all the tools</a></p></main>;
}

export function App({ initialPath }: { initialPath?: string }) {
  const path = usePath(initialPath);
  const tool = toolById.get(path.slice(1));
  useEffect(() => { document.title = pageTitle(path); }, [path]);
  return (
    <>
      <header className="top">
        <a href="/" className="brand"><FilePen aria-hidden /> {SITE.name}</a>
        <nav aria-label="Main tools">{CATALOG.filter(({ name }) => COMMON.includes(name)).map((entry) => <a key={entry.name} href={address(entry)} aria-current={tool && entryOf.get(tool.id) === entry ? "page" : undefined}>{entry.name}</a>)}</nav>
        <a href="/" className="all">All tools</a>
      </header>
      {path === "/" ? <Home /> : tool ? <ToolPage key={entryOf.get(tool.id)!.name} tool={tool} entry={entryOf.get(tool.id)!} /> : <NotFound />}
      <footer className="bottom"><p>{SITE.name} works inside your browser: your files are never sent anywhere.</p><p><a href={SITE.source}>Source code</a>, under the AGPL license</p></footer>
    </>
  );
}
