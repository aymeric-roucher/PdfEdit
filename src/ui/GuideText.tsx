import { use, useEffect } from "react";
import { entryOf } from "../catalog";
import { guidesOf } from "../guides";
import { toolById } from "../tools";
import type { Tool } from "../types";
import { pageTitle } from "./head";
import { Links } from "./Links";
import { useShown } from "./router";

/** What is under a tool: how to use it, what it does and does not do, questions, and the tools that go with it. */
export function GuideText({ tool }: { tool: Tool }) {
  const { title, steps, facts, questions, related } = use(guidesOf(tool.group))[tool.id]!;
  const shown = useShown();
  useEffect(() => { if (shown) document.title = pageTitle(title); }, [title, shown]);
  return (
    <div className="guide">
      <section><h2>In three steps</h2><ol>{steps.map((step) => <li key={step}>{step}</li>)}</ol></section>
      <section><h2>Good to know</h2><ul>{facts.map((fact) => <li key={fact}>{fact}</li>)}</ul></section>
      <section className="questions"><h2>Questions</h2><div>{questions.map(([question, answer]) => <article key={question}><h3>{question}</h3><p>{answer}</p></article>)}</div></section>
      <section className="related"><h2>Related tools</h2><Links items={related.slice(0, 4).map((id) => { const { name, blurb } = toolById.get(id)!, { icon, color } = entryOf.get(id)!; return { href: `/${id}`, name, blurb, icon, color }; })} /></section>
    </div>
  );
}
