import { ArrowDown, ArrowUp, Save, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { CATALOG } from "../catalog";
import { isUserError, runTool } from "../engine/client";
import { toolById } from "../tools";
import { UserError, type Field, type InputFile, type Options, type OutputFile, type Tool } from "../types";
import { DropZone } from "../ui/DropZone";
import { defaults, Fields } from "../ui/Fields";
import { FileList } from "../ui/FileList";
import { say, useSaid } from "../ui/live";
import { useFiles } from "../ui/useFiles";
import { ActionBar, Done, useRun } from "./shared";
import { keep, load } from "./storage";
import "./Workflow.css";

interface Step { id: string; tool: string; options: Options }
interface Chain { name: string; steps: { tool: string; options: Options }[] }

const MISPLACED = "This step does not give a PDF, so it must be the last one.";

/** Whether a tool can go in a chain: it takes PDFs, and needs nothing but its options. */
const fits = (tool: Tool): boolean => !tool.screen && tool.accept.includes(".pdf") && tool.group !== "View" && tool.group !== "Create" && tool.id !== "verify-signatures";
/** Whether something can come after it. */
const givesPdf = (tool: Tool, options: Options): boolean => (tool.group !== "Convert from PDF" || tool.id === "pdf-to-pdfa") && options.output !== "text";
const CHOICES = CATALOG.map(({ name, tools }) => ({ name, tools: tools.filter(fits) })).filter(({ tools }) => tools.length);

const READY: Chain[] = [
  { name: "Light to email", steps: [{ tool: "remove-metadata", options: {} }, { tool: "compress-pdf", options: {} }] },
  { name: "Scan to archive", steps: [{ tool: "deskew-pdf", options: {} }, { tool: "ocr-pdf", options: {} }, { tool: "pdf-to-pdfa", options: {} }] },
  { name: "Merge and number", steps: [{ tool: "merge-pdf", options: {} }, { tool: "page-numbers", options: {} }] },
  { name: "Draft to share", steps: [{ tool: "watermark-pdf", options: { text: "DRAFT" } }, { tool: "flatten-pdf", options: {} }] },
];

/** A password, a private key, or a list of people: never kept, and asked again each time. */
const isSecret = (field: Field): boolean => field.kind === "password" || (field.kind === "file" && field.accept.some((type) => type === ".p12" || type === ".csv"));
const secretsOf = (id: string): Field[] => (toolById.get(id)!.fields ?? []).filter(isSecret);
const withoutSecrets = <T extends Chain["steps"][number]>(step: T): T => ({ ...step, options: { ...step.options, ...defaults(secretsOf(step.tool)) } });

const stepOf = ({ tool, options }: Chain["steps"][number]): Step => ({ id: crypto.randomUUID(), tool, options: { ...defaults(toolById.get(tool)!.fields), ...options } });

export default function Workflow({ tool }: { tool: Tool }) {
  const { files, setFiles, add, remove, unlock } = useFiles();
  const [steps, setSteps] = useState<Step[]>([]);
  const [saved, setSaved] = useState<Chain[]>([]);
  const [name, setName] = useState("");
  const run = useRun();
  useEffect(() => { void load<Chain[]>("workflows").then((found) => { if (found) return store(found); }); }, []);

  async function store(chains: Chain[]): Promise<void> {
    const clean = chains.map((chain) => ({ ...chain, steps: chain.steps.map(withoutSecrets) }));
    await keep("workflows", clean);
    setSaved(clean);
  }
  function save(): void {
    void store([...saved.filter((chain) => chain.name !== name.trim()), { name: name.trim(), steps: steps.map(({ tool: id, options }) => ({ tool: id, options })) }]).then(() => say("Saved on this device"));
  }
  const open = (chain: Chain, title: string) => { setSteps(chain.steps.map(stepOf)); setName(title); };
  const move = (from: number, to: number) => setSteps(steps.toSpliced(from, 1).toSpliced(to, 0, steps[from]!));

  const start = () => run.run(async (report, signal) => {
    let present: InputFile[] = files.map(({ name: title, bytes }) => ({ name: title, bytes }));
    let made: OutputFile[] = [];
    const notes: string[] = [];
    for (const [index, step] of steps.entries()) {
      const each = toolById.get(step.tool)!;
      // A tool made for one file is run on each of them.
      const batches = each.max === 1 ? present.map((file) => [file]) : [present];
      made = [];
      for (const [part, batch] of batches.entries()) {
        const result = await runTool(each.id, batch, step.options, (fraction) => report((index + (part + fraction) / batches.length) / steps.length, `Step ${index + 1} of ${steps.length}: ${each.name}`), signal).catch((problem: unknown) => {
          throw isUserError(problem) ? new UserError(`${each.name}, ${batch.map((file) => file.name).join(", ")}: ${(problem as Error).message}`) : problem;
        });
        signal.throwIfAborted();
        made.push(...result.files);
        notes.push(...(result.notes ?? []));
      }
      if (index < steps.length - 1 && made.some(({ type }) => type !== "application/pdf")) throw new UserError(`"${each.name}" does not give PDFs, so it must be the last step.`);
      present = made;
    }
    return { files: made, notes: [...new Set(notes)] };
  });

  const broken = steps.findIndex((step, index) => index < steps.length - 1 && !givesPdf(toolById.get(step.tool)!, step.options));
  useSaid(broken >= 0 && MISPLACED);
  if (run.result) return <Done run={run} onAgain={() => { setFiles([]); setSteps(steps.map(withoutSecrets)); }} />;
  const last = steps.at(-1);
  const ended = last !== undefined && !givesPdf(toolById.get(last.tool)!, last.options);
  const waiting = files.some(({ state }) => state === "opening" || state === "locked");
  const chains = [...saved.map((chain) => ({ chain, mine: true })), ...READY.map((chain) => ({ chain, mine: false }))];
  return (
    <div className="work workflow-work">
      <section className="panel" aria-label="Steps">
        <h2>1. Steps</h2>
        {!steps.length && (
          <ul className="chains">
            {chains.map(({ chain, mine }, index) => (
              <li key={index}>
                <button type="button" onClick={() => open(chain, mine ? chain.name : "")}><b>{chain.name}</b><small>{chain.steps.map((step) => toolById.get(step.tool)!.name).join(", then ")}</small></button>
                {mine && <button type="button" className="icon" aria-label={`Delete ${chain.name}`} onClick={() => void store(saved.filter((each) => each !== chain))}><Trash2 /></button>}
              </li>
            ))}
          </ul>
        )}
        <ol className="steps">
          {steps.map((step, index) => {
            const each = toolById.get(step.tool)!;
            return (
              <li key={step.id}>
                <div className="step-head"><b>{index + 1}. {each.name}</b>
                  <button type="button" className="icon" aria-label={`Move ${each.name} up`} disabled={!index} onClick={() => move(index, index - 1)}><ArrowUp /></button>
                  <button type="button" className="icon" aria-label={`Move ${each.name} down`} disabled={index === steps.length - 1} onClick={() => move(index, index + 1)}><ArrowDown /></button>
                  <button type="button" className="icon" aria-label={`Delete ${each.name}`} onClick={() => setSteps(steps.toSpliced(index, 1))}><Trash2 /></button>
                </div>
                {broken === index && <p className="error">{MISPLACED}</p>}
                {each.fields?.length ? <details open={secretsOf(each.id).length > 0}><summary>Options</summary><Fields fields={each.fields} options={step.options} onChange={(options) => setSteps(steps.map((old) => (old.id === step.id ? { ...old, options } : old)))} /></details> : null}
              </li>
            );
          })}
        </ol>
        {ended ? <p className="muted">Nothing can come after "{toolById.get(last.tool)!.name}".</p> : (
          <select aria-label="Add a step" value="" onChange={(event) => setSteps([...steps, stepOf({ tool: event.target.value, options: {} })])}>
            <option value="" disabled>{steps.length ? "Add a step" : "Or choose the first step"}</option>
            {CHOICES.map((entry) => <optgroup key={entry.name} label={entry.name}>{entry.tools.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}</optgroup>)}
          </select>
        )}
        {steps.length > 0 && (
          <form className="save-chain" onSubmit={(event) => { event.preventDefault(); save(); }}>
            <input type="text" aria-label="Name of this workflow" placeholder="Name it" value={name} onChange={(event) => setName(event.target.value)} />
            <button className="button" disabled={!name.trim()}><Save aria-hidden /> Save</button>
            <button type="button" className="button quiet" onClick={() => { setSteps([]); setName(""); }}>Clear</button>
            {saved.some((chain) => chain.name === name.trim()) && <small>Saved on this device, without passwords, certificates or lists.</small>}
          </form>
        )}
      </section>
      <section className="stage" aria-label="Files">
        <h2>2. Files</h2>
        {files.length > 0 && <FileList files={files} sortable onOrder={setFiles} onRemove={remove} onUnlock={unlock} />}
        <DropZone compact={files.length > 0} accept={tool.accept} multiple onFiles={add} />
        <ActionBar run={run} label={files.length > 1 ? `Run on ${files.length} files` : tool.action} disabled={!steps.length || !files.length || waiting || broken >= 0} onAction={start} />
      </section>
    </div>
  );
}
