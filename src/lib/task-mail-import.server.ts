import { addMailContact, parseContacts } from "./customer-contacts";
import { applySyndicus, syndicusDetailsFromMail, SYNDICUS_DETAIL_FIELDS } from "./syndicus";
import { syndicusDirPatch, type SyndicusDir } from "./syndici";
import { isUrgentMail } from "./urgent-mail";
import { isReplyMail } from "./reply-mail";
import { formatAddress, formatSiteAddress } from "@/lib/address";
import { customerVatNumber, mentionsVrijBeroep, vatRateForCustomer } from "@/lib/vat-number";
import { autoCategoryPatchForIncomingTask, matchSyndicusFromDirectory } from "@/lib/customer-categories";

import { assertInvoiceMailbox } from "./mail-senders";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
const OUTLOOK_GATEWAY = "https://connector-gateway.lovable.dev";
const AI = "https://ai.gateway.lovable.dev/v1/responses";

type Recipient = { emailAddress?: { address?: string; name?: string } };
type GraphMessage = {
  id: string;
  subject?: string;
  receivedDateTime?: string;
  from?: Recipient;
  toRecipients?: Recipient[];
  ccRecipients?: Recipient[];
  body?: { content?: string };
};

type Extracted = {
  customer_name: string;
  street: string | null;
  house_number: string | null;
  postal_code: string | null;
  city: string | null;
  site_street: string | null;
  site_house_number: string | null;
  site_postal_code: string | null;
  site_city: string | null;
  site_contact_name: string | null;
  site_contact_phone: string | null;
  phone: string | null;
  email: string | null;
  billing_email: string | null;
  vat_number: string | null;
  customer_type: "private" | "business" | "unknown";
  home_older_than_ten_years: boolean | null;
  project_name: string | null;
  syndicus: string | null;
  vme_name: string | null;
  syndicus_company: string | null;
  syndicus_contact: string | null;
  syndicus_vat_number: string | null;
  syndicus_street: string | null;
  syndicus_house_number: string | null;
  syndicus_postal_code: string | null;
  syndicus_city: string | null;
  syndicus_phone: string | null;
  syndicus_email: string | null;
  syndicus_billing_email: string | null;
  description: string | null;
  urgent: boolean;
};

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["customer_name", "street", "house_number", "postal_code", "city", "site_street", "site_house_number", "site_postal_code", "site_city", "site_contact_name", "site_contact_phone", "phone", "email", "billing_email", "vat_number", "customer_type", "home_older_than_ten_years", "project_name", "syndicus", "vme_name", "syndicus_company", "syndicus_contact", "syndicus_vat_number", "syndicus_street", "syndicus_house_number", "syndicus_postal_code", "syndicus_city", "syndicus_phone", "syndicus_email", "syndicus_billing_email", "description", "urgent"],
  properties: {
    customer_name: { type: "string" },
    street: { type: ["string", "null"] },
    house_number: { type: ["string", "null"] },
    postal_code: { type: ["string", "null"] },
    city: { type: ["string", "null"] },
    site_street: { type: ["string", "null"] },
    site_house_number: { type: ["string", "null"] },
    site_postal_code: { type: ["string", "null"] },
    site_city: { type: ["string", "null"] },
    site_contact_name: { type: ["string", "null"] },
    site_contact_phone: { type: ["string", "null"] },
    phone: { type: ["string", "null"] },
    email: { type: ["string", "null"] },
    billing_email: { type: ["string", "null"] },
    vat_number: { type: ["string", "null"] },
    customer_type: { type: "string", enum: ["private", "business", "unknown"] },
    home_older_than_ten_years: { type: ["boolean", "null"] },
    project_name: { type: ["string", "null"] },
    syndicus: { type: ["string", "null"] },
    vme_name: { type: ["string", "null"] },
    syndicus_company: { type: ["string", "null"] },
    syndicus_contact: { type: ["string", "null"] },
    syndicus_vat_number: { type: ["string", "null"] },
    syndicus_street: { type: ["string", "null"] },
    syndicus_house_number: { type: ["string", "null"] },
    syndicus_postal_code: { type: ["string", "null"] },
    syndicus_city: { type: ["string", "null"] },
    syndicus_phone: { type: ["string", "null"] },
    syndicus_email: { type: ["string", "null"] },
    syndicus_billing_email: { type: ["string", "null"] },
    description: { type: ["string", "null"] },
    urgent: { type: "boolean" },
  },
};

