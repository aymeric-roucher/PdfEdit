import type { Field, Tool } from "./types";

const PDF = [".pdf"];
export const IMAGES = [".jpg", ".jpeg", ".jfif", ".png", ".webp", ".heic", ".heif", ".avif", ".tif", ".tiff", ".gif", ".bmp", ".svg", ".psd"];

const pages: Field = { id: "pages", label: "Pages", kind: "pages", default: "", help: "Leave empty for all pages" };
const position = (value: string): Field => ({ id: "position", label: "Position", kind: "position", default: value });
const size: Field = { id: "size", label: "Text size", kind: "number", default: 11, min: 4, max: 200, unit: "pt" };
const color = (value: string): Field => ({ id: "color", label: "Color", kind: "color", default: value });
const margin: Field = { id: "margin", label: "Distance from the edge", kind: "number", default: 28, min: 0, max: 300, unit: "pt" };
const dpi = (value: string): Field => ({
  id: "dpi", label: "Quality", kind: "choice", default: value,
  choices: [["96", "Screen (96 dpi)"], ["150", "Good (150 dpi)"], ["300", "Print (300 dpi)"]],
});
const paper: Field = {
  id: "paper", label: "Page size", kind: "choice", default: "a4",
  choices: [["a4", "A4"], ["letter", "US Letter"], ["legal", "US Legal"], ["a3", "A3"], ["a5", "A5"]],
};
const separator: Field = { id: "separator", label: "Between the cells", kind: "choice", default: "comma", choices: [["comma", "Comma"], ["semicolon", "Semicolon, for Excel in French, German, Spanish..."]] };
const orientation: Field = { id: "orientation", label: "Orientation", kind: "choice", default: "auto", choices: [["auto", "Automatic"], ["portrait", "Portrait"], ["landscape", "Landscape"]] };
const language: Field = {
  id: "language", label: "Language of the document", kind: "choice", default: "eng",
  choices: [["eng", "English"], ["fra", "French"], ["spa", "Spanish"], ["deu", "German"], ["ita", "Italian"], ["por", "Portuguese"], ["nld", "Dutch"], ["pol", "Polish"], ["rus", "Russian"], ["ukr", "Ukrainian"], ["tur", "Turkish"], ["ara", "Arabic"], ["hin", "Hindi"], ["jpn", "Japanese"], ["kor", "Korean"], ["chi_sim", "Chinese (simplified)"], ["chi_tra", "Chinese (traditional)"]],
};

const editor = (id: string, name: string, mode: string, blurb: string, also: string[] = [], popular = false): Tool => ({
  id, name, mode, blurb, also, popular, group: mode === "redact" || mode === "sign" ? "Security" : "Edit", accept: PDF, max: 1, action: "Save PDF", screen: "editor",
});

const toPdf = (id: string, name: string, accept: string[], also: string[] = [], popular = false): Tool => ({
  id, name: `${name} to PDF`, group: "Convert to PDF", accept, also, popular, action: "Convert to PDF",
  blurb: `Turn ${name} files into PDF.`,
});
const onPaper = (tool: Tool): Tool => ({ ...tool, fields: [paper] });

const fromPdf = (id: string, name: string, blurb: string, fields: Field[] = [], also: string[] = [], popular = false): Tool => ({
  id, name: `PDF to ${name}`, group: "Convert from PDF", accept: PDF, blurb, fields, also, popular, action: `Convert to ${name}`,
});

const imageTo = (id: string, name: string, accept: string[]): Tool => ({
  id, name, group: "Create", accept, action: "Convert", blurb: `Convert ${name.replace(" to ", " images to ")}, many at once.`,
  fields: id.endsWith("jpg") ? [{ id: "quality", label: "Quality", kind: "slider", default: 90, min: 30, max: 100, step: 5, unit: "%" }] : [],
});

