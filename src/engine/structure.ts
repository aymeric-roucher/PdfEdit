import { forgetUnknown, kindOf } from "./known";
import { mupdf, type Pdf } from "./pdf";
import { latinBytes, pageContent, parseContent } from "../ops/content";
import { entries, items, rootOf, type Obj } from "../ops/objects";

const isKind = (value: Obj, key: string, name: string): boolean => value.get(key).toString() === `/${name}`;
const isDictionary = (value: Obj): boolean => value.isDictionary() || value.isStream();
const numberOf = (value: Obj): number => (value.isIndirect() ? value.asIndirect() : 0);
const latin = new TextDecoder("latin1");

// What a page shows, to know later what was taken away from it

/** The marked content of some pages: what each piece shows, so that what is said of it can be forgotten once it changed. */
export interface Memory {
  /** For each page or drawing, what each numbered piece shows. */
  numbered: Map<number, Map<number, string>>;
  /** Each piece with a hidden text, with what it shows. */
  worded: Set<string>;
}

/** The bytes of all the strings in an operand, however they are written. */
function stringBytes(operand: string): string {
  let found = "";
  for (let at = 0; at < operand.length; at++) {
    if (operand[at] === "(") {
      for (let depth = 1; ++at < operand.length; ) {
        let char = operand[at]!;
        if (char === "\\") {
          const octal = /^[0-7]{1,3}/.exec(operand.slice(at + 1, at + 4))?.[0];
          if (octal) { found += String.fromCharCode(parseInt(octal, 8) & 255); at += octal.length; continue; }
          char = operand[++at] ?? "";
          if (char === "\r" && operand[at + 1] === "\n") at++;
          found += char === "\r" || char === "\n" ? "" : ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }[char] ?? char);
          continue;
        }
        if (char === "(") depth++;
        else if (char === ")" && !--depth) break;
        found += char;
      }
    } else if (operand[at] === "<" && operand[at + 1] !== "<") {
      const end = operand.indexOf(">", at);
      const digits = operand.slice(at + 1, end < 0 ? undefined : end).replace(/\s/g, "");
      for (let place = 0; place < digits.length; place += 2) found += String.fromCharCode(parseInt(digits.slice(place, place + 2).padEnd(2, "0"), 16));
      at = end < 0 ? operand.length : end;
    } else if (operand[at] === "<") at++;
  }
  return found;
}

interface Piece { start: number; end: number; tag: string; properties: string; shows: string; number: number | null; hidden: string }

const HIDDEN = ["ActualText", "Alt", "E"];
const PAINTS = /^(f|F|f\*|S|s|B|B\*|b|b\*|sh|BI)$/;

