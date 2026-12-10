export const INVOICE_MAILBOX_KEY = 'microsoft_outlook_invoice';
export const INVOICE_MAILBOX_ADDRESS = 'boekhouding@riory.be';
export const GENERAL_MAILBOX_ADDRESS = 'info@riory.be';

/** The mailbox a company sends invoices from: the fixed address for the home tenant, its own company e-mail otherwise. */
export function senderAddress(isHome: boolean, companyEmail: string | null | undefined): string {
  if (isHome) return INVOICE_MAILBOX_ADDRESS;
  const address = (companyEmail ?? '').trim().toLowerCase();
  if (address.endsWith('@riory.be')) throw new Error('Riory-mailboxen zijn uitsluitend voor Riory. Vul het eigen bedrijfsmailadres in.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new Error('Vul eerst het e-mailadres van je bedrijf in bij Instellingen → Bedrijf.');
  return address;
}

export function assertInvoiceMailbox(profile: { mail?: string | null; userPrincipalName?: string | null }, expected: string = INVOICE_MAILBOX_ADDRESS) {
  const address = (profile.mail || profile.userPrincipalName || '').trim().toLowerCase();
  if (address !== expected) throw new Error(`Meld aan met ${expected}; de gekozen mailbox is niet de factuurafzender.`);
  return address;
}

export type MailboxPurpose = "invoice" | "appointment" | "general";

export const MAILBOX_COLUMN = { invoice: "mailbox_invoice", appointment: "mailbox_appointment", general: "mailbox_general" } as const;
export type OwnMailboxes = Partial<Record<MailboxPurpose, string | null | undefined>>;

/** What a company typed for one of its mailboxes: empty clears it, anything else must be a valid address that is not Riory's. */
export function cleanMailboxAddress(value: string | null | undefined): string | null {
  const address = (value ?? '').trim().toLowerCase();
  if (!address) return null;
  if (address.endsWith('@riory.be')) throw new Error('Riory-mailboxen zijn uitsluitend voor Riory. Vul een adres van het eigen bedrijf in.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new Error(`"${address}" is geen geldig e-mailadres.`);
  return address;
}

/** Home mailboxes stay fixed; every other company uses the address it filled in for that purpose, or its company e-mail when left empty. */
export function mailboxAddress(isHome: boolean, companyEmail: string | null | undefined, purpose: MailboxPurpose, own?: OwnMailboxes): string {
  if (!isHome) return senderAddress(false, (own?.[purpose] ?? '').trim() || companyEmail);
  return purpose === "appointment" ? "afspraak@riory.be" : purpose === "general" ? GENERAL_MAILBOX_ADDRESS : INVOICE_MAILBOX_ADDRESS;
}
