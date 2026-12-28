import { FilePen, Search } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { SCREENS } from "../screens";
import { SITE } from "../site";
import { GROUPS, toolById, TOOLS } from "../tools";
import type { Tool } from "../types";
import { GenericTool } from "./GenericTool";
import { pageTitle } from "./head";
import { usePath } from "./router";
import { ToolIcon } from "./ToolIcon";

function matches(tool: Tool, words: string[]): boolean {
  const text = [tool.name, tool.blurb, ...(tool.also ?? []), ...tool.accept].join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

function ToolLinks({ tools }: { tools: Tool[] }) {
  return <ul className="tools">{tools.map((tool) => <li key={tool.id}><a href={`/${tool.id}`}><ToolIcon tool={tool} /><span><b>{tool.name}</b><small>{tool.blurb}</small></span></a></li>)}</ul>;
}

function Home() {
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = TOOLS.filter((tool) => matches(tool, words));
  return (
    <main className="home">
      <h1>Every PDF tool, free</h1>
      <p className="lead">No account, no limits, no watermark. Your files stay on your device.</p>
      <label className="search"><Search aria-hidden /><input type="search" placeholder={`Search ${TOOLS.length} tools`} aria-label="Search the tools" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {words.length ? (
        <section><h2>{found.length ? "Tools found" : "No tool found"}</h2><ToolLinks tools={found} />{!found.length && <p>Try a simpler word, like "sign" or "word".</p>}</section>
      ) : (
        <>
          <section><h2>Most used</h2><ToolLinks tools={TOOLS.filter((tool) => tool.popular)} /></section>
          {GROUPS.map((group) => <section key={group} id={group.toLowerCase().replaceAll(" ", "-")}><h2>{group}</h2><ToolLinks tools={TOOLS.filter((tool) => tool.group === group)} /></section>)}
        </>
      )}
    </main>
  );
}

function ToolPage({ tool }: { tool: Tool }) {
  const Screen = tool.screen ? SCREENS[tool.screen] : undefined;
  if (tool.screen && !Screen) throw new Error(`The screen ${tool.screen} does not exist`);
  const [ready, setReady] = useState(false); // tools need a browser, so the page prepared in advance only has their text
  useEffect(() => setReady(true), []);
  return (
    <main className={`tool ${tool.screen ?? ""}`}>
      <header><h1>{tool.name}</h1><p className="lead">{tool.blurb}</p></header>
      {ready ? <Suspense fallback={<p role="status" className="muted">Loading</p>}>{Screen ? <Screen tool={tool} /> : <GenericTool tool={tool} />}</Suspense> : <div className="drop" />}
      <aside className="related"><h2>More tools</h2><ToolLinks tools={TOOLS.filter((other) => other.group === tool.group && other !== tool).slice(0, 6)} /></aside>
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
        <nav aria-label="Main tools">{["merge-pdf", "compress-pdf", "edit-pdf", "sign-pdf", "pdf-to-word"].map((id) => <a key={id} href={`/${id}`} aria-current={path === `/${id}` ? "page" : undefined}>{toolById.get(id)!.name}</a>)}</nav>
        <a href="/" className="all">All tools</a>
      </header>
      {path === "/" ? <Home /> : tool ? <ToolPage key={tool.id} tool={tool} /> : <NotFound />}
      <footer className="bottom"><p>{SITE.name} works inside your browser: your files are never sent anywhere.</p><p><a href={SITE.source}>Source code</a>, under the AGPL license</p></footer>
    </>
  );
}
