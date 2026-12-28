import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import type { Tool } from "../types";

export type Screen = ComponentType<{ tool: Tool }>;

/** The tools that need more than files and options. */
export const SCREENS: Record<string, LazyExoticComponent<Screen>> = {
  password: lazy(() => import("./Password")),
  bookmarks: lazy(() => import("./Bookmarks")),
  metadata: lazy(() => import("./Metadata")),
  reader: lazy(() => import("./Reader")),
  compare: lazy(() => import("./Compare")),
  crop: lazy(() => import("./Crop")),
  organize: lazy(() => import("./Organize")),
};