async function extractWithAI(apiKey: string, msg: GraphMessage): Promise<Extracted> {
  const text = `Onderwerp: ${msg.subject ?? ""}\nVan: ${msg.from?.emailAddress?.name ?? ""} <${msg.from?.emailAddress?.address ?? ""}>\n\n${(msg.body?.content ?? "").slice(0, 8000)}`;
  const res = await fetch(AI, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Lovable-API-Key": apiKey,
      "X-Lovable-AIG-SDK": "fetch",
    },
    body: JSON.stringify({
      model: "openai/gpt-6-astra",
      stream: true,
      store: false,
      reasoning: { effort: "low" },
      instructions:
        "Je leest een afspraakaanvraag-mail van een klant. Haal de klantgegevens eruit: naam (persoon of bedrijf), klantadres opgesplitst in straat, huisnummer (incl. bus), postcode en plaats, en een eventueel apart werfadres in site_street, site_house_number, site_postal_code en site_city, telefoonnummer, e-mailadres en een korte omschrijving van het gevraagde werk in het Nederlands. Houd klantadres en werfadres strikt gescheiden als beide genoemd zijn. Als enkel een werfadres vermeld staat, zet het uitsluitend in de site-velden; als enkel een algemeen adres vermeld staat, gebruik de klantadresvelden. Haal ook de contactpersoon ter plaatse uit (site_contact_name en site_contact_phone), bv. huurder, bewoner, werfleider of conciërge; gebruik null als er geen aparte contactpersoon is. Vul de adres-site-velden alleen bij een expliciet werfadres, interventieadres of werkplek. Gebruik null als iets ontbreekt. Zet een apart e-mailadres voor facturatie (factuuradres, boekhouding) in billing_email, anders null. Gebruik het afzenderadres als e-mail als er geen ander staat.",
      input: text + "\n\nExtra extractieregel: lees het btw-nummer van de klant uit in vat_number (bijvoorbeeld BE 0123.456.789), indien expliciet aanwezig in de mail. Behoud de landcode en nummernotatie. Gebruik null als het ontbreekt. Gebruik nooit het btw-nummer van Riory uit een geciteerde afzenderhandtekening als klantnummer en verwar dit niet met het btw-percentage. Bepaal customer_type: private bij een duidelijk particuliere aanvraag voor de eigen woning, business bij een bedrijf of zakelijke aanvraag, anders unknown. Een ontbrekend btw-nummer op zichzelf bewijst niet dat iemand particulier is. Lees home_older_than_ten_years: true alleen als expliciet staat dat de woning of het gebouw (ook een VME/residentie) ouder dan 10 jaar is (ook meer dan tien jaar of een expliciete leeftijd boven 10); false bij een expliciete leeftijd van 10 jaar of jonger; null als dit ontbreekt of onduidelijk is. Leid de leeftijd niet af uit het adres. Behoud de vermelde woningouderdom en het particuliere karakter ook in de omschrijving zodat de beheerder de btw-keuze kan controleren. Lees project_name: de naam van het project, de bouw of de site waarvoor de aanvraag is (bijvoorbeeld een projectnaam van een aannemer of architect), indien expliciet vermeld; anders null. Zet urgent altijd op false (wordt apart bepaald). Syndicus: als de aanvraag komt van of namens een syndicus/beheerder van een mede-eigendom, zet in syndicus de naam van het syndicuskantoor plus contactpersoon (bv. \"Immo Schrijnemakers BV – Olivier Schrijnemakers\") en in vme_name de naam van de vereniging van mede-eigenaars of het gebouw (bv. \"VME Parkzicht\", ook ACP/residentie). Zet het adres van het gebouw/de interventie in de site-velden. Lees de gegevens van het syndicuskantoor apart uit: syndicus_company (bedrijfsnaam), syndicus_contact (contactpersoon), syndicus_vat_number, syndicus_street, syndicus_house_number, syndicus_postal_code, syndicus_city (adres van het kantoor), syndicus_phone, syndicus_email en syndicus_billing_email (boekhoudadres van de syndicus, anders null). Neem de e-mailadressen van de syndicus ook over in email en billing_email. Vermeld de syndicusgegevens (naam, telefoon) ook kort in de omschrijving. Gebruik null voor ontbrekende syndicusvelden. Anders syndicus en vme_name null.",
      text: { format: { type: "json_schema", name: "klant", strict: true, schema } },
    }),
  });
  if (!res.ok || !res.body) {
    throw new Error(`AI fout [${res.status}]: ${await res.text()}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const d = line.slice(5).trim();
      if (!d || d === "[DONE]") continue;
      try {
        const ev = JSON.parse(d);
        if (ev.type === "response.output_text.delta") out += ev.delta;
        if (ev.type === "error" || ev.type === "response.failed")
          throw new Error(`AI fout: ${JSON.stringify(ev).slice(0, 300)}`);
      } catch (e) {
        if (e instanceof Error && e.message.startsWith("AI fout")) throw e;
      }
    }
  }
  return JSON.parse(out) as Extracted;
}


export async function importTaskMailbox(db: SupabaseClient<Database>, userId: string) {
    const lovableKey = process.env['LOVABLE_API_KEY'];
    if (!lovableKey) throw new Error("Mailbox-koppeling ontbreekt");
    const { getConnectionKeyForUser } = await import("@/lib/appUserConnections.server");
    const { callAsAppUser, appUserReconnectRequired } = await import("@/integrations/lovable/appUserConnector");
    const { OUTLOOK_SCOPES } = await import("@/lib/outlook-scopes");
    const { expectedTenantMailbox } = await import("./tenant-mailbox.server");
    const mailbox = await expectedTenantMailbox(userId, "appointment");
    const connectionAPIKey = await getConnectionKeyForUser(userId, "microsoft_outlook");
    if (!connectionAPIKey) throw new Error(`Koppel eerst de mailbox ${mailbox} met de knop "Mailbox koppelen".`);

    const profile = await callAsAppUser({ gatewayBaseUrl: OUTLOOK_GATEWAY, connectionAPIKey, connectorId: "microsoft_outlook", path: "/me?$select=mail,userPrincipalName", requiredScopes: OUTLOOK_SCOPES });
    if (await appUserReconnectRequired(profile)) throw new Error(`Koppel de mailbox ${mailbox} opnieuw.`);
    if (!profile.ok) throw new Error("De afspraakmailbox kon niet worden gecontroleerd.");
    assertInvoiceMailbox(await profile.json(), mailbox);

    const res = await callAsAppUser({
      gatewayBaseUrl: OUTLOOK_GATEWAY,
      connectionAPIKey,
      connectorId: "microsoft_outlook",
      path: "/me/mailFolders/inbox/messages?$top=50&$orderby=receivedDateTime desc&$select=id,subject,from,toRecipients,ccRecipients,receivedDateTime,body",
      init: { headers: { Prefer: 'outlook.body-content-type="text"' } },
      requiredScopes: OUTLOOK_SCOPES,
    });
    if (await appUserReconnectRequired(res)) throw new Error("De mailbox-koppeling is verlopen. Klik op \"Mailbox opnieuw koppelen\".");
    if (!res.ok) throw new Error(`Mailbox fout [${res.status}]: ${await res.text()}`);
    const json = (await res.json()) as { value: GraphMessage[] };
    // The verified company mailbox owns these inbox messages.
    // Alleen nieuwe mails: antwoord- en doorstuurmails maken geen taak.
    const candidates = json.value.filter((m) => !isReplyMail(m.subject));
    if (candidates.length === 0) return { imported: 0, checked: json.value.length };

    const { data: existing } = await db
      .from("work_orders")
      .select("source_message_id")
      .in(
        "source_message_id",
        candidates.map((m) => m.id),
      );
    const seen = new Set((existing ?? []).map((e) => e.source_message_id));
    // Outlook geeft dezelfde mail soms een ander ID (bv. andere ID-vorm); daarom ook
    // ontdubbelen op ontvangsttijd + onderwerp, zodat een taak die offerte werd niet terugkomt.
    const times = candidates.map((m) => m.receivedDateTime).filter((t): t is string => !!t);
    const { data: sameMail } = times.length
      ? await db.from("work_orders").select("received_at, source_subject").in("received_at", times)
      : { data: [] as { received_at: string | null; source_subject: string | null }[] };
    const mailKey = (t: string | null | undefined, s: string | null | undefined) => `${t ? new Date(t).getTime() : ""}|${(s ?? "").trim()}`;
    const seenMail = new Set((sameMail ?? []).map((e) => mailKey(e.received_at, e.source_subject)));
    const fresh = candidates.filter((m) => !seen.has(m.id) && !seenMail.has(mailKey(m.receivedDateTime, m.subject))).slice(0, 15);

    const { data: sectorRows } = fresh.length
      ? await db.from("customer_sectors").select("id, name, archived_at")
      : { data: [] as { id: string; name: string; archived_at: string | null }[] };
    const sectors = sectorRows ?? [];
    const { data: syndiciRows } = fresh.length
      ? await db.from("syndici").select("id, company, contact, vat_number, street, house_number, postal_code, city, phone, email, billing_email")
      : { data: [] as SyndicusDir[] };
    const syndiciDir: SyndicusDir[] = (syndiciRows ?? []) as SyndicusDir[];

    let imported = 0;
    const errors: string[] = [];
    for (const m of fresh) {
      try {
        const x = applySyndicus(await extractWithAI(lovableKey, m));
        // Vrij beroep wordt letterlijk in de mail zelf gezocht; dat bepaalt de btw van deze taak.
        const vrij = mentionsVrijBeroep(`${m.subject ?? ""}\n${m.body?.content ?? ""}`);
        const { data: created, error } = await db.from("work_orders").insert({
          scheduled_date: null,
          technician_id: null,
          activity_id: null,
          status: "nieuw",
          customer_name: x.customer_name || m.from?.emailAddress?.name || "Onbekend",
          street: x.street,
          house_number: x.house_number,
          postal_code: x.postal_code,
          city: x.city,
          address: formatAddress(x),
          use_site_address: x.use_site_address && !!formatSiteAddress(x),
          syndicus: x.syndicus,
          site_street: x.site_street,
          site_house_number: x.site_house_number,
          site_postal_code: x.site_postal_code,
          site_city: x.site_city,
          site_contact_name: x.site_contact_name,
          site_contact_phone: x.site_contact_phone,
          phone: x.phone,
          email: x.email ?? m.from?.emailAddress?.address ?? null,
          billing_email: x.billing_email,
          vat_number: customerVatNumber(x.vat_number),
          project_name: x.project_name,
          vat_rate: vatRateForCustomer(x.vat_number, 21, { customerType: x.customer_type, olderThanTenYears: x.home_older_than_ten_years }, { postalCode: x.postal_code, vrijBeroep: vrij }),
          description: x.description,
          urgent: isUrgentMail(m.subject, m.body?.content),
          source_message_id: m.id,
          source_mailbox_user_id: userId,
          source_subject: m.subject ?? null,
          received_at: m.receivedDateTime ?? null,
        }).select("customer_id").single();
        if (error?.code === "23505") continue;
        if (error) throw new Error(error.message);
        // Syndicusgegevens uit de mail bewaren bij de klant; enkel lege velden
        // aanvullen zodat handmatig ingevulde gegevens behouden blijven.
        if (created?.customer_id && x.syndicus) {
          const details = syndicusDetailsFromMail(x);
          if (Object.keys(details).length > 0) {
            const { data: cust } = await db.from("customers").select(SYNDICUS_DETAIL_FIELDS.join(",")).eq("id", created.customer_id).maybeSingle();
            const patch: Partial<Record<(typeof SYNDICUS_DETAIL_FIELDS)[number], string>> = {};
            for (const f of SYNDICUS_DETAIL_FIELDS) {
              const existing = (cust as Record<string, string | null> | null)?.[f];
              if (!existing?.trim() && details[f]) patch[f] = details[f];
            }
            if (Object.keys(patch).length > 0) {
              await db.from("customers").update(patch).eq("id", created.customer_id);
            }
          }
        }
        // Contactpersoon ter plaatse (bewoner, conciërge, …) bewaren bij de contactpersonen van de VME.
        if (created?.customer_id && x.syndicus && (x.site_contact_name?.trim() || x.site_contact_phone?.trim())) {
          const { data: cust } = await db.from("customers").select("contacts").eq("id", created.customer_id).maybeSingle();
          const before = parseContacts(cust?.contacts);
          const after = addMailContact(before, x.site_contact_name, x.site_contact_phone);
          if (JSON.stringify(after) !== JSON.stringify(before)) {
            await db.from("customers").update({ contacts: after }).eq("id", created.customer_id);
          }
        }
        // Een mail die "vrij beroep" zegt, maakt de klant duurzaam vrij beroep; de beheerder kan het later nog corrigeren.
        // Klantgegevens meenemen: 6% (oude particuliere woning) bewaren bij de klant, of het bewaarde tarief toepassen.
        if (created?.customer_id && !vrij) {
          const isVme = !!(x.vme_name?.trim() || x.syndicus?.trim());
          const fromMail = vatRateForCustomer(x.vat_number, 21, { customerType: isVme ? "vme" : x.customer_type, olderThanTenYears: x.home_older_than_ten_years }, { postalCode: x.postal_code || x.site_postal_code }) === 6;
          if (fromMail) {
            await db.from("customers").update({ default_vat_rate: 6 }).eq("id", created.customer_id);
            await db.from("work_orders").update({ vat_rate: 6 }).eq("source_message_id", m.id);
          } else {
            const { data: k } = await db.from("customers").select("vat_number, postal_code, vrij_beroep, default_vat_rate").eq("id", created.customer_id).maybeSingle();
            if (k) {
              const rate = vatRateForCustomer(x.vat_number || k.vat_number, 21, undefined, { postalCode: x.postal_code || k.postal_code, vrijBeroep: !!k.vrij_beroep, defaultRate: k.default_vat_rate });
              if (rate !== 21) await db.from("work_orders").update({ vat_rate: rate }).eq("source_message_id", m.id);
            }
          }
        }
        if (vrij && created?.customer_id) {
          const { error: flagError } = await db.from("customers").update({ vrij_beroep: true }).eq("id", created.customer_id);
          if (flagError) console.error("Vrij beroep niet bewaard bij de klant:", flagError.message);
        }
        if (created?.customer_id) {
          const isVme = !!(x.vme_name?.trim() || x.syndicus?.trim());
          const { data: catRow } = await db
            .from("customers")
            .select("customer_category, sector_id, syndicus_id, vat_number")
            .eq("id", created.customer_id)
            .maybeSingle();
          let matchedSyndicusId: string | null = null;
          if (isVme && !catRow?.syndicus_id) {
            const details = syndicusDetailsFromMail(x);
            const fallbackBillingEmail =
              details.syndicus_billing_email?.trim() ||
              x.billing_email?.trim() ||
              details.syndicus_email?.trim() ||
              x.email?.trim() ||
              null;
            const matched = matchSyndicusFromDirectory(syndiciDir, {
              company: details.syndicus_company ?? x.syndicus ?? null,
              vatNumber: details.syndicus_vat_number ?? null,
              email: details.syndicus_email ?? x.email ?? null,
              billingEmail: details.syndicus_billing_email ?? x.billing_email ?? null,
            });
            if (matched) {
              matchedSyndicusId = matched.id;
            } else if (details.syndicus_company?.trim() || fallbackBillingEmail) {
              try {
                const newDir = syndicusDirPatch({
                  company: details.syndicus_company?.trim() || fallbackBillingEmail,
                  contact: details.syndicus_contact,
                  vat_number: details.syndicus_vat_number,
                  street: details.syndicus_street,
                  house_number: details.syndicus_house_number,
                  postal_code: details.syndicus_postal_code,
                  city: details.syndicus_city,
                  phone: details.syndicus_phone,
                  email: details.syndicus_email,
                  billing_email: details.syndicus_billing_email?.trim() || fallbackBillingEmail,
                });
                const { data: insertedDir } = await db.from("syndici").insert(newDir).select("id, company, contact, vat_number, street, house_number, postal_code, city, phone, email, billing_email").single();
                if (insertedDir) {
                  matchedSyndicusId = insertedDir.id;
                  syndiciDir.push(insertedDir as SyndicusDir);
                }
              } catch (dirErr) {
                console.error("Syndicus-fiche niet automatisch aangemaakt:", dirErr);
              }
            }
          }
          const catPatch = autoCategoryPatchForIncomingTask({
            existingCategory: catRow?.customer_category ?? null,
            existingSectorId: catRow?.sector_id ?? null,
            existingSyndicusId: catRow?.syndicus_id ?? null,
            vrijBeroep: vrij,
            customerType: x.customer_type,
            isVme,
            matchedSyndicusId,
            vatNumber: customerVatNumber(x.vat_number) || catRow?.vat_number || null,
            sectors,
          });
          if (catPatch) {
            const { error: catError } = await db.from("customers").update(catPatch).eq("id", created.customer_id);
            if (catError) console.error("Automatische klantcategorie niet bewaard:", catError.message);
          }
        }
        imported++;
      } catch (e) {
        console.error(e);
        errors.push(e instanceof Error ? e.message : String(e));
      }
    }
    return { imported, checked: json.value.length, errors };
}
