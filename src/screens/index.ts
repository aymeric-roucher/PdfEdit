import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import type { Tool } from "../types";
import { orReload } from "../ui/Boundary";

export type Screen = ComponentType<{ tool: Tool }>;

const LOAD: Record<string, () => Promise<{ default: Screen }>> = {
  editor: () => import("./editor"),
  password: () => import("./Password"),
  bookmarks: () => import("./Bookmarks"),
  metadata: () => import("./Metadata"),
  reader: () => import("./Reader"),
  compare: () => import("./Compare"),
  write: () => import("./Write"),
  scan: () => import("./Scan"),
  invoice: () => import("./Invoice"),
  workflow: () => import("./Workflow"),
  crop: () => import("./Crop"),
  organize: () => import("./Organize"),
  chat: () => import("./Ask"),
  translate: () => import("./Translate"),
  spellcheck: () => import("./Spellcheck"),
  speech: () => import("./Speech"),
  transcribe: () => import("./Transcribe"),
};

/** The tools that need more than files and options. */
export const SCREENS: Record<string, LazyExoticComponent<Screen>> = {};
/** React remembers that a screen could not be loaded: it needs a new one. */
export const renew = (name: string): void => { SCREENS[name] = lazy(orReload(LOAD[name]!)); };
for (const name of Object.keys(LOAD)) renew(name);
