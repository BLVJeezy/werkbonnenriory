import { describe, expect, it } from "vitest";
import { sniffDocumentType } from "./document-type";

const bytes = (head: number[] | string, pad = 16) => {
  const start = typeof head === "string" ? [...head].map((c) => c.charCodeAt(0)) : head;
  return new Uint8Array([...start, ...new Array<number>(pad).fill(0)]);
};

describe("type van een zelf opgeladen document", () => {
  it("herkent een pdf en foto's aan de inhoud", () => {
    expect(sniffDocumentType(bytes("%PDF-1.7"))).toBe("application/pdf");
    expect(sniffDocumentType(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffDocumentType(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(sniffDocumentType(bytes("RIFF\0\0\0\0WEBP"))).toBe("image/webp");
    expect(sniffDocumentType(bytes("\0\0\0\x18ftypheic"))).toBe("image/heic");
  });
  it("weigert elk ander bestand, wat het toestel ook als type meldt", () => {
    expect(sniffDocumentType(bytes("<html><script>alert(1)</script>"))).toBeNull();
    expect(sniffDocumentType(bytes("MZ\x90\0"))).toBeNull();
    expect(sniffDocumentType(bytes("PK\x03\x04"))).toBeNull();
    expect(sniffDocumentType(bytes("<svg xmlns='http://www.w3.org/2000/svg'>"))).toBeNull();
    expect(sniffDocumentType(new Uint8Array([0x25, 0x50]))).toBeNull();
  });
});
