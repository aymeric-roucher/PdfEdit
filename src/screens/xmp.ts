import type { Properties } from "../engine/views";

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const SPACES = { dc: "http://purl.org/dc/elements/1.1/", xmp: "http://ns.adobe.com/xap/1.0/", pdf: "http://ns.adobe.com/pdf/1.3/" } as const;
const EMPTY = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="${RDF}"><rdf:Description rdf:about=""/></rdf:RDF></x:xmpmeta>`;

/** "D:20261228093000+01'00'" gives "2026-12-28T09:30:00+01:00". */
export function isoDate(date: string): string {
  const match = /^D?:?(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?(?:Z|([+-])(\d\d)'?(\d\d)?)?/.exec(date);
  if (!match) return "";
  const [, year, month = "01", day = "01", hour = "00", minute = "00", second = "00", sign, zoneHour, zoneMinute = "00"] = match;
  return `${year}-${month}-${day}T${hour}:${minute}:${second}${sign ? `${sign}${zoneHour}:${zoneMinute}` : "Z"}`;
}

/** Write the properties in the XMP packet of a PDF, leaving the rest of the packet as it was. */
export function updateXmp(packet: string, properties: Omit<Properties, "xmp">): string {
  const parser = new DOMParser();
  const start = packet.indexOf("<x:xmpmeta") < 0 ? packet.indexOf("<rdf:RDF") : packet.indexOf("<x:xmpmeta");
  const body = packet.slice(Math.max(0, start), packet.lastIndexOf("<?xpacket end") < 0 ? undefined : packet.lastIndexOf("<?xpacket end"));
  let xml = parser.parseFromString(body || EMPTY, "application/xml");
  if (xml.querySelector("parsererror") || !xml.getElementsByTagNameNS(RDF, "RDF").length) xml = parser.parseFromString(EMPTY, "application/xml");
  const rdf = xml.getElementsByTagNameNS(RDF, "RDF")[0]!;

  const values: [keyof typeof SPACES, string, string[], ("Alt" | "Seq" | "Bag")?][] = [
    ["dc", "title", [properties.title], "Alt"], ["dc", "creator", [properties.author], "Seq"], ["dc", "description", [properties.subject], "Alt"],
    ["dc", "subject", properties.keywords.split(/[,;]/).map((word) => word.trim()), "Bag"], ["dc", "language", [properties.language], "Bag"],
    ["pdf", "Keywords", [properties.keywords]], ["pdf", "Producer", [properties.producer]], ["xmp", "CreatorTool", [properties.creator]],
    ["xmp", "CreateDate", [isoDate(properties.created)]], ["xmp", "ModifyDate", [isoDate(properties.modified)]], ["xmp", "MetadataDate", [isoDate(properties.modified)]],
  ];
  const description = xml.createElementNS(RDF, "rdf:Description");
  description.setAttributeNS(RDF, "rdf:about", rdf.getElementsByTagNameNS(RDF, "Description")[0]?.getAttributeNS(RDF, "about") ?? "");
  for (const [prefix, name, texts, container] of values) {
    const space = SPACES[prefix];
    for (const old of [...rdf.getElementsByTagNameNS(space, name)]) old.remove();
    for (const holder of rdf.getElementsByTagNameNS(RDF, "Description")) holder.removeAttributeNS(space, name);
    const filled = texts.filter(Boolean);
    if (!filled.length) continue;
    const element = xml.createElementNS(space, `${prefix}:${name}`);
    if (container) {
      const items = element.appendChild(xml.createElementNS(RDF, `rdf:${container}`));
      for (const text of filled) {
        const item = xml.createElementNS(RDF, "rdf:li");
        if (container === "Alt") item.setAttribute("xml:lang", "x-default");
        item.textContent = text;
        items.appendChild(item);
      }
    } else element.textContent = filled[0]!;
    description.appendChild(element);
  }
  rdf.appendChild(description);
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n${new XMLSerializer().serializeToString(xml.documentElement)}\n<?xpacket end="w"?>`;
}
