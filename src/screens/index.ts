import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import type { Tool } from "../types";

export type Screen = ComponentType<{ tool: Tool }>;

/** The tools that need more than files and options. */
export const SCREENS: Record<string, LazyExoticComponent<Screen>> = {
  editor: lazy(() => import("./editor")),
  password: lazy(() => import("./Password")),
  bookmarks: lazy(() => import("./Bookmarks")),
  metadata: lazy(() => import("./Metadata")),
  reader: lazy(() => import("./Reader")),
  compare: lazy(() => import("./Compare")),
  write: lazy(() => import("./Write")),
  scan: lazy(() => import("./Scan")),
  invoice: lazy(() => import("./Invoice")),
  workflow: lazy(() => import("./Workflow")),
  crop: lazy(() => import("./Crop")),
  organize: lazy(() => import("./Organize")),
  chat: lazy(() => import("./Ask")),
  translate: lazy(() => import("./Translate")),
  spellcheck: lazy(() => import("./Spellcheck")),
  speech: lazy(() => import("./Speech")),
  transcribe: lazy(() => import("./Transcribe")),
};
