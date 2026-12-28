import type { Address } from "postal-mime";
import { decodeText } from "../../engine/decode";
import { UserError, type InputFile } from "../../types";
import { extension } from "../../ui/files";
import type { Part } from "./web";

interface Email {
  fields: [name: string, value: string][];
  html?: string;
  text: string;
  inline: Map<string, Part>; // by address, like cid:123
  attached: string[];
}

const person = (name: string | undefined, address: string | undefined): string => (name && address && name !== address ? `${name} <${address}>` : name || address || "");
const people = (list: Address[] = []): string => list.map((one) => (one.group ? one.group.map(({ name, address }) => person(name, address)).join(", ") : person(one.name, one.address))).join(", ");
const when = (date: string | undefined): string => (date && !Number.isNaN(Date.parse(date)) ? new Date(date).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" }) : date ?? "");

export async function readEmail(file: InputFile): Promise<Email> {
  return extension(file.name) === ".msg" ? outlook(file) : standard(file);
}

async function standard(file: InputFile): Promise<Email> {
  const { default: PostalMime } = await import("postal-mime");
  const mail = await PostalMime.parse(file.bytes);
  if (!mail.headers.length) throw new UserError(`${file.name} is not an email.`);
  const inline = new Map<string, Part>();
  const attached: string[] = [];
  for (const { contentId, content, mimeType, filename } of mail.attachments) {
    const id = contentId?.replace(/^<|>$/g, "");
    if (id && mail.html?.includes(`cid:${id}`)) inline.set(`cid:${id}`, { bytes: new Uint8Array(content as ArrayBuffer), type: mimeType });
    else attached.push(filename ?? "without a name");
  }
  return {
    fields: [["Subject", mail.subject ?? ""], ["From", people(mail.from && [mail.from])], ["To", people(mail.to)], ["Cc", people(mail.cc)], ["Date", when(mail.date)]],
    ...(mail.html && { html: mail.html }), text: mail.text ?? "", inline, attached,
  };
}

async function outlook(file: InputFile): Promise<Email> {
  const module = await import("@kenjiuno/msgreader");
  // An old package: its class is inside "default" twice, or once, as it is bundled.
  const Reader = ((module.default as unknown as { default?: typeof module.default }).default ?? module.default);
  const reader = new Reader(file.bytes.slice().buffer as ArrayBuffer);
  const mail = reader.getFileData();
  if (mail.error) throw new UserError(`${file.name} is not an Outlook email.`);
  const html = mail.bodyHtml ?? (mail.html && decodeText(mail.html, /charset=["']?([\w-]+)/i.exec(new TextDecoder("latin1").decode(mail.html))?.[1]));
  const inline = new Map<string, Part>();
  const attached: string[] = [];
  for (const attachment of mail.attachments ?? []) {
    const id = attachment.pidContentId;
    if (id && html?.includes(`cid:${id}`)) inline.set(`cid:${id}`, { bytes: reader.getAttachment(attachment).content, ...(attachment.attachMimeTag && { type: attachment.attachMimeTag }) });
    else attached.push(attachment.fileName ?? attachment.name ?? "without a name");
  }
  const to = (kind: string) => (mail.recipients ?? []).filter(({ recipType }) => recipType === kind).map(({ name, smtpAddress, email }) => person(name, smtpAddress ?? email)).join(", ");
  return {
    fields: [["Subject", mail.subject ?? ""], ["From", person(mail.senderName, mail.senderSmtpAddress ?? mail.senderEmail)], ["To", to("to")], ["Cc", to("cc")], ["Date", when(mail.messageDeliveryTime ?? mail.clientSubmitTime ?? mail.creationTime)]],
    ...(html && { html }), text: mail.body ?? "", inline, attached,
  };
}
