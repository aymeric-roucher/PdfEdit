import { useEffect, useRef, useState } from "react";
import { engine, isBusy, openFile, restartEngine } from "../engine/client";
import type { InputFile } from "../types";
import { extension } from "./files";
import { takeCarried } from "./router";

export interface OpenFile extends InputFile {
  key: string;
  pages: { width: number; height: number }[]; // empty when it is not a PDF
  state: "opening" | "ready" | "locked" | "broken";
}

/** The files of a tool. PDFs are opened to show their pages, and wait for their password if they have one. */
export function useFiles() {
  const [files, setFiles] = useState<OpenFile[]>([]);
  const keys = useRef(new Set<string>());

  const update = (key: string, change: Partial<OpenFile>) => setFiles((all) => all.map((file) => (file.key === key ? { ...file, ...change } : file)));

  async function open(key: string, bytes: Uint8Array): Promise<void> {
    keys.current.add(key);
    // A damaged file still goes to the tools: one of them repairs it.
    await openFile(key, bytes).then(
      ({ pages, locked }) => update(key, { bytes, pages, state: locked ? "locked" : "ready" }),
      () => update(key, { state: "broken" }),
    );
  }

  function add(added: InputFile[]): void {
    const fresh = added.map((file): OpenFile => ({ ...file, key: crypto.randomUUID(), pages: [], state: extension(file.name) === ".pdf" ? "opening" : "ready" }));
    setFiles((all) => [...all, ...fresh]);
    for (const file of fresh) if (file.state === "opening") void open(file.key, file.bytes);
  }

  function remove(key: string): void {
    const others = files.filter((file) => file.key !== key);
    setFiles(others);
    if (!keys.current.delete(key)) return;
    if (!isBusy(key)) return void engine().close(key);
    // The viewer does one thing at a time: the others would wait for this one.
    restartEngine();
    for (const file of others) if (keys.current.has(file.key)) {
      update(file.key, { state: "opening" });
      void open(file.key, file.bytes);
    }
  }

  async function unlock(key: string, password: string): Promise<boolean> {
    const bytes = await engine().unlock(files.find((file) => file.key === key)!.bytes, password);
    if (!bytes) return false;
    await engine().close(key);
    await open(key, bytes);
    return true;
  }

  useEffect(() => {
    add(takeCarried());
    const mine = keys.current, soon = setTimeout(engine, 300); // the engine is long to download: it starts before a file is chosen
    return () => {
      clearTimeout(soon);
      if ([...mine].some(isBusy)) restartEngine();
      else for (const key of mine) void engine().close(key);
      mine.clear();
    };
  }, []);

  return { files, setFiles, add, remove, unlock };
}
