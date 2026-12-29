# How the site is built

Everything runs in the visitor's browser. There is no server, so there is nothing to pay for, no account, no limit and no upload. A feature that needs a server does not belong here. The one exception is `worker.ts`, a small Cloudflare function that fetches the address given to "Web page to PDF", since browsers do not let a site read another one. Files never go through it.

- `src/tools.ts` lists every tool: its address, name, words, files and options. Pages, search and navigation come from it.
- `src/guides` has the text under each tool, with the title and description that search engines show. When a tool changes, its guide must still be true. `scripts/prerender.tsx` writes all the pages in advance. See `docs/seo.md`.
- A tool without `screen` is shown by `src/ui/GenericTool.tsx`: files, options, a button, a result. Its work is an `Op` (`src/types.ts`), registered by tool id in `src/ops/pdf.ts` or `src/ops/convert.ts` (run in a worker), or `src/ops/main.ts` (run on the page, when it needs the DOM or workers of its own).
- A tool with a `screen` has a component in `src/screens`, registered in `src/screens/index.ts`. Use the parts in `src/ui`: `useFiles`, `DropZone`, `FileList`, `Fields`, `PageImage`, `ResultView`.
- `src/ops/to-pdf` turns files into PDF. `web.ts` tells a file as web pages, `src/engine/html.ts` lets the browser lay them out in a closed frame without scripts or network, and `src/ops/draw.ts` writes the result. `office/` reads Office files from their XML, without any office program: `docx.ts`, `odf.ts` and `rtf.ts` write their text as a `Flow` of sections that `flow.ts` lays out, `doc.ts` rewrites Word 97 to 2003 files as the parts of a .docx for `docx.ts`, `sheets.ts` turns workbooks into tables, with `formulas.ts` for the results that are not in the file, `slides.ts` and `ppt.ts` turn slides into pages. What a reader cannot show goes in the notes of the result, and a format that no small library reads well is refused with what to do instead. `src/engine/paginate.ts` cuts the pages, with their footnotes, columns and repeated table heads, and `src/engine/tabs.ts` places tabs. `src/engine/kind.ts` tells the kind of a file from its first bytes. `files.ts` has the kinds that MuPDF, Ghostscript and others draw in a worker.
- MuPDF is published here with three changes, made by `scripts/engine-assets.ts` in `src/engine/mupdf` (after `npm install`, and again before each build). The script is their source, which the AGPL license of MuPDF asks for. The names of its functions go away, its font for Chinese, Japanese and Korean becomes a file of its own, and its function that opens fonts asks for that file first. `src/engine/asian-font.ts` answers: a tool stops with a message when the font does not come, and the viewer waits for it. The script finds the font and the functions itself, and stops when a new version of MuPDF is built differently.
- `src/engine/pdf.ts` opens and saves PDFs with MuPDF. `src/engine/client.ts` gives `engine()` to show pages and `runTool` to run an operation. The page downloads the engine while the viewer gets its own files, and only once the code of the tool is there: on a slow line, a preload of the engine in the page would come before the button. In the pages written in advance, the box for files works without a script, and `src/ui/DropZone.tsx` takes what it got.
- Problems the person can act on are thrown as `UserError`, in words they understand. Nothing else is caught.

## Rules

- Simple, typed code. No fallbacks, no try/except style catching except for one precise error, no needless abstraction, few comments.
- Heavy libraries are imported where they are used, never at the top of a file that every page loads.
- Libraries and data are served by the site itself. Only the models of the smart tools come from Hugging Face, once, after telling the person how large they are.
- Every tool works with a finger on a 360 px wide screen and with a keyboard. The site is always light, on white. Styles use the variables of `src/styles.css`.
- Words are short and plain. No em dashes, no unexplained acronyms, no selling.
- Tests: `tests/*.test.ts` for operations (Vitest, in Node) and `tests/*.spec.ts` for the page (Playwright). Few, parameterized, checking the content of the result.
- Temporary files go in `tmp/`.

## Sharing the computer

People work on this computer, so checks stay light.

- **No LibreOffice in tests or checks.** Check Office files by reading their XML, and their text, tables and pictures.
- Playwright, Chrome and full test runs go through `tmp/one.sh <command>`, which lets one run at a time for the whole project. Never start them directly, in the background, in a loop with `&`, or with automatic retries. Close every browser that a script opens.