/** The marked pieces of a content, with what they show and what they say in secret. */
function piecesOf(content: Uint8Array, resources: Obj): Piece[] {
  const found: Piece[] = [];
  const open: (Piece | null)[] = [];
  for (const { name, operands, start, end } of parseContent(content)) {
    if (name === "BMC") open.push(null);
    else if (name === "BDC" || name === "DP") {
      const properties = operands[1] ?? "";
      const listed = properties.startsWith("/") ? resources.get("Properties", properties.slice(1)) : null;
      const written = listed ? listed.resolve().toString(true, true) : properties;
      const number = /\/MCID\s+(\d+)/.exec(written)?.[1];
      const says = HIDDEN.some((key) => new RegExp(`/${key}\\s*[(<]`).test(written));
      const piece = { start, end, tag: operands[0] ?? "/Span", properties: written, shows: "", number: number === undefined ? null : Number(number), hidden: says ? stringBytes(written) : "" };
      found.push(piece);
      if (name === "BDC") open.push(piece);
    } else if (name === "EMC") open.pop();
    else {
      const shows = /^(Tj|TJ|'|")$/.test(name) ? operands.map(stringBytes).join("") : name === "Do" ? `${operands[0]} ` : PAINTS.test(name) ? "\0" : "";
      // One path or many look the same once written again, so only that something is drawn counts.
      if (shows) for (const piece of open) if (piece && !(shows === "\0" && piece.shows.endsWith("\0"))) piece.shows += shows;
    }
  }
  return found;
}

/** The drawings that a page or another drawing places. */
function drawingsOf(resources: Obj, found = new Map<number, Obj>()): Map<number, Obj> {
  for (const [, drawing] of entries(resources.get("XObject"))) {
    if (!isKind(drawing, "Subtype", "Form") || found.has(numberOf(drawing))) continue;
    found.set(numberOf(drawing), drawing);
    drawingsOf(drawing.get("Resources"), found);
  }
  return found;
}

/** The contents of a page: its own, and those of its drawings. */
function contentsOf(page: Obj): { holder: Obj; content: Uint8Array; resources: Obj }[] {
  const resources = page.getInheritable("Resources");
  return [
    { holder: page, content: pageContent(page), resources },
    ...[...drawingsOf(resources).values()].map((holder) => ({ holder, content: holder.readStream().asUint8Array().slice(), resources: holder.get("Resources").isNull() ? resources : holder.get("Resources") })),
  ];
}

/** Call this before pages lose content, and give the result to `prune` afterwards. */
export function remember(pages: Obj[]): Memory {
  const memory: Memory = { numbered: new Map(), worded: new Set() };
  for (const page of pages) for (const { holder, content, resources } of contentsOf(page)) {
    const numbered = new Map<number, string>();
    for (const piece of piecesOf(content, resources)) {
      if (piece.number !== null) numbered.set(piece.number, piece.shows);
      if (piece.hidden) memory.worded.add(`${piece.shows}\n${piece.hidden}`);
    }
    memory.numbered.set(numberOf(holder), numbered);
  }
  return memory;
}

/** Takes away the hidden text of the pieces of a page that no longer show what they did. */
function forgetHiddenText(pdf: Pdf, page: Obj, memory: Memory): void {
  for (const { holder, content, resources } of contentsOf(page)) {
    let text = "";
    let at = 0;
    for (const piece of piecesOf(content, resources)) {
      if (!piece.hidden || (piece.shows && memory.worded.has(`${piece.shows}\n${piece.hidden}`))) continue;
      const kept = piece.number === null ? "<<>>" : `<</MCID ${piece.number}>>`;
      const isPoint = latin.decode(content.subarray(piece.start, piece.end)).endsWith("DP");
      text += `${latin.decode(content.subarray(at, piece.start))}${piece.tag} ${kept} ${isPoint ? "DP" : "BDC"}`;
      at = piece.end;
    }
    if (!at) continue;
    text += latin.decode(content.subarray(at));
    const bytes = latinBytes(text);
    if (holder.isStream()) holder.writeStream(bytes);
    else holder.put("Contents", pdf.addStream(bytes, {}));
    // A list of properties that nothing names any more would keep the text.
    const used = new Set(parseContent(bytes).filter(({ name }) => name === "BDC" || name === "DP").map(({ operands }) => operands[1]));
    for (const [name] of entries(resources.get("Properties"))) if (!used.has(`/${name}`)) resources.get("Properties").delete(name);
  }
}

// Everything that leads to something

/** The pairs of a tree of names or numbers. */
function pairsOf(tree: Obj, key: "Names" | "Nums", seen = new Set<number>()): [Obj, Obj][] {
  if (seen.has(numberOf(tree)) && numberOf(tree)) return [];
  seen.add(numberOf(tree));
  const list = tree.get(key);
  const own = Array.from({ length: list.isArray() ? list.length >> 1 : 0 }, (_, index): [Obj, Obj] => [list.get(index * 2), list.get(index * 2 + 1)]);
  return [...own, ...items(tree.get("Kids")).flatMap((kid) => pairsOf(kid, key, seen))];
}

/** Writes a tree again in one piece, with the pairs that are left. */
function writePairs(pdf: Pdf, tree: Obj, key: "Names" | "Nums", pairs: [Obj, Obj][]): void {
  const list = pdf.newArray();
  for (const [name, value] of pairs) {
    list.push(name);
    list.push(value);
  }
  tree.delete("Kids");
  tree.delete("Limits");
  tree.put(key, list);
}

/**
 * Takes away all that leads to pages, comments or marked content that are gone, so that they do not stay in the file: the structure
 * for screen readers, bookmarks, named places, links, fields and articles. `pages` are the pages that stay. Bookmarks and fields with nothing left go too.
 * With `memory`, also what is said of the content that changed since.
 */
export function prune(pdf: Pdf, pages: Obj[] = Array.from({ length: pdf.countPages() }, (_, index) => pdf.findPage(index)), memory?: Memory): void {
  const root = rootOf(pdf);
  const live = new Set(pages.map(numberOf));
  const isLess = live.size < pdf.countPages();
  const gone = new Set<number>();
  const shown = new Set<number>();
  for (const page of pages) for (const annotation of items(page.get("Annots"))) if (annotation.isIndirect()) shown.add(numberOf(annotation));

  const isDeadPage = (value: Obj): boolean => value.isIndirect() && !live.has(numberOf(value)) && isKind(value, "Type", "Page");
  const isDeadAnnotation = (value: Obj): boolean => {
    if (!value.isIndirect() || shown.has(numberOf(value)) || !value.isDictionary() || !value.get("Rect").isArray() || !value.get("Subtype").isName()) return false;
    // A signature that is not shown can be a field without being on a page. Any other field that no page shows is only a hidden value.
    const isUnseen = isKind(value, "Subtype", "Widget") && value.getInheritable("FT").toString() === "/Sig" && items(value.get("Rect")).every((side) => side.asNumber() === 0);
    return !isUnseen || isDeadPage(value.get("P"));
  };
  const known = new Map<number, boolean>();
  const isGone = (value: Obj): boolean => {
    if (!value.isIndirect()) return false;
    const number = numberOf(value);
    if (gone.has(number)) return true;
    if (!known.has(number)) known.set(number, isDeadPage(value) || isDeadAnnotation(value));
    return known.get(number)!;
  };

  const named = new Map<string, Obj>([
    ...entries(root.get("Dests")),
    ...pairsOf(root.get("Names", "Dests"), "Names").map(([name, place]): [string, Obj] => [name.asString(), place]),
  ]);
  /** A place to go to, or an action that goes there, that is no longer in the file. */
  const isDeadPlace = (value: Obj, inside = 0): boolean => {
    if (inside > 4) return false;
    if (value.isName() || value.isString()) {
      const place = named.get(value.isName() ? value.asName() : value.asString());
      return place !== undefined && isDeadPlace(place, inside + 1);
    }
    if (value.isArray()) return value.length > 0 && isDeadPage(value.get(0)) && (value.length === 1 || value.get(1).isName());
    if (!value.isDictionary() || (!value.get("S").isNull() && !isKind(value, "S", "GoTo"))) return false;
    return !value.get("D").isNull() && isDeadPlace(value.get("D"), inside + 1);
  };
  const leadsNowhere = (holder: Obj): boolean => isDeadPlace(holder.get("Dest")) || (holder.get("A").isDictionary() && isDeadPlace(holder.get("A")));

  // Links that led to a page that is gone, and windows of comments that are gone.
  for (const page of pages) {
    const list = page.get("Annots");
    for (let at = items(list).length - 1; at >= 0; at--) {
      const annotation = list.get(at);
      const parent = annotation.get("Parent");
      const lost = isKind(annotation, "Subtype", "Link") ? leadsNowhere(annotation) : isKind(annotation, "Subtype", "Popup") && isDeadAnnotation(parent);
      if (!lost) continue;
      if (annotation.isIndirect()) {
        gone.add(numberOf(annotation));
        shown.delete(numberOf(annotation));
      }
      list.delete(at);
    }
  }

  if (isLess || memory) {
    forgetUnknown(root, "root");
    for (const page of pages) forgetUnknown(page, "page");
  }
  if (isLess) {
    // What each part of a print run is for, such as the name of who receives it.
    for (const holder of [root, ...pages]) for (const key of ["DPartRoot", "DPart"]) holder.delete(key);
    const layers = unusedLayers(root, pages);
    for (const layer of layers) gone.add(numberOf(layer));
    const settings = root.get("OCProperties");
    if (layers.length && layers.length === settings.get("OCGs").length) root.delete("OCProperties");
    else if (layers.length) for (const setting of [settings.get("D"), ...items(settings.get("Configs"))]) {
      const order = setting.get("Order");
      dropFrom(order, isGone);
      forgetHeadings(order);
    }
  }
  /** When pages went away, a bookmark that does not say where it leads could speak of them. */
  const isUnsure = (item: Obj): boolean => {
    if (!isLess || !item.get("Dest").isNull()) return false;
    const action = item.get("A"), place = item.get("SE");
    if (action.isDictionary()) return !/^\/(GoTo|GoToR|URI|Launch)$/.test(action.get("S").toString());
    return !live.has(numberOf(place.get("Pg")));
  };
  pruneOutline(pdf, root.get("Outlines"), (item) => leadsNowhere(item) || isUnsure(item), gone);
  if (!root.get("Outlines").isNull() && root.get("Outlines", "First").isNull()) root.delete("Outlines");
  pruneThreads(root.get("Threads"), (bead) => isDeadPage(bead.get("P")), gone);
  // The second copy of a form, called XFA, has the values of all the fields.
  if (pruneFields(pdf, root.get("AcroForm", "Fields"), isGone, gone)) root.get("AcroForm").delete("XFA");
  const tree = root.get("StructTreeRoot");
  if (tree.isDictionary()) {
    const left = pruneStructure(pdf, tree, pages, { live, isGone, gone, memory });
    if (!left) for (const key of ["StructTreeRoot", "MarkInfo"]) root.delete(key);
  }
  for (const [name, place] of entries(root.get("Dests"))) if (isDeadPlace(place)) root.get("Dests").delete(name);
  const places = root.get("Names", "Dests");
  if (places.isDictionary()) writePairs(pdf, places, "Names", pairsOf(places, "Names").filter(([, place]) => !isDeadPlace(place)));
  if (memory) for (const page of pages) if (memory.numbered.has(numberOf(page))) forgetHiddenText(pdf, page, memory);

  // Whatever else still leads there.
  const seen = new Set<number>();
  const waiting: Obj[] = [root, ...pages];
  const visit = (value: Obj) => {
    if (value.isIndirect()) {
      if (seen.has(numberOf(value))) return;
      seen.add(numberOf(value));
    }
    if (value.isArray() || isDictionary(value)) waiting.push(value);
  };
  for (let holder = waiting.pop(); holder; holder = waiting.pop()) {
    if (holder.isArray()) {
      for (let at = holder.length - 1; at >= 0; at--) {
        const value = holder.get(at);
        if (isGone(value) || isDeadPlace(value.isArray() || value.isDictionary() ? value : mupdf.PDFObject.Null)) holder.delete(at);
        else visit(value);
      }
      continue;
    }
    const isPages = isKind(holder, "Type", "Pages");
    for (const [key, value] of entries(holder)) {
      if (isPages && key === "Kids") {
        // The pages that go away leave this list when the pages are put in their new order.
        for (const kid of items(value)) if (!isGone(kid)) visit(kid);
      } else if ((key === "Names" || key === "Nums") && value.isArray()) {
        for (let at = (value.length >> 1) * 2 - 2; at >= 0; at -= 2) {
          const item = value.get(at + 1);
          if (isGone(item) || isDeadPlace(item.isArray() || item.isDictionary() ? item : mupdf.PDFObject.Null)) {
            value.delete(at + 1);
            value.delete(at);
          } else visit(item);
        }
      } else if (isGone(value) || (/^(Dest|OpenAction|A|Next|D)$/.test(key) ? isDeadPlace(value) : value.isArray() && isDeadPlace(value))) holder.delete(key);
      else visit(value);
    }
  }
}

/** Takes what is gone out of a list, and out of the lists in it. */
function dropFrom(list: Obj, isGone: (value: Obj) => boolean): void {
  for (let at = items(list).length - 1; at >= 0; at--) {
    if (isGone(list.get(at))) list.delete(at);
    else dropFrom(list.get(at), isGone);
  }
}

function pruneOutline(pdf: Pdf, top: Obj, leadsNowhere: (item: Obj) => boolean, gone: Set<number>): void {
  const seen = new Set<number>();
  /** Keeps what still leads somewhere below an item, and says how many are left. */
  const walk = (parent: Obj): number => {
    const kept: Obj[] = [];
    for (let item = parent.get("First"); item.isDictionary() && !seen.has(numberOf(item)); item = item.get("Next")) {
      seen.add(numberOf(item));
      const lost = leadsNowhere(item);
      const had = !item.get("First").isNull();
      const left = walk(item);
      if (left || (!lost && !had) || (!lost && !(item.get("Dest").isNull() && item.get("A").isNull()))) kept.push(item);
      else gone.add(numberOf(item));
      if (lost) for (const key of ["Dest", "A"]) item.delete(key);
    }
    for (const [index, item] of kept.entries()) {
      for (const [key, other] of [["Prev", kept[index - 1]], ["Next", kept[index + 1]]] as const) {
        if (other) item.put(key, other);
        else item.delete(key);
      }
    }
    if (!kept.length) for (const key of ["First", "Last", "Count"]) parent.delete(key);
    else {
      parent.put("First", kept[0]);
      parent.put("Last", kept.at(-1));
      const closed = parent.get("Count").isNumber() && parent.get("Count").asNumber() < 0;
      parent.put("Count", pdf.newInteger(closed ? -kept.length : kept.length));
    }
    return kept.length;
  };
  if (top.isDictionary()) walk(top);
}

/** Articles are chains of boxes on pages, in a ring. */
function pruneThreads(threads: Obj, isDead: (bead: Obj) => boolean, gone: Set<number>): void {
  for (let at = items(threads).length - 1; at >= 0; at--) {
    const thread = threads.get(at);
    const beads: Obj[] = [];
    const seen = new Set<number>();
    for (let bead = thread.get("F"); bead.isDictionary() && !seen.has(numberOf(bead)); bead = bead.get("N")) {
      seen.add(numberOf(bead));
      beads.push(bead);
    }
    const kept = beads.filter((bead) => !isDead(bead));
    if (kept.length === beads.length) continue;
    for (const bead of beads) if (isDead(bead)) gone.add(numberOf(bead));
    if (!kept.length) {
      if (thread.isIndirect()) gone.add(numberOf(thread));
      threads.delete(at);
      continue;
    }
    thread.put("F", kept[0]);
    kept[0]!.put("T", thread);
    for (const [index, bead] of kept.entries()) {
      bead.put("N", kept[(index + 1) % kept.length]);
      bead.put("V", kept[(index + kept.length - 1) % kept.length]);
    }
  }
}

/** Returns whether a field went away. */
function pruneFields(pdf: Pdf, list: Obj, isGone: (value: Obj) => boolean, gone: Set<number>, depth = 0): boolean {
  if (depth > 50) return false;
  let lost = false;
  for (let at = items(list).length - 1; at >= 0; at--) {
    const field = list.get(at);
    const kids = field.get("Kids");
    if (kids.isArray() && kids.length) {
      const hasLost = pruneFields(pdf, kids, isGone, gone, depth + 1);
      lost ||= hasLost;
      if (hasLost && kids.length) forgetChoice(pdf, field);
      if (kids.length) continue;
    } else if (!isGone(field)) continue;
    if (field.isIndirect()) gone.add(numberOf(field));
    list.delete(at);
    lost = true;
  }
  return lost;
}

/** The choice of a group of buttons can be a button that went away, and its list gives the names of them all. */
function forgetChoice(pdf: Pdf, field: Obj): void {
  if (field.getInheritable("FT").toString() !== "/Btn") return;
  const states = new Set(items(field.get("Kids")).flatMap((kid) => [...entries(kid.get("AP", "N")).map(([name]) => name), kid.get("AS").isName() ? kid.get("AS").asName() : "Off"]));
  for (const key of ["V", "DV"]) if (field.get(key).isName() && !states.has(field.get(key).asName())) field.put(key, pdf.newName("Off"));
  for (const [index] of items(field.get("Opt")).entries()) if (!states.has(String(index))) field.get("Opt").put(index, pdf.newString(""));
}

/** The layers that nothing on these pages is on. */
function unusedLayers(root: Obj, pages: Obj[]): Obj[] {
  const layers = items(root.get("OCProperties", "OCGs"));
  if (!layers.length) return [];
  const seen = new Set<number>();
  const waiting = pages.flatMap((page) => [page.getInheritable("Resources"), page.get("Annots")]);
  for (let holder = waiting.pop(); holder; holder = waiting.pop()) {
    if (holder.isIndirect()) {
      if (seen.has(numberOf(holder))) continue;
      seen.add(numberOf(holder));
    }
    if (holder.isArray()) waiting.push(...items(holder));
    // From a comment, these lead out of the page.
    const isComment = kindOf(holder) === "comment";
    for (const [key, value] of entries(holder)) if (!(isComment && /^(Parent|P|Dest|A|AA|Popup|IRT)$/.test(key)) && (value.isArray() || value.isDictionary())) waiting.push(value);
  }
  return layers.filter((layer) => !seen.has(numberOf(layer)));
}

/** The list of layers can have headings, which go with the last of their layers. */
function forgetHeadings(order: Obj): void {
  for (let at = items(order).length - 1; at >= 0; at--) {
    const group = order.get(at);
    if (!group.isArray()) continue;
    forgetHeadings(group);
    if (items(group).every((item) => item.isString() || item.isNull())) order.delete(at);
  }
}

/** What the attributes of an element say in words: the summary of a table, the name of a field. */
function forgetAttributes(element: Obj): void {
  for (const attributes of [element.get("A"), ...items(element.get("A"))]) if (attributes.isDictionary()) for (const key of ["Summary", "Short", "Desc", "P", "Contents"]) attributes.delete(key);
}

interface Rest { live: Set<number>; isGone: (value: Obj) => boolean; gone: Set<number>; memory?: Memory | undefined }

/** Keeps the parts of the structure that still have content. Returns whether any does. */
function pruneStructure(pdf: Pdf, tree: Obj, pages: Obj[], { live, isGone, gone, memory }: Rest): boolean {
  const now = memory && remember(pages.filter((page) => memory.numbered.has(numberOf(page))));
  /** Whether a numbered piece is as it was, changed, or gone. */
  const stateOf = (holder: Obj, number: number): "same" | "changed" | "gone" => {
    const before = memory?.numbered.get(numberOf(holder));
    if (!before) return "same";
    // A drawing that was changed is copied, and nothing may keep the old one.
    const after = now!.numbered.get(numberOf(holder))?.get(number);
    if (after === undefined) return "gone";
    if (after === before.get(number)) return "same";
    return after ? "changed" : "gone";
  };
  const seen = new Set<number>();
  interface State { left: boolean; lost: boolean }
  /** `left`: some content is left in it. `lost`: some is gone. */
  const walk = (element: Obj): State => {
    if (element.isIndirect()) {
      if (seen.has(numberOf(element))) return { left: false, lost: false };
      seen.add(numberOf(element));
    }
    const page = element.get("Pg");
    const onLivePage = (own: Obj) => (own.isNull() ? page.isNull() || live.has(numberOf(page)) : live.has(numberOf(own)));
    const state: State = { left: false, lost: !page.isNull() && !live.has(numberOf(page)) && element.get("K").isNull() };
    const list = element.get("K");
    const kids = list.isArray() ? items(list) : list.isNull() ? [] : [list];
    const kept: Obj[] = [];
    const empty: Obj[] = [];
    for (const kid of kids) {
      let one: State;
      if (kid.isNumber()) {
        const how = page.isNull() ? "same" : live.has(numberOf(page)) ? stateOf(page, kid.asNumber()) : "gone";
        one = { left: how !== "gone", lost: how !== "same" };
      } else if (isKind(kid, "Type", "MCR")) {
        const holder = kid.get("Stm").isNull() ? (kid.get("Pg").isNull() ? page : kid.get("Pg")) : kid.get("Stm");
        const how = !onLivePage(kid.get("Pg")) ? "gone" : holder.isNull() ? "same" : stateOf(holder, kid.get("MCID").asNumber());
        one = { left: how !== "gone", lost: how !== "same" };
      } else if (isKind(kid, "Type", "OBJR")) {
        const left = onLivePage(kid.get("Pg")) && !kid.get("Obj").isNull() && !isGone(kid.get("Obj"));
        one = { left, lost: !left };
      } else if (kid.isDictionary()) {
        one = walk(kid);
        if (!one.left && !one.lost) { empty.push(kid); kept.push(kid); continue; }
      } else continue;
      state.left ||= one.left;
      state.lost ||= one.lost;
      if (one.left) kept.push(kid);
      else if (kid.isIndirect()) gone.add(numberOf(kid));
    }
    // An empty cell stays with its table.
    const rest = state.left ? kept : state.lost ? [] : empty;
    if (state.lost && !state.left) for (const kid of empty) if (kid.isIndirect()) gone.add(numberOf(kid));
    if (rest.length !== kids.length) {
      if (rest.length) element.put("K", rest);
      else element.delete("K");
    }
    if (!page.isNull() && !live.has(numberOf(page))) element.delete("Pg");
    if (state.lost) {
      for (const key of [...HIDDEN, "T"]) element.delete(key);
      forgetAttributes(element);
    // Nothing shows what an empty element says, so nobody would know that it is there.
    } else if (!kids.length && page.isNull()) state.lost = HIDDEN.some((key) => !element.get(key).isNull());
    return state;
  };
  const { left } = walk(tree);
  const parents = tree.get("ParentTree");
  if (parents.isDictionary()) {
    const pairs = pairsOf(parents, "Nums").filter(([, value]) => {
      if (!value.isArray()) return !isGone(value);
      let used = false;
      for (const [index, element] of items(value).entries()) {
        if (isGone(element)) value.put(index, pdf.newNull());
        else used ||= isDictionary(element);
      }
      return used;
    });
    writePairs(pdf, parents, "Nums", pairs);
  }
  const names = tree.get("IDTree");
  if (names.isDictionary()) writePairs(pdf, names, "Names", pairsOf(names, "Names").filter(([, element]) => !isGone(element)));
  return left;
}
