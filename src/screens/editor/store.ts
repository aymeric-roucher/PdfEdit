import type * as Comlink from "comlink";
import type { EngineApi } from "../../engine/api";
import { contains, countLines, extentOf, keptLines, redactionOver, replacedLines, STAMP_HEIGHT, textOf, touches, type Box, type Changes, type Corners, type EditorObject, type FieldObject, type FieldType, type Found, type Hidden, type HiddenLetter, type InkObject, type Objects, type PageChanges, type PageContent, type PictureObject, type RedactObject, type Style, type TextBlock, type Told } from "../../engine/edit-types";
import { coveredIn, editOf, laidOver, lettersIn, withField, withText, type Edit } from "../../engine/edit-follow";
import { coveredBy } from "../../engine/edit-shown";
import { isUserError, runTool } from "../../engine/client";
import { UserError } from "../../types";
import { known } from "../../ui/Boundary";
import { asTold, say } from "../../ui/live";
import type { Kind } from "../../engine/edit-kinds";
import type { Trace } from "../../engine/edit-traces";
import { canResize, frameOf, keepsShape, lettersOf, move, reframe } from "./objects";
import { follow, FontShelf, layOutNow, mainStyle, naturalWidth, restyle, spansOf, wordsOf, type TextBoxElement } from "./text";

export type ToolName =
  | "edit" | "fill" | "text" | "image" | "sign" | "pen" | "highlight" | "underline" | "strike" | "rectangle" | "ellipse" | "line" | "arrow" | "cover"
  | "check" | "cross" | "dot" | "date" | "note" | "stamp" | "link" | "redact" | "redact-text" | "place" | `form-${Exclude<FieldType, "button">}`;

export interface Place {
  page: number;
  id: string;
}
/** The name of an object in the whole file: its id alone starts again on each page. */
export const nameOfPlace = (place: Place | null): string => (place ? `${place.page} ${place.id}` : "");

export interface Picture {
  bytes: Uint8Array;
  url: string;
  width: number;
  height: number;
}

export type Panel = "" | "sign" | "find" | "redact-find" | "more" | "style";

const STANDARD: Style = { font: "site:LiberationSans-Regular", name: "Arial", size: 14, color: "#0f1420", opacity: 1, rise: 0, spacing: 0, stroke: 0, underline: null, link: "" };

/** What one does on a form: these tools stay in the bar together. "fill" writes where one clicks, and fills the fields. */
export const FILLING: ToolName[] = ["fill", "check", "cross", "dot", "date", "sign"];

/** A font that did not arrive: what to say while it is true, and how to ask for it again. */
interface Late { text: string; isTrue: () => boolean; again: () => Promise<void> }

/** The document being edited: its changes, what is selected, and the tool in hand. */
export class Editor {
  changes: Changes = { pages: {}, values: {} };
  private past: Changes[] = [];
  private future: Changes[] = [];
  private merging = { key: "", time: 0 };
  savedAs: Changes = this.changes;
  tool: ToolName = "edit";
  filling = false; // a form is being filled
  panel: Panel = "";
  selected: Place | null = null;
  typing: Place | null = null;
  range: [number, number] | null = null; // the characters selected in the text being typed
  zoom = 1; // pixels in a point
  page = 0; // the one in the middle of the screen
  message = "";
  keys = false; // the keyboard is in use, not a mouse or a finger
  aim: { page: number; last: boolean } | null = null; // the page whose first or last field takes the focus once it is ready
  pending: ((x: number, y: number, page: number) => EditorObject) | null = null; // what the next click places
  signing: Place | null = null; // the field that waits for a signature
  look = { ink: "#1f4e8c", marker: "#ffd84d", shape: "#c0392b", fill: "", width: 2, stamp: "APPROVED", text: STANDARD, note: "#ffd84d" };
  readonly pictures: Record<string, Picture> = {};
  readonly contents = new Map<number, PageContent>();
  readonly boxes = new Map<string, TextBoxElement>(); // the texts on screen, by nameOfPlace
  readonly fonts: FontShelf;
  unread: Pick<Told, "warnings" | "quiet"> = { warnings: [], quiet: [] }; // what the last search could not read, told again once the file is saved
  readonly told = new Set<string>(); // the fonts whose missing letters the person knows about
  private readonly loading = new Map<number, Promise<PageContent>>();
  private readonly waiting = new Set<Promise<void>>();
  private readonly kept = new Map<string, { place: Place; problem: string }>(); // the texts whose new font did not arrive, by nameOfPlace
  private readonly late = new Map<string, Late>(); // the pages and the texts that wait for a font
  isClosed = false;
  private readonly plain = new Map<number, string | null>(); // the letters of the pages that were searched
  private readonly listeners = new Set<() => void>();
  dragging = false; // an object follows the pointer: nothing else moves the view
  readonly signatures = new Set<string>(); // the objects that sign
  reading: { fraction: number; label: string; stop: AbortController } | null = null; // the text recognition at work
  isRead = false; // it was done
  private savedBytes: Uint8Array;
  visible: (page: number) => Box = () => ({ x: 0, y: 0, w: 0, h: 0 }); // the part of a page that is on the screen
  version = 0;

