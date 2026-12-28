import type { Guide } from "./index";

export const IMPROVE: Record<string, Guide> = {
  "compress-pdf": {
    title: "Compress PDF online free, to a size in MB",
    description: "Reduce the size of a PDF while the text stays sharp. Choose light, balanced or strong, or ask for a size such as 1 MB. Free, no sign up, no upload.",
    steps: ["Choose one or more PDFs.", "Choose a level, or the largest size you can send.", "Press Compress, and see how much was saved."],
    facts: [
      "Only pictures lose detail. Text and drawings stay text and drawings, so they are as sharp as before.",
      "Light keeps pictures at 220 dpi, Balanced at 150 and Strong at 110.",
      "When you ask for a size, the gentlest setting that reaches it is used.",
      "You never get a file heavier than the one you gave.",
    ],
    questions: [
      ["How do I compress a PDF to 1 MB?", "Choose a target size and write 1. If the PDF cannot get that small, you are told, and you get the smallest one that was possible."],
      ["Why does my PDF hardly shrink?", "It has mostly text, or its pictures are already small. Splitting it, or deleting pages, is then the way to go."],
      ["Which level should I choose?", "Balanced suits a screen and an office printer. Take Light for photos that will be printed well."],
      ["Is it safe for private documents?", "Yes. The file is made smaller by your own browser and is not sent anywhere."],
    ],
    related: ["split-pdf", "grayscale-pdf", "delete-pages", "compress-images", "web-optimize"],
  },
  "ocr-pdf": {
    title: "OCR PDF: make a scan searchable, free",
    description: "Recognize the text of a scanned PDF to search, select and copy it. 17 languages, no page limit, and the look of the pages stays the same. Free, no upload.",
    steps: ["Choose the scan.", "Choose the language of the text.", "Press Recognize text, and download the searchable PDF or a text file."],
    facts: [
      "The recognized words are laid, invisible, over the picture of the page.",
      "Pages that already have text are skipped, unless you turn that off.",
      "Pages that lie on their side or upside down are read too.",
    ],
    questions: [
      ["How long does it take?", "Usually a few seconds for each page, depending on your device. The first time, the language is downloaded too, at most 5 MB. The progress is shown."],
      ["Can it read handwriting?", "No. It is made for printed letters."],
      ["How do I turn a scan into Word?", "Recognize the text here, then use PDF to Word on the result."],
      ["How do I get better results?", "A sharp scan at 300 dpi and the right language matter most. Clean a scan helps with gray or dark photos."],
    ],
    related: ["pdf-to-word", "scan-to-pdf", "clean-scan", "deskew-pdf", "pdf-to-text"],
  },
  "repair-pdf": {
    title: "Repair a PDF that is damaged or will not open",
    description: "Try to recover a corrupted PDF: its structure is rebuilt and the pages that can be read are saved in a new file. Free, online, no account needed.",
    steps: ["Choose the damaged PDF.", "Press Repair.", "Open the result and check the pages."],
    facts: ["The list of objects of the file is built again from what is found in it.", "What is missing from the file cannot be made up: a download that stopped halfway gives only its first part."],
    questions: [
      ["Why does a PDF get damaged?", "Most often a download, an email or a copy to a USB stick was cut short. Try to get the file again first."],
      ["The file has 0 bytes. Can it be repaired?", "No, there is nothing in it."],
    ],
    related: ["unlock-pdf", "pdf-info", "web-optimize", "check-pdfa"],
  },
  "deskew-pdf": {
    title: "Straighten a scanned PDF automatically",
    description: "Deskew scans: pages that lean a little are leveled by the angle of their lines of text. Quality does not change. Free, for whole documents at once.",
    steps: ["Choose the scan.", "Press Straighten.", "Download the leveled PDF."],
    facts: ["Each page gets its own angle, and straight pages are left alone.", "The pictures are turned as they are, with no loss."],
    questions: [
      ["Can it turn pages that are upside down?", "No, it corrects small angles. Use Rotate PDF for quarter and half turns."],
      ["Is it useful before recognizing the text?", "OCR PDF already levels the pages while it reads. Straighten them if you want them to look right too."],
    ],
    related: ["clean-scan", "rotate-pdf", "ocr-pdf", "crop-pdf"],
  },
  "grayscale-pdf": {
    title: "Convert a PDF to grayscale, black and white",
    description: "Turn a color PDF to shades of gray, to save color ink or follow a printing rule. Text stays text and stays sharp. Free, online, no sign up.",
    steps: ["Choose the PDF.", "Press Convert.", "Print or send the gray version."],
    facts: ["Text, drawings and pictures are all converted.", "Form fields become part of the page, so fill the form first. The marks for screen readers are left out."],
    questions: [
      ["Will a print shop count it as black and white?", "The pages are turned to shades of gray, but how they are charged is up to the shop. Ask before a large order."],
      ["How do I get pure black without gray?", "Clean a scan has a black and white setting for scanned text."],
    ],
    related: ["pdf-to-cmyk", "adjust-colors", "clean-scan", "compress-pdf"],
  },
  "invert-pdf": {
    title: "Invert PDF colors: dark mode for any PDF",
    description: "Invert the colors of a PDF to read light text on a dark page at night, or turn a dark document white before you print it. Free and online.",
    steps: ["Choose the PDF.", "Press Invert.", "Download the PDF with its new colors."],
    facts: ["Text, drawings and photos are all inverted, so photos look like negatives.", "The text can still be selected and searched. Form fields become part of the page.", "The change is saved in the file, so it shows in every reader."],
    questions: [
      ["Can I read in dark mode without changing the file?", "Yes. The PDF reader of this site has dark pages."],
      ["How do I save ink with dark slides?", "Invert them: the dark background becomes white."],
    ],
    related: ["pdf-reader", "adjust-colors", "grayscale-pdf", "flip-pdf"],
  },
  "adjust-colors": {
    title: "Adjust PDF brightness, contrast and color",
    description: "Make a pale PDF darker, a gray scan whiter or colors stronger, with brightness, contrast and saturation. Text stays text. Free, in your browser.",
    steps: ["Choose the PDF.", "Set the brightness, contrast and saturation.", "Press Apply."],
    facts: ["The settings apply to text, drawings and pictures alike.", "Text can still be selected in the result."],
    questions: [
      ["How do I make faint text darker?", "Lower the brightness a little and raise the contrast. Go by small steps."],
      ["My scan has shadows. Will this help?", "Clean a scan does better: it evens out the light over the page."],
    ],
    related: ["clean-scan", "grayscale-pdf", "invert-pdf", "scanned-look"],
  },
  "clean-scan": {
    title: "Clean a scanned PDF: white paper, dark text",
    description: "Remove shadows, gray paper and yellow light from scans and photos of pages. Keep the colors, or go black and white. Free, on your own device.",
    steps: ["Choose the scan or the PDF of photos.", "Choose color, gray or black and white.", "Press Clean."],
    facts: ["The light is measured over the page, so a shadow on one side disappears.", "Each page becomes a picture, at 150 to 300 dpi. Text that could be selected before stays searchable, invisible over it.", "Black and white gives the lightest file."],
    questions: [
      ["Will photos on the page look worse?", "They can turn paler. Keep the color setting, and compare the result with your first file."],
      ["Should I clean before or after recognizing the text?", "Before, when the scan is dark or gray: letters are then easier to read."],
    ],
    related: ["deskew-pdf", "ocr-pdf", "adjust-colors", "scan-to-pdf"],
  },
  "scanned-look": {
    title: "Make a PDF look scanned, without a scanner",
    description: "Give a PDF the look of a paper scan: a slight tilt, some grain and softer letters. In color or gray. Free, in your browser, with no upload.",
    steps: ["Choose the PDF.", "Set the look you want.", "Press Convert."],
    facts: ["Each page becomes a picture, so its text can no longer be selected.", "Pages are tilted a little differently from each other, as in a real scan."],
    questions: [
      ["Can I make the text selectable again?", "Yes, with OCR PDF."],
      ["Why would I want this?", "Some offices ask for a scan of a page that you have already signed on screen. Ask them first if the PDF itself will do."],
    ],
    related: ["sign-pdf", "rasterize-pdf", "grayscale-pdf", "clean-scan"],
  },
  "text-to-outlines": {
    title: "Convert PDF text to outlines (curves)",
    description: "Turn the letters of a PDF into vector shapes, so that a print shop or a cutting machine needs no font. The look does not change. Free and online.",
    steps: ["Choose the PDF.", "Press Convert.", "Send the result to the printer."],
    facts: ["Letters stay sharp at any size, since they are shapes and not pixels.", "The text can no longer be selected, searched or edited: keep the first file.", "A long text can make the file much larger."],
    questions: [
      ["When do I need this?", "When a print shop says that a font is missing or cannot be used."],
      ["Does it protect my text?", "It stops a simple copy. Someone can still recognize the letters with a text reader."],
    ],
    related: ["pdf-to-cmyk", "pdf-to-svg", "rasterize-pdf", "flatten-pdf"],
  },
  "pdf-to-cmyk": {
    title: "Convert PDF from RGB to CMYK for printing",
    description: "Convert the colors of a PDF to CMYK, the four inks of a print shop, with pure black text in black ink only. Text stays sharp. Free, without any program.",
    steps: ["Choose the PDF.", "Press Convert to CMYK.", "Look at the colors, then send the file to the printer."],
    facts: ["Text, drawings and pictures are converted.", "Text in pure black uses the black ink alone, so it prints crisp.", "A general ink profile is used. If your print shop asks for its own, let them convert the file."],
    questions: [
      ["Why do the colors look duller?", "Ink cannot show the brightest colors of a screen. Strong blues and greens change most."],
      ["Does it add bleed and crop marks?", "No. If your printer wants bleed, set it in the program that made the document."],
    ],
    related: ["text-to-outlines", "grayscale-pdf", "pdf-to-pdfa", "resize-pages"],
  },
  "web-optimize": {
    title: "Linearize a PDF for fast web view, free",
    description: "Optimize a PDF for the web, so that its first page shows before the whole file has arrived. For large PDFs on a website. Free, nothing uploaded.",
    steps: ["Choose the PDF.", "Press Optimize.", "Put the new file on your website."],
    facts: ["The content of the pages does not change. Only its order in the file does.", "Other programs call this Fast Web View or linearization."],
    questions: [
      ["Does it make the file smaller?", "Not really. Use Compress PDF first, then optimize the result."],
      ["Does it work with every website?", "The server has to send files in parts, which most do. The reader of the visitor has to use it too."],
    ],
    related: ["compress-pdf", "viewer-preferences", "edit-metadata", "pdf-to-html"],
  },
  "rasterize-pdf": {
    title: "Rasterize PDF: turn pages into flat pictures",
    description: "Convert every page of a PDF to a picture inside a PDF, so that text cannot be selected or edited. Choose 96, 150 or 300 dpi. Free and online.",
    steps: ["Choose the PDF.", "Choose the resolution.", "Press Rasterize."],
    facts: ["Links, form fields and layers are gone in the result: only the look remains.", "It also solves pages that a printer cannot print."],
    questions: [
      ["Can the text be brought back?", "Text recognition can read it again, so this is not a way to hide secrets. Use Redact PDF for that."],
      ["Which resolution should I choose?", "150 dpi for a screen, 300 dpi for print. The file grows with it."],
    ],
    related: ["flatten-pdf", "protect-pdf", "pdf-to-jpg", "text-to-outlines"],
  },
  "flatten-pdf": {
    title: "Flatten PDF: lock form fields and comments",
    description: "Make the answers of a form and the annotations part of the page, so that they print everywhere and cannot be changed by a click. Free, no sign up.",
    steps: ["Choose the PDF.", "Choose what to flatten: fields, annotations or both.", "Press Flatten."],
    facts: ["The text of the page stays text, and the quality does not change.", "What was typed in the fields stays visible, as normal text.", "Notes that open in a small window are not drawn on the page, so their words are lost. Save them first with Comments to CSV."],
    questions: [
      ["When should I flatten a form?", "Once it is filled, before you send it: some readers do not show the answers of fields."],
      ["Can I undo it?", "No. Keep the form with its fields if you may need to change an answer."],
      ["Does it make the PDF impossible to edit?", "No, a PDF editor can still change the text. Protect PDF adds a password."],
    ],
    related: ["fill-pdf", "rasterize-pdf", "remove-annotations", "protect-pdf"],
  },
};
