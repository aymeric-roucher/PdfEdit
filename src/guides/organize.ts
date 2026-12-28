import type { Guide } from "./index";

export const ORGANIZE: Record<string, Guide> = {
  "merge-pdf": {
    title: "Merge PDF files free, in the order you want",
    description: "Combine PDF files and pictures into one PDF in your browser. Bookmarks, links and form fields come along. No sign up, no watermark, nothing uploaded.",
    steps: ["Choose your PDFs and pictures, or drop them on the page.", "Drag them into the order you want.", "Press Merge and download the single PDF."],
    facts: [
      "Each file can get a bookmark with its name, above the bookmarks it already had.",
      "Pages are copied whole: text stays text, and links, layers, attachments and form fields follow.",
      "Two forms with fields of the same name both keep their answers: the second set of fields gets new names.",
    ],
    questions: [
      ["Can I merge PDF and JPG files together?", "Yes. JPG, PNG, HEIC, WebP, TIFF and other pictures can be mixed with PDFs. Each picture becomes a page, and a TIFF with several pages gives several."],
      ["How many files can I combine?", "There is no fixed number. The files are joined by your own device, so its memory is the only limit."],
      ["What if one of the PDFs has a password?", "You are asked for it when you add the file. The merged PDF has no password: add one with Protect PDF."],
      ["Does a signed PDF stay signed after a merge?", "No. A merged file is a new document, so a digital signature no longer counts, and the tool says so."],
    ],
    related: ["organize-pdf", "mix-pdf", "compress-pdf", "split-pdf"],
  },
  "split-pdf": {
    title: "Split PDF by pages, size, bookmarks or text",
    description: "Split a PDF into several files: at chosen pages, every few pages, under a size in MB, at each bookmark or wherever a word appears. Free, without sign up.",
    steps: ["Choose the PDF to cut.", "Say where to cut: pages such as 1-3, 4-6, or a size, the bookmarks, or a text.", "Press Split, then download the parts one by one or in a ZIP."],
    facts: [
      "Splitting by size puts as many pages as fit in each file, which helps with the limit of an email.",
      "Splitting where a text appears starts a new file at each page with that text. It suits a pile of invoices in one PDF.",
      "By chapter cuts at the bookmarks of the first level, and names the files after them. It shows when the file has some.",
    ],
    questions: [
      ["How do I split a PDF into single pages?", "Leave the box of the pages empty and press Split. You get one file for each page."],
      ["Can I cut a PDF into parts under 5 MB?", "Yes. Choose By file size and write 5. A page that is larger than that by itself is named, so that you can compress it."],
      ["Does it work on a scan?", "By pages and by size, yes. To split where a text appears, recognize the text of the scan first with OCR PDF."],
    ],
    related: ["extract-pages", "delete-pages", "merge-pdf", "compress-pdf"],
  },
  "organize-pdf": {
    title: "Organize PDF pages: move, turn, delete, add",
    description: "Rearrange the pages of a PDF by dragging them. Turn, copy or delete pages, add a blank one or insert another file. Free, in your browser, with no account.",
    steps: ["Choose a PDF to see all its pages.", "Drag pages to move them, or select some to turn, copy or delete.", "Press Save PDF."],
    facts: [
      "You can insert the pages of other PDFs, or pictures, between two pages.",
      "Every change can be undone until you leave the page.",
      "It also works from the keyboard: arrows to go from page to page, Alt and an arrow to move one, R to turn it.",
    ],
    questions: [
      ["How do I select several pages at once?", "Use Select, or the choice of even and odd pages. What you do then applies to all of them."],
      ["Do the bookmarks still work after pages move?", "Yes. Bookmarks and links lead to the same page at its new place."],
      ["Can I combine two PDFs page by page?", "Yes. Insert the second file, then drag its pages where they belong. To alternate two piles of pages, Alternate and mix is quicker."],
    ],
    related: ["delete-pages", "rotate-pdf", "merge-pdf", "extract-pages"],
  },
  "delete-pages": {
    title: "Delete pages from a PDF, free and online",
    description: "Remove pages from a PDF: click the ones you do not want and save the rest. See every page first, and change your mind before saving. No account needed.",
    steps: ["Choose the PDF.", "Click each page to take out.", "Press the button, which says how many pages will go."],
    facts: [
      "Pages to delete stay in view, marked, until you save. Click again to keep one.",
      "What only the deleted pages used, such as their pictures, leaves the file too.",
      "At least one page has to stay.",
    ],
    questions: [
      ["Can I get the deleted pages back?", "The file you chose is not changed. The result is a new PDF, so keep the first one if you may need its pages."],
      ["How do I remove only the empty pages?", "Remove blank pages finds them by itself, also in scans with specks."],
    ],
    related: ["remove-blank-pages", "extract-pages", "organize-pdf", "split-pdf"],
  },
  "extract-pages": {
    title: "Extract pages from a PDF, in one file or many",
    description: "Take pages out of a PDF: click the ones to keep and save them together, or as one file per page. Free, without limits, and your PDF stays on your device.",
    steps: ["Choose the PDF.", "Click the pages you want, in one go or a few at a time.", "Tick One file per page if you want them apart, and press Extract."],
    facts: ["The pages keep their text, links and quality: they are copied, not drawn again.", "The document you started from is not changed."],
    questions: [
      ["What is the difference with Split PDF?", "Here you pick pages by looking at them. Split PDF cuts a whole document by a rule, such as every 10 pages."],
      ["Can I save pages as pictures instead?", "Yes, with PDF to JPG or PDF to PNG, where you can write which pages to take."],
    ],
    related: ["split-pdf", "delete-pages", "pdf-to-jpg", "organize-pdf"],
  },
  "rotate-pdf": {
    title: "Rotate PDF pages and save them for good",
    description: "Turn a PDF the right way up: rotate one page, a few or all of them, and save it so that it opens straight everywhere. Free, online, with nothing to install.",
    steps: ["Choose the PDF.", "Turn the pages that need it, or all of them at once.", "Press Save PDF."],
    facts: ["The turn is written in the file, unlike the one of a reader, which is forgotten when you close it.", "Quality does not change, since the content of the pages is not touched."],
    questions: [
      ["Why does my PDF open sideways again?", "Most readers only turn the view. Save it here, and every reader shows it turned."],
      ["Can I rotate by a small angle?", "Not here: pages turn by quarters. For a scan that leans a little, use Straighten scans."],
    ],
    related: ["deskew-pdf", "organize-pdf", "flip-pdf", "crop-pdf"],
  },
  "remove-blank-pages": {
    title: "Remove blank pages from a PDF automatically",
    description: "Find and delete the empty pages of a PDF, such as the backs of a double-sided scan. It can ignore specks and shadows. Free, for many files at once.",
    steps: ["Choose one or more PDFs.", "Say what blank means: nothing at all, or nothing but the specks of a scan.", "Press Remove blank pages."],
    facts: ["For scans, the edges of the page are ignored, since scanners leave shadows there.", "A page with a single word is not blank: fewer than 1 dot in 10,000 may differ from the paper."],
    questions: [
      ["Which setting should I use for a scan?", "Nothing but the specks of a scan. The first setting only takes pages where every dot has the same color."],
      ["Can it remove a page by mistake?", "A page with a very faint mark could be taken for a blank one. Compare the number of pages, and keep the first file."],
    ],
    related: ["delete-pages", "clean-scan", "mix-pdf", "ocr-pdf"],
  },
  "mix-pdf": {
    title: "Alternate and mix pages of two or more PDFs",
    description: "Interleave PDFs: take a page from each file in turn. Made for double-sided paper scanned one side at a time, with the backs in reverse order. Free.",
    steps: ["Choose the PDF of the fronts, then the one of the backs.", "Turn on the reverse order if the backs were scanned from the last one.", "Press Mix."],
    facts: ["Files can have different lengths: the pages that are left go at the end.", "You can take two or more pages each time instead of one."],
    questions: [
      ["How do I scan both sides with a simple feeder?", "Scan the pile, turn it over and scan it again. The second scan starts with the last page, so turn on Take the second file from its end."],
      ["Does it work with three files?", "Yes. A page is taken from each file in turn. Only the second one can be read from its end."],
    ],
    related: ["merge-pdf", "remove-blank-pages", "organize-pdf", "halve-pages"],
  },
  "halve-pages": {
    title: "Split PDF pages in half, for scanned books",
    description: "Cut double-page scans into single pages. Cut across the long side, or choose left and right or top and bottom. For books read from the right too. Free.",
    steps: ["Choose the PDF with double pages.", "Keep the automatic cut, or choose its direction.", "Press Split pages."],
    facts: ["Each half becomes a page of its own, in the order of reading.", "The other half is hidden, not deleted: it is still in the file, and another program can show it. To delete it, use Rasterize PDF on the result.", "Right half first is for books in Arabic, Hebrew or Japanese, which start on the right."],
    questions: [
      ["Is the cut always in the middle?", "Yes. If the fold is not in the middle of the scan, crop the pages first with Crop PDF."],
      ["Can I put the halves back together?", "Pages per sheet with 2 pages puts two pages side by side again."],
    ],
    related: ["crop-pdf", "pages-per-sheet", "deskew-pdf", "ocr-pdf"],
  },
  "pages-per-sheet": {
    title: "Put 2, 4 or more PDF pages on one sheet",
    description: "Print several PDF pages per sheet: 2, 4, 6, 9 or 16 on A4, US Letter or another paper, with or without a border. Saves paper and ink. Free and online.",
    steps: ["Choose the PDF.", "Choose how many pages go on each sheet, and the paper.", "Press Arrange, then print the result."],
    facts: ["The sheet is turned by itself when the pages fit larger that way.", "Links and bookmarks lead to the sheet that holds their page."],
    questions: [
      ["How do I print 2 pages per sheet?", "Choose 2, press Arrange and print the new PDF as usual. Any printer can do it, since the layout is in the file."],
      ["Is it the same as a booklet?", "No. Here the pages follow each other. Create booklet changes their order so that the printed pile can be folded."],
    ],
    related: ["booklet", "poster", "resize-pages", "halve-pages"],
  },
  booklet: {
    title: "Make a booklet from a PDF, ready to fold",
    description: "Turn a PDF into a booklet: pages are placed in pairs, in the right order for printing on both sides and folding. Free, for A4, A3, US Letter and more.",
    steps: ["Choose the PDF.", "Choose the paper you print on.", "Press Create booklet, print on both sides and fold the pile in the middle."],
    facts: ["Blank pages are left at the end when the number of pages is not a multiple of 4.", "The result says how many sheets of paper you need."],
    questions: [
      ["Which printer setting should I use?", "Print on both sides, turned on the short edge, at real size."],
      ["What size will the booklet be?", "Half of the paper: A4 sheets give an A5 booklet."],
    ],
    related: ["pages-per-sheet", "poster", "resize-pages", "page-numbers"],
  },
  poster: {
    title: "Print a PDF as a poster on several sheets",
    description: "Enlarge a PDF page over several sheets of A4 or US Letter to print a large poster at home. Choose the rows, the columns and the overlap to glue. Free.",
    steps: ["Choose the PDF.", "Write how many sheets go across and down, and choose the paper.", "Press Create poster, print the sheets at their real size and assemble them."],
    facts: ["Links are not kept, since the result is made to be printed.", "Sheets overlap by 15 points, about 5 mm, unless you change it. That strip helps to line them up.", "Text and drawings stay sharp at any size. A photo can look coarse when it is enlarged a lot."],
    questions: [
      ["In which order do the sheets come?", "From left to right, then top to bottom."],
      ["How many sheets make an A2 poster?", "Four A4 sheets, 2 across and 2 down, give a little less than A2 because of the overlap."],
    ],
    related: ["resize-pages", "pages-per-sheet", "booklet", "crop-pdf"],
  },
  "overlay-pdf": {
    title: "Overlay two PDFs: letterhead or background",
    description: "Put one PDF on top of or behind another, like a letterhead, a stamp or a background. On every page or page by page. Free, right in your browser.",
    steps: ["Choose the document.", "Add the other PDF, and say if it goes on top or behind.", "Press Overlay."],
    facts: ["With Repeat it on every page on, the pages of the second file are used in turn. With it off, page 1 of the second file goes on page 1 of the first, and so on.", "Both files keep their text, which can still be selected."],
    questions: [
      ["How do I add a letterhead to a PDF?", "Choose your letter first, then the letterhead as the other PDF, placed behind and repeated on every page."],
      ["Why is my background hidden?", "The pages of your document may be painted white. Place the other PDF on top instead."],
    ],
    related: ["watermark-pdf", "merge-pdf", "header-footer", "add-image"],
  },
  "attach-files": {
    title: "Attach files to a PDF: any format inside it",
    description: "Put a spreadsheet, a picture or any other file inside a PDF, so that everything travels in one document. Readers list them as attachments. Free, no account.",
    steps: ["Add the PDF that will hold the files.", "Add the files to put inside, of any kind.", "Press Attach."],
    facts: ["The first PDF of the list receives all the others, even when they are PDFs too.", "Files go in as they are, and come out the same."],
    questions: [
      ["How do people open the attached files?", "In a panel named Attachments, which most desktop readers have. Many phone and browser readers do not show it."],
      ["How do I take the files out again?", "Extract attachments gives back every file kept in a PDF."],
    ],
    related: ["extract-attachments", "merge-pdf", "protect-pdf", "compress-pdf"],
  },
  "resize-pages": {
    title: "Resize PDF pages to A4, Letter and other sizes",
    description: "Change the page size of a PDF to A4, A3, A5, US Letter or US Legal, or add margins around the pages. The content is scaled to fit. Free and online.",
    steps: ["Choose the PDF.", "Choose the paper, the orientation and a margin.", "Press Resize."],
    facts: ["Pages are scaled as a whole and never stretched.", "You can resize only some pages, such as 2-5."],
    questions: [
      ["How do I convert US Letter to A4?", "Choose A4 and press Resize. A little white appears above and below, since the two papers have different shapes."],
      ["Does this make the file lighter?", "No. It changes the paper, not the weight. For a smaller file, use Compress PDF."],
    ],
    related: ["crop-pdf", "pages-per-sheet", "compress-pdf", "poster"],
  },
  "rename-pdf": {
    title: "Rename PDF files by their content, in bulk",
    description: "Rename many PDFs at once after their title, largest text, first line or what follows a word such as Invoice number. The content does not change. Free.",
    steps: ["Choose the PDFs.", "Choose what to name them after.", "Press Rename and download them, together in a ZIP if you like."],
    facts: ["Two files that would get the same name are numbered.", "A file where nothing is found keeps its name, and you are told which."],
    questions: [
      ["How do I name invoices after their number?", "Choose What follows a word and write the words printed before the number, such as Invoice number."],
      ["Does it read scans?", "Only when their text was recognized before, with OCR PDF."],
    ],
    related: ["edit-metadata", "split-pdf", "ocr-pdf", "workflow"],
  },
  bookmarks: {
    title: "Edit PDF bookmarks: add, rename, move",
    description: "Create or change the bookmarks of a PDF, the outline that readers show at the side. Make them from the headings in one click. Free, in your browser.",
    steps: ["Choose the PDF.", "Go to a page and press Add, or let the headings make the list.", "Name the bookmarks, put them in order and save."],
    facts: ["Bookmarks can be nested in several levels.", "Headings are found by the size of their letters, so check the list that is made."],
    questions: [
      ["Can it make a table of contents by itself?", "It makes the bookmarks from the headings, when the text is not all the same size. It does not add a printed page of contents."],
      ["Do bookmarks work on a phone?", "It depends on the reader. The PDF reader of this site shows them."],
    ],
    related: ["pdf-reader", "split-pdf", "viewer-preferences", "edit-links"],
  },
};
