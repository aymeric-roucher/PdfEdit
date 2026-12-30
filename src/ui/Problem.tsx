import { TriangleAlert, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { known } from "./Boundary";
import { isTold, useSaid } from "./live";

/** What went wrong with the work of a screen, and the ways to go on. */
export function Problem({ text, children }: { text: string; children?: ReactNode }) {
  useSaid(text);
  return <div role="group" aria-label="Problem" className="problem"><TriangleAlert aria-hidden /><p>{text}</p>{children && <div className="row ways">{children}</div>}</div>;
}

/** Tells every error that no screen has shown, so that nothing ends in silence. */
export function ProblemNotice() {
  const [text, setText] = useState("");
  useSaid(text);
  useEffect(() => {
    const stop = new AbortController(), { signal } = stop;
    const tell = (error: unknown) => {
      if (!(error instanceof Error) || error.name === "AbortError" || isTold(error) || /-extension:/.test(error.stack ?? "")) return; // stopped by the person, already shown, or not ours
      setText(known(error) ?? `Something went wrong: ${error.message}`);
    };
    addEventListener("unhandledrejection", ({ reason }) => tell(reason), { signal });
    addEventListener("error", ({ error }) => tell(error), { signal });
    return () => stop.abort();
  }, []);
  if (!text) return null;
  return <div role="group" aria-label="Problem" className="download-notice"><p>{text}</p><button type="button" className="button" onClick={() => setText("")}><X aria-hidden /> Close</button></div>;
}
