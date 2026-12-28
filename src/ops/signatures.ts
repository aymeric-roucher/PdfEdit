import forge from "node-forge";
import { openPdf, pdfFile, rename, savePdf, type Pdf } from "../engine/pdf";
import { UserError, type InputFile, type Op, type Result } from "../types";
import { join } from "./content";
import { formFields, items, rootOf, toNumbers, type Obj } from "./objects";

const { asn1, pki, util } = forge;
type Node = forge.asn1.Asn1;

const latin = new TextDecoder("latin1");
const encoder = new TextEncoder();
/** One letter for each byte, in pieces, since too many at once overflow the stack. */
const toBinary = (bytes: Uint8Array): string => Array.from({ length: Math.ceil(bytes.length / 8192) }, (_, piece) => String.fromCharCode(...bytes.subarray(piece * 8192, (piece + 1) * 8192))).join("");
const fromBinary = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(text, (char) => char.charCodeAt(0));

// Signing

function readCertificate(file: InputFile, password: string): { key: forge.pki.rsa.PrivateKey; certificate: forge.pki.Certificate; chain: forge.pki.Certificate[] } {
  let store: forge.pkcs12.Pkcs12Pfx;
  try {
    store = forge.pkcs12.pkcs12FromAsn1(asn1.fromDer(toBinary(file.bytes)), password);
  } catch (error) {
    if (/MAC could not be verified|Invalid password/i.test((error as Error).message)) throw new UserError("This is not the password of the certificate.");
    throw new UserError(`${file.name} is not a certificate that can be read here: ${(error as Error).message}`, { cause: error });
  }
  const bags = (type: string) => store.getBags({ bagType: type })[type] ?? [];
  const found = [...bags(pki.oids.pkcs8ShroudedKeyBag!), ...bags(pki.oids.keyBag!)][0];
  if (!found) throw new UserError(`${file.name} has no private key, so it cannot sign.`);
  const key = found.key as forge.pki.rsa.PrivateKey | null;
  const certificates = bags(pki.oids.certBag!).map(({ cert }) => cert).filter((cert) => cert !== undefined && cert !== null);
  const certificate = key && certificates.find((cert) => (cert.publicKey as forge.pki.rsa.PublicKey).n?.equals(key.n));
  if (!key || !certificate) throw new UserError("Only certificates with an RSA key can sign here. This one uses another kind of key.");
  return { key, certificate, chain: certificates.filter((cert) => cert !== certificate) };
}

const PLACE = 1111111111; // stands for a position in the file until it is known

function addSignatureField(pdf: Pdf, name: string, options: { reason: string; place: string }, room: number): void {
  const root = rootOf(pdf);
  if (root.get("AcroForm").isNull()) root.put("AcroForm", { Fields: [] });
  const form = root.get("AcroForm");
  if (form.get("Fields").isNull()) form.put("Fields", []);
  const date = `D:${new Date().toISOString().replace(/[-:T]|\.\d+/g, "")}`;
  const signature = pdf.addObject({
    Type: pdf.newName("Sig"), Filter: pdf.newName("Adobe.PPKLite"), SubFilter: pdf.newName("adbe.pkcs7.detached"),
    ByteRange: [0, PLACE, PLACE, PLACE], Contents: pdf.newByteString(new Uint8Array(room)), M: pdf.newString(date), Name: pdf.newString(name),
  });
  if (options.reason) signature.put("Reason", pdf.newString(options.reason));
  if (options.place) signature.put("Location", pdf.newString(options.place));
  const taken = new Set(formFields(pdf).map((field) => field.name));
  let number = 1;
  while (taken.has(`Signature${number}`)) number++;
  const page = pdf.findPage(0);
  const field = pdf.addObject({
    Type: pdf.newName("Annot"), Subtype: pdf.newName("Widget"), FT: pdf.newName("Sig"), T: pdf.newString(`Signature${number}`),
    V: signature, Rect: [0, 0, 0, 0], F: 132, P: page,
  });
  form.get("Fields").push(field);
  form.put("SigFlags", 3);
  if (page.get("Annots").isNull()) page.put("Annots", []);
  page.get("Annots").push(field);
}

