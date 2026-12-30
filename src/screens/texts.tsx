import { useEffect, useState, useSyncExternalStore } from "react";
import { engine } from "../engine/client";
import { textOf } from "../engine/edit-types";
import { useFailure } from "../ui/Boundary";
import type { OpenFile } from "../ui/useFiles";
import { Editor } from "./editor/store";
import "./editor/editor.css";

/** The paragraphs of a PDF, which can be read, changed and saved. Null until every page is read. */
export function useTexts(file: OpenFile): Editor | null {
  const [editor, setEditor] = useState<Editor | null>(null);
  const fail = useFailure();
  useEffect(() => {
    const key = crypto.randomUUID();
    let made: Editor | null = null, alive = true;
    (async () => {
      const sizes = await engine().editOpen(key, file.bytes);
      made = new Editor(key, file.name, file.bytes, sizes, engine());
      made.tool = "fill"; // pages are shown, and clicks do not change their texts
      for (let page = 0; page < sizes.length && alive; page++) await made.load(page);
      if (alive) setEditor(made);
      else made.close();
    })().catch(fail);
    return () => { alive = false; if (made && made.contents.size === made.sizes.length) made.close(); };
  }, [file.key]);
  return editor;
}

/** Draws again when the texts change. */
export const useVersion = (editor: Editor): number => useSyncExternalStore(editor.subscribe, () => editor.version);

export const hasText = (editor: Editor): boolean => editor.sizes.some((_, page) => editor.texts(page).some(([, block]) => /\p{L}/u.test(textOf(block))));
export const allTexts = (editor: Editor): string[] => editor.sizes.flatMap((_, page) => editor.texts(page).map(([, block]) => textOf(block)));
