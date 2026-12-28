import { createWorker, OEM, PSM, type Line, type Worker } from "tesseract.js";
import { relaxedSimd, simd } from "wasm-feature-detect";
import { engine, runTool } from "../engine/client";
import { skewOf } from "../engine/skew";
import { extension } from "../ui/files";
import type { PlacedWord } from "../engine/text-layer";
import { UserError, type Context, type InputFile, type Op, type Options, type OutputFile, type Result } from "../types";

const DPI = 300;
const LARGEST = 16_000_000; // pixels, for phones
const ENOUGH_TEXT = 50; // letters: with fewer, a page is a scan with a stamped number
const SERVED = "/engines/ocr";
const LOST = "The language could not be downloaded. Check your connection, then try again.";
const TOGETHER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u; // written without spaces

const UNSURE = 70; // out of 100: an upright page is read at about 90, an upside down one at 40

/** The engine made for this browser. */
const engineName = async (): Promise<string> => `tesseract-core${(await relaxedSimd()) ? "-relaxedsimd" : (await simd()) ? "-simd" : ""}-lstm.wasm.js`;

/** Downloads files for the workers, which then find them in the browser. `tell` hears how many bytes came, out of how many. */
async function download(names: string[], tell: (got: number, total: number) => void, signal?: AbortSignal): Promise<void> {
  const ask = async (name: string): Promise<Response> => {
    const response = await fetch(`${SERVED}/${name}`, { signal });
    if (!response.ok) throw new UserError(LOST);
    return response;
  };
  try {
    // The browser gives the bytes unpacked, and does not say how many it received.
    const sizes = (await (await ask("sizes.json")).json()) as Record<string, { size: number; sent: number }>;
    const total = names.reduce((sum, name) => sum + sizes[name]!.sent, 0);
    let got = 0;
    tell(got, total);
    await Promise.all(names.map(async (name) => {
      const { size, sent } = sizes[name]!, reader = (await ask(name)).body!.getReader();
      for (let part = await reader.read(); !part.done; part = await reader.read()) tell(got += (part.value.length / size) * sent, total);
    }));
  } catch (error) {
    throw error instanceof TypeError ? new UserError(LOST, { cause: error }) : error; // the connection was cut
  }
}

/** A reader of text. What goes wrong in it is said through the promise only. */
const start = (language: string, engineFile: string): Promise<Worker> =>
  new Promise((resolve, reject) => {
    createWorker(language, OEM.LSTM_ONLY, { workerPath: `${SERVED}/worker.min.js`, corePath: `${SERVED}/${engineFile}`, langPath: SERVED, workerBlobURL: false, errorHandler: (problem: unknown) => reject(new Error(String(problem))) }).then(resolve, (problem: unknown) => reject(new Error(String(problem))));
  });

/** The same picture turned around its center, on a canvas large enough. */
function turned(picture: HTMLCanvasElement, degrees: number): HTMLCanvasElement {
  const angle = (degrees * Math.PI) / 180, [cosine, sine] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(picture.width * cosine + picture.height * sine);
  canvas.height = Math.round(picture.width * sine + picture.height * cosine);
  const context = canvas.getContext("2d")!;
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = "high";
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate(angle);
  context.drawImage(picture, -picture.width / 2, -picture.height / 2);
  return canvas;
}