/** Fills in the positions, then signs all but the place kept for the signature. */
function seal(bytes: Uint8Array, room: number, { key, certificate, chain }: ReturnType<typeof readCertificate>): Uint8Array {
  const text = latin.decode(bytes);
  const range = new RegExp(`\\[\\s*0\\s+${PLACE}\\s+${PLACE}\\s+${PLACE}\\s*\\]`).exec(text);
  const start = text.lastIndexOf(`<${"0".repeat(room * 2)}>`);
  if (!range || start < 0) throw new Error("The place kept for the signature was not found");
  const end = start + room * 2 + 2;
  const signed = bytes.slice();
  signed.set(encoder.encode(`[0 ${start} ${end} ${bytes.length - end}`.padEnd(range[0].length - 1) + "]"), range.index);
  const message = forge.pkcs7.createSignedData();
  message.content = util.createBuffer(toBinary(join([signed.subarray(0, start), signed.subarray(end)])));
  for (const one of [certificate, ...chain]) message.addCertificate(one);
  message.addSigner({
    key: key as never, certificate, digestAlgorithm: pki.oids.sha256!,
    authenticatedAttributes: [
      { type: pki.oids.contentType!, value: pki.oids.data! },
      { type: pki.oids.messageDigest! },
      { type: pki.oids.signingTime!, value: new Date() as never },
    ],
  });
  message.sign({ detached: true });
  const sealed = asn1.toDer(message.toAsn1()).toHex();
  if (sealed.length > room * 2) throw new Error("The signature is larger than the place kept for it");
  signed.set(encoder.encode(sealed), start + 1);
  return signed;
}

export const certify: Op = async (files, options, { progress }) => {
  const file = options.certificate as InputFile | null;
  if (!file) throw new UserError("Choose your certificate, a .p12 or .pfx file.");
  const identity = readCertificate(file, options.password as string);
  const { validity, subject } = identity.certificate;
  const now = new Date();
  const notes: string[] = [];
  if (now > validity.notAfter) notes.push(`This certificate expired on ${validity.notAfter.toISOString().slice(0, 10)}. Readers will say so.`);
  if (identity.certificate.isIssuer(identity.certificate)) notes.push("This certificate was made by its owner, so readers will say that the signer is not verified, unless the person who opens the PDF chose to trust it.");
  const name = (subject.getField("CN")?.value as string | undefined) ?? file.name;
  const room = 4096 + [identity.certificate, ...identity.chain].reduce((sum, one) => sum + asn1.toDer(pki.certificateToAsn1(one)).length(), 0);
  const made = files.map((input, index) => {
    // Written after the end of the file, so that the signatures it already has still count.
    let pdf = openPdf(input.bytes, true);
    if (!pdf.canBeSavedIncrementally() || !pdf.getTrailer().get("Encrypt").isNull()) pdf = openPdf(savePdf(pdf, "garbage=2,compress=yes,decrypt=yes"));
    addSignatureField(pdf, name, { reason: options.reason as string, place: options.place as string }, room);
    const bytes = seal(savePdf(pdf, "incremental=yes"), room, identity);
    pdf.destroy();
    progress((index + 1) / files.length);
    return pdfFile(rename(input.name, "-signed"), bytes);
  });
  return { files: made, notes };
};

// Checking

