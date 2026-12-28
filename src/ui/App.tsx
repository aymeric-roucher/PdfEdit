import { Check, Search } from "lucide-react";
import { Suspense, useEffect, useState, type CSSProperties } from "react";
import { SCREENS } from "../screens";
import { SITE } from "../site";
import { CATALOG, entryOf, SECTIONS, type Entry } from "../catalog";
import { toolById } from "../tools";
import type { InputFile, Tool } from "../types";
import { DropZone } from "./DropZone";
import { accepts } from "./files";
import { GenericTool } from "./GenericTool";
import { pageTitle } from "./head";
import { HeroPicture } from "./HeroPicture";
import { go, usePath, useVisits } from "./router";
import { PdfImage } from "./Thumbnail";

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

interface LinkItem { href: string; name: string; blurb: string; icon: Entry["icon"]; color: string }

const tint = (color: string) => ({ "--tint": color }) as CSSProperties;

function Badge({ icon: Icon }: Pick<LinkItem, "icon">) {
  return <span className="badge"><Icon aria-hidden /></span>;
}

function Links({ items, files = [] }: { items: LinkItem[]; files?: InputFile[] }) {
  return (
    <ul className="tools">
      {items.map(({ href, name, blurb, icon, color }) => (
        <li key={href} style={tint(color)}><a href={href} onClick={(event) => { if (files.length) { event.preventDefault(); go(href, files); } }}><Badge icon={icon} /><span><b>{name}</b><small>{blurb}</small></span></a></li>
      ))}
    </ul>
  );
}

const entryLinks = (entries: Entry[]) => entries.map((entry) => ({ href: address(entry), name: entry.name, blurb: entry.blurb, icon: entry.icon, color: entry.color }));

/** The entries that can take these files. One that takes anything is only for files that are not PDFs. */
function fitting(files: InputFile[]): Entry[] {
  const pdfs = files.every((file) => accepts([".pdf"], file.name));
  return CATALOG.filter(({ tools: [first] }) => first!.max !== 0 && (first!.accept.length ? files.every((file) => accepts(first!.accept, file.name)) : !pdfs) && files.length <= (first!.max ?? Infinity));
}

function Home() {
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<InputFile[]>([]);
  const found = search(query);
  if (files.length) {
    const fit = fitting(files);
    return (
      <main className="home chosen">
        {files.length === 1 && accepts([".pdf"], files[0]!.name) && <PdfImage file={files[0]!} width={200} />}
        <h1>What do you want to do?</h1>
        <p className="lead">{files.length > 1 ? `With your ${files.length} files` : `With ${files[0]!.name}`}. <button type="button" className="link" onClick={() => setFiles([])}>Choose another file</button></p>
        <Links items={entryLinks(fit.slice(0, 8))} files={files} />
        {fit.length > 8 && <section><h2>Other tools</h2><Links items={entryLinks(fit.slice(8))} files={files} /></section>}
      </main>
    );
  }
  return (
    <main className="home">
      {!query.trim() && <div className="hero">
        <div>
          <h1>Every PDF tool. Free.</h1>
          <p className="lead">Edit, sign, convert and organize your PDFs, right in your browser.</p>
          <DropZone accept={[]} multiple onFiles={setFiles} />
          <ul className="promises">{["No account", "No limits", "No watermark", "Files stay on your device"].map((text) => <li key={text}><Check aria-hidden /> {text}</li>)}</ul>
        </div>
        <HeroPicture />
      </div>}
      <section id="tools">
        <div className="section-head">
          <h2>{query.trim() ? (found.length ? "Tools found" : "No tool found") : "Everyday"}</h2>
          <label className="search"><Search aria-hidden /><input type="search" placeholder="Search all the tools" aria-label="Search all the tools" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        </div>
        {query.trim()
          ? <><Links items={found.map(({ entry, tool }) => ({ href: `/${tool.id}`, name: tool === entry.tools[0] ? entry.name : tool.name, blurb: tool === entry.tools[0] ? entry.blurb : tool.blurb, icon: entry.icon, color: entry.color }))} />{!found.length && <p>Try a simpler word, like "sign" or "word".</p>}</>
          : <Links items={entryLinks(CATALOG.filter((entry) => entry.section === "Everyday"))} />}
      </section>
      {!query.trim() && SECTIONS.slice(1).map((section) => <section key={section}><h2>{section}</h2><Links items={entryLinks(CATALOG.filter((entry) => entry.section === section))} /></section>)}
    </main>
  );
}