function skewOfPicture(picture: HTMLCanvasElement): number {
  const scale = Math.min(1, 1200 / Math.max(picture.width, picture.height));
  const [width, height] = [Math.round(picture.width * scale), Math.round(picture.height * scale)];
  const small = document.createElement("canvas");
  small.width = width;
  small.height = height;
  const context = small.getContext("2d")!;
  context.drawImage(picture, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  return skewOf(Uint8Array.from({ length: width * height }, (_, pixel) => (data[pixel * 4]! * 3 + data[pixel * 4 + 1]! * 6 + data[pixel * 4 + 2]!) / 10), width, height);
}

/** The words of a line, in pixels. Chinese and Japanese are not cut in words: what is side by side stays together, so that it can be searched. */
function wordsOfLine({ words, baseline, rowAttributes }: Line): PlacedWord[] {
  const slope = (baseline.y1 - baseline.y0) / (baseline.x1 - baseline.x0 || 1);
  const size = rowAttributes.rowHeight;
  const placed: PlacedWord[] = [];
  for (const { text, bbox } of words) {
    const last = placed.at(-1);
    if (!text.trim()) continue;
    if (last && TOGETHER.test(last.text.at(-1)!) && TOGETHER.test(text[0]!) && bbox.x0 - last.x - last.width < 0.7 * size) {
      last.text += text;
      last.width = bbox.x1 - last.x;
    } else placed.push({ text, x: bbox.x0, y: baseline.y0 + slope * (bbox.x0 - baseline.x0), angle: (Math.atan(slope) * 180) / Math.PI, width: bbox.x1 - bbox.x0, size });
  }
  return placed;
}

interface Read { words: PlacedWord[]; text: string }

/** Reads a page after a turn, and gives its words where they are on the page as it was. */
async function readTurned(picture: HTMLCanvasElement, quarter: number, reader: Worker, scale: number): Promise<Read & { confidence: number; isSideways: boolean }> {
  const level = quarter ? turned(picture, quarter) : picture;
  const back = quarter - skewOfPicture(level);
  const upright = back ? turned(picture, back) : picture;
  const { data } = await reader.recognize(upright, {}, { blocks: true, text: true });
  const angle = (-back * Math.PI) / 180, [cosine, sine] = [Math.cos(angle), Math.sin(angle)];
  const lines = data.blocks!.flatMap((block) => block.paragraphs).flatMap((paragraph) => paragraph.lines);
  const words = lines.flatMap(wordsOfLine).map((word) => {
    const [x, y] = [word.x - upright.width / 2, word.y - upright.height / 2];
    return { ...word, x: (x * cosine - y * sine + picture.width / 2) / scale, y: (x * sine + y * cosine + picture.height / 2) / scale, angle: word.angle - back, width: word.width / scale, size: word.size / scale };
  });
  const upward = lines.filter(({ baseline: { x0, y0, x1, y1 } }) => Math.abs(y1 - y0) > Math.abs(x1 - x0));
  const count = (some: Line[]) => some.reduce((sum, line) => sum + line.words.length, 0);
  return { words, text: data.text.trim(), confidence: words.length ? data.confidence : 100, isSideways: 2 * count(upward) > count(lines) };
}

/** Reads a page, whichever way it was put in the scanner. Lines that go up or down tell that it lies on its side, and words that make no sense that it is upside down. */
async function read(picture: HTMLCanvasElement, reader: Worker, scale: number): Promise<Read> {
  let best = await readTurned(picture, 0, reader, scale), quarter = 0;
  if (best.isSideways) {
    const other = await readTurned(picture, quarter = 270, reader, scale);
    // Japanese and Chinese can be written from top to bottom on a page that is upright.
    if (other.confidence > best.confidence - 10) best = other;
  }
  if (best.confidence < UNSURE) {
    const other = await readTurned(picture, (quarter + 180) % 360, reader, scale);
    if (other.confidence > best.confidence) best = other;
  }
  return best;
}

async function recognize(files: InputFile[], { language, output, skip }: Options, { progress, signal }: Context, atEnd: (() => unknown)[]): Promise<Result> {
  const never = new AbortController().signal;
  // Pictures become PDFs first.
  const pdfs: InputFile[] = [];
  for (const file of files) pdfs.push(extension(file.name) === ".pdf" ? file : (await runTool("jpg-to-pdf", [file], {}, () => {}, signal ?? never)).files[0]!);

  const viewer = engine();
  const keys = pdfs.map(() => crypto.randomUUID());
  atEnd.push(() => Promise.all(keys.map((key) => viewer.close(key))));
  const jobs: { file: number; page: number; scale: number }[] = [];
  const found: Record<number, Read>[] = pdfs.map(() => ({}));
  let already = 0;
  for (const [file, key] of keys.entries()) {
    signal?.throwIfAborted();
    const { pages } = await viewer.open(key, pdfs[file]!.bytes);
    for (const [page, { width, height }] of pages.entries()) {
      const text = await viewer.text(key, page);
      signal?.throwIfAborted();
      if (skip && text.replace(/\s/g, "").length >= ENOUGH_TEXT) {
        found[file]![page] = { words: [], text: text.trim() };
        already++;
      } else jobs.push({ file, page, scale: Math.min(DPI / 72, Math.sqrt(LARGEST / (width * height))) });
    }
  }
  if (!jobs.length && output === "pdf") throw new UserError("These pages already have text that can be selected. Turn off the last option to read them again.");

  let done = 0, before = 0; // the part of the bar that the download took
  if (jobs.length) {
    const engineFile = await engineName();
    let [got, total] = [0, 0], isSlow = false; // the second time, all is there at once
    const tell = () => {
      if (!isSlow || !total) return;
      before = 0.3 * Math.min(1, got / total);
      progress(before, `Downloading the language, only once: ${(Math.min(got, total) / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB`);
    };
    const slow = setTimeout(() => { isSlow = true; tell(); }, 300);
    await download([engineFile, `${String(language)}.traineddata.gz`], (...counts) => { [got, total] = counts; tell(); }, signal).finally(() => clearTimeout(slow));
    progress(before || 0.01, "Getting ready to read");
    const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 4;
    const count = Math.min(jobs.length, Math.max(1, Math.min(memory > 4 ? 6 : 2, navigator.hardwareConcurrency - 2)));
    const readers = Array.from({ length: count }, () => start(String(language), engineFile));
    // A reader that failed is told below.
    atEnd.push(() => { for (const reader of readers) void reader.then((worker) => worker.terminate(), () => {}); });
    let next = 0;
    await Promise.all(readers.map(async (starting) => {
      const reader = await starting;
      await reader.setParameters({ tessedit_pageseg_mode: PSM.AUTO, preserve_interword_spaces: "1", user_defined_dpi: String(DPI), thresholding_method: "2" });
      for (let job = jobs[next++]; job; job = jobs[next++]) {
        signal?.throwIfAborted();
        const bitmap = await viewer.render(keys[job.file]!, job.page, job.scale);
        const picture = document.createElement("canvas");
        picture.width = bitmap.width;
        picture.height = bitmap.height;
        picture.getContext("2d")!.drawImage(bitmap, 0, 0);
        bitmap.close();
        found[job.file]![job.page] = await read(picture, reader, job.scale);
        done++;
        progress(Math.max(0.01, before + ((1 - before) * done) / (jobs.length + 1)), `${done} of ${jobs.length} page${jobs.length > 1 ? "s" : ""} read`);
      }
    }));
  }

  const made: OutputFile[] = [];
  for (const [index, pdf] of pdfs.entries()) {
    const base = files[index]!.name.replace(/\.[^.]+$/, "");
    const pages = Object.entries(found[index]!); // in the order of the pages
    if (output === "text") {
      made.push({ name: `${base}.txt`, bytes: new TextEncoder().encode(pages.map(([, { text }]) => text).join("\n\n")), type: "text/plain" });
      continue;
    }
    const words = Object.fromEntries(pages.map(([page, read]) => [page, read.words]).filter(([, list]) => list!.length));
    const layered = await runTool("ocr-layer", [pdf, { name: "words.json", bytes: new TextEncoder().encode(JSON.stringify(words)) }], {}, () => {}, signal ?? never);
    made.push({ ...layered.files[0]!, name: `${base}-searchable.pdf` });
  }
  const recognized = found.reduce((sum, pages) => sum + Object.values(pages).reduce((total, { words }) => total + words.length, 0), 0);
  const notes = [jobs.length && !recognized ? "No text was found. Check the language, and that the scan is sharp." : `${recognized} words recognized. Some letters can be wrong, so check what matters.`];
  if (already) notes.push(`${already} page${already > 1 ? "s" : ""} already had text and stayed as they were.`);
  return { files: made, notes };
}

export const ocr: Op = (files, options, context) => {
  const atEnd: (() => unknown)[] = [];
  const stopped = new Promise<never>((_, reject) => context.signal?.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError"))));
  return Promise.race([recognize(files, options, context, atEnd), stopped]).finally(() => { for (const end of atEnd) void end(); });
};