  constructor(readonly key: string, readonly name: string, private bytes: Uint8Array, readonly sizes: { width: number; height: number }[], readonly engine: Comlink.Remote<EngineApi>) {
    this.fonts = new FontShelf(key, engine);
    this.savedBytes = bytes;
  }

  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };

  notify(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  set(change: Partial<Pick<Editor, "tool" | "panel" | "selected" | "typing" | "range" | "zoom" | "page" | "message" | "pending" | "keys" | "aim" | "reading">>): void {
    Object.assign(this, change);
    this.notify();
  }

  setLook(change: Partial<Editor["look"]>): void {
    this.look = { ...this.look, ...change };
    this.notify();
  }

  choose(tool: ToolName): void {
    (document.activeElement as HTMLElement | null)?.blur();
    this.filling = tool === "fill" || (this.filling && (tool === "edit" || FILLING.includes(tool)));
    this.set({ tool, pending: null, selected: null, message: "", panel: tool === "sign" ? "sign" : ["more", "sign", "style"].includes(this.panel) ? "" : this.panel });
  }

  // Pages

  load(page: number): Promise<PageContent> {
    if (!this.loading.has(page)) this.loading.set(page, this.engine.editPage(this.key, page).then((content) => { this.contents.set(page, content); if (page === this.page) this.notify(); /* the bar says what this page is */ return content; }));
    return this.loading.get(page)!;
  }

  /** The objects of a page as they are now: the ones that did not change, then the others in the order of their changes. */
  objects(page: number, changes = this.changes): Objects {
    const before = this.contents.get(page)?.objects ?? {}, after = changes.pages[page] ?? {};
    return Object.fromEntries([...Object.entries(before).filter(([id]) => !(id in after)), ...Object.entries(after)].filter((entry): entry is [string, EditorObject] => entry[1] !== null));
  }

  object(place: Place | null): EditorObject | undefined {
    if (!place) return undefined;
    const changed = this.changes.pages[place.page]?.[place.id];
    return changed === undefined ? this.contents.get(place.page)?.objects[place.id] : (changed ?? undefined);
  }

  original({ page, id }: Place): EditorObject | undefined {
    return this.contents.get(page)?.objects[id];
  }

  texts(page: number): [string, TextBlock][] {
    return Object.entries(this.objects(page)).filter((entry): entry is [string, TextBlock] => entry[1].kind === "text");
  }

  /** The letters of a page that can be marked: the ones of its texts, and the ones that text recognition wrote over a scan. */
  letters(page: number, texts = this.texts(page)): HiddenLetter[] {
    return [...lettersOf(texts), ...(this.contents.get(page)?.hidden ?? [])];
  }

  /** Whether a page is a picture, as a scanner makes them, with less text than a stamped number. */
  isScan(page: number): boolean {
    const { width, height } = this.sizes[page]!, all = Object.values(this.contents.get(page)?.objects ?? {});
    const letters = all.reduce((sum, object) => sum + (object.kind === "text" ? textOf(object).length : 0), 0), covered = all.reduce((sum, object) => sum + (object.kind === "picture" ? object.box.w * object.box.h : 0), 0);
    return letters < 50 && covered > 0.7 * width * height;
  }

  /** The lines that text recognition wrote over a page. */
  readLines(page: number): HiddenLetter[][] {
    return [...Map.groupBy(this.contents.get(page)?.hidden ?? [], ({ line }) => line).values()].filter((line) => line.some(({ text }) => text.trim()));
  }

  /** Read the pages that are pictures. Their words then lie under them, and the changes made before stay. */
  async recognize(language: string): Promise<void> {
    const stop = new AbortController(), tell = (fraction: number, label = "Getting ready to read") => { if (!stop.signal.aborted) this.set({ reading: { fraction, label, stop } }); };
    tell(0);
    say("Recognizing the text");
    const result = await runTool("ocr-pdf", [{ name: this.name, bytes: this.bytes }], { language, output: "pdf", skip: true }, tell, stop.signal).catch((error: Error) => {
      if (stop.signal.aborted) return null;
      const words = known(error);
      this.set({ reading: null, message: words ?? `Something went wrong: ${error.message}` });
      if (words === null) throw asTold(error);
      return null;
    });
    if (stop.signal.aborted) this.set({ reading: null, message: "Stopped" });
    if (!result || stop.signal.aborted) return;
    const [made] = result.files, pages = [...this.loading.keys()];
    await this.engine.editOpen(this.key, made!.bytes);
    this.bytes = made!.bytes;
    this.isRead = true;
    this.loading.clear();
    this.plain.clear();
    for (const page of pages) await this.load(page); // in the same order, which names the fonts
    this.set({ reading: null, message: result.notes!.join(" ") });
  }

  value(name: string, page: number): string {
    return this.changes.values[name] ?? this.contents.get(page)?.values[name] ?? "";
  }

  /** What the image of a page leaves out, because it is drawn over it. */
  hidden(page: number): Hidden {
    const hidden: Hidden = { objects: [], lines: {} }, content = this.contents.get(page), changes = this.changes.pages[page] ?? {};
    if (!content) return hidden;
    for (const [id, after] of Object.entries(changes)) {
      const before = content.objects[id];
      if (!before || before.kind === "link" || before === after || (before.kind === "annotation" && after)) continue;
      if (before.kind === "text" && after?.kind === "text") hidden.lines[id] = replacedLines(before, after);
      else hidden.objects.push(id);
    }
    if (this.typing?.page === page && content.objects[this.typing.id]) { delete hidden.lines[this.typing.id]; if (!hidden.objects.includes(this.typing.id)) hidden.objects.push(this.typing.id); }
    for (const [id, object] of Object.entries(content.objects)) if (object.kind === "field" && object.name in this.changes.values && !hidden.objects.includes(id)) hidden.objects.push(id);
    return hidden;
  }

  // Changes

  get count(): number {
    const pages = Object.entries(this.changes.pages).map(([page, objects]) => {
      const before = this.contents.get(Number(page))?.objects ?? {}, texts = Object.keys(objects).some((id) => before[id]?.kind === "text");
      return Object.entries(objects).filter(([id, after]) => { // a link that followed its text is not one more change
        const link = before[id];
        return link?.kind !== "link" || (after?.kind === "link" ? after.url !== link.url || after.page !== link.page : !texts);
      }).length;
    });
    return pages.reduce((sum, count) => sum + count, 0) + Object.keys(this.changes.values).length;
  }
  get unsaved(): boolean {
    return this.bytes !== this.savedBytes || this.changes !== this.savedAs && (Object.values(this.changes.pages).some((page) => Object.keys(page).length > 0) || Object.keys(this.changes.values).length > 0);
  }
  get canUndo(): boolean { return this.past.length > 0; }
  get canRedo(): boolean { return this.future.length > 0; }

  /** Change objects. Changes with the same key, close in time, are undone together. */
  commit(pages: Record<number, PageChanges>, values: Record<string, string> = {}, merge = ""): void {
    this.record(this.applied(this.changes, pages, values, this.goesOn(merge)), merge);
  }

  /** Whether a change is a part of the last one. */
  private goesOn(merge: string): boolean { return merge !== "" && merge === this.merging.key && Date.now() - this.merging.time < 1500; }

  private record(changes: Changes, merge: string): void {
    const now = Date.now(), merged = this.goesOn(merge);
    if (!merged) this.past.push(this.changes);
    if (!merged || this.merging.time !== Infinity) this.merging = { key: merge, time: now }; // a new text is undone whole
    if (merge.includes("drag")) this.message = ""; // the person knows how to move it
    this.future = [];
    this.changes = changes;
    this.notify();
  }

  /** `isPart`: of the last change, whose places in between do not count. */
  private applied(changes: Changes, pages: Record<number, PageChanges>, values: Record<string, string> = {}, isPart = false): Changes {
    const next = { pages: { ...changes.pages }, values: { ...changes.values, ...values } };
    for (const [page, objects] of Object.entries(pages)) {
      const all: PageChanges = { ...next.pages[Number(page)], ...objects }, before = this.contents.get(Number(page))?.objects ?? {};
      for (const [id, object] of Object.entries(all)) if (object === before[id] || (object === null && !before[id])) delete all[id]; // as it was, or it never was in the PDF
      next.pages[Number(page)] = all;
      for (const [id, zone] of Object.entries(objects)) { // a zone remembers what it hides each time it is laid, but not the picture behind words that it follows
        const last = changes.pages[Number(page)]?.[id], areas = last?.kind === "redact" ? last.areas : null;
        if (zone?.kind === "redact" && !zone.texts.length && zone.areas !== areas) all[id] = { ...zone, pictures: [...zone.pictures.filter((one) => !isPart || one.areas !== areas), ...coveredBy(Number(page), this.objects(Number(page), next), zone.areas)] };
      }
    }
    return next;
  }

  /** `edits` are what changed in the words of a text. */
  change({ page, id }: Place, object: EditorObject | null, merge = "", edits: Edit[] = []): void {
    const before = this.object({ page, id }), objects = this.objects(page), key = merge && (merge.startsWith("drag") ? merge : `${page} ${merge}`), isLaid = !this.goesOn(key);
    const others = before?.kind === "text" && (object === null || object.kind === "text") ? withText(objects, id, before, object, edits, isLaid) : before?.kind === "field" ? (isLaid ? withField(objects, before, this.value(before.name, page)) : {}) : {};
    this.commit({ [page]: { [id]: object, ...others } }, {}, key);
  }

  /** Whether an object can go to another page. What belongs to a page of the PDF, like its fields, links and comments, stays there. */
  canCross(place: Place): boolean {
    const object = this.original(place);
    return !object || object.kind === "text" || (object.kind === "picture" && this.pictures[`${place.page} ${place.id}`] !== undefined);
  }

  /** Take an object to another page, as a part of a gesture. `object` is as it will be there. */
  cross(from: Place, page: number, object: EditorObject, merge: string): Place {
    const to = { page, id: this.original(from) ? crypto.randomUUID() : from.id }, before = this.object(from)!, objects = this.objects(from.page), others = before.kind === "text" ? withText(objects, from.id, before, null, [], !this.goesOn(merge)) : {}, brought: PageChanges = { [to.id]: object };
    for (const [id, zone] of Object.entries(objects)) if (zone.kind === "redact" && zone.texts.some((part) => part.id === from.id)) { // the bar goes with its words
      const own = zone.texts.filter((part) => part.id === from.id).map((part) => ({ ...part, id: to.id })), isWhole = own.length === zone.texts.length;
      if (isWhole) others[id] = null;
      brought[isWhole ? id : crypto.randomUUID()] = laidOver(zone, own, { [to.id]: object });
    }
    this.commit({ [from.page]: { [from.id]: null, ...others }, [page]: brought }, {}, merge);
    this.set({ selected: to });
    return to;
  }

  add(page: number, object: EditorObject): Place {
    const place = { page, id: crypto.randomUUID() };
    this.commit({ [page]: { [place.id]: object.kind === "redact" ? this.held(page, object) : object } });
    return place;
  }

  /** A zone over words that were chosen follows them. The words of a scan do not move. It has to stay over the words that it really covers, which can be longer than the ones that were searched. */
  held(page: number, zone: RedactObject): RedactObject {
    const { areas, term } = zone, scanned = (this.contents.get(page)?.hidden ?? []).filter(({ box: { x, y, w, h } }) => areas.some((area) => contains(area, x + w / 2, y + h / 2)));
    if (!term) return zone;
    if (scanned.length) return { ...zone, under: scanned.map(({ text }) => text).join("") };
    const texts = this.texts(page).flatMap(([id, block]) => coveredIn(id, block, areas));
    return { ...zone, texts, under: laidOver(zone, texts, this.objects(page)).under };
  }

  /** A text where nothing was written goes away. If it was just added, undo does not bring it back. */
  leaveEmpty(place: Place): void {
    const before = this.past.at(-1);
    if (before && !before.pages[place.page]?.[place.id] && !this.original(place)) { this.changes = this.past.pop()!; this.merging.key = ""; }
    else this.change(place, null, `type ${place.id}`);
    this.set({ selected: null });
  }

  private travel(from: Changes[], to: Changes[]): void {
    const changes = from.pop();
    if (!changes) return;
    to.push(this.changes);
    this.changes = changes;
    this.merging.key = "";
    this.message = "";
    if (this.selected && !this.object(this.selected)) this.selected = null;
    if (this.typing && !this.object(this.typing)) this.typing = null;
    this.notify();
  }
  undo(): void {
    const { typing } = this, block = this.object(typing);
    if (block?.kind === "text" && !this.original(typing!) && !block.spans?.some(({ text }) => text.trim())) { this.typing = null; this.leaveEmpty(typing!); } // nothing was written there
    this.travel(this.past, this.future);
  }
  redo(): void { this.travel(this.future, this.past); }

  // The selected object

  remove(): void {
    if (!this.selected) return;
    this.change(this.selected, null);
    this.set({ selected: null, typing: null });
  }

  nudge(dx: number, dy: number): void {
    const object = this.object(this.selected);
    if (object) this.change(this.selected!, move(object, dx, dy), `move ${this.selected!.id}`);
  }

  /** Make the selected object larger or smaller. The ones without a size move. */
  grow(dx: number, dy: number): void {
    const object = this.object(this.selected);
    if (!object) return;
    if (object.kind !== "text" && !canResize(object)) { this.nudge(2 * dx, 2 * dy); return; }
    const frame = frameOf(object), least = object.kind === "shape" ? 1 : 6;
    let w = Math.max(least, frame.w + dx), h = Math.max(least, frame.h + dy);
    if (keepsShape(object)) { w = Math.max(least, frame.w + dx + dy); h = (w * frame.h) / frame.w; }
    this.change(this.selected!, reframe(object, { ...frame, w, h }), `size ${this.selected!.id}`);
  }

  copy(): void {
    const object = this.object(this.selected);
    if (object) copied = { object: this.free(object, this.selected!), editor: this };
  }

  /** The same object, that does not depend on what is in the PDF. */
  free(object: EditorObject, { page, id }: Place): EditorObject {
    if (object.kind === "picture" && !object.image) return { ...object, image: `${page} ${id}` };
    if (object.kind === "text") return { ...object, spans: spansOf(this.fonts, object).map((span) => ({ ...span, style: { ...span.style, link: "" } })), fragments: object.fragments.map((fragment) => ({ ...fragment, style: { ...fragment.style, link: "" } })) };
    if (object.kind === "field") return object.type === "radio" ? { ...object, choice: this.freeName(object.choice) } : { ...object, name: this.freeName(object.name) };
    return object.kind === "redact" ? { ...object, pictures: [] } : object;
  }

  paste(): Promise<void> {
    return this.during(async () => {
      if (!copied) return;
      const { editor } = copied, own = copied.object, object = own.kind === "picture" && editor !== this ? { ...own, image: `${editor.key} ${own.image}` } : own; // each file has a first picture on its first page
      if (own.kind === "picture" && object.kind === "picture" && !this.pictures[object.image]) {
        const known = editor.pictures[own.image], [page, id] = own.image.split(" ");
        if (known) this.pictures[object.image] = known;
        else await this.keepPicture(object.image, await editor.engine.editPicture(editor.key, Number(page), id!, 3));
      }
      const { width, height } = this.sizes[this.page]!, frame = frameOf(object), inside = frame.x + 12 < width && frame.y + 12 < height;
      const place = { page: this.page, id: crypto.randomUUID() }, made = this.free(move(object, inside ? 12 : 0, inside ? 12 : 0), { page: this.page, id: "" }), copies = { [place.page]: { [place.id]: made.kind === "redact" ? this.held(this.page, made) : made } };
      this.commit(copies);
      copied = { object: made, editor: this };
      this.set({ selected: place, typing: null, tool: "edit" });
    });
  }

  async duplicate(): Promise<void> {
    this.copy();
    await this.paste();
  }

  toEveryPage(): Promise<void> {
    return this.during(async () => {
      const place = this.selected!, { page, id } = place, name = `${page} ${id}`, before = this.object(place);
      if (before?.kind === "picture" && !before.image && !this.pictures[name]) await this.keepPicture(name, await this.engine.editPicture(this.key, page, id, 3));
      const now = this.object(place);
      if (!now) return; // removed meanwhile
      const object = this.free(now, place), { width, height } = this.sizes[page]!, frame = frameOf(object);
      const copies: Record<number, PageChanges> = {};
      this.sizes.forEach((size, other) => { if (other !== page) copies[other] = { [crypto.randomUUID()]: reframe(object, { ...frame, x: (frame.x * size.width) / width, y: (frame.y * size.height) / height }) }; });
      this.commit(copies);
      this.set({ message: `Added to the ${this.sizes.length - 1} other page${this.sizes.length > 2 ? "s" : ""}.` });
    });
  }

  // Pictures

  async keepPicture(name: string, bytes: Uint8Array): Promise<Picture> {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart])), image = new Image();
    image.src = url;
    await image.decode().catch((error: DOMException) => { URL.revokeObjectURL(url); throw unreadable(error); });
    return (this.pictures[name] = { bytes, url, width: image.naturalWidth, height: image.naturalHeight });
  }

  /** The place of something new on what one sees of a page: the closest to the middle that covers nothing, or the middle. */
  private freePlace(page: number, w: number, h: number): Box {
    const { x, y, w: wide, h: high } = this.visible(page), taken = Object.values(this.objects(page)).map(frameOf).filter((box) => box.w * box.h < 0.7 * wide * high), middle = { x: x + (wide - w) / 2, y: y + (high - h) / 2, w, h };
    const steps = Array.from({ length: 21 }, (_, step) => step / 20), places = steps.flatMap((down) => steps.map((across): Box => ({ x: x + across * (wide - w), y: y + down * (high - h), w, h })));
    const far = (box: Box) => Math.hypot(box.x - middle.x, box.y - middle.y);
    return places.filter((box) => !taken.some((other) => touches(box, other))).sort((a, b) => far(a) - far(b))[0] ?? middle;
  }

  /** Put a picture on what one sees of a page, or where it was dropped. */
  addPicture(file: Blob, page = this.page, at?: [number, number]): Promise<void> {
    return this.during(async () => {
      const name = crypto.randomUUID(), { width, height } = await this.keepPicture(name, await asPicture(file)), size = this.sizes[page]!, seen = this.visible(page);
      const scale = Math.min((0.3 * size.width) / width, (0.25 * size.height) / height, (0.6 * seen.w) / width, (0.6 * seen.h) / height, 0.75), w = width * scale, h = height * scale;
      const place = this.add(page, { kind: "picture", box: at ? { x: at[0] - w / 2, y: at[1] - h / 2, w, h } : this.freePlace(page, w, h), image: name });
      this.set({ selected: place, tool: "edit" });
    });
  }

  replacePicture(file: Blob): Promise<void> {
    return this.during(async () => {
      const place = this.selected!, name = crypto.randomUUID(), { width, height } = await this.keepPicture(name, await asPicture(file)), old = this.object(place);
      if (old?.kind !== "picture") return; // removed meanwhile
      const { box } = old, scale = Math.min(box.w / width, box.h / height), w = width * scale, h = height * scale; // inside the place of the old one
      this.change(place, { kind: "picture", image: name, box: { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h } });
    });
  }

  // Texts

  startText(page: number, x: number, y: number, words = "", style = this.look.text): Place { // the font of the words is there
    const block: TextBlock = {
      kind: "text", left: x, right: this.sizes[page]!.width - 12, baseline: y + 0.35 * style.size, leading: 1.25 * style.size, indent: 0, angle: 0, align: "left", wraps: false,
      fragments: [], endings: [""], spans: [{ text: words, style, stretch: 0 }], background: "", locked: false,
    };
    const place = this.add(page, words ? layOutNow(this.fonts, block) : block);
    if (!words) this.merging = { key: `${page} type ${place.id}`, time: Infinity };
    return place;
  }

  /** What was typed in a text on screen. */
  typed(place: Place, element: TextBoxElement): void {
    const edit = editOf(textOf(element.block), element.spans().map(({ text }) => text).join(""), element.selection());
    this.change(place, this.read(place, element), `type ${place.id}`, [edit]);
  }

  private read(place: Place, element: TextBoxElement): TextBlock {
    return (element.block = this.orOriginal(place, { ...element.block, spans: element.spans(), fragments: element.measure(this.zoom) }));
  }

  private orOriginal(place: Place, block: TextBlock): TextBlock {
    const original = this.original(place);
    return original?.kind === "text" && block.baseline === original.baseline && textOf(block) === textOf(original) && keptLines(original, block).size === countLines(original) ? original : block;
  }

  /** The font of a text came after its letters: they have other places, and those that no font has go away. It is not one more step to undo, even if another text was typed since. */
  settle(place: Place, element: TextBoxElement, none: Set<string>): void {
    const before = this.object(place), { page, id } = place;
    if (before?.kind !== "text" || !before.spans) return;
    let after: TextBlock;
    if (element.block === before && element.box.isConnected) { element.remove(none); after = this.read(place, element); }
    else after = this.orOriginal(place, layOutNow(this.fonts, { ...before, spans: before.spans.map((span) => ({ ...span, text: [...span.text].filter((letter) => !none.has(letter)).join("") })) }));
    const gone = lettersIn(textOf(before)).flatMap((letter, at): Edit[] => (none.has(letter) ? [{ at, removed: 1, added: 0, joined: 0 }] : [])).reverse(); // the places before each one stay
    const swap = (changes: Changes): Changes => (changes.pages[page]?.[id] === before ? this.applied(changes, { [page]: { [id]: after, ...withText(this.objects(page, changes), id, before, after, gone, true) } }) : changes);
    this.past = this.past.map(swap);
    this.future = this.future.map(swap);
    this.changes = swap(this.changes);
    this.notify();
  }

  /** A change that waits for a font, a picture or the engine. */
  async during(work: () => Promise<void>): Promise<void> {
    const change = work().catch((error: Error) => {
      if (this.isClosed) return; // nobody waits for it any more
      if (!isUserError(error)) throw error;
      this.set({ message: error.message });
    }), end = () => { this.waiting.delete(change); };
    this.waiting.add(change);
    change.then(end, end);
    await change;
  }

  /** Get the fonts of a page. While one does not come, the person is told, and it is asked for again by `retry`. */
  async waitFor(page: number, work: () => Promise<void>): Promise<void> {
    const key = `page ${page}`, change = this.during(() => work().then(() => this.isThere(key), (error: Error) => {
      if (!isUserError(error)) throw error;
      this.setLate(key, { text: error.message, isTrue: () => true, again: () => this.waitFor(page, work) });
    }));
    const slow = setTimeout(() => { if (!this.isLate(key)) this.setLate(key, { text: `The font of page ${page + 1} is on its way. Its texts can be changed once it is there.`, isTrue: () => true, again: () => change }); }, 1500);
    await change.finally(() => clearTimeout(slow));
  }
  setLate(key: string, late: Late): void {
    if (this.isClosed) return;
    this.late.set(key, late);
    this.notify();
  }
  isThere(key: string): void { if (this.late.delete(key)) this.notify(); }
  isLate(key: string): boolean { return this.late.has(key); }
  /** Ask again for the fonts that did not arrive. */
  async retry(): Promise<void> { await Promise.all([...this.late.values()].map(({ again }) => again())); }

  /** What the person is told now: the last thing that happened, then what is still true. */
  get notice(): string { return [...new Set([this.message, ...[...this.late.values()].filter(({ isTrue }) => isTrue()).map(({ text }) => text)])].filter(Boolean).join(" "); }
  closeNotice(): void {
    this.late.forEach((late) => { late.text = ""; }); // still asked for again
    this.set({ message: "" });
  }

  /** Once every change is in. One that fails tells it where it was asked. */
  private async settled(): Promise<void> { while (this.waiting.size) await Promise.allSettled(this.waiting); }

  /** Change some texts in one step, once their fonts are there. Each wait is followed by another reading: what is typed meanwhile stays. `change` can also ask for a wait. */
  rework(places: Place[], change: (block: TextBlock, place: Place) => TextBlock | Promise<unknown>, edits: (place: Place) => Edit[] = () => []): Promise<void> {
    return this.during(async () => {
      for (;;) {
        const texts = places.flatMap((place) => { const block = this.object(place); return block?.kind === "text" ? [{ place, block }] : []; }), blocks = texts.map(({ block }) => block);
        if (!this.fonts.hasAll(blocks)) { await this.fonts.loadFor(blocks); continue; }
        const made = texts.map(({ block, place }) => change(block, place)), waits = made.filter((one) => one instanceof Promise), next = made.filter((one): one is TextBlock => !(one instanceof Promise));
        if (waits.length) { await Promise.all(waits); continue; }
        if (!this.fonts.hasAll(next)) {
          await this.fonts.loadFor(next).catch((error: Error) => {
            if (isUserError(error)) for (const { place } of texts) this.kept.set(nameOfPlace(place), { place, problem: error.message.replace(/\..*/, "") });
            throw error;
          });
          continue;
        }
        for (const { place } of texts) {
          const kept = this.kept.get(nameOfPlace(place));
          if (kept && this.message.startsWith(kept.problem)) this.message = "";
          this.kept.delete(nameOfPlace(place));
        }
        let changes = this.changes;
        texts.forEach(({ place, block }, index) => {
          const { page, id } = place, laid = layOutNow(this.fonts, next[index]!), after = laid.fragments.length || !block.fragments.length ? laid : null; // a text that lost all its words goes away
          changes = this.applied(changes, { [page]: { [id]: after, ...withText(this.objects(page, changes), id, block, after, edits(place), true) } }); // two texts can share a zone
        });
        if (texts.length) this.record(changes, "");
        return;
      }
    });
  }

  /** Change the style of the selected characters, or of the whole text. */
  async style(change: (style: Style) => Style | Promise<Style>, whole: (block: TextBlock) => TextBlock = (block) => block): Promise<void> {
    const place = this.selected ?? this.typing;
    if (!place) return;
    const range = this.typing && this.range && this.range[0] < this.range[1] ? this.range : undefined, before = wordsOf(this.fonts, this.object(place) as TextBlock), styles = new Map<Style, Style>();
    await this.rework([place], (block) => {
      const spans = spansOf(this.fonts, block), asked = new Set(spans.map(({ style }) => style).filter((style) => !styles.has(style)));
      if (asked.size) return Promise.all([...asked].map(async (style) => styles.set(style, await change(style))));
      return { ...(range ? block : whole(block)), spans: restyle(spans, (style) => styles.get(style)!, range && follow(before, wordsOf(this.fonts, block), range)) };
    });
  }

  async resize(size: number): Promise<void> {
    await this.style((style) => ({ ...style, size, underline: style.underline && { ...style.underline, place: (style.underline.place * size) / style.size } }), (block) => ({ ...block, leading: (block.leading * size) / mainStyle(spansOf(this.fonts, block)).size }));
  }

  async relay(place: Place, change: (block: TextBlock) => Partial<TextBlock>): Promise<void> {
    await this.rework([place], (block) => ({ ...block, ...change(block), spans: spansOf(this.fonts, block) }));
  }

  /** The style shown in the bar: of the selected characters, or most of the text. */
  currentStyle(): Style | null {
    const block = this.object(this.selected ?? this.typing);
    if (block?.kind !== "text") return null;
    if (this.typing && this.range && block.spans) {
      let at = 0;
      for (const { text, style } of block.spans) { at += text.length; if (this.range[0] < at) return style; }
    }
    return mainStyle(block.spans ?? block.fragments.map(({ text, style }) => ({ text, style, stretch: 0 })));
  }

  // Form fields

  freeName(wanted: string): string {
    const base = wanted.replace(/ \d+$/, ""), used = new Set([...this.contents.keys()].flatMap((page) => Object.values(this.objects(page))).flatMap((object) => (object.kind === "field" ? [object.name, object.choice] : [])));
    if (!used.has(wanted)) return wanted;
    let count = 2;
    while (used.has(`${base} ${count}`)) count++;
    return `${base} ${count}`;
  }

  addField(page: number, type: Exclude<FieldType, "button">, x: number, y: number, drawn?: Box): void {
    const isMark = type === "check" || type === "radio", h = type === "list" ? 60 : type === "signature" ? 40 : 22, box = drawn ?? (isMark ? { x: x - 8, y: y - 8, w: 16, h: 16 } : { x, y: y - h / 2, w: 160, h });
    const names = { text: "Text", check: "Check box", radio: "Choice", combo: "List", list: "List", date: "Date", signature: "Signature" }, size = Math.max(12, Math.min(box.w, box.h));
    const others = [...this.contents.keys()].flatMap((number) => Object.values(this.objects(number))).filter((object): object is FieldObject => object.kind === "field" && object.type === "radio");
    const field: FieldObject = {
      kind: "field", type, name: type === "radio" ? (others.at(-1)?.name ?? "Choice") : this.freeName(names[type]), box: isMark ? { ...box, w: size, h: size } : box, options: type === "combo" || type === "list" ? ["First choice", "Second choice"] : [],
      choice: type === "check" ? "Yes" : type === "radio" ? this.freeName("Option") : "", required: false, readOnly: false, multiline: type === "text" && box.h > 40, maxLength: 0, size: 0,
    };
    this.set({ selected: this.add(page, field) });
  }

  // Placed by a click, or by Enter

  /** The tool once an object is on the page, to move it. On a form, the next click writes. */
  get after(): ToolName { return this.filling ? "fill" : "edit"; }

  /** What a tool puts where one clicks. */
  put(page: number, x: number, y: number): Promise<void> {
    return this.during(async () => {
      const { tool, look } = this, { width, height } = this.sizes[page]!;
      if (tool === "place" && this.pending) {
        const place = this.add(page, this.pending(x, y, page));
        this.signatures.add(place.id);
        const message = matchMedia("(pointer: coarse)").matches ? "Drag it to move it, also to another page. Pull a corner to change its size." : "";
        this.set({ selected: place, tool: "edit", pending: null, message });
        if (message) setTimeout(() => { if (this.message === message) this.set({ message: "" }); }, 6000); // it hides the foot of the page
      }
      if (tool === "text" || (tool === "fill" && this.filling)) { const place = this.startText(page, x, y); this.set({ typing: place, selected: place }); } // at once: a phone shows its keyboard only during a tap
      if (tool === "check" || tool === "cross" || tool === "dot") { const place = this.add(page, { kind: "symbol", symbol: tool, box: { x: x - 7, y: y - 7, w: 14, h: 14 }, color: look.text.color }); if (this.keys) this.set({ selected: place }); }
      if (tool === "note") this.set({ selected: this.add(page, { kind: "note", box: { x: Math.min(x - 10, width - 24), y: Math.min(y - 10, height - 24), w: 20, h: 20 }, text: "", color: look.note }) });
      if (tool === "date") {
        const today = new Date().toLocaleDateString();
        await this.fonts.load(look.text.font, today);
        this.set({ selected: this.startText(page, x, y, today, look.text), tool: this.after });
      }
      if (tool === "stamp") {
        await this.fonts.load("site:LiberationSans-Bold", look.stamp);
        this.set({ selected: this.add(page, this.stamp(look.stamp, look.shape, x, y, 18)), tool: "edit" });
      }
    });
  }

  /** The same without a pointer: what would be drawn has a usual size. */
  async putByKeys(page: number, x: number, y: number): Promise<void> {
    const { tool, look } = this, around = (w: number, h: number): Box => ({ x: x - w / 2, y: y - h / 2, w, h }), zone = around(160, 24);
    await this.load(page);
    if (tool.startsWith("form-")) { this.addField(page, tool.slice(5) as Exclude<FieldType, "button">, x, y); return; }
    const isScan = tool === "redact-text" && !this.texts(page).some(([, block]) => !block.locked), lines = isScan ? [...Map.groupBy(this.letters(page), ({ line }) => line).values()] : [];
    if (lines.length) { // the line that is the closest, which the arrows then move or make smaller
      const far = (line: HiddenLetter[]) => Math.min(...line.map(({ box }) => Math.abs(box.y + box.h / 2 - y))), line = lines.reduce((best, one) => (far(one) < far(best) ? one : best));
      this.set({ selected: this.add(page, this.marked([], line.map(({ text }) => text).join(""), redactionOver([line]))) });
      return;
    }
    const object: EditorObject | null = tool === "rectangle" || tool === "ellipse" || tool === "line" || tool === "arrow" ? { kind: "shape", shape: tool, points: [[x - 60, y - 30], [x + 60, y + 30]], color: look.shape, fill: look.fill, width: look.width, opacity: 1 }
      : tool === "cover" ? { kind: "cover", box: zone, color: "#ffffff" } : tool === "link" ? { kind: "link", areas: [zone], url: "https://", page: 0 } : tool === "redact" || isScan ? { kind: "redact", areas: [zone], term: "", texts: [], under: "", pictures: [] } : null;
    if (object) this.set({ selected: this.add(page, object) }); else await this.put(page, x, y);
  }

  /** What the tool in hand makes of some words. */
  marked(areas: Box[], text: string, zones: { areas: Box[]; bars: Corners[] }): EditorObject {
    const { tool, look } = this;
    return tool === "redact-text" ? { kind: "redact", ...(text ? zones : { areas }), term: text, texts: [], under: "", pictures: [] } : { kind: "mark", mark: tool as "highlight" | "underline" | "strike", areas, color: tool === "highlight" ? look.marker : look.shape };
  }

  stamp(text: string, color: string, x: number, y: number, size: number): EditorObject {
    const style = { ...STANDARD, font: "site:LiberationSans-Bold", size: 1 }, xs = [...text].map((_, index) => naturalWidth(this.fonts, [...text].slice(0, index).join(""), style));
    const w = (naturalWidth(this.fonts, text, style) + 1.4) * size, h = STAMP_HEIGHT * size;
    return { kind: "stamp", box: { x: x - w / 2, y: y - h / 2, w, h }, text, xs, color };
  }

  /** The next click places a signature, which goes by itself in the field that asked for it. */
  hold(make: (page: number) => { object: InkObject | PictureObject | TextBlock; box: Box }): void {
    const field = this.object(this.signing);
    if (field?.kind === "field") {
      const { page } = this.signing!, { object, box } = make(page), scale = Math.min((0.9 * field.box.w) / box.w, (0.9 * field.box.h) / box.h), w = box.w * scale, h = box.h * scale;
      const place = this.add(page, reframe(object, { x: field.box.x + (field.box.w - w) / 2, y: field.box.y + (field.box.h - h) / 2, w, h }));
      this.signatures.add(place.id);
      this.set({ panel: "", selected: place, tool: "edit" });
      return;
    }
    this.set({
      panel: "", tool: "place", selected: null, message: "",
      pending: (x, y, page) => { const { object, box } = make(page); return reframe(object, { ...box, x: x - box.w / 2, y: y - box.h / 2 }); },
    });
  }

  /** The texts under a box, and their words. */
  wordsUnder(page: number, box: Box): string {
    return this.letters(page, this.texts(page).filter(([, block]) => touches(extentOf(block), box) || block.angle)).filter((letter) => touches(letter.box, box)).map(({ text, line }, index, all) => (index && line !== all[index - 1]!.line ? ` ${text}` : text)).join("");
  }

  private images(): Record<string, Uint8Array> {
    const used = new Set(Object.values(this.changes.pages).flatMap((page) => Object.values(page)).flatMap((object) => (object?.kind === "redact" ? [object, ...object.pictures.map((covered) => covered.object)] : [object])).flatMap((object) => (object?.kind === "picture" && object.image ? [object.image] : [])));
    return Object.fromEntries([...used].map((name) => [name, this.pictures[name]!.bytes]));
  }

  /** Prepare a page only if its paragraphs may have what is searched. */
  async loadIf(page: number, mayHave: (plain: string) => boolean): Promise<void> {
    if (this.contents.has(page)) return;
    let plain = this.plain.get(page);
    if (plain === undefined) this.plain.set(page, (plain = await this.engine.editPlain(this.key, page)));
    if (plain === null || mayHave(plain)) await this.load(page);
  }

  /** Where a page of the file has some words, or values of some kinds, as it was opened. */
  find(page: number, words: string, kinds: Kind[]): Promise<Found> { return this.engine.editFind(this.key, page, words, kinds); }

  /** Where the paragraphs that were changed since were. */
  changedOn(page: number): Box[] {
    return Object.keys(this.changes.pages[page] ?? {}).flatMap((id) => { const before = this.contents.get(page)?.objects[id]; return before?.kind === "text" ? [extentOf(before)] : []; });
  }

  /** The page to show once it is saved: the one on the screen if it changed, or the first that did. */
  get changedPage(): number {
    const changed = Object.entries(this.changes.pages).filter(([, objects]) => Object.keys(objects).length).map(([page]) => Number(page));
    return !changed.length || changed.includes(this.page) ? this.page : Math.min(...changed);
  }

  /** The other places of the file with the words that are redacted, for the person to decide. */
  async traces(): Promise<Trace[]> {
    await this.settled();
    return Object.values(this.changes.pages).some((page) => Object.values(page).some((object) => object?.kind === "redact")) ? this.engine.editTraces(this.key, this.changes, this.images()) : [];
  }

  /** What the name of the saved file says: what matters most of what was done. */
  get suffix(): string {
    const all = Object.values(this.changes.pages).flatMap((page) => Object.entries(page)).flatMap(([id, object]) => (object ? [{ id, object }] : []));
    if (all.some(({ object }) => object.kind === "redact")) return "-redacted";
    if (all.some(({ id }) => this.signatures.has(id))) return "-signed";
    if (!all.length && this.isRead) return "-searchable";
    return this.filling || Object.keys(this.changes.values).length ? "-filled" : "-edited";
  }

  /** `chosen` are the places where the redacted words go away too. */
  async save(chosen: string[] = []): Promise<{ bytes: Uint8Array } & Told> {
    await this.settled();
    const { changes, bytes } = this, saved = await this.engine.editSave(this.key, changes, this.images(), chosen);
    this.savedAs = changes;
    this.savedBytes = bytes;
    for (const key of this.late.keys()) if (key.startsWith("text ")) this.late.delete(key); // the file has their letters
    this.notify();
    const kept = [...new Set([...this.kept.values()].filter(({ place }) => this.object(place)).map(({ place, problem }) => `${problem}, so a text of page ${place.page + 1} keeps the font it had. Check your connection, then choose the font again.`))];
    return { ...saved, warnings: [...saved.warnings, ...kept, ...this.unread.warnings], quiet: [...saved.quiet, ...this.unread.quiet] };
  }

  close(): void {
    this.isClosed = true;
    this.reading?.stop.abort();
    this.fonts.close();
    for (const { url } of Object.values(this.pictures)) URL.revokeObjectURL(url);
    void this.engine.editClose(this.key);
  }
}