export const TOOLS: Tool[] = [
  // Organize
  { id: "merge-pdf", name: "Merge PDF", group: "Organize", popular: true, accept: [...PDF, ...IMAGES], min: 2, action: "Merge", also: ["combine", "join"], blurb: "Combine several PDFs and images into one file, in the order you want.",
    fields: [{ id: "outline", label: "Add a bookmark for each file", kind: "toggle", default: true }] },
  { id: "split-pdf", name: "Split PDF", group: "Organize", popular: true, accept: PDF, action: "Split", also: ["separate", "cut", "by size", "by bookmarks"], blurb: "Cut a PDF into several files: by pages, size, bookmarks or text.",
    fields: [
      { id: "by", label: "Split", kind: "choice", default: "ranges", choices: [["ranges", "At chosen pages"], ["every", "Every few pages"], ["size", "By file size"], ["bookmarks", "By bookmarks"], ["text", "Where a text appears"]] },
      { id: "ranges", label: "Files to make", kind: "text", default: "", placeholder: "1-3, 4-6, 7", help: "One file per group. Empty makes one file per page.", when: ["by", "ranges"] },
      { id: "every", label: "Pages in each file", kind: "number", default: 1, min: 1, when: ["by", "every"] },
      { id: "megabytes", label: "Largest size", kind: "number", default: 5, min: 0.1, step: 0.1, unit: "MB", when: ["by", "size"] },
      { id: "text", label: "Start a new file on pages containing", kind: "text", default: "", placeholder: "Invoice", when: ["by", "text"] },
    ] },
  { id: "organize-pdf", name: "Organize PDF", group: "Organize", popular: true, accept: [...PDF, ...IMAGES], action: "Save PDF", screen: "organize", mode: "organize", also: ["reorder", "rearrange", "sort", "insert pages"], blurb: "Move, turn, delete, duplicate and add pages by hand." },
  { id: "delete-pages", name: "Delete pages", group: "Organize", accept: PDF, action: "Save PDF", screen: "organize", mode: "delete", also: ["remove"], blurb: "Click the pages you do not want." },
  { id: "extract-pages", name: "Extract pages", group: "Organize", accept: PDF, action: "Extract", screen: "organize", mode: "extract", blurb: "Click the pages to keep, in one file or one file each." },
  { id: "rotate-pdf", name: "Rotate PDF", group: "Organize", accept: PDF, action: "Save PDF", screen: "organize", mode: "rotate", also: ["turn"], blurb: "Turn one page or all of them, for good." },
  { id: "remove-blank-pages", name: "Remove blank pages", group: "Organize", accept: PDF, action: "Remove blank pages", also: ["empty pages", "double sided scan"], blurb: "Take out the empty pages, like the backs of a scan.",
    fields: [{ id: "blank", label: "Blank means", kind: "choice", default: "clean", choices: [["clean", "Nothing at all on the page"], ["scan", "Nothing but the specks of a scan"]] }] },
  { id: "mix-pdf", name: "Alternate and mix", group: "Organize", accept: PDF, min: 2, action: "Mix", also: ["interleave", "double sided scan"], blurb: "Take pages from each file in turn, for pages scanned one side at a time.",
    fields: [{ id: "reverse", label: "Take the second file from its end", kind: "toggle", default: false }, { id: "every", label: "Pages taken each time", kind: "number", default: 1, min: 1 }] },
  { id: "halve-pages", name: "Split pages in half", group: "Organize", accept: PDF, action: "Split pages", also: ["book scan", "two-page"], blurb: "Turn double-page scans into single pages.",
    fields: [{ id: "cut", label: "Cut", kind: "choice", default: "auto", choices: [["auto", "Across the long side"], ["vertical", "Left and right"], ["horizontal", "Top and bottom"]] }, { id: "rightFirst", label: "Right half first", kind: "toggle", default: false }] },
  { id: "pages-per-sheet", name: "Pages per sheet", group: "Organize", accept: PDF, action: "Arrange", also: ["n-up", "2-up", "layout"], blurb: "Put several pages on each sheet.",
    fields: [{ id: "count", label: "Pages on each sheet", kind: "choice", default: "2", choices: [["2", "2"], ["4", "4"], ["6", "6"], ["9", "9"], ["16", "16"]] }, paper, { id: "border", label: "Draw a border", kind: "toggle", default: false }] },
  { id: "booklet", name: "Create booklet", group: "Organize", accept: PDF, action: "Create booklet", also: ["imposition"], blurb: "Reorder pages so that the printed sheets fold into a booklet.", fields: [paper] },
  { id: "poster", name: "Print as poster", group: "Organize", accept: PDF, action: "Create poster", also: ["tile", "banner"], blurb: "Spread each page over several sheets to assemble.",
    fields: [{ id: "columns", label: "Sheets across", kind: "number", default: 2, min: 1, max: 10 }, { id: "rows", label: "Sheets down", kind: "number", default: 2, min: 1, max: 10 }, paper, { id: "overlap", label: "Overlap", kind: "number", default: 15, min: 0, max: 100, unit: "pt" }] },
  { id: "overlay-pdf", name: "Overlay PDFs", group: "Organize", accept: PDF, max: 1, action: "Overlay", also: ["letterhead", "stamp", "background"], blurb: "Put one PDF over or under another, like a letterhead.",
    fields: [{ id: "overlay", label: "The other PDF", kind: "file", accept: PDF, default: null }, { id: "place", label: "Place it", kind: "choice", default: "over", choices: [["over", "On top"], ["under", "Behind"]] }, { id: "repeat", label: "Repeat it on every page", kind: "toggle", default: true }] },
  { id: "attach-files", name: "Attach files", group: "Organize", accept: [], min: 2, action: "Attach", also: ["embed", "enclose", "attachment"], blurb: "Put files of any kind inside a PDF. The first PDF receives all the others." },
  { id: "resize-pages", name: "Resize pages", group: "Organize", accept: PDF, action: "Resize", also: ["change page size", "a4", "letter", "margins", "scale"], blurb: "Change the paper size or add margins.", fields: [paper, orientation, { ...margin, label: "Margin", default: 0 }, pages] },
  { id: "rename-pdf", name: "Rename by content", group: "Organize", accept: PDF, action: "Rename", also: ["batch rename"], blurb: "Name each PDF after its title, its first line or what follows a word.",
    fields: [{ id: "by", label: "Name after", kind: "choice", default: "heading", choices: [["heading", "The largest text of page 1"], ["title", "The document title"], ["first", "The first line"], ["after", "What follows a word"]] }, { id: "word", label: "Word", kind: "text", default: "", placeholder: "Invoice number", when: ["by", "after"] }] },
  { id: "bookmarks", name: "Edit bookmarks", group: "Organize", accept: PDF, max: 1, action: "Save PDF", screen: "bookmarks", also: ["outline", "table of contents"], blurb: "Add, rename, move and remove the bookmarks of a PDF." },

  // Edit
  editor("edit-pdf", "Edit PDF", "edit", "Change the text of a PDF, and add text, images, shapes and drawings.", ["modify", "change text", "editor", "write on"], true),
  editor("annotate-pdf", "Annotate PDF", "annotate", "Highlight, underline, draw and leave notes.", ["highlight", "comment", "markup", "highlighter"]),
  editor("add-text", "Add text", "text", "Write anywhere on a page.", ["type on pdf"]),
  editor("add-image", "Add image", "image", "Place a picture or a logo on a page.", ["insert picture", "logo"]),
  editor("whiteout-pdf", "Whiteout", "whiteout", "Cover part of a page and write over it.", ["erase", "eraser", "hide"]),
  editor("fill-pdf", "Fill a form", "fill", "Fill the fields of a form, or write on a form without fields.", ["form filler", "complete"], true),
  editor("create-form", "Create a form", "form", "Add text fields, check boxes and lists for others to fill in.", ["fillable", "fields", "form builder"]),
  { id: "fill-from-list", name: "Fill a form from a list", group: "Edit", accept: PDF, max: 1, action: "Fill", also: ["mail merge", "batch fill", "certificates", "spreadsheet", "csv"], blurb: "Fill the same form for many people: one PDF for each line of a CSV file.",
    fields: [{ id: "list", label: "List", kind: "file", accept: [".csv", ".tsv"], default: null, help: "Its first line holds the names of the fields. \"Form answers to CSV\" makes one to start from" }] },
  editor("edit-links", "Edit links", "link", "Add, change and remove links.", ["url", "hyperlink"]),
  editor("replace-text", "Find and replace", "replace", "Replace a word everywhere in a PDF.", ["replace text", "change word"]),
  { id: "crop-pdf", name: "Crop PDF", group: "Edit", accept: PDF, max: 1, action: "Crop", screen: "crop", also: ["trim", "margins", "cut"], blurb: "Drag a frame around what to keep." },
  { id: "watermark-pdf", name: "Add watermark", group: "Edit", accept: PDF, action: "Add watermark", also: ["stamp", "logo", "draft", "confidential"], blurb: "Print a text or a picture across the pages.",
    fields: [
      { id: "source", label: "Watermark", kind: "choice", default: "text", choices: [["text", "Text"], ["image", "Picture"]] },
      { id: "text", label: "Text", kind: "text", default: "CONFIDENTIAL", when: ["source", "text"] },
      { id: "image", label: "Picture", kind: "file", accept: [".png", ".jpg", ".jpeg"], default: null, when: ["source", "image"] },
      { ...size, default: 60, when: ["source", "text"] }, { ...color("#808080"), when: ["source", "text"] },
      { id: "scale", label: "Width", kind: "slider", default: 40, min: 5, max: 100, step: 5, unit: "%", when: ["source", "image"] },
      { id: "opacity", label: "Opacity", kind: "slider", default: 30, min: 5, max: 100, step: 5, unit: "%" },
      { id: "angle", label: "Angle", kind: "slider", default: 45, min: -90, max: 90, step: 15, unit: "°" },
      position("middle-center"), { id: "tile", label: "Repeat over the page", kind: "toggle", default: false },
      { id: "place", label: "Layer", kind: "choice", default: "over", choices: [["over", "On top"], ["under", "Behind"]] }, pages,
    ] },
  { id: "page-numbers", name: "Add page numbers", group: "Edit", popular: true, accept: PDF, action: "Add page numbers", also: ["pagination", "number pages"], blurb: "Number the pages, where and how you want.",
    fields: [{ id: "format", label: "Style", kind: "choice", default: "{n}", choices: [["{n}", "1"], ["{n} / {total}", "1 / 9"], ["Page {n}", "Page 1"], ["Page {n} of {total}", "Page 1 of 9"], ["{roman}", "i, ii, iii"]] }, position("bottom-center"), { id: "start", label: "First number", kind: "number", default: 1, min: 0 }, size, color("#222222"), margin, pages] },
  { id: "header-footer", name: "Header and footer", group: "Edit", accept: PDF, action: "Add", blurb: "Add the same text at the top or bottom of the pages.",
    fields: [{ id: "header", label: "Header", kind: "text", default: "", help: "You can use {n}, {total}, {date} and {file}" }, { id: "footer", label: "Footer", kind: "text", default: "{file}, page {n} of {total}" }, { id: "align", label: "Alignment", kind: "choice", default: "center", choices: [["left", "Left"], ["center", "Center"], ["right", "Right"]] }, size, color("#222222"), margin, pages] },
  { id: "bates-numbering", name: "Bates numbering", group: "Edit", accept: PDF, action: "Number", also: ["legal", "stamp"], blurb: "Give every page a unique number that runs on across files.",
    fields: [{ id: "prefix", label: "Before the number", kind: "text", default: "" }, { id: "digits", label: "Digits", kind: "number", default: 6, min: 1, max: 12 }, { id: "suffix", label: "After the number", kind: "text", default: "" }, { id: "start", label: "First number", kind: "number", default: 1, min: 0 }, position("bottom-right"), size, color("#222222"), margin] },
  { id: "flip-pdf", name: "Flip pages", group: "Edit", accept: PDF, action: "Flip", also: ["mirror"], blurb: "Mirror the pages.", fields: [{ id: "direction", label: "Direction", kind: "choice", default: "horizontal", choices: [["horizontal", "Left to right"], ["vertical", "Top to bottom"]] }, pages] },
  { id: "remove-watermark", name: "Remove watermark", group: "Edit", accept: PDF, action: "Remove", also: ["erase watermark", "delete stamp"], blurb: "Take away a watermark that was added to your document.", fields: [{ id: "text", label: "Text of the watermark", kind: "text", default: "", help: "Leave empty to look for whatever repeats on every page" }] },
  { id: "edit-metadata", name: "Edit title and author", group: "Edit", accept: PDF, max: 1, action: "Save PDF", screen: "metadata", also: ["title", "author", "properties", "document information"], blurb: "Change the title, author, subject and keywords." },
  { id: "viewer-preferences", name: "Opening view", group: "Edit", accept: PDF, action: "Save PDF", also: ["viewer preferences", "initial view"], blurb: "Choose how the PDF opens in a reader.",
    fields: [{ id: "layout", label: "Pages", kind: "choice", default: "SinglePage", choices: [["SinglePage", "One page"], ["OneColumn", "Scrolling"], ["TwoPageLeft", "Two pages"], ["TwoPageRight", "Two pages, cover alone"]] }, { id: "mode", label: "Side panel", kind: "choice", default: "UseNone", choices: [["UseNone", "None"], ["UseOutlines", "Bookmarks"], ["UseThumbs", "Thumbnails"], ["FullScreen", "Full screen"]] }, { id: "showTitle", label: "Show the title instead of the file name", kind: "toggle", default: true }] },

  // Convert from PDF
  fromPdf("pdf-to-word", "Word", "Get a Word document that you can edit.", [], ["docx", "doc"], true),
  fromPdf("pdf-to-excel", "Excel", "Get the tables of a PDF in a spreadsheet.", [{ id: "sheets", label: "Sheets", kind: "choice", default: "page", choices: [["page", "One per page"], ["one", "All in one"]] }], ["xlsx", "tables"], true),
  fromPdf("pdf-to-powerpoint", "PowerPoint", "Get slides that you can edit.", [], ["pptx", "ppt", "slides"], true),
  fromPdf("pdf-to-jpg", "JPG", "Save each page as a picture.", [dpi("150"), { id: "quality", label: "Compression", kind: "slider", default: 90, min: 30, max: 100, step: 5, unit: "%" }, pages], ["image", "picture", "jpeg"], true),
  fromPdf("pdf-to-png", "PNG", "Save each page as a sharp picture.", [dpi("150"), { id: "transparent", label: "Transparent background", kind: "toggle", default: false }, pages], ["image"]),
  fromPdf("pdf-to-webp", "WebP", "Save each page as a light picture for the web.", [dpi("150"), pages]),
  fromPdf("pdf-to-tiff", "TIFF", "Save all the pages in one TIFF.", [dpi("300"), pages], ["tif", "fax"]),
  fromPdf("pdf-to-bmp", "BMP", "Save each page as a BMP picture.", [dpi("150"), pages]),
  fromPdf("pdf-to-gif", "GIF", "Turn the pages into GIF pictures or one animation.", [dpi("96"), { id: "animated", label: "One animated GIF", kind: "toggle", default: false }, pages]),
  fromPdf("pdf-to-svg", "SVG", "Save each page as a drawing that stays sharp at any size.", [pages], ["vector"]),
  fromPdf("pdf-to-text", "text", "Get the plain text.", [], ["txt", "extract text", "copy text"]),
  fromPdf("pdf-to-markdown", "Markdown", "Get clean Markdown with headings, lists and tables.", [], ["md", "llm"]),
  fromPdf("pdf-to-html", "HTML", "Get a web page.", [{ id: "style", label: "Page", kind: "choice", default: "flow", choices: [["flow", "Text that adapts to the screen"], ["exact", "Same look as the PDF"]] }], ["web"]),
  fromPdf("pdf-to-epub", "EPUB", "Read a PDF comfortably on an e-reader.", [], ["ebook", "kindle", "kobo"]),
  fromPdf("pdf-to-csv", "CSV", "Get the tables as CSV files.", [separator], ["tables", "data"]),
  fromPdf("pdf-to-mobi", "MOBI", "Get a book for older Kindles.", [], ["kindle", "azw3"]),
  fromPdf("pdf-to-xml", "XML", "Get the text with its place and style, for programs.", [], ["data"]),
  fromPdf("pdf-to-long-image", "long image", "Put all the pages in one tall picture.", [dpi("96"), pages], ["stitch", "scroll"]),
  fromPdf("pdf-to-rtf", "RTF", "Get rich text for any word processor."),
  fromPdf("pdf-to-odt", "ODT", "Get a document for LibreOffice or OpenOffice.", [], ["openoffice"]),
  fromPdf("pdf-to-ods", "ODS", "Get the tables in a LibreOffice spreadsheet.", [], ["openoffice"]),
  fromPdf("pdf-to-odp", "ODP", "Get slides for LibreOffice.", [], ["openoffice"]),
  fromPdf("pdf-to-pdfa", "PDF/A", "Make an archive copy, with its fonts inside, for a long life.", [{ id: "level", label: "Version", kind: "choice", default: "2", choices: [["1", "PDF/A-1b"], ["2", "PDF/A-2b"], ["3", "PDF/A-3b"]] }], ["archive", "iso 19005"]),
  { id: "extract-images", name: "Extract images", group: "Convert from PDF", accept: PDF, action: "Extract images", also: ["pictures", "photos"], blurb: "Get the pictures inside a PDF, as they are stored in it.", fields: [{ id: "smallest", label: "Ignore pictures smaller than", kind: "number", default: 32, min: 1, unit: "px" }] },
  { id: "extract-attachments", name: "Extract attachments", group: "Convert from PDF", accept: PDF, action: "Extract", also: ["embedded files"], blurb: "Get the files attached to a PDF." },
  { id: "form-to-csv", name: "Form answers to CSV", group: "Convert from PDF", accept: PDF, action: "Get the answers", also: ["form data", "export fields", "survey", "excel"], blurb: "Gather the answers of filled forms in one table, with a line for each PDF.", fields: [separator] },
  { id: "comments-to-csv", name: "Comments to CSV", group: "Convert from PDF", accept: PDF, action: "Get the comments", also: ["highlights", "notes", "annotations", "review", "export"], blurb: "List the comments and highlighted passages of PDFs, with their page and author.", fields: [separator] },

  // Convert to PDF
  { id: "convert-to-pdf", name: "Anything to PDF", group: "Convert to PDF", accept: [], action: "Convert to PDF", also: ["converter", "file converter"], blurb: "Drop any file: documents, pictures, books, emails and more." },
  toPdf("word-to-pdf", "Word", [".docx", ".docm", ".dotx", ".dotm", ".doc", ".dot"], ["docx", "doc"], true),
  toPdf("powerpoint-to-pdf", "PowerPoint", [".pptx", ".ppsx", ".pptm", ".potx", ".ppsm", ".ppt", ".pps", ".pot"], ["pptx", "ppt", "slides"], true),
  toPdf("excel-to-pdf", "Excel", [".xlsx", ".xlsm", ".xltx", ".xltm", ".xls", ".xlsb"], ["xlsx", "xls", "spreadsheet"], true),
  { ...toPdf("jpg-to-pdf", "JPG", IMAGES, ["image to pdf", "photo", "picture", "screenshot", "jpeg"], true), blurb: "Put your pictures in one PDF, in the order you want.",
    fields: [{ id: "paper", label: "Page size", kind: "choice", default: "fit", choices: [["fit", "Same as the picture"], ["a4", "A4"], ["letter", "US Letter"]] }, orientation, { ...margin, label: "Margin", default: 0 }, { id: "together", label: "All in one PDF", kind: "toggle", default: true }] },
  toPdf("png-to-pdf", "PNG", [".png"]), toPdf("heic-to-pdf", "HEIC", [".heic", ".heif"], ["iphone photo"]), toPdf("webp-to-pdf", "WebP", [".webp"]),
  toPdf("tiff-to-pdf", "TIFF", [".tif", ".tiff"]), toPdf("svg-to-pdf", "SVG", [".svg"]), toPdf("gif-to-pdf", "GIF", [".gif"]), toPdf("bmp-to-pdf", "BMP", [".bmp"]), toPdf("psd-to-pdf", "Photoshop", [".psd"], ["psd"]),
  { ...toPdf("html-to-pdf", "HTML", [".html", ".htm", ".xhtml", ".mhtml", ".zip"], ["web page"]), blurb: "Turn HTML files into PDF, with text you can select.", fields: [{ ...paper, default: "auto", choices: [["auto", "As the page says"], ...paper.choices!] }, { ...orientation, choices: [["auto", "As the page says"], ["portrait", "Portrait"], ["landscape", "Landscape"]] }, { ...margin, label: "Margin", default: 50 }] },
  { id: "webpage-to-pdf", name: "Web page to PDF", group: "Convert to PDF", accept: [], max: 0, action: "Convert to PDF", also: ["url", "website", "link"], blurb: "Paste an address and get the page as a PDF.", fields: [{ id: "url", label: "Address", kind: "text", default: "", placeholder: "https://example.com" }, paper] },
  onPaper(toPdf("text-to-pdf", "Text", [".txt", ".log", ".text", ".json"], ["txt"])), onPaper(toPdf("markdown-to-pdf", "Markdown", [".md", ".markdown"])), toPdf("rtf-to-pdf", "RTF", [".rtf"]), onPaper(toPdf("csv-to-pdf", "CSV", [".csv", ".tsv"])),
  { ...toPdf("epub-to-pdf", "EPUB", [".epub", ".mobi", ".azw3", ".azw", ".fb2", ".prc"], ["ebook", "mobi", "fb2", "kindle"]), blurb: "Turn EPUB, MOBI and FB2 books into PDF.", fields: [{ id: "paper", label: "Page size", kind: "choice", default: "a5", choices: [["a5", "A5"], ["a4", "A4"], ["letter", "US Letter"]] }, { id: "size", label: "Text size", kind: "number", default: 11, min: 6, max: 30, unit: "pt" }] },
  toPdf("comic-to-pdf", "Comic book", [".cbz", ".cbr", ".cb7", ".cbt"], ["cbz", "cbr"]),
  toPdf("odt-to-pdf", "ODT", [".odt", ".ott", ".fodt"], ["openoffice"]), toPdf("ods-to-pdf", "ODS", [".ods", ".ots", ".fods"], ["openoffice"]), toPdf("odp-to-pdf", "ODP", [".odp", ".otp", ".fodp"], ["openoffice"]), toPdf("odg-to-pdf", "ODG", [".odg", ".fodg"], ["openoffice"]),
  toPdf("numbers-to-pdf", "Apple Numbers", [".numbers"], ["iwork"]),
  toPdf("xps-to-pdf", "XPS", [".xps", ".oxps"]), toPdf("djvu-to-pdf", "DjVu", [".djvu", ".djv"]), toPdf("ps-to-pdf", "PostScript", [".ps", ".eps"], ["eps"]), toPdf("ai-to-pdf", "Illustrator", [".ai"]),
  toPdf("dxf-to-pdf", "AutoCAD", [".dxf", ".dwg"], ["dwg", "dxf", "cad"]), onPaper(toPdf("email-to-pdf", "Email", [".eml", ".msg"], ["eml", "outlook"])), onPaper(toPdf("xml-to-pdf", "XML", [".xml"])), onPaper(toPdf("chm-to-pdf", "CHM", [".chm"])), toPdf("dicom-to-pdf", "DICOM", [".dcm", ".dicom"], ["medical"]),
  { ...toPdf("zip-to-pdf", "ZIP", [".zip"]), blurb: "Turn all the files of a ZIP into one PDF." },

  // Optimize
  { id: "compress-pdf", name: "Compress PDF", group: "Optimize", popular: true, accept: PDF, action: "Compress", also: ["reduce size", "smaller", "shrink"], blurb: "Make a PDF lighter while keeping it sharp.",
    fields: [{ id: "level", label: "Compression", kind: "choice", default: "medium", choices: [["light", "Light, best quality"], ["medium", "Balanced"], ["strong", "Strong, smallest file"], ["target", "Reach a size"]] }, { id: "megabytes", label: "Size to reach", kind: "number", default: 1, min: 0.05, step: 0.05, unit: "MB", when: ["level", "target"] }] },
  { id: "ocr-pdf", name: "OCR PDF", group: "Optimize", popular: true, accept: [...PDF, ...IMAGES], action: "Recognize text", also: ["scan to text", "searchable", "recognize"], blurb: "Make scans searchable, so that you can select and copy their text.",
    fields: [language, { id: "output", label: "Result", kind: "choice", default: "pdf", choices: [["pdf", "Searchable PDF"], ["text", "Text file"]] }, { id: "skip", label: "Skip pages that already have text", kind: "toggle", default: true }] },
  { id: "repair-pdf", name: "Repair PDF", group: "Optimize", accept: PDF, action: "Repair", also: ["fix", "corrupt", "damaged"], blurb: "Recover a damaged PDF that no longer opens." },
  { id: "deskew-pdf", name: "Straighten scans", group: "Optimize", accept: PDF, action: "Straighten", also: ["deskew"], blurb: "Level pages that were scanned at an angle." },
  { id: "grayscale-pdf", name: "Grayscale PDF", group: "Optimize", accept: PDF, action: "Convert", also: ["black and white"], blurb: "Remove the colors, to print cheaper." },
  { id: "invert-pdf", name: "Invert colors", group: "Optimize", accept: PDF, action: "Invert", also: ["dark mode", "negative"], blurb: "Light text on a dark page, or the reverse." },
  { id: "adjust-colors", name: "Adjust colors", group: "Optimize", accept: PDF, action: "Apply", also: ["brightness", "contrast", "clean scan"], blurb: "Change the brightness, contrast and saturation, or clean a gray scan.",
    fields: [{ id: "brightness", label: "Brightness", kind: "slider", default: 0, min: -100, max: 100, step: 5 }, { id: "contrast", label: "Contrast", kind: "slider", default: 0, min: -100, max: 100, step: 5 }, { id: "saturation", label: "Saturation", kind: "slider", default: 0, min: -100, max: 100, step: 5 }] },
  { id: "clean-scan", name: "Clean a scan", group: "Optimize", accept: PDF, action: "Clean", also: ["enhance", "shadow remover", "whiten"], blurb: "Whiten the paper, remove shadows and darken the text.", fields: [{ id: "look", label: "Result", kind: "choice", default: "color", choices: [["color", "Color"], ["gray", "Gray"], ["black", "Black and white"]] }] },
  { id: "scanned-look", name: "Make it look scanned", group: "Optimize", accept: PDF, action: "Convert", also: ["pdf to scanned pdf", "scanner effect"], blurb: "Give a PDF the look of a paper scan.", fields: [{ id: "gray", label: "Grayscale", kind: "toggle", default: true }, { id: "tilt", label: "Slight tilt", kind: "toggle", default: true }] },
  { id: "text-to-outlines", name: "Text to outlines", group: "Optimize", accept: PDF, action: "Convert", also: ["outline fonts", "curves"], blurb: "Turn letters into shapes, so that no font is needed." },
  { id: "pdf-to-cmyk", name: "Print-ready PDF", group: "Optimize", accept: PDF, action: "Convert to CMYK", also: ["cmyk", "print shop"], blurb: "Convert the colors to CMYK for a print shop." },
  { id: "web-optimize", name: "Optimize for web", group: "Optimize", accept: PDF, action: "Optimize", also: ["linearize", "fast web view"], blurb: "Let the first page show before the whole file is loaded." },
  { id: "rasterize-pdf", name: "Rasterize PDF", group: "Optimize", accept: PDF, action: "Rasterize", also: ["pdf to image pdf"], blurb: "Turn every page into a picture, so that nothing can be selected.", fields: [dpi("150")] },
  { id: "flatten-pdf", name: "Flatten PDF", group: "Optimize", accept: PDF, action: "Flatten", also: ["lock form"], blurb: "Make form fields and annotations part of the page.", fields: [{ id: "what", label: "Flatten", kind: "choice", default: "all", choices: [["all", "Fields and annotations"], ["fields", "Only fields"], ["annotations", "Only annotations"]] }] },

  // Security
  { id: "protect-pdf", name: "Protect PDF", group: "Security", popular: true, accept: PDF, action: "Protect", also: ["password", "encrypt", "lock"], blurb: "Ask for a password to open, print or copy.",
    fields: [{ id: "password", label: "Password to open", kind: "password", default: "" }, { id: "owner", label: "Password to change permissions", kind: "password", default: "", help: "Optional" }, { id: "print", label: "Allow printing", kind: "toggle", default: true }, { id: "copy", label: "Allow copying", kind: "toggle", default: true }, { id: "modify", label: "Allow changes", kind: "toggle", default: true }] },
  { id: "unlock-pdf", name: "Unlock PDF", group: "Security", popular: true, accept: PDF, action: "Unlock", also: ["remove password", "decrypt"], blurb: "Remove the password and the restrictions of a PDF you can open." },
  editor("sign-pdf", "Sign PDF", "sign", "Draw, type or import your signature, and place it.", ["signature", "e-sign", "electronic signature", "initials"], true),
  { id: "certify-pdf", name: "Digital certificate", group: "Security", accept: PDF, action: "Sign", also: ["digital signature", "p12", "pfx"], blurb: "Seal a PDF with your own certificate file, so that any later change shows.",
    fields: [{ id: "certificate", label: "Certificate", kind: "file", accept: [".p12", ".pfx"], default: null }, { id: "password", label: "Password of the certificate", kind: "password", default: "" }, { id: "reason", label: "Reason", kind: "text", default: "" }, { id: "place", label: "Place", kind: "text", default: "" }] },
  { id: "verify-signatures", name: "Check signatures", group: "Security", accept: PDF, action: "Check", also: ["validate signature"], blurb: "See who signed a PDF, and whether it changed since." },
  editor("redact-pdf", "Redact PDF", "redact", "Remove names, numbers and pictures for good, not just cover them.", ["censor", "black out", "hide text"]),
  { id: "remove-metadata", name: "Remove metadata", group: "Security", accept: PDF, action: "Clean", also: ["privacy", "sanitize", "hidden data"], blurb: "Remove the author, dates, attachments and scripts hidden in a PDF.",
    fields: [{ id: "scripts", label: "Remove scripts and actions", kind: "toggle", default: true }, { id: "attachments", label: "Remove attached files", kind: "toggle", default: true }] },
  { id: "remove-annotations", name: "Remove annotations", group: "Security", accept: PDF, action: "Remove", also: ["comments", "highlights"], blurb: "Delete the comments, highlights and drawings.", fields: [{ id: "links", label: "Remove links too", kind: "toggle", default: false }] },
  { id: "generate-password", name: "Password generator", group: "Security", accept: [], max: 0, action: "Generate", screen: "password", blurb: "Make a strong password, on your device." },

  // View
  { id: "pdf-reader", name: "PDF reader", group: "View", accept: PDF, max: 1, action: "Open", screen: "reader", also: ["viewer", "open", "search in pdf"], blurb: "Read, search, print and present a PDF." },
  { id: "compare-pdf", name: "Compare PDFs", group: "View", accept: PDF, min: 2, max: 2, action: "Compare", screen: "compare", also: ["difference", "diff"], blurb: "See what changed between two versions, in the text and on the page." },
  { id: "search-pdfs", name: "Search in PDFs", group: "View", accept: PDF, action: "Search", also: ["find text"], blurb: "Look for words in many PDFs at once.", fields: [{ id: "text", label: "Text to find", kind: "text", default: "" }] },
  { id: "pdf-info", name: "PDF information", group: "View", accept: PDF, action: "Show information", also: ["fonts", "page size", "word count", "version"], blurb: "See the size, fonts, security and word count of a PDF." },
  { id: "check-pdfa", name: "Check PDF/A", group: "View", accept: PDF, action: "Check", also: ["validate"], blurb: "Look for what keeps a PDF from being a valid archive." },
  { id: "pdf-to-speech", name: "Read aloud", group: "View", accept: PDF, max: 1, action: "Read", screen: "speech", also: ["text to speech", "listen", "audio"], blurb: "Listen to a PDF, at your own speed." },

  // Create
  { id: "create-pdf", name: "Create PDF", group: "Create", accept: [], max: 0, action: "Create PDF", screen: "write", also: ["blank", "new", "write pdf"], blurb: "Write a document and save it as a PDF." },
  { id: "scan-to-pdf", name: "Scan to PDF", group: "Create", popular: true, accept: IMAGES, action: "Create PDF", screen: "scan", also: ["camera", "scanner", "document photo"], blurb: "Use your camera as a scanner, with the edges straightened." },
  { id: "photo-collage", name: "Photo collage", group: "Create", accept: IMAGES, min: 2, action: "Create collage", blurb: "Put several pictures on each page.", fields: [{ id: "columns", label: "Pictures across", kind: "number", default: 2, min: 1, max: 8 }, { id: "rows", label: "Pictures down", kind: "number", default: 3, min: 1, max: 8 }, paper, { id: "gap", label: "Space between", kind: "number", default: 10, min: 0, max: 100, unit: "pt" }, { id: "crop", label: "Fill each frame", kind: "toggle", default: true }] },
  { id: "create-invoice", name: "Create invoice", group: "Create", accept: [], max: 0, action: "Create invoice", screen: "invoice", also: ["bill", "factur-x", "zugferd", "e-invoice"], blurb: "Fill in a simple invoice, with a Factur-X electronic version if needed." },
  { id: "read-einvoice", name: "Read e-invoice", group: "Create", accept: [".xml", ".pdf"], action: "Read", also: ["xrechnung", "ubl", "zugferd", "factur-x"], blurb: "Turn an electronic invoice into a readable PDF, and check its totals." },
  { id: "qr-code", name: "QR code", group: "Create", accept: [], max: 0, action: "Create QR code", blurb: "Make a QR code that never expires.", fields: [{ id: "text", label: "Address or text", kind: "text", default: "", placeholder: "https://example.com" }, { id: "format", label: "Format", kind: "choice", default: "png", choices: [["png", "PNG"], ["svg", "SVG"], ["pdf", "PDF"]] }, color("#000000")] },
  { id: "compress-images", name: "Compress images", group: "Create", accept: IMAGES, action: "Compress", blurb: "Make pictures lighter, many at once.", fields: [{ id: "quality", label: "Quality", kind: "slider", default: 75, min: 20, max: 95, step: 5, unit: "%" }, { id: "widest", label: "Largest side", kind: "number", default: 0, min: 0, unit: "px", help: "0 keeps the size" }] },
  imageTo("png-to-jpg", "PNG to JPG", [".png"]), imageTo("jpg-to-png", "JPG to PNG", [".jpg", ".jpeg", ".jfif"]), imageTo("heic-to-jpg", "HEIC to JPG", [".heic", ".heif"]), imageTo("heic-to-png", "HEIC to PNG", [".heic", ".heif"]), imageTo("webp-to-jpg", "WebP to JPG", [".webp"]), imageTo("webp-to-png", "WebP to PNG", [".webp"]), imageTo("png-to-webp", "PNG to WebP", [".png", ".jpg", ".jpeg"]), imageTo("svg-to-jpg", "SVG to JPG", [".svg"]), imageTo("svg-to-png", "SVG to PNG", [".svg"]),
  { id: "csv-to-excel", name: "CSV to Excel", group: "Create", accept: [".csv", ".tsv"], action: "Convert", blurb: "Turn CSV files into a spreadsheet." },
  { id: "xls-to-xlsx", name: "XLS to XLSX", group: "Create", accept: [".xls"], action: "Convert", blurb: "Bring the values and formulas of old Excel files into the new format." },

  // Smart
  { id: "chat-pdf", name: "Chat with PDF", group: "Smart", accept: PDF, max: 1, action: "Ask", screen: "chat", mode: "chat", also: ["ai", "ask", "assistant", "question"], blurb: "Ask questions and see the passages that answer them." },
  { id: "summarize-pdf", name: "Summarize PDF", group: "Smart", accept: PDF, max: 1, action: "Summarize", screen: "chat", mode: "summary", also: ["ai", "summary", "tldr"], blurb: "Get the main sentences of each part, with their page." },
  { id: "quiz-pdf", name: "Quiz and flashcards", group: "Smart", accept: PDF, max: 1, action: "Create", screen: "chat", mode: "quiz", also: ["ai", "study", "question generator"], blurb: "Turn a PDF into questions to study with." },
  { id: "mind-map", name: "Mind map", group: "Smart", accept: PDF, max: 1, action: "Create", screen: "chat", mode: "map", also: ["ai", "diagram"], blurb: "See the ideas of a PDF as a map." },
  { id: "translate-pdf", name: "Translate PDF", group: "Smart", accept: PDF, max: 1, action: "Translate", screen: "translate", also: ["language", "ai"], blurb: "Translate a PDF and keep its layout. The model runs on your device." },
  { id: "spellcheck-pdf", name: "Spellcheck PDF", group: "Smart", accept: PDF, max: 1, action: "Check", screen: "spellcheck", also: ["typos", "grammar"], blurb: "Find the spelling mistakes of a PDF." },
  { id: "speech-to-text", name: "Speech to text", group: "Smart", accept: [".mp3", ".wav", ".m4a", ".ogg", ".flac", ".webm", ".mp4"], max: 1, action: "Transcribe", screen: "transcribe", also: ["transcribe", "audio", "dictation", "whisper"], blurb: "Turn a recording into text or a PDF." },
  { id: "workflow", name: "Workflow", group: "Smart", accept: PDF, action: "Run", screen: "workflow", also: ["automate", "batch", "chain"], blurb: "Chain several tools and run them on many files." },
];

export const GROUPS = ["Organize", "Edit", "Convert from PDF", "Convert to PDF", "Optimize", "Security", "View", "Create", "Smart"] as const;
export const toolById = new Map(TOOLS.map((tool) => [tool.id, tool]));

/** The files a tool takes at most: 0 when it starts from nothing. */
export const maxFiles = (tool: Tool): number => tool.max ?? Infinity;
