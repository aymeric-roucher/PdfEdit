import type { Guide } from "./index";

export const PROTECT: Record<string, Guide> = {
  "protect-pdf": {
    title: "Password protect a PDF free, without upload",
    description: "Add a password to a PDF with AES 256-bit encryption, or limit printing, copying and changes. The file and the password stay on your device. Free.",
    steps: ["Choose the PDF.", "Write the password. More options let you forbid printing, copying or changes.", "Press Protect."],
    facts: ["With a password, the content is encrypted. It is then as safe as the password is hard to guess, so choose a long one.", "Without a password, anyone can read the file. Limits on printing and copying are only a request, which some readers ignore.", "Your own password opens the PDF without the limits. If you leave it empty, one is made for you and shown with the result.", "Many files can get the same password at once."],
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
    steps: ["Choose the PDF.", "Write its password, if it asks for one to open.", "Press Unlock and download the unlocked copy."],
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
    steps: ["Choose the PDF.", "Draw, type or import your signature.", "Press Place it on the page, click where it goes, set its size and press Save PDF."],
    facts: [
      "On a photo of your signature, white paper in good light becomes transparent.",
      "You can also add your initials, the date and other text.",
      "Your signature can be kept on this device for next time, if you wish.",
    ],
    questions: [
      ["Is a signature like this legal?", "In many countries a simple electronic signature is accepted for everyday agreements. Some papers need a stronger one, so ask the person who wants it."],
      ["Can I send the PDF to someone else to sign?", "Not from here. Send them the file: they can sign it with this same page."],
      ["What is the difference with a digital certificate?", "This one is a picture on the page. A certificate also seals the file, so that any later change shows."],
      ["Can people copy my signature?", "Like on paper, a picture can be copied. Flatten PDF makes it a little harder, but nothing prevents it."],
    ],
    related: ["fill-pdf", "certify-pdf", "flatten-pdf", "protect-pdf", "verify-signatures"],
  },
  "certify-pdf": {
    title: "Sign a PDF with a digital certificate (P12)",
    description: "Sign a PDF with your own .p12 or .pfx certificate, so that readers can tell if the file was changed later. Free, and your key stays on your device.",
    steps: ["Choose the PDF.", "Add your certificate file and write its password.", "Press Sign."],
    facts: ["The key and its password are used in your browser and are not sent.", "Nothing is drawn on the page: readers show the signature in a panel of their own.", "The date is the one of your device. No outside authority confirms it.", "Earlier signatures still count, unless the file was encrypted or damaged and had to be written anew.", "Only certificates with an RSA key can be used."],
    questions: [
      ["Where do I get a certificate?", "From a certificate authority, your company or, in some countries, the state. You can also make one yourself, but others will not trust it by default."],
      ["Why does a reader say the signature is unknown?", "The reader does not know who issued your certificate. The seal still shows if the file was changed."],
      ["Can I use a smart card or a USB key?", "No. The certificate has to be in a file."],
      ["Does it have legal value?", "That depends on your certificate and on the law of your country. Ask the person who will receive the file which kind of signature they accept."],
    ],
    related: ["verify-signatures", "sign-pdf", "protect-pdf", "pdf-to-pdfa"],
  },
  "verify-signatures": {
    title: "Check a PDF signature: is the file unchanged?",
    description: "See the name in the certificate that signed a PDF, the date it gives, and if the file was changed since. The check runs on your device. Free, no sign up.",
    steps: ["Choose the signed PDF.", "Press Check.", "Read the result for each signature."],
    facts: ["It checks that the signed part of the file is intact.", "It does not check if the certificate comes from an authority that you should trust, nor if it was cancelled.", "Anyone can make a certificate with any name, and the date is the one that the signer's computer gave.", "The usual RSA and elliptic curve signatures can be checked. Rare kinds are shown as not checked."],
    questions: [
      ["Why does it find no signature?", "The signature may be only a picture on the page. A picture cannot be checked."],
      ["Is a changed document always a fraud?", "No. Someone may have added a comment or a second signature. Ask the sender for the first file."],
    ],
    related: ["certify-pdf", "compare-pdf", "pdf-info", "sign-pdf"],
  },
  "redact-pdf": {
    title: "Redact PDF for free: remove text for good",
    description: "Black out names, numbers and pictures in a PDF: what is under the black is deleted, not covered. Finds emails, phone and card numbers. Free, no upload.",
    steps: ["Choose the PDF.", "Draw a black box over what to hide, or use Find words for a word, emails, phone, card or bank numbers, and press Redact.", "Press Save PDF, read the warnings, and share only the new file."],
    facts: [
      "Letters, parts of pictures, links and comments under a zone are deleted. A drawing that crosses its edge stays whole under the black, and you are warned.",
      "When you save, the rest of the file is searched for the same words, and you choose which copies to delete too.",
      "No search is complete: words inside pictures, other spellings and attached files can escape it. The result lists what to check before you share.",
    ],
    questions: [
      ["Can someone find the text under the black boxes?", "Not at that place: the letters are deleted. The same words can still be elsewhere in the file, so delete the copies that you are shown when you save. A box drawn with a usual editor deletes nothing."],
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
    facts: ["The place and the camera written in photos are removed too.", "The text and pictures of the pages look the same, but the icons of attached files go.", "Digital signatures are removed, since a changed file makes them invalid.", "Text, links, bookmarks and the names of fields or layers are not looked at. They can hold a name too.", "The names of the authors of comments stay. Remove annotations deletes the comments."],
    questions: [
      ["How do I see what a PDF says about me?", "PDF information shows the author, the program and the dates."],
      ["Is my name in the text removed?", "No, only the details kept beside the pages. Use Redact PDF for what is written on the page."],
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
    description: "Get a strong random password, made on your own device. Choose its length, with or without symbols, and copy it. Nothing is sent or kept. Free.",
    steps: ["Set the length, and turn the symbols on or off. The password shows at once.", "Press Another one if you want a different one.", "Press Copy, and paste it in your password manager."],
    facts: ["It uses the secure random numbers of your browser.", "Any length from 8 to 64. At 20, trying them all is out of reach."],
    questions: [
      ["How long should a password be?", "16 characters or more when it is random. Use another one for each account."],
      ["Is the password kept somewhere?", "No. It is gone when you close the page, so copy it first."],
    ],
    related: ["protect-pdf", "unlock-pdf", "qr-code", "certify-pdf"],
  },
};
