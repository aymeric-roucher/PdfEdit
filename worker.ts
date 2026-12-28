// Reads one address of the web for "Web page to PDF", since browsers do not let a site read another one.
// It only answers the pages of this site, forwards nothing about the visitor, and keeps nothing.
const LARGEST = 20_000_000;
const TYPES = /^(text\/html|application\/xhtml\+xml|text\/css|image\/)/;

const refuse = (status: number, message: string): Response => new Response(message, { status, headers: { "Content-Type": "text/plain" } });
/** A public name: never an address of the network where this runs. */
const isPublic = ({ protocol, hostname, port, username }: URL): boolean =>
  /^https?:$/.test(protocol) && !port && !username && /\.[a-z][a-z\d-]*$/i.test(hostname) && !/\.(local|localhost|internal|lan|home|corp|arpa)$/i.test(hostname);

export async function relay(request: Request): Promise<Response> {
  if (request.headers.get("Sec-Fetch-Site") !== "same-origin") return refuse(403, "Only this site can use this address.");
  let address = URL.parse(new URL(request.url).searchParams.get("url") ?? "");
  let answer: Response | undefined;
  for (let step = 0; step < 6; step++) {
    if (!address || !isPublic(address)) return refuse(400, "This address cannot be read.");
    answer = await fetch(address, { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0 (compatible; web page to PDF)", Accept: "text/html,text/css,image/*;q=0.9,*/*;q=0.5" } });
    const next = answer.status >= 300 && answer.status < 400 && answer.headers.get("Location");
    if (!next) break;
    address = URL.parse(next, address);
  }
  if (!answer!.ok) return refuse(502, `The site answered ${answer!.status}.`);
  const type = answer!.headers.get("Content-Type") ?? "";
  if (!TYPES.test(type)) return refuse(415, "This is not a page, a style or a picture.");
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for await (const part of answer!.body ?? []) {
    size += part.byteLength;
    if (size > LARGEST) return refuse(413, "This is too large.");
    parts.push(part);
  }
  // Opened by itself, what comes from elsewhere can never run as a page of this site.
  return new Response(new Blob(parts), { headers: { "Content-Type": type, "X-Address": address!.href, "Content-Security-Policy": "sandbox; default-src 'none'", "Content-Disposition": "attachment", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=300" } });
}

/** Cloudflare serves the files of the site itself, and only calls this for /relay. */
export default {
  async fetch(request: Request, { VISITS }: { VISITS: { limit(visitor: { key: string }): Promise<{ success: boolean }> } }): Promise<Response> {
    const { success } = await VISITS.limit({ key: request.headers.get("CF-Connecting-IP") ?? "" });
    return success ? relay(request) : refuse(429, "Too many addresses were read. Wait a minute.");
  },
};
