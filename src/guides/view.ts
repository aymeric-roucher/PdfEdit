import type { Guide } from "./index";

export const VIEW: Record<string, Guide> = {
  "pdf-reader": {
    title: "PDF reader online: open a PDF in the browser",
    description: "Read a PDF without installing anything: search, bookmarks, dark pages, two pages side by side, full screen and print. Free, and the file stays with you.",
    steps: ["Choose the PDF.", "Read, search or jump to a bookmark.", "Print it, or show it full screen."],
    facts: ["Dark pages are easier on the eyes at night, and do not change the file.", "Full screen shows a page at a time, for a talk."],
    questions: [
      ["Can I write on the PDF?", "Yes, with Edit PDF or Annotate PDF."],
      ["Is the document sent to a server?", "No. It is opened by your browser, like a picture from your disk."],
    ],
    related: ["annotate-pdf", "edit-pdf", "search-pdfs", "pdf-to-speech"],
  },
  "compare-pdf": {
    title: "Compare two PDF files and see the changes",
    description: "Find the differences between two versions of a PDF: words added or removed, and changes on the page. For contracts and drafts. Free, nothing uploaded.",
    steps: ["Choose the old version, then the new one. The comparison starts by itself.", "Go from one change to the next in the list.", "Press Overlay to see the pages on top of each other."],
    facts: ["Words that were removed and added are marked, even when the text moved to another line.", "The pages can also be laid over each other, to see changes in drawings."],
    questions: [
      ["Can I compare two scans?", "On the page, yes. To compare the words, recognize the text of both with OCR PDF first."],
      ["Can I compare a Word file with a PDF?", "Yes, after you convert it with Word to PDF."],
    ],
    related: ["verify-signatures", "overlay-pdf", "search-pdfs", "word-to-pdf"],
  },
  "search-pdfs": {
    title: "Search many PDFs at once for a word",
    description: "Look for a word or a phrase in a whole folder of PDFs, and see each passage with its file and page. No indexing, no program, free, no upload.",
    steps: ["Add all the PDFs.", "Write the words to look for.", "Press Search and read the passages."],
    facts: ["Accents and capitals do not matter: resume also finds Résumé.", "Results are sorted by file and page, with the first 200 passages of each file."],
    questions: [
      ["Why is a word not found that I can see?", "That page may be a scan. OCR PDF makes it searchable."],
      ["Is there a limit on files?", "No fixed one. Hundreds of long documents take a while."],
    ],
    related: ["ocr-pdf", "chat-pdf", "replace-text", "pdf-to-text"],
  },
  "pdf-info": {
    title: "PDF info: page size, fonts, words, security",
    description: "See what is in a PDF: number of pages and words, paper size, fonts, version, author and protection. A free word counter and font finder for PDFs.",
    steps: ["Choose the PDF.", "Press Show information.", "Read the details."],
    facts: ["The number of words is counted on the text of the pages.", "Fonts are listed by name, which tells you which one a document uses."],
    questions: [
      ["How do I count the words of a PDF?", "Open it here: the count is in the list. For a scan, recognize its text first."],
      ["How do I know if a PDF is A4 or Letter?", "The size of the pages is shown, with the name of the paper."],
    ],
    related: ["edit-metadata", "check-pdfa", "remove-metadata", "pdf-to-text"],
  },
  "check-pdfa": {
    title: "PDF/A check: is your PDF ready for archives?",
    description: "Look for the common problems that keep a PDF from being a valid PDF/A: missing fonts, encryption, scripts, attachments. Free, in your browser.",
    steps: ["Choose the PDF.", "Press Check.", "Read what is missing, if anything."],
    facts: ["It looks for the most common problems, not for every rule of the standard.", "It says which version of PDF/A the file claims to be."],
    questions: [
      ["Is this an official validation?", "No. For a legal archive, confirm with a full validator such as veraPDF."],
      ["How do I fix the problems?", "PDF to PDF/A makes a new file and corrects many of them. It is then checked in the same way."],
    ],
    related: ["pdf-to-pdfa", "pdf-info", "repair-pdf", "verify-signatures"],
  },
  "pdf-to-speech": {
    title: "Read a PDF aloud: free text to speech",
    description: "Listen to a PDF with the voices of your device. Choose the voice and the speed, and start at any page. Free, without sign up or a limit of characters.",
    steps: ["Choose the PDF.", "Choose a voice and a speed.", "Press Listen."],
    facts: ["Only voices that work on your device are offered, so the text is not sent to a voice service.", "Headers and page numbers that repeat are skipped."],
    questions: [
      ["Why do I have few voices?", "They come from your system. You can add some in its settings, under speech or accessibility."],
      ["Can I save the sound as MP3?", "No. Browsers do not let a page record these voices."],
    ],
    related: ["pdf-reader", "pdf-to-text", "speech-to-text", "ocr-pdf"],
  },
};
