/** The address of a link if it is safe to write in a page, a book or a document, or nothing. An address that runs a script or opens a file of this computer is not. */
export function safeAddress(address: string): string {
  // MuPDF takes an address without its first part for a file.
  const whole = address.trim().replace(/^file:\/*(?=[^/\s]+@[^/\s]+$)/, "mailto:").replace(/^file:\/*(?=www\.)/i, "http://");
  return /^(https?:\/\/|mailto:|tel:)/i.test(whole) && !/\p{Cc}/u.test(whole) ? whole : "";
}
