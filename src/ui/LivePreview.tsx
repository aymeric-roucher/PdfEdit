import { useEffect, useState } from "react";
import { isUserError, runTool } from "../engine/client";
import type { InputFile, Options, Tool } from "../types";
import { PdfImage } from "./Thumbnail";
import type { OpenFile } from "./useFiles";

const TOOLS = new Set(["watermark-pdf", "page-numbers", "header-footer", "bates-numbering", "grayscale-pdf", "invert-pdf", "adjust-colors", "clean-scan", "scanned-look", "resize-pages", "flip-pdf"]);

/** The tools whose effect is worth seeing, on files light enough to redo at each change. */
export const canPreview = (tool: Tool, files: OpenFile[]): boolean => TOOLS.has(tool.id) && files.length === 1 && files[0]!.state === "ready" && files[0]!.pages.length > 0 && files[0]!.pages.length <= 40 && files[0]!.bytes.length < 8e6;

/** The first page as the tool would make it with these options. What is small is also shown from closer. */
export function LivePreview({ tool, file, options }: { tool: Tool; file: OpenFile; options: Options }) {
  const [made, setMade] = useState<InputFile>(file);
  useEffect(() => {
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      try {
        setMade((await runTool(tool.id, [{ name: file.name, bytes: file.bytes }], options, () => {}, stop.signal)).files[0]!);
      } catch (error) {
        // Stopped by the next change, or options not complete yet: the button says why.
        if (!isUserError(error) && (error as Error).name !== "AbortError") throw error;
      }
    }, 300);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [tool, file.bytes, options]);
  const place = tool.id === "header-footer" ? `${options.footer ? "bottom" : "top"}-${options.align as string}` : options.position as string | undefined;
  return (
    <>
      <PdfImage file={made} width={460} />
      {place && !tool.id.startsWith("watermark") && (
        <div className={`enlarged ${tool.id === "header-footer" ? "wide" : ""}`} aria-hidden><small>Enlarged</small>
          <span className="closer" data-place={place}><PdfImage file={made} width={1000} /><PdfImage file={file} width={1000} /></span></div>
      )}
    </>
  );
}
