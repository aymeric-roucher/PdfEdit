# How people find the site

## What is in place

- **One page per tool, written in advance.** `npm run build` writes 154 tool pages, the home page and a page for wrong addresses. Their text is in the HTML, so a search engine does not have to run anything.
- **Words.** `src/guides/` has, for each tool, its title, its description, three steps, facts, questions and related tools, all written by hand. `src/headings.ts` has the headings of the tools whose menu name is too short alone. Titles have at most 62 characters with the name of the site, descriptions 110 to 160. `tests/catalog.test.ts` checks every page: nothing repeated, one main heading, links that exist, data that can be read.
- **Addresses.** One form only: `https://everypdf.io/merge-pdf`. Cloudflare sends `/merge-pdf/` and `/merge-pdf.html` there (`wrangler.jsonc`). Each page names its own address as the canonical one.
- **One page points to another.** `/bmp-to-pdf` does nearly the same as `/jpg-to-pdf` and few people look for it. It works, but names `/jpg-to-pdf` as its canonical address and is not in the sitemap. To do the same for another tool, set `sameAs` in its guide.
- **Links.** The home page links to all the tools in plain HTML, and each tool links to three to five others that go with it.
- **Data for machines.** `WebSite` and `WebApplication` (price 0) on the home page, `WebApplication` and `BreadcrumbList` on the tools. No `FAQPage` or `HowTo`: Google no longer shows anything for them ([questions](https://searchengineland.com/google-to-no-longer-support-faq-rich-results-476957), [steps](https://developers.google.com/search/blog/2023/08/howto-faq-changes)). Never add ratings, reviews or numbers of users that are not real.
- **Pictures.** `public/social.png` (1200 by 630) shows when a link is shared. `npx tsx scripts/pictures.tsx` draws it again, with the icons.
- **Speed.** The font is asked for at once, screens and engines wait until they are needed, and files with a name that changes with their content are kept for a year by browsers (`public/_headers`).

## When you change a tool

Read its guide in `src/guides/` again: every sentence must still be true. A new tool needs a guide, or the build fails.

## After the launch

1. [Google Search Console](https://search.google.com/search-console): add `everypdf.io` as a domain (one line to add in the Cloudflare DNS), then give it `https://everypdf.io/sitemap.xml`. Ask for the home page and the ten main tools to be indexed.
2. [Bing Webmaster Tools](https://www.bing.com/webmasters): import the site from Google Search Console. Bing also feeds DuckDuckGo and several assistants.
3. Send `www.everypdf.io` to `https://everypdf.io` with a redirect rule in Cloudflare.
4. Check a few pages with the [Rich Results Test](https://search.google.com/test/rich-results) and [PageSpeed Insights](https://pagespeed.web.dev/).
5. Tell people, where it helps them, saying that you made it:
   - [AlternativeTo](https://alternativeto.net), as a free and open source PDF editor.
   - [Product Hunt](https://www.producthunt.com) and [Show HN](https://news.ycombinator.com/showhn.html), once each, on a day when you can answer.
   - Lists of open source and private software on GitHub, after reading what each one accepts.
   - Reddit communities such as [r/opensource](https://www.reddit.com/r/opensource/), [r/privacy](https://www.reddit.com/r/privacy/) and [r/InternetIsBeautiful](https://www.reddit.com/r/InternetIsBeautiful/), after reading their rules on own projects.
   - The source code page on GitHub, with the address of the site and topics such as `pdf`.

   Links from sites that people trust weigh the most for a new address. Do not buy links and do not post the same text everywhere.

## What to look at

Every two weeks at first, in Search Console:

- **Pages**: how many are indexed, and why others are not. "Crawled, not indexed" on many tools means that they say too little of their own.
- **Results**: the searches that show the site, their position, and how many people click. A page shown often and rarely clicked needs a better title. A page around the tenth place deserves better text and more links.
- **Core Web Vitals**: the main text in less than 2.5 seconds, a layout shift under 0.1, an answer to a tap in less than 200 ms.

A new site often waits months before it shows for searches as wanted as "merge pdf". Precise ones come first, such as "split pdf by bookmarks", "xrechnung to pdf" or "fill pdf form from csv".

## Other languages

Nothing is translated yet. It would take, for each language:

- the words of the interface, `src/tools.ts`, `src/guides/` and the messages of the tools, translated and read by a person;
- addresses with the words of that language, such as `/fr/fusionner-pdf`, `/es/unir-pdf`, `/de/pdf-zusammenfuegen`, `/pt/juntar-pdf`, chosen from what people type and not translated word for word;
- `lang` on each page, and `hreflang` links between the versions in both directions, with English as `x-default`;
- a menu to change language made of plain links, and no redirection by country;
- all the pages in the sitemap.

Only publish a language when the tool itself is translated: a translated page around an English tool disappoints. Spanish and Portuguese reach the most people, German and French fewer but with much office use. A good first step is the 30 main tools in one language, measured for two months.
