import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { entryOf } from "../catalog";
import { toolById } from "../tools";
import type { GivenFile, Result, Tool } from "../types";

/** A page that is open, or was, and waits behind until the person comes back to it. Its files are only in memory. */
export interface Page {
  id: number;
  path: string;
  from: string; // the path of the page it was opened from, or nothing
  shown: boolean;
  result?: Result; // the one to show instead of the settings
  carried: GivenFile[]; // brought from the page before, and not taken yet
  isKept: boolean; // it has something to come back to
  files: Held[]; // what it holds
  isUnsaved?: () => boolean; // changes that would be lost with it
  about?: () => string; // what one comes back to, in words
}
type Held = Pick<GivenFile, "bytes" | "hadPassword">;
/** One entry of the history of the browser, known by its place there. The browser itself only holds this number. */
interface Step { page: number; path: string; result?: Result }

const FIRST = 1, KEPT = 4, HEAVY = 300e6;
const listeners = new Set<() => void>();
const steps = new Map<number, Step>();
let at = 0, made = FIRST;
let pages: Page[] = []; // the one that is shown comes first, then the last ones that were

const pathNow = (): string => location.pathname.replace(/(.)\/$/, "$1");
const newPage = (path: string, from: string, carried: GivenFile[] = []): Page => ({ id: ++made, path, from, shown: false, carried, isKept: carried.length > 0, files: carried });

/** Forget what is too old, or too heavy with the rest. The last page is always there to come back to. */
function forget(): void {
  const reached = new Set([...steps.values()].map(({ page }) => page));
  const [, ...behind] = pages.filter(({ id, isKept }, index) => !index || (isKept && reached.has(id))), held = new Set<Uint8Array>();
  const weight = (page: Page): number => {
    const results = [...steps.values()].filter((step) => step.page === page.id).flatMap((step) => step.result?.files ?? []);
    for (const { bytes } of [...page.files, ...results]) held.add(bytes);
    return [...held].reduce((sum, bytes) => sum + bytes.length, 0);
  };
  weight(pages[0]!);
  const kept = behind.filter((page, index) => weight(page) < HEAVY && index < KEPT || !index || page.isUnsaved?.());
  pages = [pages[0]!, ...kept];
  const results = [...steps].filter(([, step]) => step.result).sort(([one], [other]) => Math.abs(one - at) - Math.abs(other - at));
  for (const [index, [, step]] of results.entries()) if (index > KEPT || !pages.some(({ id }) => id === step.page)) delete step.result;
}

/** Show the step where the history of the browser is. */
function arrive(): void {
  at = (history.state as { step?: number } | null)?.step ?? 0;
  let step = steps.get(at);
  if (!step || step.path !== pathNow()) steps.set(at, step = { page: pages.length ? newPage("", "").id : FIRST, path: pathNow() }); // the site was loaded again since
  const page = pages.find(({ id }) => id === step.page) ?? { ...newPage(step.path, ""), id: step.page };
  pages = [{ ...page, path: step.path, result: step.result, shown: true }, ...pages.filter((other) => other !== page).map((other) => ({ ...other, shown: false }))];
  forget();
  for (const listener of listeners) listener();
}

function push(step: Step, address = step.path): void {
  for (const place of steps.keys()) if (place > at) steps.delete(place); // the browser forgets them too
  steps.set(at + 1, step);
  history.pushState({ step: at + 1 }, "", address);
  arrive();
}

export const leaveUnsaved = (): boolean => confirm("Leave without saving your changes?");

/** Going on from here drops what forward would come back to. To ask first, when changes would be lost there. */
export function mayGoOn(): boolean {
  const left = new Set([...steps].filter(([place]) => place <= at).map(([, { page }]) => page));
  return !pages.some(({ id, isUnsaved }) => !left.has(id) && isUnsaved?.()) || leaveUnsaved();
}

/** Tell when a page has changes that are not saved, and what it has. */
export function useUnsaved(isUnsaved: () => boolean, about: () => string): void {
  const { id } = useContext(PageContext);
  useEffect(() => {
    const set = (value: Pick<Page, "isUnsaved" | "about">) => Object.assign(present().find((one) => one.id === id) ?? {}, value);
    set({ isUnsaved, about });
    return () => { set({ isUnsaved: undefined, about: undefined }); };
  }, []);
}

/** Whether a page goes on when its tool changes, with its files. */
function isSamePage(from: string, to: string): boolean {
  const [one, other] = [from, to].map((path) => toolById.get(path.slice(1)));
  return one !== undefined && other !== undefined && (one === other || (!one.screen && !other.screen && entryOf.get(one.id) === entryOf.get(other.id)));
}

/** Go to a page without reloading, with files to open there. */
export function go(address: string, files: GivenFile[] = []): void {
  const { pathname, hash } = new URL(address, location.href), [now] = present();
  if (!mayGoOn()) return;
  const isSame = !files.length && isSamePage(now!.path, pathname);
  if (isSame) push({ page: now!.id, path: pathname }, address);
  else open(pathname, files, address);
  if (!isSame || !now!.files.length) scrollTo(0, 0); // the work goes on in its place
  if (hash) requestAnimationFrame(() => document.querySelector(`main:not([hidden]) ${hash}`)?.scrollIntoView());
}
function open(path: string, files: GivenFile[], address = path): void {
  const page = newPage(path, pathNow(), files);
  pages = [pages[0]!, page, ...pages.slice(1)];
  push({ page: page.id, path }, address);
}

