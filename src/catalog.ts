import {
  BadgeCheck, BookOpen, Bookmark, Camera, ClipboardList, Combine, Crop, Eraser, EyeOff, FileInput, FileOutput, FilePlus, GitCompare, Glasses, Hash, Image, Info, Languages, LayoutGrid, Lock, MessageCircle, Palette, PenLine, QrCode, RotateCw, ScanText, Scissors, Shrink, Signature, Stamp, Workflow, Wrench, type LucideIcon,
} from "lucide-react";
import { toolById, TOOLS } from "./tools";
import type { Tool } from "./types";

export const SECTIONS = ["Everyday", "Pages", "Finish", "Understand", "More"] as const;

/** What people see: few tools, each doing a family of things. The tools of src/tools.ts are its variants, and keep an address of their own. */
export interface Entry {
  icon: LucideIcon;
  name: string;
  blurb: string;
  section: (typeof SECTIONS)[number];
  color: string; // of its icon and of its page
  choice?: string; // the question that picks a variant. Without it, variants are only other addresses
  tools: Tool[]; // the first one opens by default
}

/** All dark enough for white letters. */
const COLORS = { blue: "#1a56ff", pink: "#ca2268", teal: "#00788a", orange: "#bd4400", green: "#077c4d", gold: "#996000", olive: "#587600", slate: "#3d4c6b" };
const SECTION_COLORS = { Everyday: "blue", Pages: "orange", Finish: "green", Understand: "pink", More: "gold" } as const;

const entry = (place: Entry["section"] | [Entry["section"], keyof typeof COLORS], icon: LucideIcon, name: string, blurb: string, ids: string[], choice?: string): Entry => {
  const [section, color] = typeof place === "string" ? [place, SECTION_COLORS[place]] : place;
  return { section, icon, name, blurb, choice, color: COLORS[color], tools: ids.map((id) => toolById.get(id)!) };
};
const group = (name: Tool["group"], except: string[] = []) => TOOLS.filter((tool) => tool.group === name && !except.includes(tool.id)).map((tool) => tool.id);