const HASHES: Record<string, string> = { "1.3.14.3.2.26": "SHA-1", "2.16.840.1.101.3.4.2.1": "SHA-256", "2.16.840.1.101.3.4.2.2": "SHA-384", "2.16.840.1.101.3.4.2.3": "SHA-512" };
const CURVES: Record<string, [name: string, size: number]> = { "1.2.840.10045.3.1.7": ["P-256", 32], "1.3.132.0.34": ["P-384", 48], "1.3.132.0.35": ["P-521", 66] };
const RSA = "1.2.840.113549.1.1.1";
const RSA_PSS = "1.2.840.113549.1.1.10";
const ELLIPTIC = "1.2.840.10045.2.1";
const MESSAGE_DIGEST = "1.2.840.113549.1.9.4";
const SIGNING_TIME = "1.2.840.113549.1.9.5";

const children = (node: Node): Node[] => node.value as Node[];
const oid = (node: Node): string => asn1.derToOid(node.value as string);
const der = (node: Node): string => asn1.toDer(node).getBytes();
const isContext = (node: Node | undefined, type: number): boolean => node?.tagClass === asn1.Class.CONTEXT_SPECIFIC && node.type === type;
const sameBytes = (one: Uint8Array, other: Uint8Array): boolean => one.length === other.length && one.every((byte, index) => byte === other[index]);

function textOf(node: Node): string {
  const value = node.value as string;
  if (node.type === asn1.Type.BMPSTRING) return new TextDecoder("utf-16be").decode(fromBinary(value));
  return new TextDecoder(node.type === asn1.Type.UTF8 ? "utf-8" : "latin1").decode(fromBinary(value));
}

/** "Jane Doe, Acme" from the name in a certificate. */
function nameOf(node: Node): string {
  const parts = new Map(children(node).flatMap(children).map((pair) => [oid(children(pair)[0]!), textOf(children(pair)[1]!)]));
  return ["2.5.4.3", "2.5.4.10", "1.2.840.113549.1.9.1"].map((key) => parts.get(key)).filter(Boolean).join(", ") || "Unknown";
}
const dateOf = (node: Node): Date => (node.type === asn1.Type.UTCTIME ? asn1.utcTimeToDate(node.value as string) : asn1.generalizedTimeToDate(node.value as string));

function readParts(certificate: Node) {
  const all = children(children(certificate)[0]!);
  const [serial, , issuer, validity, subject, key] = isContext(all[0], 0) ? all.slice(1) : all;
  const [from, to] = children(validity!).map(dateOf);
  return { serial: serial!, issuer: issuer!, subject: subject!, key: key!, from: from!, to: to! };
}

/** "0 r s" as two numbers of a fixed size, as the browser wants them. */
function plainEllipticSignature(signature: string, size: number): Uint8Array<ArrayBuffer> {
  const [r, s] = children(asn1.fromDer(signature)).map((node) => fromBinary((node.value as string).replace(/^\0+/, "")));
  const plain = new Uint8Array(size * 2);
  plain.set(r!, size - r!.length);
  plain.set(s!, size * 2 - s!.length);
  return plain;
}

async function verifyWith(key: Node, algorithm: Node, hash: string, signature: string, data: Uint8Array<ArrayBuffer>): Promise<boolean | null> {
  const [kind, parameters] = children(children(key)[0]!);
  const bytes = fromBinary(der(key));
  const used = children(algorithm);
  if (oid(kind!) === ELLIPTIC) {
    const curve = CURVES[oid(parameters!)];
    if (!curve) return null;
    const imported = await crypto.subtle.importKey("spki", bytes, { name: "ECDSA", namedCurve: curve[0] }, false, ["verify"]);
    return crypto.subtle.verify({ name: "ECDSA", hash }, imported, plainEllipticSignature(signature, curve[1]), data);
  }
  if (oid(kind!) !== RSA) return null;
  const pss = oid(used[0]!) === RSA_PSS;
  const name = pss ? "RSA-PSS" : "RSASSA-PKCS1-v1_5";
  const salt = pss ? children(used[1]!).find((node) => isContext(node, 2)) : undefined;
  const saltLength = salt ? children(salt)[0]!.value as string : "\x14";
  const imported = await crypto.subtle.importKey("spki", bytes, { name, hash }, false, ["verify"]);
  return crypto.subtle.verify({ name, saltLength: fromBinary(saltLength).reduce((sum, byte) => sum * 256 + byte, 0) }, imported, fromBinary(signature), data);
}

