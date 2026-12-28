import { useSyncExternalStore } from "react";
import type { InputFile } from "../types";

const listeners = new Set<() => void>();
let carried: InputFile[] = [];
let visits = 0;

/** Go to a page without reloading, with files to open there. */
export function go(path: string, files: InputFile[] = []): void {
  carried = files;
  visits++;
  history.pushState(null, "", path);
  scrollTo(0, 0);
  for (const listener of listeners) listener();
  if (location.hash) requestAnimationFrame(() => document.querySelector(location.hash)?.scrollIntoView());
}

/** Whether files wait for the page they were brought to. */
export const isCarrying = (): boolean => carried.length > 0;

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

/** Changes each time the person goes somewhere, even to the page they are on. */
export const useVisits = (): number => useSyncExternalStore(subscribe, () => visits, () => 0);

/** Links inside the site keep the page alive, so that heavy engines are loaded once. */
export function followLinks(event: MouseEvent): void {
  const link = (event.target as Element).closest("a");
  if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || link.target || link.hasAttribute("download") || link.origin !== location.origin ) return;
  event.preventDefault();
  go(link.pathname + link.hash);
}
