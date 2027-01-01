/**
 * Het bestandstype van een document dat een medewerker zelf oplaadt, afgelezen uit de eerste bytes van het bestand.
 * Wat het toestel als type meldt is niet te vertrouwen; alleen een foto of pdf wordt aanvaard, al het andere geeft null.
 */
const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);

export function sniffDocumentType(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  if (ascii(bytes, 0, 5) === "%PDF-") return "application/pdf";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && ascii(bytes, 1, 4) === "PNG" && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  if (ascii(bytes, 4, 8) === "ftyp" && HEIC_BRANDS.has(ascii(bytes, 8, 12))) return "image/heic";
  return null;
}

/** Een pdf met scripts, ingesloten bestanden, startopdrachten of een wachtwoord; die bewaren we niet als bewijsstuk. */
export function unsafePdf(bytes: Uint8Array): boolean {
  const text = new TextDecoder("latin1").decode(bytes).replace(/stream\r?\n[\s\S]*?endstream/g, " ").replace(/#([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return /\/(JavaScript|JS|Launch|EmbeddedFiles?|RichMedia|Encrypt)(?![A-Za-z])/.test(text);
}