function Variants({ entry, tool }: { entry: Entry; tool: Tool }) {
  if (entry.tools.length <= 6) {
    return <nav className="variants" aria-label={entry.choice}>{entry.tools.map((one) => <a key={one.id} href={`/${one.id}`} aria-current={one === tool ? "page" : undefined}>{one.name}</a>)}</nav>;
  }
  const popular = entry.tools.filter((one) => one.popular);
  const first = popular.length ? popular : entry.tools.slice(0, 4);
  const short = ({ name }: Tool) => name.replace("PDF to ", "");
  return (
    <nav className="variants" aria-label={entry.choice}>
      {first.map((one) => <a key={one.id} href={`/${one.id}`} aria-current={one === tool ? "page" : undefined}>{short(one)}</a>)}
      <select aria-label="Other choices" className={first.includes(tool) ? "" : "chosen"} value={first.includes(tool) ? "" : tool.id} onChange={(event) => go(`/${event.target.value}`)}>
        <option value="" disabled>Others</option>
        {entry.tools.filter((one) => !first.includes(one)).map((one) => <option key={one.id} value={one.id}>{short(one)}</option>)}
      </select>
    </nav>
  );
}

function ToolPage({ tool, entry }: { tool: Tool; entry: Entry }) {
  const Screen = tool.screen ? SCREENS[tool.screen] : undefined;
  if (tool.screen && !Screen) throw new Error(`The screen ${tool.screen} does not exist`);
  const [ready, setReady] = useState(false); // tools need a browser, so the page prepared in advance only has their text
  useEffect(() => setReady(true), []);
  const main = tool === entry.tools[0];
  return (
    <main className={`tool ${tool.screen ? `screen-${tool.screen}` : ""}`} style={tint(entry.color)}>
      <header><Badge icon={entry.icon} /><h1>{main && !entry.choice ? entry.name : tool.name}</h1><p className="lead">{main && !entry.choice ? entry.blurb : tool.blurb}</p></header>
      {entry.choice && <Variants entry={entry} tool={tool} />}
      {ready ? <Suspense fallback={<p role="status" className="muted">Loading</p>}>{Screen ? <Screen key={tool.id} tool={tool} /> : <GenericTool tool={tool} />}</Suspense> : <div className="drop" />}
      <aside className="related"><h2>More tools</h2><Links items={entryLinks(CATALOG.filter((other) => other.section === entry.section && other !== entry).slice(0, 4))} /></aside>
    </main>
  );
}

function NotFound() {
  return <main className="home"><h1>This page does not exist</h1><p className="lead">The address may be misspelled, or the tool has moved.</p><p className="row"><a href="/#tools" className="button primary large">See all the tools</a></p></main>;
}

export function App({ initialPath }: { initialPath?: string }) {
  const path = usePath(initialPath);
  const visits = useVisits();
  const tool = toolById.get(path.slice(1));
  useEffect(() => { document.title = pageTitle(path); }, [path]);
  return (
    <>
      <header className="top">
        <a href="/" className="brand"><img src="/favicon.svg" alt="" /> {SITE.name}</a>
        <nav aria-label="Main tools">{CATALOG.filter(({ name }) => COMMON.includes(name)).map((entry) => <a key={entry.name} href={address(entry)} style={tint(entry.color)} aria-current={tool && entryOf.get(tool.id) === entry ? "page" : undefined}>{entry.name}</a>)}</nav>
        <a href="/#tools" className="all">All tools</a>
      </header>
      {path === "/" ? <Home key={visits} /> : tool ? <ToolPage key={entryOf.get(tool.id)!.name} tool={tool} entry={entryOf.get(tool.id)!} /> : <NotFound />}
      <footer className="bottom"><p>{SITE.name} works inside your browser: your files are never sent anywhere.</p><p><a href={SITE.source}>Source code</a>, under the AGPL license</p></footer>
    </>
  );
}
