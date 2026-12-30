/** What a screen reader is told, and where the focus goes when what had it goes away. */
import { useEffect } from "react";

let words: string[] = [], timer = 0;

/** Sentences one after the other, with a point after those that have none. */
export const inSentences = (all: string[]): string => all.reduce((text, next) => `${text}${/[.!?]$/.test(text) ? "" : "."} ${next}`);

/** Tell something in the only live region of the page. What comes together is told together. */
export function say(message: string): void {
  words.push(message);
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    const region = document.getElementById("said")!, next = inSentences(words);
    words = [];
    region.textContent = next === region.textContent ? `${next}\u00a0` : next; // the same words are only told again if they change
  }, 100);
}

/** Tell a message that a screen shows, when it comes. */
export const useSaid = (message: string | false | undefined): void => useEffect(() => { if (message) say(message); }, [message]);

const told = new WeakSet<Error>();
/** Marks an error that the screen shows: it goes on to the console, and the page does not tell it again. */
export function asTold(error: Error): Error {
  told.add(error);
  return error;
}
export const isTold = (error: Error): boolean => told.has(error);

let byPointer = false;

/** Give the focus without showing it to those who use a mouse or a finger, nor moving their page. */
export function focusOn(element: HTMLElement): void {
  if (!element.matches("a[href], button, input, select, textarea, summary, [tabindex]")) element.tabIndex = -1;
  element.focus({ preventScroll: byPointer });
}

const CONTROL = ":is(a[href], button, input:not([type=file]), select, textarea, summary):not(:disabled, .quiet)";
/** What the person waits for, the most important first. */
const EXPECTED = [".problem, .action-bar .error", ".progress button", ".result :is(h2, h3)", ".files"];
/** Where to go on when the element that had the focus is gone. */
const NEXT = [...EXPECTED, "h1", ".tile .sheet", `:is(.work, .reader, .write) ${CONTROL}`, ".button.primary", ".drop button", CONTROL];

const seen = (element: HTMLElement): boolean => element.checkVisibility() && !(byPointer && element.matches("input, select, textarea")); // a finger would open the keyboard
const within = (nodes: Node[], selector: string): HTMLElement | undefined =>
  nodes.filter((node) => node instanceof HTMLElement && node.isConnected).flatMap((node) => [...((node as HTMLElement).matches(selector) ? [node as HTMLElement] : []), ...(node as HTMLElement).querySelectorAll<HTMLElement>(selector)]).find(seen);

/** Follows the focus. When its element only changes place, it keeps it. When it can no longer be used, its neighbour has it. When it leaves the page, what came instead has it, or what was beside. */
export function keepFocus(): () => void {
  const stop = new AbortController(), { signal } = stop;
  let held = document.activeElement === document.body ? null : document.activeElement; // the box for files may have had it before the script came
  const hand = (event: Event) => { byPointer = event.type !== "keydown"; document.documentElement.classList.toggle("by-pointer", byPointer); };
  for (const kind of ["keydown", "pointerdown", "drop"]) addEventListener(kind, hand, { capture: true, signal });
  // Enter held a little long repeats, on the button that has the focus by then: the one that starts a tool would also stop it.
  addEventListener("keydown", (event: KeyboardEvent) => { if (event.repeat && event.key === "Enter" && (event.target as Element).matches("button")) event.preventDefault(); }, { capture: true, signal });
  addEventListener("focusin", (event) => { held = event.target as Element; }, { signal });
  addEventListener("pointerdown", () => { if (held?.isConnected) held = null; }, { capture: true, signal });

  const observer = new MutationObserver((records) => {
    if (!document.activeElement!.matches("body, :disabled")) return;
    if (document.querySelector(".editor-shell:not([hidden])")) return; // it has its own ways
    if (held instanceof HTMLElement && held.isConnected && held.checkVisibility()) {
      const buttons = [...held.parentElement!.querySelectorAll<HTMLElement>("button")], at = buttons.indexOf(held);
      const usable = held.matches(":disabled") ? buttons.filter((button) => !button.matches(":disabled")).sort((a, b) => Math.abs(buttons.indexOf(a) - at) - Math.abs(buttons.indexOf(b) - at))[0] : held;
      if (usable) return focusOn(usable);
    }
    const added = records.flatMap((record) => [...record.addedNodes]);
    const removal = held && records.find(({ removedNodes }) => [...removedNodes].some((node) => node.contains(held)));
    const files = removal && (removal.target as Element).closest<HTMLElement>(".files");
    const beside = removal && !(removal.target as Element).matches("main, #root") ? [removal.nextSibling, removal.previousSibling].filter((node) => node !== null) : [];
    const next = (files && files.isConnected && !within(added, ".drop button") ? files : undefined)
      ?? (held ? NEXT : EXPECTED).map((selector) => within(added, selector)).find((element) => element)
      ?? within(beside, CONTROL)
      ?? (removal ? EXPECTED.map((selector) => within([document.getElementById("root")!], selector)).find((element) => element) : undefined);
    if (next) focusOn(next);
  });
  observer.observe(document.getElementById("root")!, { childList: true, subtree: true, attributeFilter: ["disabled", "hidden"] });
  return () => { stop.abort(); observer.disconnect(); };
}
