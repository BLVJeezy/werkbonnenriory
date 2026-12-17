import { describe, expect, it, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import step1 from "../../drizzle/migrations/0210_company_settings_step1.sql?raw";
import lock from "../../drizzle/migrations/0217_settings_admin_only_lock.sql?raw";

/** De echte migratie op een minimale testdatabase: wie geen beheerder is, krijgt alleen wat zijn scherm nodig heeft. */
const T = "00000000-0000-4000-8000-000000000001", OTHER = "00000000-0000-4000-8000-000000000002";
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const ADMIN = id(9), CREW = id(1), CREW_NOPRICE = id(2), MARKETING = id(3), CUSTOMER = id(4);
let db: PGlite;
const rows = async <R,>(user: string, q: string) => {
  await db.exec(`RESET ROLE; SELECT set_config('test.uid', '${user}', false); SET ROLE authenticated;`);
  const r = await db.query<R>(q);
  await db.exec("RESET ROLE");
  return r.rows;
};
const SAFE = "company_name, company_logo, vat_exempt, base_address, km_rate::int AS km";
const SECRET = "company_iban, accountant_email, ponto_client_ciphertext, peppol_webhook_secret, mailbox_invoice, next_invoice_number, terms_text";

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE TABLE public.roles (user_id uuid, role text);
    CREATE FUNCTION public.has_role(u uuid, r text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS (SELECT 1 FROM public.roles x WHERE x.user_id = u AND x.role = r) $$;
    CREATE FUNCTION public.has_any_app_role() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS (SELECT 1 FROM public.roles x WHERE x.user_id = auth.uid()) $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT CASE WHEN auth.uid() IS NULL THEN NULL ELSE '${T}'::uuid END $$;
    CREATE FUNCTION public.crew_hides_prices() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid() = '${CREW_NOPRICE}' $$;
    CREATE TABLE public.settings (id integer PRIMARY KEY, tenant_id uuid, base_address text NOT NULL, km_rate numeric NOT NULL, next_invoice_number integer NOT NULL,
      invoice_prefix text NOT NULL, payment_days integer NOT NULL, terms_text text, company_name text NOT NULL, company_iban text, company_bic text,
      next_quote_number integer NOT NULL, accountant_email text NOT NULL, ponto_client_ciphertext text, ponto_last_sync timestamptz, newsletter_ai_denial jsonb,
      peppol_active boolean NOT NULL, peppol_webhook_secret text, insurance_report_ai_denial jsonb, portal_automations jsonb NOT NULL, disabled_modules text[] NOT NULL,
      dashboard_product_groups text[], vat_exempt boolean NOT NULL, company_logo text, mailbox_invoice text, mailbox_appointment text, mailbox_general text);
    ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "settings read" ON public.settings FOR SELECT TO authenticated USING (public.has_any_app_role());
    INSERT INTO public.roles VALUES ('${ADMIN}', 'admin'), ('${CREW}', 'technician'), ('${CREW_NOPRICE}', 'technician'), ('${MARKETING}', 'marketing'), ('${CUSTOMER}', 'customer');
    INSERT INTO public.settings VALUES
      (1, '${T}', 'Natveld 47', 1, 120, 'F', 30, 'voorwaarden', 'Riory', 'BE68', 'GEBA', 30, 'boek@x.be', 'cipher', now(), NULL, true, 'hook', NULL, '{"a":1}', '{}', '{x}', false, 'logo.png', 'f@x.be', 'a@x.be', 'i@x.be'),
      (2, '${OTHER}', 'Elders 1', 2, 5, 'Z', 14, NULL, 'Ander bedrijf', 'BE00', NULL, 1, 'z@x.be', 'cipher2', NULL, NULL, false, 'hook2', NULL, '{}', '{}', NULL, true, NULL, NULL, NULL, NULL);
  `);
  await db.exec(step1);
  await db.exec(lock);
  await db.exec(`GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;`);
});

describe("bedrijfsinstellingen", () => {
  it("leest alleen de beheerder nog rechtstreeks", async () => {
    expect(await rows(ADMIN, `SELECT id FROM public.settings`)).toHaveLength(2); // de afscherming per bedrijf zit in een aparte regel
    for (const user of [CREW, CREW_NOPRICE, MARKETING, CUSTOMER]) expect(await rows(user, `SELECT id FROM public.settings`)).toEqual([]);
  });

  it("geeft de beheerder de volledige rij van het eigen bedrijf", async () => {
    expect(await rows(ADMIN, `SELECT id, ${SAFE}, ${SECRET} FROM public.company_settings()`)).toEqual([{
      id: 1, company_name: "Riory", company_logo: "logo.png", vat_exempt: false, base_address: "Natveld 47", km: 1,
      company_iban: "BE68", accountant_email: "boek@x.be", ponto_client_ciphertext: "cipher", peppol_webhook_secret: "hook", mailbox_invoice: "f@x.be", next_invoice_number: 120, terms_text: "voorwaarden",
    }]);
  });

  const hidden = { company_iban: null, accountant_email: "", ponto_client_ciphertext: null, peppol_webhook_secret: null, mailbox_invoice: null, next_invoice_number: 0, terms_text: null };
  const shown = { company_name: "Riory", company_logo: "logo.png", vat_exempt: false, base_address: "Natveld 47" };

  it("geeft een ploeg met prijzen het kilometertarief maar geen interne gegevens", async () => {
    expect(await rows(CREW, `SELECT ${SAFE}, ${SECRET} FROM public.company_settings()`)).toEqual([{ ...shown, km: 1, ...hidden }]);
  });

  it("geeft een ploeg zonder prijzen en marketing geen kilometertarief", async () => {
    for (const user of [CREW_NOPRICE, MARKETING]) {
      expect(await rows(user, `SELECT ${SAFE}, ${SECRET} FROM public.company_settings()`)).toEqual([{ ...shown, km: 0, ...hidden }]);
    }
  });

  it("geeft een klantportaalaccount en een bezoeker zonder login niets", async () => {
    expect(await rows(CUSTOMER, `SELECT id FROM public.company_settings()`)).toEqual([]);
    expect(await rows("", `SELECT id FROM public.company_settings()`)).toEqual([]);
  });
});
