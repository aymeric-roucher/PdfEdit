import { Check, ChevronDown } from "lucide-react";
import { Suspense, useContext, useEffect, useMemo, useRef, useState } from "react";
import { renew, SCREENS } from "../screens";
import { SITE } from "../site";
import { CATALOG, entryOf, SECTIONS, type Entry } from "../catalog";
import { HEADINGS } from "../headings";
import { GROUPS, maxFiles, toolById, TOOLS } from "../tools";
import type { PdfSummary } from "../engine/api";
import { engine } from "../engine/client";
import type { GivenFile, InputFile, Tool } from "../types";
import { Boundary } from "./Boundary";
import { DownloadNotice } from "./DownloadNotice";
import { DropZone, EarlyContext, FileBox, type Early } from "./DropZone";
import { accepts } from "./files";
import { GenericTool } from "./GenericTool";
import { GuideText } from "./GuideText";
import { HOME_TITLE, pageTitle } from "./head";
import { HeroPicture } from "./HeroPicture";
import { Badge, Links, tint } from "./Links";
import { focusOn, keepFocus, say } from "./live";
import { ProblemNotice } from "./Problem";
import { go, PageContext, useChosen, useHeld, usePages, useShown } from "./router";
import { PdfImage } from "./Thumbnail";
import { ToolSearch } from "./ToolSearch";

const COMMON = ["Edit PDF", "Merge PDF", "Compress PDF", "Sign PDF", "Convert a PDF"];
const address = (entry: Entry) => `/${entry.tools[0]!.id}`;

const QUESTIONS = [
  ["Are my files sent to a server?", "No. The tools run inside your browser, and your files stay on your device. One tool needs our server: Web page to PDF, which fetches the address you give it. The smart tools first download their model from Hugging Face, then read your files on your device."],
  ["How can it be free?", "Your own device does the work, so there are no servers to pay for. There is no paid version, and the source code is open."],
  ["Is there a limit on size or on the number of files?", "We set none on the size or number of your files. Very large ones depend on the memory of your device, and a phone has less of it than a computer."],
  ["Does it work on a phone?", "Yes, in the browser, with nothing to install. The tools work with a finger. Only the answers written by the smart tools need a computer."],
] as const;

const EVERYDAY = CATALOG.filter((entry) => entry.section === "Everyday");

const LARGE = 20e6;
/** The tools that this very file asks for. */
const askedBy = (file: InputFile, about: PdfSummary | null, isScan: boolean): Tool[] => (about?.locked ? ["unlock-pdf"] : [about?.isForm && "fill-pdf", isScan && "ocr-pdf", file.bytes.length > LARGE && "compress-pdf"].filter((id) => typeof id === "string")).map((id) => toolById.get(id)!);

const entryLinks = (entries: Entry[]) => entries.map((entry) => ({ href: address(entry), name: entry.name, blurb: entry.blurb, icon: entry.icon, color: entry.color }));

/** Whether a tool can take these files. One that takes anything is only for files that are not PDFs. */
function takes({ accept, max = Infinity }: Tool, files: InputFile[]): boolean {
  return max !== 0 && (accept.length ? files.every((file) => accepts(accept, file.name)) : !files.every((file) => accepts([".pdf"], file.name))) && files.length <= max;
}

/** Every tool by its name. The page written in advance has them all in sight, and a phone folds them. */
function AllTools() {
  const [open, setOpen] = useState(true);
  useEffect(() => setOpen(matchMedia("(min-width: 601px)").matches), []);
  return (
    <section className="index"><details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}><summary><h2>All {TOOLS.length} tools</h2><ChevronDown aria-hidden /></summary>
      {GROUPS.map((group) => <div key={group}><h3>{group}</h3><ul>{TOOLS.filter((tool) => tool.group === group).map(({ id, name }) => <li key={id}><a href={`/${id}`}>{name}</a></li>)}</ul></div>)}
    </details></section>
  );
}

/** A name that is cut before its end, which has what tells two files apart and their kind. */
function GivenName({ name }: { name: string }) {
  const letters = [...name];
  return <span className="given-name" title={name}><span>{letters.slice(0, -12).join("")}</span><span>{letters.slice(-12).join("")}.</span></span>;
}

