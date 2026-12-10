export const INVOICE_MAILBOX_KEY = 'microsoft_outlook_invoice';
export const INVOICE_MAILBOX_ADDRESS = 'boekhouding@riory.be';
export const GENERAL_MAILBOX_ADDRESS = 'info@riory.be';

/** The mailbox a company sends invoices from: the fixed address for the home tenant, its own company e-mail otherwise. */
export function senderAddress(isHome: boolean, companyEmail: string | null | undefined): string {
  if (isHome) return INVOICE_MAILBOX_ADDRESS;
  const address = (companyEmail ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new Error('Vul eerst het e-mailadres van je bedrijf in bij Instellingen → Bedrijf.');
  return address;
}

export function assertInvoiceMailbox(profile: { mail?: string | null; userPrincipalName?: string | null }, expected: string = INVOICE_MAILBOX_ADDRESS) {
  const address = (profile.mail || profile.userPrincipalName || '').trim().toLowerCase();
  if (address !== expected) throw new Error(`Meld aan met ${expected}; de gekozen mailbox is niet de factuurafzender.`);
  return address;
}