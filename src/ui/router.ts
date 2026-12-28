import { useSyncExternalStore } from "react";
import type { InputFile } from "../types";

const listeners = new Set<() => void>();
let carried: InputFile[] = [];

/** Go to a page without reloading, with files to open there. */
export function go(path: string, files: InputFile[] = []): void {
  carried = files;
  history.pushState(null, "", path);
  scrollTo(0, 0);
  for (const listener of listeners) listener();
}

/** The files brought from the previous page. They are given once. */
export function takeCarried(): InputFile[] {
  const files = carried;
  carried = [];
  return files;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    removeEventListener("popstate", listener);
  };
}

export const usePath = (initial = "/"): string => useSyncExternalStore(subscribe, () => location.pathname.replace(/(.)\/$/, "$1"), () => initial);

/** Links inside the site keep the page alive, so that heavy engines are loaded once. */
export function followLinks(event: MouseEvent): void {
  const link = (event.target as Element).closest("a");
  if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || link.target || link.hasAttribute("download") || link.origin !== location.origin || link.hash) return;
  event.preventDefault();
  go(link.pathname);
}