function Home() {
  const hidden = !useShown();
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<GivenFile[]>([]);
  useHeld(files, files.length > 0);
  const [about, setAbout] = useState<PdfSummary | null>(null), [scan, setScan] = useState<InputFile | null>(null);
  const searching = query.trim() !== "";
  useEffect(() => { if (searching) scrollTo(0, 0); }, [searching]); // the picture above goes away, which would push the search out of sight
  if (files.length) {
    const isPdf = files.length === 1 && accepts([".pdf"], files[0]!.name), asked = isPdf ? askedBy(files[0]!, about, scan === files[0]) : [];
    const first = asked.map(({ id, name, blurb }) => ({ href: `/${id}`, name, blurb, icon: entryOf.get(id)!.icon, color: entryOf.get(id)!.color }));
    const fit = CATALOG.filter(({ tools }) => takes(tools[0]!, files) && !asked.includes(tools[0]!)), left = 8 - first.length;
    return (
      <main className="home chosen" hidden={hidden}>
        <header className="given">{!searching && isPdf && <PdfImage file={files[0]!} width={200} onOpen={(summary, key) => {
          setAbout(summary);
          if (summary.locked) say("This file has a password");
          else if (summary.pages.length) void engine().isScan(key).then((isScan) => { if (isScan) setScan(files[0]!); });
        }} />}<div><h1>What do you want to do?</h1>
        <p className="lead">{files.length > 1 ? `With your ${files.length} files.` : <>With <GivenName name={files[0]!.name} /></>} {about?.locked && <b>This file has a password. </b>}<button type="button" className="link" onClick={() => { setFiles([]); setAbout(null); setQuery(""); }}>Choose another file</button></p></div></header>
        <ToolSearch title="Suggested" query={query} onQuery={setQuery} files={files} fits={(tool) => takes(tool, files)}><Links items={[...first, ...entryLinks(fit.slice(0, left))]} files={files} /></ToolSearch>
        {fit.length > left && !searching && <section className="brief"><h2>Other tools</h2><Links items={entryLinks(fit.slice(left))} files={files} /></section>}
      </main>
    );
  }
  return (
    <main className="home" hidden={hidden}>
      {searching && <h1 className="said">Search all the tools</h1>}
      {!searching && <div className="hero">
        <div>
          <h1>Every PDF tool. Free.</h1>
          <p className="lead">Edit, sign, convert and organize your PDFs, right in your browser.</p>
          <DropZone accept={[]} multiple onFiles={(added) => { setFiles(added); setQuery(""); }} />
          <ul className="promises">{["No account", "No limits", "No watermark", "Files stay on your device"].map((text) => <li key={text}><Check aria-hidden /> {text}</li>)}</ul>
        </div>
        <HeroPicture />
      </div>}
      <ToolSearch id="tools" title="Everyday" query={query} onQuery={setQuery}><Links items={entryLinks(EVERYDAY)} /></ToolSearch>
      {!searching && SECTIONS.slice(1).map((section) => <section key={section} className="brief"><h2>{section}</h2><Links items={entryLinks(CATALOG.filter((entry) => entry.section === section))} /></section>)}
      {!searching && <AllTools />}
      {!searching && <section className="guide"><div className="questions"><h2>Questions</h2><div>{QUESTIONS.map(([question, answer]) => <article key={question}><h3>{question}</h3><p>{answer}</p></article>)}</div></div></section>}
    </main>
  );
}

