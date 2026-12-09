import { describe, expect, it } from 'vitest';
import { companyProfile, DEFAULT_COMPANY_PROFILE } from './company-profile';
import { brandedBody, brandedMailHtml } from './mail-html';
import { invoiceMailWithCc } from './invoice-delivery';
import { werkbonPdfMessage } from './werkbon-pdf';
import { werkbonMailData } from './werkbon-mail';

const profile = companyProfile({ company_street: 'Proefstraat', company_house_number: '9', company_postal_code: '9999', company_city: 'Proefstad', company_email: 'proef@example.test', company_website: 'www.example.test' });

describe('B4 — company contact propagation in new mail', () => {
  it('an omitted or blank profile preserves the current output', () => {
    const original = brandedMailHtml('Document');
    expect(brandedMailHtml('Document', undefined, undefined, undefined, DEFAULT_COMPANY_PROFILE)).toBe(original);
    expect(brandedBody('Document', undefined, companyProfile({ company_email: ' ' })).content).toBe(original);
  });

  it('general mail uses the profile address and contact without changing its input', () => {
    const before = { ...profile };
    const html = brandedBody('Document', undefined, profile).content;
    expect(html).toContain('Proefstraat 9, 9999 Proefstad');
    expect(html).toContain('href="https://www.example.test"');
    expect(html).toContain('href="mailto:proef@example.test"');
    expect(html).not.toMatch(/Natveld|info@riory\.be|www\.riory\.be/);
    expect(profile).toEqual(before);
  });

  it('invoice mail keeps the verified accounting contact and attachments', () => {
    const result = invoiceMailWithCc('klant@example.test', 'F2026-0999', 'PDF', 'UBL', 'Factuur', undefined, false, false, profile);
    expect(result.message.body.content).toContain('href="mailto:boekhouding@riory.be"');
    expect(result.message.body.content).not.toContain('mailto:proef@example.test');
    expect(result.message.body.content).toContain('Proefstraat 9, 9999 Proefstad');
    expect(result.message.attachments.map(a => a.contentBytes)).toEqual(['PDF', 'UBL']);
    expect(result.message.toRecipients).toEqual([{ emailAddress: { address: 'klant@example.test' } }]);
    expect(result.message).not.toHaveProperty('bccRecipients');
  });

  it('work-order mail uses the same profile without touching its document or recipient', () => {
    const data = werkbonMailData({ number: 4242, customer_name: 'Testklant', address: 'Teststraat 1', description: 'Controle', signed_at: '2026-11-02T09:30:00Z', signed_name: 'Testklant', distance_km: 0, warranty: false, vat_number: null }, null, 0, []);
    const message = werkbonPdfMessage(data, 'klant@example.test', 'BEWAARDE-PDF', undefined, undefined, profile);
    expect(message.body.content).toContain('mailto:proef@example.test');
    expect(message.attachments[0]?.contentBytes).toBe('BEWAARDE-PDF');
    expect(message.toRecipients[0]?.emailAddress.address).toBe('klant@example.test');
  });

  it('escapes profile content and never creates an executable website link', () => {
    const html = brandedMailHtml('Document', undefined, undefined, undefined, { ...profile, street: '<script>', website: 'javascript:alert(1)', email: 'test"@example.test' });
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('mailto:test&quot;@example.test');
  });
});