let copied: { object: EditorObject; editor: Editor } | null = null;
export const hasCopied = (): boolean => copied !== null;

/** What a browser says of a file that is not a picture, or not one that it knows. */
const unreadable = (error: DOMException): Error => (error.name === "EncodingError" || error.name === "InvalidStateError" ? new UserError("This picture could not be read. Try another file, like a JPEG or a PNG.") : error);

/** PDFs take JPEG and PNG. The browser turns the other pictures into PNG. */
async function asPicture(file: Blob): Promise<Uint8Array> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if ((bytes[0] === 0xff && bytes[1] === 0xd8 && !turned(bytes)) || (bytes[0] === 0x89 && bytes[1] === 0x50)) return bytes;
  const bitmap = await createImageBitmap(file).catch((error: DOMException) => { throw unreadable(error); }), canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  return new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
}

/** Phones store some photos lying on their side, with a note to turn them, that PDFs do not read. */
function turned(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer);
  for (let at = 2; at + 4 < bytes.length && bytes[at] === 0xff; at += 2 + view.getUint16(at + 2)) {
    if (bytes[at + 1] !== 0xe1 || view.getUint32(at + 4) !== 0x45786966) continue;
    const start = at + 10, little = view.getUint16(start) === 0x4949, first = start + view.getUint32(start + 4, little);
    for (let entry = 0; entry < view.getUint16(first, little); entry++) if (view.getUint16(first + 2 + 12 * entry, little) === 0x112) return view.getUint16(first + 10 + 12 * entry, little) > 1;
  }
  return false;
}
