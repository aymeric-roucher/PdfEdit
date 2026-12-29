import { File as FileIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { drawPage, engine, isUserError, openFile } from "../engine/client";
import type { PdfSummary } from "../engine/api";
import { extension } from "./files";
import type { InputFile } from "../types";

/** One page of an open PDF, drawn when it comes into view. */
export function PageImage({ pdf, page, width, label }: { pdf: string; page: number; width: number; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let alive = true;
    const observer = new IntersectionObserver(async ([entry]) => {
      if (!entry!.isIntersecting) return;
      observer.disconnect();
      const bitmap = await drawPage(pdf, page, (width * Math.min(devicePixelRatio, 2)) / 600);
      if (!alive || !canvas.current) return;
      canvas.current.width = bitmap.width;
      canvas.current.height = bitmap.height;
      canvas.current.getContext("bitmaprenderer")!.transferFromImageBitmap(bitmap);
    }, { rootMargin: "400px" });
    observer.observe(canvas.current!);
    return () => { alive = false; observer.disconnect(); };
  }, [pdf, page, width]);
  return <canvas ref={canvas} width={210} height={297} role="img" aria-label={label} className="page-image" />;
}

/** A page of a PDF that is not among the open files, like a result. A new one takes the place of the last once it is ready. */
export function PdfImage({ file, width, page = 0, onOpen }: { file: InputFile; width: number; page?: number; onOpen?: (summary: PdfSummary, key: string) => void }) {
  const [shown, setShown] = useState("");
  useEffect(() => {
    let alive = true;
    const key = crypto.randomUUID();
    void openFile(key, file.bytes).then((summary) => {
      const { locked, pages } = summary;
      if (alive) onOpen?.(summary, key);
      if (!alive || locked || !pages.length) return void engine().close(key);
      setShown(key);
    }, (error: unknown) => { if (!isUserError(error)) throw error; }); // a damaged file has no picture, and the tool will say why
    return () => { alive = false; };
  }, [file.bytes]);
  // Runs once the picture of the old file has left the page, which would otherwise ask for a closed file.
  useEffect(() => () => { if (shown) void engine().close(shown); }, [shown]);
  return shown ? <PageImage pdf={shown} page={page} width={width} label={`${page ? `Page ${page + 1}` : "First page"} of ${file.name}`} /> : null;
}

/** A picture that browsers do not show, such as the photos of an iPhone: it is turned into a PDF once it comes into view. */
function OtherPicture({ file }: { file: InputFile }) {
  const [pdf, setPdf] = useState<InputFile | null>(null), place = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let alive = true;
    const observer = new IntersectionObserver(async ([entry]) => {
      if (!entry!.isIntersecting) return;
      observer.disconnect();
      await engine().toPdf(file, {}).then(({ bytes }) => { if (alive) setPdf({ name: file.name, bytes }); }, (error: unknown) => { if (!isUserError(error)) throw error; }); // a damaged one keeps its icon
    });
    observer.observe(place.current!);
    return () => { alive = false; observer.disconnect(); };
  }, [file.bytes]);
  return pdf ? <PdfImage file={pdf} width={300} /> : <span ref={place}><Icon file={file} /></span>;
}
const Icon = ({ file }: { file: InputFile }) => <span className="file-icon"><FileIcon aria-hidden /><b>{extension(file.name).slice(1)}</b></span>;

const OTHERS = new Set([".heic", ".heif", ".tif", ".tiff", ".psd"]);
const PICTURES = new Set([".jpg", ".jpeg", ".jfif", ".png", ".webp", ".avif", ".gif", ".bmp", ".svg"]);

/** What a file looks like: its first page, the picture itself, or an icon. */
export function FileImage({ file, pdf }: { file: InputFile; pdf: string | null }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!PICTURES.has(extension(file.name))) return;
    const made = URL.createObjectURL(new Blob([file.bytes as BlobPart], extension(file.name) === ".svg" ? { type: "image/svg+xml" } : {}));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  if (pdf) return <PageImage pdf={pdf} page={0} width={300} label={`First page of ${file.name}`} />;
  if (url) return <img src={url} alt={`Preview of ${file.name}`} />;
  return OTHERS.has(extension(file.name)) ? <OtherPicture file={file} /> : <Icon file={file} />;
}
