import { useEffect, useRef } from "react";

/** How far the work is, with a way to stop it. */
export function Working({ progress, onStop }: { progress: { fraction: number; label?: string }; onStop: () => void }) {
  const since = useRef(0);
  useEffect(() => { since.current = performance.now(); }, []);
  return (
    <div className="progress">
      <progress aria-label="Progress" value={progress.fraction || undefined} max={1} />
      <span>{progress.label ?? "Working"}</span>
      <button type="button" className="button quiet" onClick={() => { if (performance.now() - since.current > 500) onStop(); /* a second press on the main button ends here */ }}>Stop</button>
    </div>
  );
}
