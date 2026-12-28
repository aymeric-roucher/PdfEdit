# EveryPDF

[everypdf.io](https://everypdf.io) is a free website to edit, sign, convert and organize PDFs. No account, no limits, no watermark. The work is done inside the browser: files are not sent to a server.

- What it does, next to what the leading sites offer: [docs/features.md](docs/features.md)
- How it is built, and the rules to follow: [docs/building.md](docs/building.md)

## Run it

```bash
npm install
npm run dev      # http://localhost:5199
npm run build    # writes the site in dist/
npm run deploy   # publishes dist/, and keeps the files that pages already open still need
npx vitest run   # the tests that need no browser
npx playwright test
```

`worker.ts` is the only part that runs on a server. "Web page to PDF" needs it, because browsers do not let a site read another one. It receives the address to convert, and nothing else.

"Ask a PDF", translation and speech to text can download a model from Hugging Face. The model then runs on the device.

## License

GNU Affero General Public License, version 3 or later: see [LICENSE](LICENSE). It is the license of MuPDF, the engine that reads and writes the PDFs. Formulas of spreadsheets are computed by [HyperFormula](https://github.com/handsontable/hyperformula) 3.5.0, under the GNU General Public License, version 3. Do not update it to version 4, which is not free software. The models keep their own licenses.