export const CATALOG: Entry[] = [
  entry(["Everyday", "blue"], PenLine, "Edit PDF", "Click any text to change it. Add text, pictures, drawings, notes and links.", ["edit-pdf", "annotate-pdf", "add-text", "add-image", "whiteout-pdf", "edit-links", "replace-text"]),
  entry(["Everyday", "pink"], Signature, "Sign PDF", "Draw, type or import your signature, and place it.", ["sign-pdf"]),
  entry(["Everyday", "teal"], ClipboardList, "Forms", "Fill a form, create one, or gather the answers.", ["fill-pdf", "create-form", "fill-from-list", "form-to-csv"], "What to do"),
  entry(["Everyday", "orange"], Combine, "Merge PDF", "Combine PDFs and pictures into one file.", ["merge-pdf", "mix-pdf", "overlay-pdf", "attach-files"], "How to combine"),
  entry(["Everyday", "green"], Shrink, "Compress PDF", "Make a PDF lighter while keeping it sharp.", ["compress-pdf", "web-optimize"], "Goal"),
  entry(["Everyday", "gold"], FileInput, "Convert to PDF", "Word, Excel, PowerPoint, pictures, web pages, books: drop any file.", ["convert-to-pdf", ...group("Convert to PDF", ["convert-to-pdf"]), "read-einvoice"]),
  entry(["Everyday", "olive"], FileOutput, "Convert a PDF", "Turn a PDF into Word, Excel, PowerPoint, pictures, text and more.", group("Convert from PDF", ["form-to-csv"]), "Convert to"),
  entry(["Everyday", "slate"], Camera, "Scan to PDF", "Use your camera as a scanner.", ["scan-to-pdf"]),

  entry("Pages", Scissors, "Split PDF", "Cut a PDF into several files.", ["split-pdf"]),
  entry("Pages", LayoutGrid, "Organize pages", "Move, duplicate, delete, extract and add pages.", ["organize-pdf", "delete-pages", "extract-pages"]),
  entry("Pages", RotateCw, "Rotate pages", "Turn one page or all of them.", ["rotate-pdf"]),
  entry("Pages", Crop, "Crop pages", "Drag a frame around what to keep.", ["crop-pdf"]),
  entry("Pages", BookOpen, "Page size and layout", "Change the paper size, or put several pages on a sheet.", ["resize-pages", "pages-per-sheet", "booklet", "poster", "halve-pages", "flip-pdf"], "What to do"),
  entry("Pages", Hash, "Page numbers", "Add numbers, a header or a footer.", ["page-numbers", "header-footer", "bates-numbering"], "What to add"),
  entry("Pages", Stamp, "Watermark", "Add a watermark, or take one away.", ["watermark-pdf", "remove-watermark"], "What to do"),
  entry("Pages", Bookmark, "Bookmarks", "Add, rename, move and remove bookmarks.", ["bookmarks"]),

  entry("Finish", Lock, "Password", "Lock a PDF with a password, or remove it.", ["protect-pdf", "unlock-pdf"], "What to do"),
  entry("Finish", EyeOff, "Redact", "Remove names, numbers and pictures for good.", ["redact-pdf"]),
  entry("Finish", Eraser, "Flatten and clean", "Freeze forms and notes, or remove hidden information.", ["flatten-pdf", "remove-metadata", "remove-annotations", "rasterize-pdf", "text-to-outlines"], "What to do"),
  entry("Finish", BadgeCheck, "Certificates", "Seal a PDF with a certificate, or check who signed it.", ["certify-pdf", "verify-signatures"], "What to do"),
  entry("Finish", Info, "Properties", "See and change the title, author and other details.", ["edit-metadata", "pdf-info", "viewer-preferences", "check-pdfa", "rename-pdf"], "What to do"),
  entry("Finish", Palette, "Colors", "Grayscale, dark pages, brightness, or colors for a print shop.", ["grayscale-pdf", "invert-pdf", "adjust-colors", "pdf-to-cmyk"], "What to do"),
  entry("Finish", ScanText, "Improve a scan", "Make its text searchable, straighten it, clean it, drop blank pages.", ["ocr-pdf", "deskew-pdf", "clean-scan", "remove-blank-pages", "scanned-look"], "What to do"),
  entry("Finish", Wrench, "Repair PDF", "Recover a PDF that no longer opens.", ["repair-pdf"]),

  entry("Understand", Glasses, "Read", "Read, search and print, or listen.", ["pdf-reader", "pdf-to-speech", "search-pdfs"], "What to do"),
  entry("Understand", GitCompare, "Compare", "See what changed between two versions.", ["compare-pdf"]),
  entry("Understand", MessageCircle, "Ask a PDF", "Ask questions, get a summary, a quiz or a mind map.", ["chat-pdf", "summarize-pdf", "quiz-pdf", "mind-map"]),
  entry("Understand", Languages, "Translate and transcribe", "Translate a PDF, find its spelling mistakes, or turn a recording into text.", ["translate-pdf", "spellcheck-pdf", "speech-to-text"], "What to do"),

  entry("More", FilePlus, "Write a document", "Start from a blank page or an invoice.", ["create-pdf", "create-invoice"], "What to write"),
  entry("More", Image, "Convert pictures", "Change the format or the weight of pictures, or make a collage.", ["compress-images", "photo-collage", "png-to-jpg", "jpg-to-png", "png-to-webp", "webp-to-jpg", "webp-to-png", "heic-to-jpg", "heic-to-png", "svg-to-jpg", "svg-to-png"], "What to do"),
  entry("More", Workflow, "Workflow", "Chain several tools and run them on many files.", ["workflow"]),
  entry("More", QrCode, "QR codes and passwords", "Make a QR code or a strong password, or convert a spreadsheet.", ["qr-code", "generate-password", "csv-to-excel", "xls-to-xlsx"], "What to do"),
];

export const entryOf = new Map(CATALOG.flatMap((entry) => entry.tools.map((tool) => [tool.id, entry])));

/** The entries that match, each with its variant that matches best, and matches in names first: "heic" finds "Convert to PDF" and opens HEIC to PDF. */
export function search(query: string): { entry: Entry; tool: Tool }[] {
  const wanted = query.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (...texts: string[]) => wanted.every((word) => ` ${texts.join(" ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")}`.includes(` ${word.replace(/^\./, "")}`)); // at the start of a word
  return CATALOG.flatMap((entry) => {
    const [main] = entry.tools;
    const ways = [
      has(entry.name) ? main : entry.tools.find((one) => has(one.name)),
      entry.tools.find((one) => has(one.name, ...(one.also ?? []), ...one.accept)),
      has(entry.name, entry.blurb) ? main : entry.tools.find((one) => has(one.name, one.blurb)),
    ];
    const rank = ways.findIndex(Boolean);
    return rank < 0 ? [] : [{ entry, tool: ways[rank]!, rank }];
  }).sort((one, other) => one.rank - other.rank);
}
