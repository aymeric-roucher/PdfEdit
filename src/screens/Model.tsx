import * as Comlink from "comlink";
import { Download } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { startSmart, stopSmart } from "../smart/client";
import { isHere, sizeForDevice, type Model, type Size } from "../smart/models";
import type { SmartApi } from "../smart/worker";
import { useFailure } from "../ui/Boundary";
import { formatSize } from "../ui/files";
import "./Model.css";

export interface Loaded { api: Comlink.Remote<SmartApi> }
type Load = (api: Comlink.Remote<SmartApi>, model: Model, report: (loaded: number, total: number) => void) => Promise<void>;

const sizeOf = (models: Model[]): number => models.reduce((sum, { bytes }) => sum + bytes, 0);
type State = { step: "checking" } | { step: "asking"; best: Size; room: number } | { step: "loading"; loaded: number; total: number; known: boolean } | { step: "ready"; loaded: Loaded };

const gigabytes = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

/** Gets a model with the consent of the person, then shows the tool that uses it. A model that is already there loads at once. */
export function WithModel({ models, load, children }: { models: Record<Size, Model[]>; load: Load; children: (loaded: Loaded) => ReactNode }) {
  const [state, setState] = useState<State>({ step: "checking" });
  const [problem, setProblem] = useState("");
  const alive = useRef(true), fail = useFailure();

  async function start(size: Size, known: boolean): Promise<void> {
    setProblem("");
    setState({ step: "loading", loaded: 0, total: sizeOf(models[size]), known });
    const api = await startSmart();
    let before = 0;
    for (const model of models[size]) {
      await load(api, model, (loaded) => { if (alive.current) setState((now) => (now.step === "loading" ? { ...now, loaded: before + loaded } : now)); });
      before += model.bytes;
    }
    if (alive.current) setState({ step: "ready", loaded: { api } });
  }

  async function ask(): Promise<void> {
    const { quota = Infinity, usage = 0 } = await navigator.storage.estimate();
    setState({ step: "asking", best: await sizeForDevice(), room: quota - usage });
  }

  /** The device can refuse the model at any moment of its start, so this is told, and the choice given again. */
  const attempt = (size: Size, known: boolean) => start(size, known).catch(async (error: Error) => {
    if (!alive.current) return;
    stopSmart();
    setProblem(/memory|alloc|buffer|device|lost/i.test(error.message) ? "This device does not have enough memory for this model." : `The model could not start: ${error.message}`);
    await ask();
  });

  useEffect(() => {
    alive.current = true;
    (async () => {
      const best = await sizeForDevice();
      const choices: Size[] = best === "large" ? ["large", "small"] : [best];
      for (const size of choices) if ((await Promise.all(models[size].map(isHere))).every(Boolean)) return attempt(size, true);
      await ask();
    })().catch(fail);
    return () => { alive.current = false; stopSmart(); };
  }, []);

  if (state.step === "ready") return children(state.loaded);
  if (state.step === "checking") return <p role="status" className="muted center-text">Looking at what this device can do</p>;
  if (state.step === "loading") {
    const done = state.loaded >= state.total * 0.995;
    return (
      <section className="model" aria-label="Getting the model">
        <div className="progress" role="status">
          <progress value={done || state.known ? undefined : state.loaded / state.total} max={1} />
          <span>{done || state.known ? "Starting the model" : `Downloading: ${formatSize(state.loaded)} of ${gigabytes(state.total)}`}</span>
          <button type="button" className="button quiet" onClick={() => { stopSmart(); void ask(); }}>Stop</button>
        </div>
      </section>
    );
  }
  const { best, room } = state;
  const fits = (size: Size) => room > sizeOf(models[size]) * 1.1;
  const light = best === "large" && models.small !== models.large;
  return (
    <section className="model" aria-label="Get the model">
      {problem && <p role="alert" className="error">{problem}</p>}
      <p>This tool works on your device, with a model to download once. It stays in this browser for the next times, and your file is not sent anywhere.</p>
      {fits(best)
        ? <button type="button" className="button primary large" onClick={() => attempt(best, false)}><Download aria-hidden /> Download ({gigabytes(sizeOf(models[best]))})</button>
        : <p role="alert" className="error">The model needs {gigabytes(sizeOf(models[best]))}, and this browser only has {gigabytes(room)} left.</p>}
      {light && fits("small") && <button type="button" className="button" onClick={() => attempt("small", false)}>Take a smaller one ({gigabytes(sizeOf(models.small))}), less accurate</button>}
    </section>
  );
}
