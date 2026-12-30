import { TriangleAlert } from "lucide-react";
import { Component, useCallback, useState, type ReactNode } from "react";
import { isUserError } from "../engine/client";
import { say } from "./live";
import { hasOthers, isCarrying } from "./router";

/** Whether a part of the site could not be downloaded. Each browser has its own words. */
const isCut = (error: Error): boolean => /dynamically imported module|importing a module script|unable to preload/i.test(error.message);

/** What to tell the person of an error, or null when it is a bug, which has to show in the console too. */
export const known = (error: unknown): string | null =>
  isUserError(error) ? (error as Error).message : isCut(error as Error) ? "A part of the site could not be downloaded. Check your connection, then try again." : null;

/** Load a screen. When it fails and nothing would be lost, the page is loaded again, once a minute at most. */
export const orReload = <T,>(load: () => Promise<T>) => (): Promise<T> => load().catch((error: Error) => {
  if (isCarrying() || hasOthers() || !navigator.onLine || Date.now() - Number(sessionStorage.getItem("reloaded")) < 60_000) throw error;
  sessionStorage.setItem("reloaded", String(Date.now()));
  location.reload();
  return new Promise<T>(() => {}); // the page is going away
});

/** Gives an error to the boundary around, when a screen cannot do anything without what failed. Once the screen is gone, it does nothing. */
export function useFailure(): (error: Error) => void {
  const [, set] = useState();
  return useCallback((error) => set(() => { throw error; }), []);
}

interface Props {
  at: string; // the address: another one gets another chance
  onRetry?: () => void; // before showing the children again
  quiet?: boolean; // for what can be missing without a word
  children: ReactNode;
}

/** Instead of an empty page, what went wrong and a way to go on. */
export class Boundary extends Component<Props, { error: Error | null; at: string }> {
  override state = { error: null as Error | null, at: this.props.at };
  static getDerivedStateFromError = (error: Error) => ({ error });
  static getDerivedStateFromProps = ({ at }: Props, state: { at: string }) => (at === state.at ? null : { at, error: null });
  private tries = 0;

  override componentDidCatch(error: Error): void {
    if (!this.props.quiet) say(this.words(error));
  }
  private words = (error: Error): string => known(error) ?? `Something went wrong on this page: ${error.message}`;
  private canKeep = (): boolean => isCarrying() && this.props.onRetry !== undefined && !this.tries;
  /** The files that were brought here would be lost with the page, so the first try keeps it. */
  private retry = (): void => {
    if (!this.canKeep()) return location.reload();
    this.tries++;
    this.props.onRetry!();
    this.setState({ error: null });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.quiet) return null;
    return (
      <div role="group" aria-label="Problem" className="problem broken-page"><TriangleAlert aria-hidden /><p>{this.words(error)}{isCarrying() && !this.canKeep() && " You will have to choose your file again."}</p>
        <div className="row ways"><button type="button" className="button" onClick={this.retry}>Try again</button></div>
      </div>
    );
  }
}
