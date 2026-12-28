// Writes docs/features.md: what the leading sites offer, as listed on their own pages on 28 December 2026, and our tool for each feature.
import { writeFileSync } from "node:fs";
import { toolById, TOOLS } from "../src/tools";

const SITES: Record<string, string> = {
  I: "iLovePDF", S: "Smallpdf", J: "Sejda", K: "PDF24", O: "PDF2Go", A: "Adobe Acrobat online", F: "FreePDFConvert", C: "PDF Candy", T: "pdftool.io", X: "Xodo",
  B: "Soda PDF", H: "HiPDF", L: "LightPDF", W: "TinyWow", E: "PDFescape", P: "pdfFiller", D: "DocHub", G: "PDF Guru", V: "CleverPDF", Y: "DeftPDF",
};

// feature, the sites that have it, our tools
const FEATURES: [string, string, string[]][] = [
  ["Merge", "ISJKOAFCTXBHLWEPDGVY", ["merge-pdf"]],
  ["Split (pages, size, bookmarks, text)", "ISJKOAFCXBHLWPGVY", ["split-pdf"]],
  ["Compress", "ISJKOAFCTXBHLWEPGVY", ["compress-pdf"]],
  ["Edit existing text", "ISJKOACTXBHLWEPGY", ["edit-pdf"]],
  ["Add text", "ISJKOACXBHLWEPG", ["add-text"]],
  ["Add images", "IJKCTBHEPDG", ["add-image"]],
  ["Annotate, highlight, draw", "ISKCTXHLWEPDG", ["annotate-pdf"]],
  ["Whiteout, erase", "JCLD", ["whiteout-pdf"]],
  ["Find and replace text", "HL", ["replace-text"]],
  ["Fill forms", "ISJKACTXHLEPDGY", ["fill-pdf"]],
  ["Create fillable forms", "IJKLEPD", ["create-form"]],
  ["Sign", "ISJKOACXBHLWEPDGY", ["sign-pdf"]],
  ["Redact", "ISJKOFTXHLPY", ["redact-pdf"]],
  ["Organize, reorder pages", "ISJKOACXHWPGVY", ["organize-pdf"]],
  ["Delete pages", "ISJKAFCTXBLWPGVY", ["delete-pages"]],
  ["Extract pages", "ISJKOACGY", ["extract-pages"]],
  ["Rotate", "ISJKOAFCTXBHLWGVY", ["rotate-pdf"]],
  ["Crop", "ISJKOACTXHLWGY", ["crop-pdf"]],
  ["Page numbers", "ISJKOACTWEV", ["page-numbers"]],
  ["Watermark", "ISJKOCBLWEVY", ["watermark-pdf"]],
  ["Remove a watermark", "LWG", ["remove-watermark"]],
  ["Header and footer", "JKCY", ["header-footer"]],
  ["Bates numbering", "JY", ["bates-numbering"]],
  ["Alternate and mix", "JY", ["mix-pdf"]],
  ["Split pages in half", "JKY", ["halve-pages"]],
  ["Several pages per sheet", "JKOY", ["pages-per-sheet"]],
  ["Booklet", "KO", ["booklet"]],
  ["Poster", "KO", ["poster"]],
  ["Overlay", "K", ["overlay-pdf"]],
  ["Resize pages", "JKOCBLY", ["resize-pages"]],
  ["Flip", "J", ["flip-pdf"]],
  ["Rename by content", "J", ["rename-pdf"]],
  ["Bookmarks", "JK", ["bookmarks"]],
  ["Links", "", ["edit-links"]],
  ["Edit metadata", "JKCL", ["edit-metadata"]],
  ["Opening view", "K", ["viewer-preferences"]],
  ["Protect with a password", "ISJKOAFCTBHLWEPGVY", ["protect-pdf"]],
  ["Unlock", "ISJKOFCTBHLWGVY", ["unlock-pdf"]],
  ["Remove metadata", "KC", ["remove-metadata"]],
  ["Remove annotations", "JL", ["remove-annotations"]],
  ["Certificate signature", "", ["certify-pdf"]],
  ["Check signatures", "K", ["verify-signatures"]],
  ["Password generator", "K", ["generate-password"]],
  ["Text recognition in scans", "ISJKOACTXBHLGY", ["ocr-pdf"]],
  ["Repair", "IJKOFCLY", ["repair-pdf"]],
  ["Straighten scans", "JKLY", ["deskew-pdf"]],
  ["Clean scans", "L", ["clean-scan"]],
  ["Make it look scanned", "L", ["scanned-look"]],
  ["Grayscale", "JKCY", ["grayscale-pdf"]],
  ["Invert or adjust colors", "K", ["invert-pdf", "adjust-colors"]],
  ["CMYK, print-ready", "KF", ["pdf-to-cmyk"]],
  ["Optimize for web", "KO", ["web-optimize"]],
  ["Rasterize", "K", ["rasterize-pdf"]],
  ["Flatten", "SJKFCTXLY", ["flatten-pdf"]],
  ["Text to outlines", "L", ["text-to-outlines"]],
  ["Reader", "SKCXBE", ["pdf-reader"]],
  ["Compare", "IKOXL", ["compare-pdf"]],
  ["Search in many PDFs", "K", ["search-pdfs"]],
  ["Document information", "K", ["pdf-info"]],
  ["Check PDF/A", "KOX", ["check-pdfa"]],
  ["Read aloud", "O", ["pdf-to-speech"]],
  ["PDF to Word", "ISJKOAFCTXBHLWEPGV", ["pdf-to-word"]],
  ["PDF to Excel, CSV", "ISJKOAFCTXBHLWGV", ["pdf-to-excel", "pdf-to-csv"]],
  ["PDF to PowerPoint", "ISJKOAFCTXBHLWGV", ["pdf-to-powerpoint"]],
  ["PDF to pictures (JPG, PNG, TIFF, SVG...)", "ISJKOAFCTXBHLWGV", ["pdf-to-jpg", "pdf-to-png", "pdf-to-webp", "pdf-to-tiff", "pdf-to-bmp", "pdf-to-gif", "pdf-to-svg"]],
  ["PDF to one long picture", "L", ["pdf-to-long-image"]],
  ["PDF to text, RTF", "JKOCTXLW", ["pdf-to-text", "pdf-to-rtf"]],
  ["PDF to Markdown", "IKFTLY", ["pdf-to-markdown"]],
  ["PDF to HTML, XML", "KTXH", ["pdf-to-html", "pdf-to-xml"]],
  ["PDF to EPUB, MOBI", "KOCTWGVY", ["pdf-to-epub", "pdf-to-mobi"]],
  ["PDF to OpenDocument", "KC", ["pdf-to-odt", "pdf-to-ods", "pdf-to-odp"]],
  ["PDF to PDF/A", "ISKOFCTXLY", ["pdf-to-pdfa"]],
  ["Extract images", "JKFCHWVY", ["extract-images"]],
  ["Extract attachments", "", ["extract-attachments"]],
  ["Word, Excel, PowerPoint to PDF", "ISJKOAFCTXBHLWVY", ["word-to-pdf", "excel-to-pdf", "powerpoint-to-pdf"]],
  ["Pictures to PDF (JPG, PNG, HEIC...)", "ISJKOAFCTXBHLWGVY", ["jpg-to-pdf", "png-to-pdf", "heic-to-pdf", "webp-to-pdf", "tiff-to-pdf", "svg-to-pdf", "gif-to-pdf", "bmp-to-pdf", "psd-to-pdf"]],
  ["HTML or web page to PDF", "ISJKOFCTBLWY", ["html-to-pdf", "webpage-to-pdf"]],
  ["Text, Markdown, RTF, CSV to PDF", "SKOACTBL", ["text-to-pdf", "markdown-to-pdf", "rtf-to-pdf", "csv-to-pdf"]],
  ["Books and comics to PDF", "SKOFCTLWVY", ["epub-to-pdf", "comic-to-pdf"]],
  ["OpenDocument to PDF", "SKFCLV", ["odt-to-pdf", "ods-to-pdf", "odp-to-pdf", "odg-to-pdf"]],
  ["Apple Pages, Numbers, Keynote to PDF", "SFC", ["numbers-to-pdf"]],
  ["CAD to PDF", "FCLG", ["dxf-to-pdf"]],
  ["Email to PDF", "KCW", ["email-to-pdf"]],
  ["Rarer formats to PDF (XPS, DjVu, PostScript, CHM...)", "SKOAFCTHLWY", ["xps-to-pdf", "djvu-to-pdf", "ps-to-pdf", "ai-to-pdf", "xml-to-pdf", "chm-to-pdf", "dicom-to-pdf", "zip-to-pdf"]],
  ["Create a PDF from nothing", "KOCWPG", ["create-pdf"]],
  ["Scan with the camera", "ISKTL", ["scan-to-pdf"]],
  ["Photo collage", "K", ["photo-collage"]],
  ["Invoices, electronic invoices", "KLY", ["create-invoice", "read-einvoice"]],
  ["QR code", "KG", ["qr-code"]],
  ["Convert and compress pictures", "KXBHLGV", ["compress-images", "png-to-jpg", "jpg-to-png", "heic-to-jpg", "heic-to-png", "webp-to-jpg", "webp-to-png", "png-to-webp", "svg-to-jpg", "svg-to-png"]],
  ["Chat with a PDF", "SOACXBHLY", ["chat-pdf"]],
  ["Summarize", "ISOACBLG", ["summarize-pdf"]],
  ["Quiz, flashcards", "SA", ["quiz-pdf"]],
  ["Mind map", "AHL", ["mind-map"]],
  ["Translate", "ISOCBHLWGY", ["translate-pdf"]],
  ["Spellcheck", "OH", ["spellcheck-pdf"]],
  ["Speech to text", "OG", ["speech-to-text"]],
  ["Workflows", "IKJ", ["workflow"]],
  ["Remove blank pages", "", ["remove-blank-pages"]],
  ["Attach files", "", ["attach-files"]],
  ["Answers of many forms in one table", "", ["form-to-csv"]],
  ["Fill one form for many people", "", ["fill-from-list"]],
  ["List of comments and highlights", "", ["comments-to-csv"]],
  ["Ask other people to sign", "ABPD", []],
  ["Share by link, work as a team", "OTHEPD", []],
];

