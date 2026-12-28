import { createWorker, OEM, PSM, type Line, type Worker } from "tesseract.js";
import { engine, runTool } from "../engine/client";
import { skewOf } from "../engine/skew";
import { extension } from "../ui/files";
import type { PlacedWord } from "../engine/text-layer";
import { UserError, type InputFile, type Op, type OutputFile } from "../types";

const DPI = 300;
const LARGEST = 16_000_000; // pixels, for phones
const ENOUGH_TEXT = 50; // letters: with fewer, a page is a scan with a stamped number
const SERVED = `/engines/ocr`;
const TOGETHER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u; // written without spaces

const start = (language: string, mode: OEM, legacy: boolean): Promise<Worker> =>
  createWorker(language, mode, { workerPath: `${SERVED}/worker.min.js`, corePath: SERVED, langPath: SERVED, workerBlobURL: false, legacyCore: legacy, legacyLang: legacy });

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

/** Put a page upright, read it, and give its words where they are on the page as it was. */
async function read(picture: HTMLCanvasElement, reader: Worker, compass: Worker, scale: number): Promise<Read> {
  // The angle to undo is a quarter turn, that the engine tells, and a small one, that it does not.
  const { orientation_degrees, orientation_confidence } = (await compass.detect(picture)).data;
  const quarter = orientation_confidence && orientation_confidence > 1 ? orientation_degrees! : 0;
  const level = quarter ? turned(picture, quarter) : picture;
  const skew = skewOfPicture(level);
  const upright = quarter || skew ? turned(picture, quarter - skew) : picture;
  const { data } = await reader.recognize(upright, {}, { blocks: true, text: true });
  const back = quarter - skew, angle = (-back * Math.PI) / 180, [cosine, sine] = [Math.cos(angle), Math.sin(angle)];
  const words = data.blocks!.flatMap((block) => block.paragraphs).flatMap((paragraph) => paragraph.lines).flatMap(wordsOfLine).map((word) => {
    const [x, y] = [word.x - upright.width / 2, word.y - upright.height / 2];
    return { ...word, x: (x * cosine - y * sine + picture.width / 2) / scale, y: (x * sine + y * cosine + picture.height / 2) / scale, angle: word.angle - back, width: word.width / scale, size: word.size / scale };
  });
  return { words, text: data.text.trim() };
}

export const ocr: Op = async (files, { language, output, skip }, { progress, signal }) => {
  const never = new AbortController().signal;
  // Pictures become PDFs first.
  const pdfs: InputFile[] = [];
  for (const file of files) pdfs.push(extension(file.name) === ".pdf" ? file : (await runTool("jpg-to-pdf", [file], {}, () => {}, signal ?? never)).files[0]!);

  const viewer = engine();
  const keys = pdfs.map(() => crypto.randomUUID());
  const jobs: { file: number; page: number; scale: number }[] = [];
  const found: Record<number, Read>[] = pdfs.map(() => ({}));
  let already = 0;
  for (const [file, key] of keys.entries()) {
    const { pages } = await viewer.open(key, pdfs[file]!.bytes);
    for (const [page, { width, height }] of pages.entries()) {
      const text = await viewer.text(key, page);
      if (skip && text.replace(/\s/g, "").length >= ENOUGH_TEXT) {
        found[file]![page] = { words: [], text: text.trim() };
        already++;
      } else jobs.push({ file, page, scale: Math.min(DPI / 72, Math.sqrt(LARGEST / (width * height))) });
    }
  }
  const close = () => Promise.all(keys.map((key) => viewer.close(key)));
  if (!jobs.length && output === "pdf") {
    await close();
    throw new UserError("These pages already have text that can be selected. Turn off the last option to read them again.");
  }

  progress(0.01, "Loading the language");
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 4;
  const count = Math.min(jobs.length, Math.max(1, Math.min(memory > 4 ? 6 : 2, navigator.hardwareConcurrency - 2)));
  const workers = await Promise.all([...Array.from({ length: count }, () => start(String(language), OEM.LSTM_ONLY, false)), ...(count ? [start("osd", OEM.TESSERACT_ONLY, true)] : [])]);
  const compass = workers.at(-1)!;
  const stop = () => Promise.all(workers.map((worker) => worker.terminate()));
  const stopped = new Promise<never>((_, reject) => signal?.addEventListener("abort", () => { void stop(); reject(new DOMException("Stopped", "AbortError")); }));
  let next = 0, done = 0;
  const work = async (reader: Worker): Promise<void> => {
    await reader.setParameters({ tessedit_pageseg_mode: PSM.AUTO, preserve_interword_spaces: "1", user_defined_dpi: String(DPI), thresholding_method: "2" });
    for (let job = jobs[next++]; job; job = jobs[next++]) {
      const bitmap = await viewer.render(keys[job.file]!, job.page, job.scale);
      const picture = document.createElement("canvas");
      picture.width = bitmap.width;
      picture.height = bitmap.height;
      picture.getContext("2d")!.drawImage(bitmap, 0, 0);
      bitmap.close();
      found[job.file]![job.page] = await read(picture, reader, compass, job.scale);
      done++;
      progress(done / (jobs.length + 1), `${done} of ${jobs.length} page${jobs.length > 1 ? "s" : ""} read`);
    }
  };
  await Promise.race([Promise.all(workers.slice(0, count).map(work)), stopped]);
  await Promise.all([stop(), close()]);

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
};
