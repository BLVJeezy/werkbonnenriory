export const NEWSLETTER_PROVIDERS = [
  { key: "geen", label: "Nog geen dienst" },
  { key: "brevo", label: "Brevo" },
  { key: "mailchimp", label: "Mailchimp" },
  { key: "mailerlite", label: "MailerLite" },
  { key: "anders", label: "Andere dienst" },
] as const;
export type NewsletterProvider = (typeof NEWSLETTER_PROVIDERS)[number]["key"];
export function newsletterProvider(value: unknown): NewsletterProvider {
  return NEWSLETTER_PROVIDERS.find((provider) => provider.key === value)?.key ?? "geen";
}