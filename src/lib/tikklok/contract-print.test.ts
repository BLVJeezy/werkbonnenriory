import { describe, expect, it } from "vitest";
import { contractPrintHtml } from "./contract-print";

const png = "data:image/png;base64," + "A".repeat(120);
const row = (extra = {}) => ({
  body: "Arbeidsovereenkomst\n<script>alert(1)</script> & \"loon\"", contract_type: "indefinite", employee_name: "Test <b>Persoon</b>",
  employer_signed_name: "Zaak <i>voerder</i>", employer_signed_at: "2026-12-01T09:00:00Z", employer_signature_image: png,
  employee_signed_name: null, employee_signed_at: null, employee_signature_image: null, ...extra,
});

describe("contract afdrukken", () => {
  it("ontsnapt de contracttekst en de namen: er komt geen opmaak of script uit de gegevens", () => {
    const html = contractPrintHtml(row());
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;loon&quot;");
    expect(html).toContain("Test &lt;b&gt;Persoon&lt;/b&gt;");
    expect(html).toContain("Zaak &lt;i&gt;voerder&lt;/i&gt;");
    expect(html).toContain("@page{size:A4;margin:2.2cm}");
  });
  it("toont alleen een geldige PNG-handtekening", () => {
    expect(contractPrintHtml(row()).match(/<img /g)).toHaveLength(1);
    for (const bad of ["data:image/svg+xml;base64,AAAA", "https://voorbeeld.test/h.png", `${png}" onerror="x`, "javascript:alert(1)"]) {
      const html = contractPrintHtml(row({ employer_signature_image: bad }));
      expect(html).not.toContain("<img ");
      expect(html).not.toContain("onerror");
    }
    expect(contractPrintHtml(row({ employee_signature_image: png, employee_signed_name: "Werk Nemer" })).match(/<img /g)).toHaveLength(2);
  });
});
