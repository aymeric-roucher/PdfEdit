import { useSyncExternalStore } from "react";
import { downloadNow, onDownload, retryDownload } from "../engine/client";

/** Shown when a file waits for the engine: the first time, it is several megabytes. */
export function DownloadNotice() {
  const download = useSyncExternalStore(onDownload, downloadNow, () => "");
  if (download === "loading") return <div role="status" className="download-notice"><progress aria-label="Download" /><p>Getting the tool ready: 5 MB to download, only once.</p></div>;
  if (download === "lost") return <div role="alert" className="download-notice"><p>The tool could not be downloaded. Check your connection.</p><button type="button" className="button" onClick={retryDownload}>Try again</button></div>;
  return null;
}