/** The same tool, empty. One can still come back to what was there. */
export function startAgain(): void {
  if (!mayGoOn()) return;
  open(pathNow(), []);
  scrollTo(0, 0);
}

/** What the person left with the back button, in words: going forward returns to it. */
export const whatIsAhead = (): string | undefined => pages.find(({ id }) => id === steps.get(at + 1)?.page)?.about?.();

/** The page that a component is in. */
export const PageContext = createContext<Page>(newPage("/", ""));
export const useShown = (): boolean => useContext(PageContext).shown;

/** The conversion that sent its scan here to have its text recognized, and waits for the result. */
export function useAsker(): Tool | undefined {
  const { path, from } = useContext(PageContext), tool = toolById.get(from.slice(1));
  return path === "/ocr-pdf" && tool?.group === "Convert from PDF" ? tool : undefined;
}

/** Whether a file of this page had a password, which what is made of it does not have. */
export const useHadPassword = (): boolean => useContext(PageContext).files.some(({ hadPassword }) => hadPassword);

/** The result of a page, which is a step of its own: the back button goes from it to the settings, and forward again. */
export function useResult(): [Result | undefined, (result: Result) => void] {
  const { id, result } = useContext(PageContext);
  return [result, (made) => {
    const [now] = pages;
    if (now!.id !== id) return; // the person went elsewhere meanwhile
    now!.isKept = true;
    push({ page: id, path: now!.path, result: made });
    scrollTo(0, 0);
  }];
}
/** From a result to the settings, changed for the next time. */
export const goOn = (): void => push({ page: pages[0]!.id, path: pathNow() });

/** Tell what a page holds. With something brought, it is worth coming back to. */
export function useHeld(files: Held[], isKept = false): void {
  const { id } = useContext(PageContext);
  useEffect(() => {
    const page = present().find((one) => one.id === id)!;
    page.files = files;
    page.isKept ||= isKept;
  }, [files, isKept]);
}

/** Whether loading the site again would lose what other pages hold. */
export const hasOthers = (): boolean => pages.length > 1;

/** The files that a page got before the code of its tool, by the number of the page: it is the same in the page written in advance. */
const chosen = new Map<number, File[]>();
function chosenIn(id: number): File[] {
  if (!chosen.has(id)) chosen.set(id, []);
  return chosen.get(id)!;
}
export const useChosen = (): File[] => chosenIn(useContext(PageContext).id);

/** Whether files wait for the page they were brought to, or chosen in. */
export const isCarrying = (): boolean => present()[0]!.carried.length + chosenIn(present()[0]!.id).length > 0;

/** What is open in a page gets a step of its own, so that back leads to the page as it was before, empty, and forward returns to what was open. What was brought from a page needs none. `close` drops what would take the place of changes that the person keeps. */
export function useOwnStep(close: () => void): void {
  const { id } = useContext(PageContext);
  useEffect(() => {
    const [now] = pages;
    if (now!.id !== id || now!.isKept) return;
    if (!mayGoOn()) return close();
    steps.get(at)!.page = newPage("", "").id;
    now!.isKept = true;
    goOn();
    const place = at;
    return () => { // closed
      const page = pages.find((one) => one.id === id);
      if (page) page.isKept = false;
      if (at === place) history.back();
    };
  }, []);
}

/** The files brought from the previous page. They are given once. */
export function useCarried(): () => GivenFile[] {
  const { id } = useContext(PageContext);
  return () => {
    const page = present().find((one) => one.id === id)!, files = page.carried;
    page.carried = [];
    return files;
  };
}

function subscribe(listener: () => void): () => void {
  if (!listeners.size) addEventListener("popstate", arrive);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) removeEventListener("popstate", arrive);
  };
}

/** The pages, which exist from the first time they are asked for: the page written in advance comes to life without them. */
function present(): Page[] {
  if (!pages.length) arrive();
  return pages;
}
/** The page as it is written in advance, before the browser has any history. */
const written = new Map<string, Page[]>();
function inAdvance(path: string): Page[] {
  if (!written.has(path)) written.set(path, [{ ...newPage(path, ""), id: FIRST, shown: true }]);
  return written.get(path)!;
}

/** The pages to keep on the screen or behind it, the one that is shown first. */
export const usePages = (initial = "/"): Page[] => useSyncExternalStore(subscribe, present, () => inAdvance(initial));

/** Links inside the site keep the page alive, so that heavy engines are loaded once. */
export function followLinks(event: MouseEvent): void {
  const link = (event.target as Element).closest("a");
  if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || link.target || link.hasAttribute("download") || link.origin !== location.origin ) return;
  event.preventDefault();
  go(link.pathname + link.hash);
}
