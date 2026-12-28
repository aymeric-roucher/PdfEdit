import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import type { Tool } from "../types";

export type Screen = ComponentType<{ tool: Tool }>;

/** The tools that need more than files and options. */
export const SCREENS: Record<string, LazyExoticComponent<Screen>> = {
  password: lazy(() => import("./Password")),
  organize: lazy(() => import("./Organize")),
};
