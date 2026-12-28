export interface MimePart { type: string; charset?: string; location: string; id: string; bytes: Uint8Array }

/** The parts of a message, and of the messages inside it. */
export function mimeParts(bytes: Uint8Array): MimePart[] {
  const read = (message: string): MimePart[] => {
    const end = /\r?\n\r?\n/.exec(message);
    if (!end) return [];
    const head = message.slice(0, end.index).replace(/\r?\n[ \t]+/g, " ");
    const body = message.slice(end.index + end[0].length);
    const field = (name: string) => new RegExp(`^${name}:\\s*(.*)$`, "im").exec(head)?.[1]!.trim() ?? "";
    const type = field("Content-Type");
    const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
    if (boundary) return body.split(`--${boundary}`).slice(1).filter((part) => !part.startsWith("--")).flatMap((part) => read(part.replace(/^\r?\n/, "")));
    const encoding = field("Content-Transfer-Encoding").toLowerCase();
    const data = encoding === "base64" ? atob(body.replace(/[^\w+/=]/g, "")) : encoding === "quoted-printable" ? body.replace(/=\r?\n/g, "").replace(/=([\da-f]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16))) : body;
    const charset = /charset="?([\w-]+)"?/i.exec(type)?.[1];
    return [{ type: type.split(";")[0]!.toLowerCase(), ...(charset && { charset }), location: field("Content-Location"), id: field("Content-ID").replace(/^<|>$/g, ""), bytes: Uint8Array.from(data, (letter) => letter.charCodeAt(0)) }];
  };
  let message = "";
  for (let at = 0; at < bytes.length; at += 32768) message += String.fromCharCode(...bytes.subarray(at, at + 32768));
  return read(message);
}