function Variants({ entry, tool }: { entry: Entry; tool: Tool }) {
  if (entry.tools.length <= 6) {
    return <nav className="variants" aria-label={entry.choice}>{entry.tools.map((one) => <a key={one.id} href={`/${one.id}`} aria-current={one === tool ? "page" : undefined}>{one.short ?? one.name}</a>)}</nav>;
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
  const [tries, setTries] = useState(0); // a screen loaded again is a new one
  // With files from the start, the title is small. Without, it stays as it is when they come.
  const { carried } = useContext(PageContext), [isBegun] = useState(carried.length > 0 || !maxFiles(tool) || tool.screen === "workflow"), chosen = useChosen(), [early] = useState<Early>({ files: chosen, take: null }), [, keepMore] = useState(0), coming = [...carried, ...chosen];
  const keep = (files: File[]) => {
    if (early.take) return early.take(files);
    keepMore(early.files.push(...files));
  };
  const waiting = !maxFiles(tool) || tool.screen === "workflow" ? <div className="space" /> // a workflow asks for its steps before its files
    : tool.screen === "scan" ? <div className="drop" /> // its first button depends on the device
    : coming.length ? <p className="muted center-text">Opening {coming.length > 1 ? `${coming.length} files` : coming[0]!.name}</p>
    : <FileBox accept={tool.accept} multiple={maxFiles(tool) > 1} onChosen={keep} />;
  const guide = useMemo(() => <Boundary quiet at={tool.id}><Suspense><GuideText tool={tool} /></Suspense></Boundary>, [tool]); // the same element each time, so that the text written in advance stays while its file loads
  return (
    <main className={`tool ${maxFiles(tool) ? "takes-files" : ""} ${tool.screen ? `screen-${tool.screen}` : ""} ${isBegun ? "begun" : ""}`} style={tint(entry.color)} hidden={!useShown()}>
      <header><Badge icon={entry.icon} /><h1>{HEADINGS[tool.id] ?? tool.name}</h1><p className="lead">{tool.blurb}</p></header>
      {entry.choice && <Variants entry={entry} tool={tool} />}
      <EarlyContext value={early}>{ready ? <Boundary at={tool.id} onRetry={tool.screen ? () => { renew(tool.screen!); setTries(tries + 1); } : undefined}><Suspense fallback={waiting}>{Screen ? <Screen key={tool.id} tool={tool} /> : <GenericTool tool={tool} />}</Suspense></Boundary> : waiting}</EarlyContext>
      {guide}
    </main>
  );
}

function NotFound() {
  const [query, setQuery] = useState("");
  return (
    <main className="home"><h1>This page does not exist</h1><p className="lead">The address may be misspelled, or the tool has moved.</p><p className="row back"><a href="/#tools" className="button">See all the tools</a></p>
      <ToolSearch title="Everyday" query={query} onQuery={setQuery}><Links items={entryLinks(EVERYDAY)} /></ToolSearch>
    </main>
  );
}

function Licenses() {
  return (
    <main className="home"><h1>Licenses</h1>
      <p className="lead">{SITE.name} is free software under the <a href="https://www.gnu.org/licenses/agpl-3.0.html">GNU Affero General Public License</a>. It uses MuPDF, by Artifex Software, under the same license. <a href="https://github.com/aymeric-roucher/PdfEdit">Source code</a>.</p>
    </main>
  );
}

export function App({ initialPath }: { initialPath?: string }) {
  const pages = usePages(initialPath), { id, path, result } = pages[0]!;
  const tool = toolById.get(path.slice(1));
  useEffect(() => { if (!tool) document.title = pageTitle(path === "/" ? HOME_TITLE : path === "/licenses" ? "Licenses" : "This page does not exist"); }, [path, tool]); // a tool has its title in its guide
  useEffect(keepFocus, []);
  const arrived = useRef(`${id} ${path}`);
  useEffect(() => {
    if (arrived.current === `${id} ${path}`) return;
    arrived.current = `${id} ${path}`;
    if (!document.activeElement!.matches("select")) focusOn((result && document.querySelector<HTMLElement>("main:not([hidden]) .result h2")) ?? document.querySelector<HTMLElement>(`main:not([hidden]) ${location.hash === "#tools" ? "#tools h2" : "h1"}`)!); // the arrows of the keyboard go on in a list of tools
  }, [id, path]);
  return (
    <>
      <p id="said" className="said" role="status" />
      <header className="top">
        <a href="/" className="brand"><img src="/favicon.svg" alt="" /> {SITE.name}</a>
        <nav aria-label="Main tools">{CATALOG.filter(({ name }) => COMMON.includes(name)).map((entry) => <a key={entry.name} href={address(entry)} style={tint(entry.color)} aria-current={tool && entryOf.get(tool.id) === entry ? "page" : undefined}>{entry.name}</a>)}</nav>
        <a href="/#tools" className="all">All tools</a>
      </header>
      {pages.map((page) => {
        const own = toolById.get(page.path.slice(1));
        return <PageContext key={page.id} value={page}><Boundary at={page.path}>{page.path === "/" ? <Home /> : own ? <ToolPage key={entryOf.get(own.id)!.name} tool={own} entry={entryOf.get(own.id)!} /> : page.path === "/licenses" ? <Licenses /> : <NotFound />}</Boundary></PageContext>;
      })}
      <DownloadNotice />
      <ProblemNotice />
      <footer className="bottom"><p>{SITE.name} works inside your browser: your files are never sent anywhere.</p><p><a href="/licenses">Licenses</a></p></footer>
    </>
  );
}
