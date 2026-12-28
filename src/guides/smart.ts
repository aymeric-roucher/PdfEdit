import type { Guide } from "./index";

export const SMART: Record<string, Guide> = {
  "chat-pdf": {
    title: "Chat with a PDF for free, without upload",
    description: "Ask a PDF a question and get the passages that answer it, with their page. Private: the document stays on your device. Free, no account, no daily limit.",
    steps: ["Choose the PDF.", "Write your question, with words that the document uses.", "Read the passages, and press the page number of one to see it in place."],
    facts: [
      "At first, answers are quotes from the document, so nothing is made up.",
      "Written answers are possible on a computer with a good graphics card, after a download of about 1.1 GB from Hugging Face. The model then runs on your computer.",
      "The page of each passage is always given.",
    ],
    questions: [
      ["Is my PDF sent to an AI company?", "No. Both the search and the optional model work on your device."],
      ["Can it be wrong?", "Quotes are word for word, but may miss the point. Written answers can contain errors: check them against the passages."],
      ["Does it work with a scan?", "Recognize its text first with OCR PDF."],
    ],
    related: ["summarize-pdf", "search-pdfs", "quiz-pdf", "pdf-to-markdown"],
  },
  "summarize-pdf": {
    title: "Summarize a PDF free, with page numbers",
    description: "Get the main sentences of each part of a PDF, word for word and with their page, to know fast what a long document says. Free, private, no sign up.",
    steps: ["Choose the PDF.", "Read the main sentences, which show as soon as the file is read.", "Open the pages that matter, or save the summary as a PDF."],
    facts: ["The sentences are taken from the document as they are, so the summary does not make anything up.", "The summary follows the parts of the document."],
    questions: [
      ["Can it write the summary in its own words?", "Yes, with Written by a model, on a computer with a good graphics card and after a download of about 1.1 GB. Check what it writes."],
      ["Which documents work best?", "Reports, papers and articles with full sentences. Slides and tables have too few of them."],
    ],
    related: ["chat-pdf", "mind-map", "quiz-pdf", "pdf-to-text"],
  },
  "quiz-pdf": {
    title: "Make a quiz or flashcards from a PDF, free",
    description: "Turn a course or a chapter in PDF into a quiz with missing words, or flashcards to learn from. 5 to 20 questions, and a PDF to print. Free, no account.",
    steps: ["Choose the PDF of your course.", "Choose 5, 8, 12 or 20 questions, and press Create the quiz.", "Answer them, turn the cards, or save them as a PDF."],
    facts: ["Questions are sentences of the document with a key word missing.", "Each answer tells its page, so you can read it again.", "A short text can give fewer questions than you asked for."],
    questions: [
      ["Can I get other questions from the same PDF?", "The questions depend on the text. Extract a chapter first to get questions on that part."],
      ["Does it work in other languages than English?", "Yes, the questions are in the language of the document. Those written without capital letters, such as Chinese or Arabic, give few questions."],
    ],
    related: ["summarize-pdf", "mind-map", "chat-pdf", "extract-pages"],
  },
  "mind-map": {
    title: "Mind map from a PDF: see its ideas, free",
    description: "Turn a PDF into a mind map of its titles and key terms, to see how a document is built before you read it. Save it as PDF or SVG. Free, no sign up.",
    steps: ["Choose the PDF.", "Explore the map, which is drawn at once.", "Save it as PDF or SVG."],
    facts: ["The branches come from the titles of the document, with the key terms of each part.", "The SVG can be changed in a drawing program."],
    questions: [
      ["Why does my map have few branches?", "The document has few titles that stand out. Reports and books give better maps than letters."],
      ["Can I print the map large?", "Yes. It is made of lines, so Print as poster keeps it sharp."],
    ],
    related: ["summarize-pdf", "bookmarks", "quiz-pdf", "chat-pdf"],
  },
  "translate-pdf": {
    title: "Translate a PDF and keep its layout, free",
    description: "Translate a PDF to English, French, Spanish, German and 7 more languages, with the texts kept in their place. Private: it runs on your device. Free.",
    steps: ["Choose the PDF.", "Choose the languages.", "Press Translate, check the text, and save the PDF."],
    facts: [
      "It reads 18 languages and writes 11: English, French, Spanish, German, Italian, Portuguese, Dutch, Swedish, Czech, Russian and Ukrainian.",
      "The first time, a model of about 100 to 130 MB is downloaded from Hugging Face for a pair of languages. The document itself is not sent.", "Most pairs without English go through English: they need two models, and are less exact.",
      "Longer sentences are written a little smaller to fit in their place.",
    ],
    questions: [
      ["How good is the translation?", "Good enough to understand and to start from. Have important texts read by a person."],
      ["Can I translate a scanned PDF?", "After OCR PDF has recognized its text. The result is less neat than with a normal PDF."],
      ["Is there a limit on pages?", "No. A long document takes longer, since your device does the work."],
    ],
    related: ["pdf-to-word", "ocr-pdf", "edit-pdf", "spellcheck-pdf"],
  },
  "spellcheck-pdf": {
    title: "Spell check a PDF in 13 languages, free",
    description: "Find the spelling mistakes of a PDF, see them on the page and correct them there. English, French, Spanish, German and more. Free, nothing uploaded.",
    steps: ["Choose the PDF. The check starts by itself.", "Change the language if it was guessed wrongly.", "Go through the words, correct or ignore each one, and download the result."],
    facts: ["Dictionaries for US and British English, French, Spanish, German, Italian, Portuguese, Dutch, Swedish, Polish, Russian, Ukrainian and Turkish.", "It checks words, not grammar."],
    questions: [
      ["Why are names marked as mistakes?", "They are not in the dictionary. Most are listed apart, under unknown names, so that you can pass over them."],
      ["Does it work with a scan?", "The text of a scan has to be recognized first, and wrong letters from that step would be marked as well."],
    ],
    related: ["edit-pdf", "replace-text", "compare-pdf", "translate-pdf"],
  },
  "speech-to-text": {
    title: "Transcribe audio to text free, on your device",
    description: "Turn a recording into text, a PDF or subtitles. Reads MP3, WAV, M4A, OGG, FLAC and MP4, or your microphone, in 18 languages. Free, nothing uploaded.",
    steps: ["Choose a recording, or press Record.", "Download the model, the first time. The text is then written by itself.", "Check the language that was found, and save the text."],
    facts: [
      "The first time, a model of 80 MB is downloaded from Hugging Face. Computers with a suitable graphics card are offered a more precise one of 565 MB.",
      "The sound is worked on by your device and is not sent.",
      "It can be saved as text, as a PDF or as subtitles (.srt) with their times. Correct mistakes in the saved file.",
    ],
    questions: [
      ["How long does an hour of sound take?", "It depends a lot on your device. Try the quick model on a short part first."],
      ["Does it tell who is speaking?", "No, it writes the words without the names of the speakers."],
      ["How do I get fewer mistakes?", "Check that the right language was found, take the precise model if it is offered, and record close to the voice."],
    ],
    related: ["pdf-to-speech", "summarize-pdf", "create-pdf", "translate-pdf"],
  },
  workflow: {
    title: "PDF workflow: chain tools on many files",
    description: "Run several PDF tools one after the other on a batch of files: for example clean, number and compress. Save the chain for next time. Free, no account.",
    steps: ["Choose a ready chain, or add the steps you need.", "Set the options of each step.", "Add the files and press Run."],
    facts: ["Four chains are ready to use.", "Your chains are kept on this device, without your passwords, certificates and lists: you give them again each time. Another file chosen as an option, such as a logo, is kept with them."],
    questions: [
      ["Can I process a whole folder?", "Yes. Select all its files and drop them on the page. The results come in a ZIP."],
      ["Can I share a workflow with a colleague?", "Not yet: it is kept in your browser only."],
    ],
    related: ["compress-pdf", "rename-pdf", "watermark-pdf", "merge-pdf"],
  },
};