const covered = new Set(FEATURES.flatMap(([, , ids]) => ids));
const unlisted = FEATURES.flatMap(([, , ids]) => ids).filter((id) => !toolById.has(id));
if (unlisted.length) throw new Error(`These tools do not exist: ${unlisted.join(", ")}`);

const rows = FEATURES.toSorted((a, b) => b[1].length - a[1].length).map(([name, sites, ids]) => {
  const ours = ids.map((id) => toolById.get(id)!.name).join(", ") || "Not possible without a server and accounts";
  return `| ${name} | ${sites.length} | ${[...sites].map((site) => SITES[site]).join(", ") || "Not named on their pages"} | ${ours} |`;
});
const others = TOOLS.filter((tool) => !covered.has(tool.id)).map((tool) => tool.name).join(", ");
writeFileSync("docs/features.md", `# What the leading PDF sites offer, and what we have

Read on the sites' own pages on 28 December 2026. ${FEATURES.length} features over ${Object.keys(SITES).length} sites, most common first. A site may have a feature that its pages do not name.

| Feature | Sites | Which | Ours |
| --- | --- | --- | --- |
${rows.join("\n")}

Ours too, not counted above: ${others}.
`);
console.log(`${FEATURES.length} features, ${TOOLS.length} tools, not in the table: ${others}`);
