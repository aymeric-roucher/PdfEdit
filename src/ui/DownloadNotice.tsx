import { useEffect, useRef, useSyncExternalStore } from "react";
import { downloadNow, NO_DOWNLOAD, onDownload, retryDownload } from "../engine/client";
import { say } from "./live";

const MEGABYTES = 5; // as it travels, packed

/** Shown when a file waits for the engine: the first time, it is several megabytes. */
export function DownloadNotice() {
  const { state, share } = useSyncExternalStore(onDownload, downloadNow, () => NO_DOWNLOAD), before = useRef(state);
  useEffect(() => {
    if (state === "loading") say(`Getting the tool ready: ${MEGABYTES} MB to download, only once`);
    if (state === "lost") say("The tool could not be downloaded. Check your connection");
    if (!state && before.current) say("The tool is ready, and opens your files");
    before.current = state;
  }, [state]);
  if (state === "loading") return <div className="download-notice"><p>{share < 0.99 ? `Getting the tool ready, only once: ${(share * MEGABYTES).toFixed(1)} of ${MEGABYTES} MB` : "Starting the tool"}</p><progress aria-label="Download" value={share < 0.99 ? share : undefined} max={1} /></div>;
  if (state === "lost") return <div role="group" aria-label="Problem" className="download-notice"><p>The tool could not be downloaded. Check your connection.</p><button type="button" className="button" onClick={retryDownload}>Try again</button></div>;
  return null;
}
