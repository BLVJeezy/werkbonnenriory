import { z } from "zod";
import { crewInvitationUrl } from "./crew-invitation";
import { adminInvitationUrl } from "./admin-accounts";

export type LoginInvitationKind = "crew" | "employee" | "admin" | "marketing";

export const loginInvitationEmailSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(["crew", "employee", "admin", "marketing"]),
  email: z.string().trim().email("Vul een geldig e-mailadres in.").max(254).refine((v) => !/[\r\n]/.test(v), "Vul één e-mailadres in."),
});

export function accountMailInvitationUrl(token: string, kind: "admin" | "marketing") {
  return adminInvitationUrl(token, "recovery") + (kind === "marketing" ? "&role=marketing" : "");
}

export function loginInvitationMessage(name: string, company: string, email: string, setupUrl: string, kind: LoginInvitationKind) {
  const hash = new URL(setupUrl).hash.slice(1);
  const account = kind === "admin" || kind === "marketing";
  if ((account ? accountMailInvitationUrl(new URLSearchParams(hash).get("token") ?? "", kind) : crewInvitationUrl(hash)) !== setupUrl) throw new Error("Ongeldige uitnodigingslink");
  const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const instructions = kind === "crew"
    ? "Open je toegewezen taak, start en stop de tijd, vul uitgevoerde werken en materialen aan en laat de klant aftekenen. Je ziet alleen de taken en mogelijkheden die de beheerder aan jouw ploeg heeft toegewezen."
    : kind === "admin" ? "Je hebt beheertoegang tot je eigen bedrijf. Je bestaande toegangsrechten blijven behouden."
    : kind === "marketing" ? "Je hebt toegang tot Klanten, Nieuwsbrieven en Foto’s. Je krijgt geen beheertoegang en geen toegang tot facturen of boekhouding."
    : "Onder Mijn werk vind je je eigen uren en de documenten die met jou gedeeld zijn. Je kunt alleen werken in de ploegen en onderdelen waarvoor de beheerder je toegang heeft gegeven.";
  const validity = account ? "Deze persoonlijke link is tijdelijk geldig en eenmaal te gebruiken." : "Deze persoonlijke link is 72 uur geldig en eenmaal te gebruiken.";
  return {
    subject: `Uitnodiging voor ${company}`,
    body: { contentType: "HTML", content: `<div style="font-family:Arial,sans-serif;color:#222"><h2>${escape(company)}</h2><p>Hallo ${escape(name)},</p><p>Je bent uitgenodigd voor het bedrijfsportaal van ${escape(company)}.</p><p><strong>Loginnaam: ${escape(name)}</strong></p><p><a href="${escape(setupUrl)}">Kies je eigen wachtwoord</a></p><p>${validity} Deel de link niet. Je huidige wachtwoord blijft geldig totdat je zelf een nieuw wachtwoord kiest.</p><p>Daarna kun je <a href="https://werkbonnenriory.lovable.app/auth">inloggen in het bedrijfsportaal</a>.</p><p>${instructions}</p><p>Wil je de app op je startscherm? Open de gewone applink in Safari (iPhone) of Chrome (Android) en kies ‘Zet op beginscherm’ of ‘Toevoegen aan startscherm’.</p><p>Groeten,<br/>${escape(company)}</p></div>` },
    toRecipients: [{ emailAddress: { address: email } }],
  };
}