interface Checked { headline: string; rows: [string, string][]; name: string }

async function checkSignature(signature: Obj, bytes: Uint8Array, ends: number[]): Promise<Checked> {
  const said = (key: string) => (signature.get(key).isString() ? signature.get(key).asString() : "");
  const kind = signature.get("SubFilter").toString().slice(1);
  const failed = (problem: string): Checked => ({ name: said("Name") || "Unknown signer", headline: "NOT VALID", rows: [["Result", problem]] });
  const range = toNumbers(signature.get("ByteRange"));
  const [start, before, after, length] = range as [number, number, number, number];
  const end = after + length;
  if (range.length !== 4 || start !== 0 || after <= before || end > bytes.length || bytes[before] !== 0x3c || bytes[after - 1] !== 0x3e) {
    return failed("NOT VALID. The part of the file that it claims to cover makes no sense.");
  }
  if (!["adbe.pkcs7.detached", "ETSI.CAdES.detached", "adbe.pkcs7.sha1", "ETSI.RFC3161"].includes(kind)) return failed(`Not checked: signatures of the kind "${kind}" are not supported.`);

  const covered = new Uint8Array(join([bytes.subarray(0, before), bytes.subarray(after, end)]));
  const packed = util.hexToBytes(latin.decode(bytes.subarray(before + 1, after - 1)).replace(/\s/g, ""));
  // The place kept for the signature is larger than the signature, and ends with zeros.
  const message = asn1.fromDer(util.createBuffer(packed), { parseAllBytes: false, decodeBitStrings: false } as never);
  const data = children(children(children(message)[1]!)[0]!);
  const content = children(data[2]!);
  const signer = children(children(data.at(-1)!)[0]!);
  const certificates = data.filter((node) => isContext(node, 0)).flatMap(children);
  const [, who, digestKind] = signer;
  const attributes = signer.find((node) => isContext(node, 0) && node !== who);
  const at = signer.indexOf(attributes ?? digestKind!);
  const [algorithm, sealed] = [signer[at + 1]!, signer[at + 2]!];
  const hash = HASHES[oid(children(digestKind!)[0]!)];
  const certificate = certificates.find((one) => {
    const { serial } = readParts(one);
    return who!.type === asn1.Type.SEQUENCE ? serial.value === children(who!)[1]!.value : der(one).includes(who!.value as string);
  });
  if (!hash || !certificate) return failed("Not checked: the signature uses an old method, or its certificate is missing.");

  const digest = async (value: Uint8Array<ArrayBuffer>, name = hash) => new Uint8Array(await crypto.subtle.digest(name, value));
  const attribute = (type: string) => attributes && children(attributes).find((node) => oid(children(node)[0]!) === type);
  const inside = content[1] && fromBinary(children(content[1])[0]!.value as string);
  let intact: boolean;
  let signedPart: Uint8Array<ArrayBuffer>;
  if (kind === "ETSI.RFC3161") {
    const imprint = children(children(asn1.fromDer(toBinary(inside!)))[2]!);
    intact = sameBytes(await digest(covered, HASHES[oid(children(imprint[0]!)[0]!)]), fromBinary(imprint[1]!.value as string));
    signedPart = inside!;
  } else if (kind === "adbe.pkcs7.sha1") {
    intact = sameBytes(await digest(covered, "SHA-1"), inside!);
    signedPart = inside!;
  } else {
    intact = true;
    signedPart = covered;
  }
  if (attributes) {
    const expected = fromBinary(children(children(attribute(MESSAGE_DIGEST)!)[1]!)[0]!.value as string);
    intact &&= sameBytes(await digest(signedPart), expected);
    signedPart = fromBinary(der(asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SET, true, children(attributes))));
  }
  const { issuer, subject, key, from, to } = readParts(certificate);
  const genuine = await verifyWith(key, algorithm, hash, sealed.value as string, signedPart);

  const time = attribute(SIGNING_TIME);
  const stated = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?/.exec(said("M"));
  const date = time ? dateOf(children(children(time)[1]!)[0]!) : stated ? new Date(Date.UTC(Number(stated[1]), Number(stated[2] ?? 1) - 1, Number(stated[3] ?? 1), Number(stated[4] ?? 0), Number(stated[5] ?? 0))) : null;
  const day = (value: Date) => value.toISOString().slice(0, 10);
  const selfSigned = der(issuer) === der(subject);
  const valid = intact && genuine;
  // Line ends after the last signed byte change nothing.
  const added = bytes.subarray(end).some((byte) => byte !== 10 && byte !== 13);
  const coveredLater = ends.includes(bytes.length);
  const headline = genuine === null ? "not checked" : !intact ? "NOT VALID, changed after signing" : !genuine ? "NOT VALID" : !added ? "valid" : coveredLater ? "changed after signing, then signed again" : "CHANGED AFTER SIGNING";
  const rows: [string, string][] = [
    ["Result", valid && added ? (coveredLater ? "The PDF was changed after signing, for example to add another signature, which covers the change. This signature is valid for the version that was signed." : "The PDF was changed after signing. The signature is valid for the version that was signed, not for all that you see now.") : genuine === null ? "Not checked: this kind of key is not supported." : valid ? "Valid. The part that was signed has not changed." : intact ? "NOT VALID. The signature was not made with this certificate." : "NOT VALID. The document was changed after it was signed."],
    ["Signed by", nameOf(subject)],
  ];
  if (kind === "ETSI.RFC3161") rows.push(["Kind", "Time stamp: it proves when the document existed, not who wrote it."]);
  if (date) rows.push(["Date", `${date.toISOString().slice(0, 16).replace("T", " ")} UTC, as stated by the signer`]);
  if (said("Reason")) rows.push(["Reason", said("Reason")]);
  if (said("Location")) rows.push(["Place", said("Location")]);
  rows.push(["Added since", !added ? "Nothing" : coveredLater ? "Something was added to the file later, such as another signature. A later signature covers it." : "Something was added to the file after this signature, and it does not cover it."]);
  rows.push(["Certificate", `${selfSigned ? "Self-signed: its owner made it, and anyone can make one with any name." : `Issued by ${nameOf(issuer)}.`} Valid from ${day(from)} to ${day(to)}${date && (date < from || date > to) ? ", which does not include the date of the signature" : ""}.`]);
  rows.push(["Trust", "Not checked against a list of trusted authorities, nor whether the certificate was cancelled. Make sure that you know the signer."]);
  return { name: nameOf(subject), headline, rows };
}

export const verify: Op = async (files, _options, { progress }) => {
  const report: Result["report"] = [];
  for (const [index, file] of files.entries()) {
    const pdf = openPdf(file.bytes);
    const signatures = formFields(pdf).map(({ field }) => field).filter((field) => field.getInheritable("FT").toString() === "/Sig" && field.get("V").isDictionary()).map((field) => field.get("V"));
    if (!signatures.length) report.push({ title: file.name, rows: [["Result", "This PDF has no digital signature. A drawn signature is only a picture, and cannot be checked."]] });
    const ends = signatures.map((signature) => {
      const [, , after = 0, length = 0] = items(signature.get("ByteRange")).map((value) => value.asNumber());
      return after + length;
    });
    for (const [place, signature] of signatures.entries()) {
      const { name, headline, rows } = await checkSignature(signature, file.bytes, ends);
      report.push({ title: `${files.length > 1 ? `${file.name}: ` : ""}Signature ${place + 1}, ${name}: ${headline}`, rows });
    }
    pdf.destroy();
    progress((index + 1) / files.length);
  }
  return { files: [], report };
};
