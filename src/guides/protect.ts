import type { Guide } from "./index";

export const PROTECT: Record<string, Guide> = {
  "protect-pdf": {
    title: "Password protect a PDF free, without upload",
    description: "Add a password to a PDF with AES 256-bit encryption, or limit printing, copying and changes. The file and the password stay on your device. Free.",
    steps: ["Choose the PDF.", "Write the password to open it, and choose what is allowed.", "Press Protect."],
    facts: ["With a password to open, the content is encrypted: nobody reads it without the password.", "Limits on printing and copying alone are a request, which most readers respect and some do not.", "Many files can get the same password at once."],
    questions: [
      ["What if I forget the password?", "Nobody can find it again, and neither can we. Keep it in a password manager."],
      ["How should I send the password?", "Not in the same email as the file. Use the phone or another app."],
      ["Which readers can open the file?", "AES 256 is read by all current PDF readers. Very old ones may refuse it."],
    ],
    related: ["generate-password", "unlock-pdf", "redact-pdf", "sign-pdf"],
  },
  "unlock-pdf": {
    title: "Unlock PDF: remove a password you know",
    description: "Remove the password from a PDF that you can open, so that it stops asking. Also lifts limits on printing and copying. Free, private, no sign up.",
    steps: ["Choose the PDF.", "Write its password, if it asks for one to open.", "Press Unlock and save the free copy."],
    facts: ["The pages do not change: only the lock is taken off.", "The password is used on your device and is not sent or kept."],
    questions: [
      ["Can you open a PDF whose password I lost?", "No. This tool does not guess passwords. Ask the person who sent the file."],
      ["The PDF opens but I cannot print it. Does this help?", "Yes. If it opens without a password, its limits can be removed without one."],
      ["Is it allowed?", "For your own documents, or with the agreement of their owner, yes."],
    ],
    related: ["protect-pdf", "edit-pdf", "repair-pdf", "pdf-info"],
  },
  "sign-pdf": {
    title: "Sign PDF online free, with no account",
    description: "Sign a PDF on your phone or computer: draw your signature, type it or use a photo of it, and place it on the page. Free, no account, no upload.",
    steps: ["Choose the PDF.", "Draw, type or import your signature.", "Click where it goes, set its size and press Save PDF."],
    facts: [
      "The paper around a photographed signature is made transparent.",
      "You can also add your initials, the date and other text.",
      "Your signature can be kept on this device for next time, if you wish.",
    ],
    questions: [
      ["Is a signature like this legal?", "In many countries a simple electronic signature is accepted for everyday agreements. Some papers need a stronger one, so ask the person who wants it."],
      ["Can I send the PDF to someone else to sign?", "Not from here. Send them the file: they can sign it with this same page."],
      ["What is the difference with a digital certificate?", "This one is a picture on the page. A certificate also seals the file, so that any later change shows."],
      ["Can people copy my signature?", "Like on paper, a picture can be copied. Flatten or protect the PDF to make it harder."],
    ],
    related: ["fill-pdf", "certify-pdf", "flatten-pdf", "protect-pdf", "verify-signatures"],
  },
  "certify-pdf": {
    title: "Sign a PDF with a digital certificate (P12)",
    description: "Add a cryptographic signature to a PDF with your own .p12 or .pfx certificate. Any change made afterwards will show. Free, and your key stays with you.",
    steps: ["Choose the PDF.", "Add your certificate file and write its password.", "Press Sign."],
    facts: ["The key and its password are used in your browser and are not sent.", "Signatures that were already there still count.", "Certificates with an RSA key are supported."],
    questions: [
      ["Where do I get a certificate?", "From a certificate authority, your company or, in some countries, the state. You can also make one yourself, but others will not trust it by default."],
      ["Why does a reader say the signature is unknown?", "The reader does not know who issued your certificate. The seal still shows if the file was changed."],
      ["Can I use a smart card or a USB key?", "No. The certificate has to be in a file."],
    ],
    related: ["verify-signatures", "sign-pdf", "protect-pdf", "pdf-to-pdfa"],
  },
  "verify-signatures": {
    title: "Check a PDF signature: who signed and when",
    description: "See who signed a PDF, with which certificate, and if the file was changed after. The check runs on your device. Free, without sign up.",
    steps: ["Choose the signed PDF.", "Press Check.", "Read the result for each signature."],
    facts: ["It checks that the signed part of the file is intact.", "It does not check if the certificate comes from an authority that you should trust, and says so."],
    questions: [
      ["Why does it find no signature?", "The signature may be only a picture on the page. A picture cannot be checked."],
      ["Is a changed document always a fraud?", "No. Someone may have added a comment or a second signature. Ask the sender for the first file."],
    ],
    related: ["certify-pdf", "compare-pdf", "pdf-info", "sign-pdf"],
  },
  "redact-pdf": {
    title: "Redact PDF for free: remove text for good",
    description: "Black out names, numbers and pictures in a PDF, and take them out of the file for real. Finds emails, phones and card numbers. Free, no upload.",
    steps: ["Choose the PDF.", "Drag over what to hide, or search for a word, emails or numbers.", "Save, and share only the new file."],
    facts: [
      "The text, pictures and comments under a black zone are removed, not covered.",
      "The saved file is read again to look for copies of the text, and you are warned when that check is not certain.",
      "The same word can be redacted at all its places in one go.",
    ],
    questions: [
      ["Can someone find the text under the black boxes?", "No, it is no longer in the file. Boxes drawn with a usual editor do not do that: the text can be copied from under them."],
      ["Are emails and phone numbers all found?", "Those written in a usual way are. Read through the pages, since no search finds everything."],
      ["What about the author and other hidden details?", "Run Remove metadata on the result as well."],
      ["Does it work on scans?", "Yes, for the zones that you draw: the pixels are erased. Searching words needs OCR PDF first."],
    ],
    related: ["remove-metadata", "whiteout-pdf", "protect-pdf", "search-pdfs"],
  },
  "remove-metadata": {
    title: "Remove metadata from a PDF: author, dates",
    description: "Clean a PDF before you share it: author, dates, programs, scripts, attachments and data hidden in pictures are removed. Free, on your own device.",
    steps: ["Choose one or more PDFs.", "Press Clean.", "Share the cleaned files."],
    facts: ["The place and the camera written in photos are removed too.", "What is visible on the pages does not change.", "The names of the authors of comments stay. Remove annotations deletes the comments."],
    questions: [
      ["How do I see what a PDF says about me?", "PDF information shows the author, the program and the dates."],
      ["Is my name in the text removed?", "No, only the hidden details. Use Redact PDF for what is written on the page."],
    ],
    related: ["edit-metadata", "redact-pdf", "pdf-info", "remove-annotations"],
  },
  "remove-annotations": {
    title: "Remove comments and highlights from a PDF",
    description: "Delete the comments, highlights, drawings and stamps added to a PDF, and get clean pages back. Links can be removed as well. Free, many files at once.",
    steps: ["Choose the PDF.", "Turn on the links if they should go too.", "Press Remove."],
    facts: ["Form fields are left in place.", "The page under a highlight is not touched."],
    questions: [
      ["Why is a highlight still there?", "It was made part of the page, or scanned with it. Only annotations can be removed."],
      ["Can I keep a list of the comments first?", "Yes, with Comments to CSV."],
    ],
    related: ["comments-to-csv", "annotate-pdf", "flatten-pdf", "remove-metadata"],
  },
  "generate-password": {
    title: "Password generator: strong and random, free",
    description: "Make a strong random password on your own device. Choose its length and the kinds of characters, then copy it. Nothing is sent or kept. Free.",
    steps: ["Choose the length and the characters.", "Press Generate.", "Copy the password to your password manager."],
    facts: ["It uses the secure random numbers of your browser.", "Any length from 8 to 64. At 20, guessing it is out of reach."],
    questions: [
      ["How long should a password be?", "16 characters or more when it is random. Use another one for each account."],
      ["Is the password kept somewhere?", "No. It is gone when you close the page, so copy it first."],
    ],
    related: ["protect-pdf", "unlock-pdf", "qr-code", "certify-pdf"],
  },
};
