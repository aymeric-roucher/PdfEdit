import type { Tool } from "../types";

/** The words around a tool: what search engines show, and the text under the tool. */
export interface Guide {
  title: string; // without the name of the site
  description: string;
  steps: [string, string, string];
  facts: string[];
  questions: [question: string, answer: string][];
  related: string[]; // tools, by id
  sameAs?: string; // the tool whose page search engines should show instead of this one
}

type Guides = Promise<Record<string, Guide>>;

/** One file for each group, loaded with the first page that needs it. */
const FILES: Record<Tool["group"], () => Guides> = {
  Organize: async () => (await import("./organize")).ORGANIZE,
  Edit: async () => (await import("./edit")).EDIT,
  "Convert from PDF": async () => (await import("./from-pdf")).FROM_PDF,
  "Convert to PDF": async () => (await import("./to-pdf")).TO_PDF,
  Optimize: async () => (await import("./improve")).IMPROVE,
  Security: async () => (await import("./protect")).PROTECT,
  View: async () => (await import("./view")).VIEW,
  Create: async () => (await import("./create")).CREATE,
  Smart: async () => (await import("./smart")).SMART,
};
const loaded = new Map<Tool["group"], Guides>();

/** The same promise each time, as React asks. */
export function guidesOf(group: Tool["group"]): Guides {
  if (!loaded.has(group)) loaded.set(group, FILES[group]());
  return loaded.get(group)!;
}
