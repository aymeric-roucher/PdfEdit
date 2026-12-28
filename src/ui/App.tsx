import { Check, Search } from "lucide-react";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { SCREENS } from "../screens";
import { SITE } from "../site";
import { CATALOG, search, entryOf, SECTIONS, type Entry } from "../catalog";
import { HEADINGS } from "../headings";
import { GROUPS, maxFiles, toolById, TOOLS } from "../tools";
import type { InputFile, Tool } from "../types";
import { DownloadNotice } from "./DownloadNotice";
import { DropZone } from "./DropZone";
import { accepts, shorten } from "./files";
import { GenericTool } from "./GenericTool";
import { GuideText } from "./GuideText";
import { HOME_TITLE, pageTitle } from "./head";
import { HeroPicture } from "./HeroPicture";
import { Badge, Links, tint } from "./Links";
import { focusOn, keepFocus } from "./live";
import { go, usePath, useVisits } from "./router";
import { PdfImage } from "./Thumbnail";

const COMMON = ["Edit PDF", "Merge PDF", "Compress PDF", "Sign PDF", "Convert a PDF"];
const address = (entry: Entry) => `/${entry.tools[0]!.id}`;

const QUESTIONS = [
  ["Are my files sent to a server?", "No. The tools run inside your browser, and your files stay on your device. One tool needs our server: Web page to PDF, which fetches the address you give it. The smart tools first download their model from Hugging Face, then read your files on your device."],
  ["How can it be free?", "Your own device does the work, so there are no servers to pay for. There is no paid version, and the source code is open."],
  ["Is there a limit on size or on the number of files?", "We set none on the size or number of your files. Very large ones depend on the memory of your device, and a phone has less of it than a computer."],
  ["Does it work on a phone?", "Yes, in the browser, with nothing to install. The tools work with a finger. Only the answers written by the smart tools need a computer."],
] as const;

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
  const searching = query.trim() !== "";
  useEffect(() => { if (searching) scrollTo(0, 0); }, [searching]); // the picture above goes away, which would push the search out of sight
  if (files.length) {
    const fit = fitting(files);
    return (
      <main className="home chosen">
        {files.length === 1 && accepts([".pdf"], files[0]!.name) && <PdfImage file={files[0]!} width={200} />}
        <h1>What do you want to do?</h1>
        <p className="lead">{files.length > 1 ? `With your ${files.length} files` : `With ${shorten(files[0]!.name)}`}. <button type="button" className="link" onClick={() => setFiles([])}>Choose another file</button></p>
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
      {!searching && <section className="index"><h2>All {TOOLS.length} tools</h2>{GROUPS.map((group) => <div key={group}><h3>{group}</h3><ul>{TOOLS.filter((tool) => tool.group === group).map(({ id, name }) => <li key={id}><a href={`/${id}`}>{name}</a></li>)}</ul></div>)}</section>}
      {!searching && <section className="guide"><div className="questions"><h2>Questions</h2><div>{QUESTIONS.map(([question, answer]) => <article key={question}><h3>{question}</h3><p>{answer}</p></article>)}</div></div></section>}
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
  const waiting = <div className={maxFiles(tool) && tool.screen !== "workflow" ? "drop" : "space"} />; // a workflow asks for its steps before its files
  const guide = useMemo(() => <Suspense><GuideText tool={tool} /></Suspense>, [tool]); // the same element each time, so that the text written in advance stays while its file loads
  return (
    <main className={`tool ${maxFiles(tool) ? "takes-files" : ""} ${tool.screen ? `screen-${tool.screen}` : ""}`} style={tint(entry.color)}>
      <header><Badge icon={entry.icon} /><h1>{HEADINGS[tool.id] ?? tool.name}</h1><p className="lead">{tool.blurb}</p></header>
      {entry.choice && <Variants entry={entry} tool={tool} />}
      {ready ? <Suspense fallback={waiting}>{Screen ? <Screen key={tool.id} tool={tool} /> : <GenericTool tool={tool} />}</Suspense> : waiting}
      {guide}
    </main>
  );
}

function NotFound() {
  return <main className="home"><h1>This page does not exist</h1><p className="lead">The address may be misspelled, or the tool has moved.</p><p className="row back"><a href="/#tools" className="button primary large">See all the tools</a></p></main>;
}

export function App({ initialPath }: { initialPath?: string }) {
  const path = usePath(initialPath);
  const visits = useVisits();
  const tool = toolById.get(path.slice(1));
  useEffect(() => { if (!tool) document.title = pageTitle(path === "/" ? HOME_TITLE : "This page does not exist"); }, [path, tool]); // a tool has its title in its guide
  useEffect(keepFocus, []);
  const arrived = useRef(`${path} ${visits}`);
  useEffect(() => {
    if (arrived.current === `${path} ${visits}`) return;
    arrived.current = `${path} ${visits}`;
    if (!document.activeElement!.matches("select")) focusOn(document.querySelector<HTMLElement>(location.hash === "#tools" ? "#tools h2" : "main h1")!); // the arrows of the keyboard go on in a list of tools
  }, [path, visits]);
  return (
    <>
      <p id="said" className="said" role="status" />
      <header className="top">
        <a href="/" className="brand"><img src="/favicon.svg" alt="" /> {SITE.name}</a>
        <nav aria-label="Main tools">{CATALOG.filter(({ name }) => COMMON.includes(name)).map((entry) => <a key={entry.name} href={address(entry)} style={tint(entry.color)} aria-current={tool && entryOf.get(tool.id) === entry ? "page" : undefined}>{entry.name}</a>)}</nav>
        <a href="/#tools" className="all">All tools</a>
      </header>
      {path === "/" ? <Home key={visits} /> : tool ? <ToolPage key={entryOf.get(tool.id)!.name} tool={tool} entry={entryOf.get(tool.id)!} /> : <NotFound />}
      <DownloadNotice />
      <footer className="bottom"><p>{SITE.name} works inside your browser: your files are never sent anywhere.</p><p><a href={SITE.source}>Source code</a>, under the AGPL license</p></footer>
    </>
  );
}
