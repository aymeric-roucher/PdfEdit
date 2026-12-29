import * as Comlink from "comlink";
import type { Kind } from "./edit-kinds";
import type { Changes, Found, Hidden, PageContent, Told } from "./edit-types";
import { EditDocument } from "./edit-document";
import type { Trace } from "./edit-traces";
import type { BrowserFont, FontInfo } from "./edit-fonts";

const opened = new Map<string, EditDocument>();

function get(key: string): EditDocument {
  const document = opened.get(key);
  if (!document) throw new Error(`No PDF is being edited as ${key}`);
  return document;
}

/** What the editor asks to the engine. */
export const editApi = {
  editOpen(key: string, bytes: Uint8Array): { width: number; height: number }[] {
    const document = new EditDocument(bytes);
    opened.get(key)?.close(); // the same file, with its text recognized
    opened.set(key, document);
    return document.sizes;
  },
  editClose(key: string): void {
    opened.get(key)?.close();
    opened.delete(key);
  },
  editPage: (key: string, page: number): PageContent => get(key).page(page),
  editRender(key: string, page: number, scale: number, hidden: Hidden): ImageBitmap {
    const pixmap = get(key).render(page, scale, hidden), canvas = new OffscreenCanvas(pixmap.getWidth(), pixmap.getHeight()), context = canvas.getContext("2d")!;
    context.putImageData(new ImageData(new Uint8ClampedArray(pixmap.getPixels()), canvas.width, canvas.height), 0, 0);
    pixmap.destroy();
    context.globalCompositeOperation = "destination-over"; // on white paper
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const bitmap = canvas.transferToImageBitmap();
    return Comlink.transfer(bitmap, [bitmap]);
  },
  editPicture: (key: string, page: number, id: string, scale: number): Uint8Array => get(key).picture(page, id, scale),
  editFont: (key: string, id: string, letters: string): Promise<BrowserFont> => get(key).fonts.forBrowser(id, letters),
  editFontInfo: (key: string, id: string): FontInfo => get(key).fonts.info(id),
  editVariant: (key: string, id: string, bold: boolean, italic: boolean): string => get(key).fonts.variant(id, bold, italic),
  editSave: (key: string, changes: Changes, images: Record<string, Uint8Array>, chosen?: string[]): Promise<{ bytes: Uint8Array } & Told> => get(key).save(changes, images, chosen),
  editPlain: (key: string, page: number): string | null => get(key).plain(page),
  editFind: (key: string, page: number, words: string, kinds: Kind[]): Found => get(key).find(page, words, kinds),
  editTraces: (key: string, changes: Changes, images: Record<string, Uint8Array>): Promise<Trace[]> => get(key).traces(changes, images),
};
