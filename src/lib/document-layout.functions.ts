import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertFinanceAdmin } from "./finance-admin";
import { companyProfile } from "./company-profile";
import { documentLayoutSchema } from "./document-layout";
import { ownSettings } from "@/lib/tenant-settings";

export const saveDocumentLayout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value) => documentLayoutSchema.parse(value))
  .handler(async ({ data, context }) => {
    await assertFinanceAdmin(context);
    const { error } = await ownSettings(context.supabase.from("settings").update({ document_layout: data }));
    if (error) throw new Error("Opmaak kon niet worden opgeslagen");
    return { saved: true };
  });

export const previewDocumentLayout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value) => documentLayoutSchema.parse(value))
  .handler(async ({ data, context }) => {
    await assertFinanceAdmin(context);
    const { data: settings, error } = await ownSettings(context.supabase.from("settings").select("*")).single();
    if (error) throw new Error("Bedrijfsgegevens konden niet worden geladen");
    const { createInvoicePdf } = await import("./invoice-pdf");
    const bytes = await createInvoicePdf({
      number: "VOORBEELD", issueDate: "2026-01-15", dueDate: "2026-01-29", workOrderNumber: 0,
      customer: { name: "Voorbeeldklant", address: "Voorbeeldstraat 1, 3500 Hasselt", siteAddress: null, vatNumber: null, email: null, street: "Voorbeeldstraat", houseNumber: "1", postalCode: "3500", city: "Hasselt" },
      lines: [{ description: "Voorbeeldwerk\nUitgevoerde werkzaamheden", quantity: 1, unit: "u", unitPrice: 100, amount: 100, vatRate: 21 }],
      vatRate: 21, net: 100, vat: 21, total: 121, paidAmount: 0,
      company: { name: settings.company_name, vat: settings.company_vat, iban: settings.company_iban, bic: settings.company_bic, profile: companyProfile(settings) },
      terms: null, layout: data,
    });
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return { base64: btoa(binary) };
  });

export const proposeDocumentLayout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value) => z.object({ request: z.string().trim().min(3).max(1000) }).strict().parse(value))
  .handler(async ({ data, context }) => {
    await assertFinanceAdmin(context);
    const { streamResponse } = await import("@lovable.dev/ai-gateway");
    try {
      const stream = await streamResponse({
        model: "openai/gpt-6-astra",
        input: [{ role: "user", content: `Stel uitsluitend een factuuropmaakconfiguratie voor op basis van deze wens: ${data.request}. Behoud het echte Riory-logo en de oranje huisstijl. Klein logo = 140, huidig logo = 160. Voettekst kan op 1 of 2 regels. Wijzig nooit bedragen, btw, voorwaarden, namen of inhoud. Antwoord als JSON met alleen logoWidth en footerLines.` }],
        text: { format: { type: "json_schema", name: "document_layout", strict: true, schema: { type: "object", properties: { logoWidth: { type: "integer", enum: [140, 160] }, footerLines: { type: "integer", enum: [1, 2] } }, required: ["logoWidth", "footerLines"], additionalProperties: false } } },
      });
      let text = "";
      for await (const event of stream) {
        if (event.type === "response.output_text.delta") text += event.delta;
        if (event.type === "response.incomplete") throw new Error("Voorstel niet afgerond");
      }
      return documentLayoutSchema.parse(JSON.parse(text));
    } catch {
      throw new Error("AI-voorstel is niet beschikbaar. Je kunt de opmaak zelf kiezen; er is niets opgeslagen.");
    }
  });