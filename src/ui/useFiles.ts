import { useEffect, useRef, useState } from "react";
import { engine, isBusy, openFile, restartEngine } from "../engine/client";
import type { GivenFile, InputFile } from "../types";
import { extension } from "./files";
import { say } from "./live";
import { hasOthers, useCarried, useHeld } from "./router";

export interface OpenFile extends GivenFile {
  key: string;
  pages: { width: number; height: number }[]; // empty when it is not a PDF
  chapters: number;
  state: "opening" | "ready" | "locked" | "broken";
}

/** The files of a tool. PDFs are opened to show their pages, and wait for their password if they have one. */
export function useFiles() {
  const [files, setFiles] = useState<OpenFile[]>([]);
  const keys = useRef(new Set<string>()), takeCarried = useCarried();
  useHeld(files);

  const update = (key: string, change: Partial<OpenFile>) => setFiles((all) => all.map((file) => (file.key === key ? { ...file, ...change } : file)));

  async function open({ key, name, bytes, password }: InputFile & { key: string }): Promise<void> {
    keys.current.add(key);
    // A damaged file still goes to the tools: one of them repairs it.
    await openFile(key, bytes).then(
      async ({ pages, locked, chapters }) => {
        const plain = locked && password ? await engine().unlock(bytes, password) : null;
        if (plain) return openAgain({ key, name, bytes: plain });
        update(key, { bytes, pages, chapters, state: locked ? "locked" : "ready" });
        if (locked) say(`${name} needs its password`);
      },
      () => { update(key, { state: "broken" }); say(`${name} is damaged`); },
    );
  }

  /** Open a file without its password. What is made of it has none, so its name no longer says "protected". */
  async function openAgain(file: InputFile & { key: string }): Promise<void> {
    const name = file.name.replace(/-protected(?=\.pdf$)/i, "");
    await engine().close(file.key);
    update(file.key, { name, hadPassword: true });
    await open({ ...file, name });
  }

  function add(added: GivenFile[]): void {
    const fresh = added.map(({ name, bytes, hadPassword }): OpenFile => ({ name, bytes, hadPassword, key: crypto.randomUUID(), pages: [], chapters: 0, state: extension(name) === ".pdf" ? "opening" : "ready" }));
    setFiles((all) => [...all, ...fresh]);
    if (fresh.length) say(`${fresh.length > 1 ? `${fresh.length} files` : fresh[0]!.name} added`);
    fresh.forEach((file, index) => { if (file.state === "opening") void open({ ...file, password: added[index]!.password }); });
  }

  function remove(key: string): void {
    const others = files.filter((file) => file.key !== key);
    setFiles(others);
    if (!keys.current.delete(key)) return;
    if (!isBusy(key) || hasOthers()) return void engine().close(key);
    // The viewer does one thing at a time: the others would wait for this one.
    restartEngine();
    for (const file of others) if (keys.current.has(file.key)) {
      update(file.key, { state: "opening" });
      void open(file);
    }
  }

  async function unlock(key: string, password: string): Promise<boolean> {
    const file = files.find((each) => each.key === key)!, bytes = await engine().unlock(file.bytes, password);
    if (!bytes) return false;
    await openAgain({ ...file, bytes });
    say(`${file.name} is open`);
    return true;
  }

  useEffect(() => {
    add(takeCarried());
    const mine = keys.current, soon = setTimeout(engine, 300); // the engine is long to download: it starts before a file is chosen
    return () => {
      clearTimeout(soon);
      if ([...mine].some(isBusy) && !hasOthers()) restartEngine(); // the pages behind have files open there too
      else for (const key of mine) void engine().close(key);
      mine.clear();
    };
  }, []);

  return { files, setFiles, add, remove, unlock };
}
