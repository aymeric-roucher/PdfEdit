import { strToU8, zipSync, type Zippable } from "fflate";
import type { Picture } from "../../engine/layout";
import { bookOf } from "./book";
import { HtmlWriter, STYLE } from "./html";
import { xml } from "./opendocument";
import { documentOp, escapeXml, pixels } from "./shared";

export const epub = documentOp({ extension: "epub", type: "application/epub+zip", flowing: true }, (layout, _options, file, notes) => {
  const { title, chapters, cover } = bookOf(layout, file, notes);
  const language = layout.language || "und";
  const pictures: { name: string; picture: Picture }[] = [];
  const writer = new HtmlWriter(layout, {
    source: (picture) => {
      const name = `images/${pictures.length + 1}.${picture.type === "image/png" ? "png" : "jpg"}`;
      pictures.push({ name, picture });
      return `src="${name}"`;
    },
  });
  const page = (heading: string, body: string): Uint8Array => strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeXml(language)}" xml:lang="${escapeXml(language)}">
<head><title>${escapeXml(heading)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>${body}</body>
</html>`);
  const names = chapters.map((_, index) => `chapter-${index + 1}.xhtml`);
  const written = chapters.map((chapter) => page(chapter.title, writer.blocks(chapter.blocks)));
  const id = `urn:uuid:${crypto.randomUUID()}`;
  const [wide, tall] = pixels({ bytes: cover, type: "image/jpeg" });

  const items = [
    xml("item", { id: "nav", href: "nav.xhtml", "media-type": "application/xhtml+xml", properties: "nav" }), xml("item", { id: "ncx", href: "toc.ncx", "media-type": "application/x-dtbncx+xml" }),
    xml("item", { id: "style", href: "style.css", "media-type": "text/css" }), xml("item", { id: "cover-image", href: "images/cover.jpg", "media-type": "image/jpeg", properties: "cover-image" }),
    xml("item", { id: "cover", href: "cover.xhtml", "media-type": "application/xhtml+xml", properties: "svg" }),
    ...names.map((name, index) => xml("item", { id: `chapter-${index + 1}`, href: name, "media-type": "application/xhtml+xml" })),
    ...pictures.map(({ name, picture }, index) => xml("item", { id: `image-${index + 1}`, href: name, "media-type": picture.type })),
  ];
  const metadata = [
    xml("dc:identifier", { id: "id" }, id), xml("dc:title", {}, escapeXml(title)), xml("dc:language", {}, escapeXml(language)), layout.author ? xml("dc:creator", {}, escapeXml(layout.author)) : "",
    xml("meta", { property: "dcterms:modified" }, `${new Date().toISOString().slice(0, 19)}Z`), xml("meta", { name: "cover", content: "cover-image" }),
  ];
  const spine = ["cover", ...names.map((_, index) => `chapter-${index + 1}`)].map((idref) => xml("itemref", { idref }));
  const declaration = '<?xml version="1.0" encoding="UTF-8"?>\n';
  const files: Zippable = {
    mimetype: [strToU8("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": strToU8(`${declaration}<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`),
    "book/book.opf": strToU8(`${declaration}<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id" xml:lang="${escapeXml(language)}">\n<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${metadata.join("\n")}</metadata>\n<manifest>${items.join("\n")}</manifest>\n<spine toc="ncx">${spine.join("")}</spine>\n</package>`),
    "book/nav.xhtml": page(title, `<nav epub:type="toc"><h1>${escapeXml(title)}</h1><ol>${chapters.map((chapter, index) => `<li><a href="${names[index]}">${escapeXml(chapter.title)}</a></li>`).join("")}</ol></nav>`),
    "book/toc.ncx": strToU8(`${declaration}<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head>${xml("meta", { name: "dtb:uid", content: id })}</head><docTitle><text>${escapeXml(title)}</text></docTitle><navMap>${
      chapters.map((chapter, index) => `<navPoint id="point-${index + 1}" playOrder="${index + 1}"><navLabel><text>${escapeXml(chapter.title)}</text></navLabel><content src="${names[index]}"/></navPoint>`).join("")}</navMap></ncx>`),
    "book/style.css": strToU8(`body{line-height:1.5}h1,h2,h3,h4,h5,h6{line-height:1.25}${STYLE}`),
    "book/cover.xhtml": page(title, `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100%" height="100%" viewBox="0 0 ${wide} ${tall}"><image width="${wide}" height="${tall}" xlink:href="images/cover.jpg"/></svg>`),
    "book/images/cover.jpg": [cover, { level: 0 }],
    ...Object.fromEntries(names.map((name, index) => [`book/${name}`, written[index]!])),
    ...Object.fromEntries(pictures.map(({ name, picture }) => [`book/${name}`, [picture.bytes, { level: 0 }]])),
  };
  return zipSync(files);
});
