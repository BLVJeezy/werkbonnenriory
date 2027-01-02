import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import migration from '../../drizzle/migrations/0226_customer_communication_timeline.sql?raw';
import blockersFix from '../../drizzle/migrations/0227_communication_source_blockers_fix.sql?raw';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const hardening = readFileSync(join(process.cwd(), 'drizzle/migrations/0228_communication_trusted_contacts_and_recording_guard.sql'), 'utf8');
const grantsLock = readFileSync(join(process.cwd(), 'drizzle/migrations/0229_communication_explicit_grants.sql'), 'utf8');

const T = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002';
const ADMIN = '00000000-0000-4000-8000-000000000009', OTHER_ADMIN = '00000000-0000-4000-8000-000000000007';
const CREW = '00000000-0000-4000-8000-000000000008', CUSTOMER_USER = '00000000-0000-4000-8000-000000000006', NOBODY = '00000000-0000-4000-8000-000000000005';
const C = '00000000-0000-4000-8000-000000000011', OC = '00000000-0000-4000-8000-000000000012';
const M = '00000000-0000-4000-8000-0000000000a1', MP = '00000000-0000-4000-8000-0000000000a2', OM = '00000000-0000-4000-8000-0000000000a3';
const C2 = '00000000-0000-4000-8000-000000000013', C3 = '00000000-0000-4000-8000-000000000014', C4 = '00000000-0000-4000-8000-000000000015';
const PROOF = `'+3289123456','test-bewijs','${'a'.repeat(64)}'`;
let db: PGlite; let inbox = ''; let calls = ''; let otherInbox = '';

const login = async (uid: string, tenant: string | null = T) => { await db.exec(`RESET ROLE; SELECT set_config('test.uid','${uid}',false), set_config('test.tenant','${tenant ?? ''}',false); SET ROLE authenticated;`); };
const server = async () => { await db.exec(`RESET ROLE; SELECT set_config('test.uid','',false), set_config('test.tenant','',false); SET ROLE service_role;`); };
const root = async () => { await db.exec(`RESET ROLE; SELECT set_config('test.uid','',false), set_config('test.tenant','',false);`); };
const one = async <R>(sql: string, params: unknown[] = []) => (await db.query<R>(sql, params)).rows[0]!;
const mail = (id: string, customer = C, extra: Record<string, unknown> = {}) => ({ customer_id: customer, kind: 'mail', direction: 'inbound', status: 'received', occurred_at: '2026-12-01T10:00:00Z', provider_id: id, mapping_id: customer === OC ? OM : M, subject: 'Vraag', web_link: 'https://outlook.office365.com/owa/?ItemID=x', has_attachments: false, counterpart: 'klant@test.be', match_source: 'customer.email', ...extra });
const call = (id: string, extra: Record<string, unknown> = {}) => ({ customer_id: C, kind: 'call', direction: 'inbound', status: 'answered', occurred_at: '2026-12-02T10:00:00Z', provider_id: id, mapping_id: MP, counterpart: '+32470123456', match_source: 'phone', duration_seconds: 65, recording_ref: 'rec-key-1', ...extra });
const commit = (source: string, events: unknown[], cursor: string | null = 'c1', removed: string[] = []) => one<{ r: { inserted: number; duplicates: number; rejected: number } }>(`SELECT public.communication_sync_commit($1::uuid,$2::jsonb,$3::text[],$4,$5,0) AS r`, [source, JSON.stringify(events), removed, cursor, events.length]);
const source = (id: string) => one<{ cursor: string | null; consecutive_failures: number; last_error_code: string | null; alert_code: string | null; alert_at: string | null; alert_seen_at: string | null; next_attempt_at: string | null; last_success_at: string | null; linked_count: string; duplicate_count: string; verified_at: string | null }>(`SELECT * FROM public.communication_sources WHERE id=$1`, [id]);
const countEvents = async () => Number((await one<{ n: string }>('SELECT count(*) AS n FROM public.customer_communication_events')).n);

beforeAll(async () => {
  db = new PGlite();
  // Zoals de echte database: nieuwe tabellen en functies staan standaard volledig open voor aangemelde gebruikers.
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION public.has_role(u uuid,r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT r='admin' AND u IN ('${ADMIN}'::uuid,'${OTHER_ADMIN}'::uuid) $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.tenant',true),'')::uuid $$;
    CREATE FUNCTION public.default_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT public.current_tenant_id() $$;
    CREATE TABLE public.tenants(id uuid PRIMARY KEY); INSERT INTO public.tenants VALUES('${T}'),('${OTHER}');
    CREATE TABLE public.customers(id uuid PRIMARY KEY, tenant_id uuid, name text, email text, billing_email text, phone text, contacts jsonb, syndicus_email text, syndicus_billing_email text);
    INSERT INTO public.customers(id,tenant_id,name,email,phone) VALUES('${C}','${T}','Klant','klant@test.be','0470 12 34 56'),('${OC}','${OTHER}','Ander','klant@test.be',null); GRANT ALL ON public.customers TO service_role;
    CREATE TABLE public.user_roles(user_id uuid, role text, tenant_id uuid);
    INSERT INTO public.user_roles VALUES('${ADMIN}','admin','${T}'),('${OTHER_ADMIN}','admin','${OTHER}'),('${CREW}','technician','${T}'),('${CUSTOMER_USER}','customer','${T}');
    CREATE TABLE public.syndici(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, email text, billing_email text);
    CREATE TABLE public.work_orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, customer_id uuid);
    CREATE TABLE public.invoices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, work_order_id uuid, number text, sent_to text, sent_at timestamptz, paid_at timestamptz);
    CREATE TABLE public.customer_portal_accounts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, customer_id uuid, email text, active boolean DEFAULT true, created_at timestamptz, last_login_at timestamptz, revoked_at timestamptz);
    CREATE FUNCTION public.set_tenant_id() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.tenant_id IS NULL THEN NEW.tenant_id:=public.default_tenant_id(); END IF; RETURN NEW; END $$;
    CREATE FUNCTION public.tk_tenant_from_parent() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE v uuid; BEGIN EXECUTE format('SELECT tenant_id FROM public.%I WHERE id=$1',TG_ARGV[0]) INTO v USING (to_jsonb(NEW)->>TG_ARGV[1])::uuid;
      IF v IS NOT NULL AND NEW.tenant_id IS NOT NULL AND NEW.tenant_id<>v THEN RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf geweigerd' USING ERRCODE='42501'; END IF; NEW.tenant_id:=coalesce(v,NEW.tenant_id); RETURN NEW; END $$;
    CREATE FUNCTION public.tg_tenant_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF auth.uid() IS NOT NULL AND OLD.tenant_id IS DISTINCT FROM public.current_tenant_id() THEN RAISE EXCEPTION 'TENANT_MISMATCH' USING ERRCODE='42501'; END IF; IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;`);
  await db.exec(migration); await db.exec(blockersFix); await db.exec(hardening); await db.exec(grantsLock);
  await db.exec(`INSERT INTO public.customer_contact_mappings(id,tenant_id,customer_id,kind,value,provenance,valid_from,verified_by) VALUES
    ('${M}','${T}','${C}','email','klant@test.be','admin_confirmed','2026-01-01','${ADMIN}'),('${MP}','${T}','${C}','phone','+32470123456','admin_confirmed','2026-01-01','${ADMIN}'),('${OM}','${OTHER}','${OC}','email','klant@test.be','admin_confirmed','2026-01-01','${OTHER_ADMIN}')`);
});
afterAll(async () => { await db.close(); });

describe('automatisch koppelen staat standaard uit en faalt gesloten', () => {
  it('weigert aanzetten zonder bewaartermijn en zonder gecontroleerde bron', async () => {
    await login(ADMIN);
    await expect(db.exec('SELECT public.communication_sync_set(true)')).rejects.toThrow(/bewaartermijn/);
    await db.exec(`SELECT public.communication_policy_save(ARRAY['Info@Test.be'], 365, false, null, null)`);
    expect((await one<{ sync_enabled: boolean; mail_allowlist: string[] }>('SELECT * FROM public.communication_sync_settings')).mail_allowlist).toEqual(['info@test.be']);
    await expect(db.exec('SELECT public.communication_sync_set(true)')).rejects.toThrow(/gecontroleerde en toegelaten bron/);
    expect((await one<{ sync_enabled: boolean }>('SELECT sync_enabled FROM public.communication_sync_settings')).sync_enabled).toBe(false);
  });
  it('laat alleen de server een bron als gecontroleerd vastleggen, en alleen een toegelaten mailbox', async () => {
    await login(ADMIN);
    await expect(db.exec(`SELECT public.communication_source_verify('${T}','outlook','info@test.be','inbox','${ADMIN}')`)).rejects.toThrow(/permission denied/);
    await server();
    await expect(db.exec(`SELECT public.communication_source_verify('${T}','outlook','prive@gmail.com','inbox','${ADMIN}')`)).rejects.toThrow(/mailbox_not_allowlisted/);
    await expect(db.exec(`SELECT public.communication_source_verify('${T}','telavox','+3289123456','calls','${ADMIN}')`)).rejects.toThrow(/telavox_line_unconfirmed/);
    inbox = (await one<{ id: string }>(`SELECT public.communication_source_verify('${T}','outlook','info@test.be','inbox','${ADMIN}') AS id`)).id;
  });
  it('bewaart niets zolang automatisch koppelen uit staat', async () => {
    await server();
    await expect(commit(inbox, [mail('m1')])).rejects.toThrow(/SYNC_BLOCKED: sync_disabled/);
    expect(await countEvents()).toBe(0);
    expect((await source(inbox)).cursor).toBeNull();
  });
  it('laat een ploeg, een klant en iemand zonder bedrijf niets instellen of aanzetten', async () => {
    for (const [uid, tenant] of [[CREW, T], [CUSTOMER_USER, T], [NOBODY, null]] as const) {
      await login(uid, tenant);
      await expect(db.exec('SELECT public.communication_sync_set(true)')).rejects.toThrow(/beheerder/);
      await expect(db.exec(`SELECT public.communication_policy_save(ARRAY['info@test.be'], 365, true, null, null)`)).rejects.toThrow(/beheerder/);
      await expect(db.exec(`SELECT public.communication_backfill_authorize('${inbox}', CURRENT_DATE)`)).rejects.toThrow(/beheerder/);
    }
  });
  it('zet aan zodra beleid en bron in orde zijn', async () => {
    await login(ADMIN); await db.exec('SELECT public.communication_sync_set(true)');
    expect((await one<{ sync_enabled: boolean }>('SELECT sync_enabled FROM public.communication_sync_settings')).sync_enabled).toBe(true);
  });
});

describe('synchroniseren: dubbels, cursor en fouten', () => {
  it('bewaart een gekoppelde mail samen met de nieuwe cursor en negeert dezelfde mail daarna', async () => {
    await server();
    expect((await commit(inbox, [mail('m1'), mail('m2')], 'cursor-1')).r).toEqual({ inserted: 2, duplicates: 0, rejected: 0 });
    expect((await commit(inbox, [mail('m1', C, { subject: 'Gewijzigd' }), mail('m3')], 'cursor-2')).r).toEqual({ inserted: 1, duplicates: 1, rejected: 0 });
    expect(await countEvents()).toBe(3);
    expect((await one<{ subject: string }>(`SELECT subject FROM public.customer_communication_events WHERE provider_id='m1'`)).subject).toBe('Vraag');
    const s = await source(inbox);
    expect(s.cursor).toBe('cursor-2'); expect(Number(s.linked_count)).toBe(3); expect(Number(s.duplicate_count)).toBe(1); expect(s.last_success_at).not.toBeNull();
  });
  it('rekent de bewaartermijn vanaf het tijdstip van de mail', async () => {
    await root();
    expect((await one<{ ok: boolean }>(`SELECT expires_at = occurred_at + interval '365 days' AS ok FROM public.customer_communication_events WHERE provider_id='m1'`)).ok).toBe(true);
  });
  it('weigert een klant van een ander bedrijf en verplaatst dan de cursor niet', async () => {
    await server();
    await expect(commit(inbox, [mail('m9', OC)], 'cursor-3')).rejects.toThrow(/Klant hoort niet bij dit bedrijf/);
    expect((await source(inbox)).cursor).toBe('cursor-2'); expect(await countEvents()).toBe(3);
  });
  it('laat een mislukte poging de tijdlijn en de cursor ongemoeid, met oplopende wachttijd', async () => {
    await server();
    await db.exec(`SELECT public.communication_sync_fail('${inbox}','http_503')`);
    const first = await source(inbox);
    expect(await countEvents()).toBe(3); expect(first.cursor).toBe('cursor-2'); expect(first.consecutive_failures).toBe(1); expect(first.last_error_code).toBe('http_503');
    await db.exec(`SELECT public.communication_sync_fail('${inbox}','http_503')`);
    const second = await source(inbox);
    expect(second.consecutive_failures).toBe(2);
    expect(Date.parse(second.next_attempt_at!) - Date.now()).toBeGreaterThan(Date.parse(first.next_attempt_at!) - Date.now());
    expect(Date.parse(second.next_attempt_at!) - Date.now()).toBeLessThanOrEqual(6 * 3600_000 + 5000);
  });
  it('meldt dezelfde fout maar één keer en een nieuwe fout opnieuw', async () => {
    await login(ADMIN); await db.exec(`SELECT public.communication_alert_ack('${inbox}')`);
    await server(); await db.exec(`SELECT public.communication_sync_fail('${inbox}','http_503')`);
    expect((await source(inbox)).alert_seen_at).not.toBeNull();
    await db.exec(`SELECT public.communication_sync_fail('${inbox}','reconnect_required')`);
    const s = await source(inbox); expect(s.alert_code).toBe('reconnect_required'); expect(s.alert_seen_at).toBeNull();
  });
  it('wist bij een verlopen cursor alleen de cursor, nooit de tijdlijn', async () => {
    await server(); await db.exec(`SELECT public.communication_sync_fail('${inbox}','cursor_reset',true)`);
    expect((await source(inbox)).cursor).toBeNull(); expect(await countEvents()).toBe(3);
  });
  it('herstelt na een geslaagde poging en markeert bij de aanbieder verwijderde mails zonder ze te wissen', async () => {
    await server(); await commit(inbox, [], 'cursor-4', ['m2']);
    const s = await source(inbox); expect(s.consecutive_failures).toBe(0); expect(s.alert_code).toBeNull(); expect(s.next_attempt_at).toBeNull(); expect(s.cursor).toBe('cursor-4');
    expect(await countEvents()).toBe(3);
    expect((await one<{ gone: boolean }>(`SELECT provider_removed_at IS NOT NULL AS gone FROM public.customer_communication_events WHERE provider_id='m2'`)).gone).toBe(true);
  });
  it('weigert een gebeurtenis die niet bij de bron past', async () => {
    await server(); await expect(commit(inbox, [call('k1')])).rejects.toThrow(/past niet bij de bron/);
  });
  it('stopt met bewaren zodra de mailbox van de toegelaten lijst gaat, en zet automatisch koppelen uit', async () => {
    await login(ADMIN); await db.exec(`SELECT public.communication_policy_save(ARRAY[]::text[], 365, false, null, null)`);
    expect((await one<{ sync_enabled: boolean }>('SELECT sync_enabled FROM public.communication_sync_settings')).sync_enabled).toBe(false);
    await server(); expect((await source(inbox)).verified_at).toBeNull();
    await expect(commit(inbox, [mail('m10')])).rejects.toThrow(/SYNC_BLOCKED/);
    expect(await countEvents()).toBe(3);
  });
  it('stopt met bewaren zonder bewaartermijn', async () => {
    await login(ADMIN); await db.exec(`SELECT public.communication_policy_save(ARRAY['info@test.be'], 365, false, null, null)`);
    await server(); await db.exec(`SELECT public.communication_source_verify('${T}','outlook','info@test.be','inbox','${ADMIN}')`);
    await login(ADMIN); await db.exec('SELECT public.communication_sync_set(true)');
    await db.exec(`SELECT public.communication_policy_save(ARRAY['info@test.be'], NULL, false, null, null)`);
    await server(); await expect(commit(inbox, [mail('m11')])).rejects.toThrow(/sync_disabled,retention_missing/);
    await login(ADMIN); await db.exec(`SELECT public.communication_policy_save(ARRAY['info@test.be'], 365, false, 'Algemeen nummer', '+3289123456')`); await db.exec('SELECT public.communication_sync_set(true)');
  });
});

describe('toegang tot de tijdlijn', () => {
  it('toont de tijdlijn alleen aan de beheerder van het eigen bedrijf', async () => {
    await login(ADMIN); expect((await db.query('SELECT id FROM public.customer_communication_events')).rows).toHaveLength(3);
    for (const [uid, tenant] of [[CREW, T], [CUSTOMER_USER, T], [NOBODY, null], [OTHER_ADMIN, OTHER]] as const) {
      await login(uid, tenant);
      expect((await db.query('SELECT id FROM public.customer_communication_events')).rows).toHaveLength(0);
      expect((await db.query('SELECT id FROM public.communication_sources')).rows).toHaveLength(0);
      expect((await db.query('SELECT tenant_id FROM public.communication_sync_settings')).rows).toHaveLength(0);
      expect((await db.query('SELECT id FROM public.communication_event_audit')).rows).toHaveLength(0);
    }
  });
  it('geeft de cursor, de opnameverwijzing en de vingerafdruk van de sleutel aan niemand in de browser, ook niet waar tabellen standaard openstaan', async () => {
    await login(ADMIN);
    await expect(db.query('SELECT credential_fingerprint FROM public.communication_sources')).rejects.toThrow(/permission denied/);
    await expect(db.query('SELECT identity_e164 FROM public.communication_sources')).rejects.toThrow(/permission denied/);
    await expect(db.query('SELECT * FROM public.communication_sources')).rejects.toThrow(/permission denied/);
    await expect(db.query('SELECT id FROM public.customer_communication_events WHERE recording_ref IS NOT NULL')).rejects.toThrow(/permission denied/);
    await login(NOBODY, null); await db.exec('RESET ROLE; SET ROLE anon;');
    for (const table of ['communication_sync_settings', 'communication_sources', 'customer_communication_events', 'communication_event_audit', 'customer_contact_mappings'])
      await expect(db.query(`SELECT 1 FROM public.${table}`)).rejects.toThrow(/permission denied/);
    await login(ADMIN);
    await expect(db.query('SELECT cursor FROM public.communication_sources')).rejects.toThrow(/permission denied/);
    await expect(db.query('SELECT recording_ref FROM public.customer_communication_events')).rejects.toThrow(/permission denied/);
    await expect(db.query('SELECT * FROM public.customer_communication_events')).rejects.toThrow(/permission denied/);
  });
  it('laat ook de beheerder niet rechtstreeks schrijven of de serverfuncties aanroepen', async () => {
    await login(ADMIN);
    await expect(db.exec(`INSERT INTO public.customer_communication_events(tenant_id,customer_id,source_id,kind,direction,status,occurred_at,provider_id,counterpart,match_source,expires_at) VALUES('${T}','${C}','${inbox}','mail','inbound','received',now(),'x','a@b.be','x',now())`)).rejects.toThrow(/permission denied/);
    await expect(db.exec(`DELETE FROM public.customer_communication_events`)).rejects.toThrow(/permission denied/);
    await expect(db.exec(`UPDATE public.communication_sync_settings SET sync_enabled=true`)).rejects.toThrow(/permission denied/);
    await expect(db.exec(`UPDATE public.communication_sources SET verified_at=now()`)).rejects.toThrow(/permission denied/);
    await expect(commit(inbox, [mail('m12')])).rejects.toThrow(/permission denied/);
    await expect(db.exec(`SELECT public.communication_sync_fail('${inbox}','x')`)).rejects.toThrow(/permission denied/);
    await expect(db.exec(`SELECT public.communication_retention_purge('${T}')`)).rejects.toThrow(/permission denied/);
  });
  it('laat de beheerder van een ander bedrijf geen bron van dit bedrijf vrijgeven of bevestigen', async () => {
    await login(OTHER_ADMIN, OTHER);
    await expect(db.exec(`SELECT public.communication_backfill_authorize('${inbox}', CURRENT_DATE)`)).rejects.toThrow(/Bron niet gevonden/);
    await db.exec(`SELECT public.communication_alert_ack('${inbox}')`);
    await db.exec(`SELECT public.communication_policy_save(ARRAY['info@ander.be'], 90, false, null, null)`);
    await server(); otherInbox = (await one<{ id: string }>(`SELECT public.communication_source_verify('${OTHER}','outlook','info@ander.be','inbox','${OTHER_ADMIN}') AS id`)).id;
    await login(OTHER_ADMIN, OTHER); await db.exec('SELECT public.communication_sync_set(true)');
    await server(); await commit(otherInbox, [mail('m1', OC)]);
    await login(OTHER_ADMIN, OTHER); expect((await db.query('SELECT id FROM public.customer_communication_events')).rows).toHaveLength(1);
    await login(ADMIN); expect((await db.query('SELECT id FROM public.customer_communication_events')).rows).toHaveLength(3);
  });
  it('houdt de oudere ophaling begrensd en uitdrukkelijk', async () => {
    await login(ADMIN);
    await expect(db.exec(`SELECT public.communication_backfill_authorize('${inbox}', CURRENT_DATE - 91)`)).rejects.toThrow(/laatste 90 dagen/);
    await expect(db.exec(`SELECT public.communication_backfill_authorize('${inbox}', CURRENT_DATE + 1)`)).rejects.toThrow(/laatste 90 dagen/);
    await db.exec(`SELECT public.communication_backfill_authorize('${inbox}', CURRENT_DATE - 30)`);
    await root();
    const s = await one<{ backfill_authorized_by: string; cursor: string | null; backfill_done_at: string | null }>(`SELECT * FROM public.communication_sources WHERE id=$1`, [inbox]);
    expect(s.backfill_authorized_by).toBe(ADMIN); expect(s.cursor).toBeNull(); expect(s.backfill_done_at).toBeNull();
    expect(await countEvents()).toBe(4);
  });
});

describe('opnames', () => {
  const access = async (id: string, actor: string) => { await server(); return one<{ allowed: boolean; reason: string | null; recording_ref: string | null; line: string | null; source_id: string | null }>('SELECT * FROM public.communication_recording_access($1::uuid,$2::uuid)', [id, actor]); };
  const denied = (reason: string) => ({ allowed: false, reason, recording_ref: null, line: null, source_id: null });
  const eventId = async (provider: string) => { await root(); return (await one<{ id: string }>(`SELECT id FROM public.customer_communication_events WHERE provider_id=$1 AND tenant_id='${T}'`, [provider])).id; };
  const audit = async () => { await root(); return (await db.query<{ action: string; detail: string | null; actor_user_id: string; tenant_id: string; event_id: string | null }>('SELECT * FROM public.communication_event_audit ORDER BY created_at, ctid')).rows; };
  it('houdt Telavox dicht zolang de aanbieder de lijn niet zelf bewezen heeft', async () => {
    await server();
    await expect(db.exec(`SELECT public.communication_source_verify('${T}','telavox','+3289123456','calls','${ADMIN}')`)).rejects.toThrow(/telavox_identity_unproven/);
    await expect(db.exec(`SELECT public.communication_source_verify('${T}','telavox','+3289123456','calls','${ADMIN}','+3289999999','test-bewijs','${'a'.repeat(64)}')`)).rejects.toThrow(/telavox_identity_unproven/);
    await expect(db.exec(`SELECT public.communication_source_verify('${T}','telavox','+3289123456','calls','${ADMIN}','+3289123456','test-bewijs','geen-vingerafdruk')`)).rejects.toThrow(/telavox_identity_unproven/);
    await expect(db.exec(`SELECT public.communication_source_verify('${T}','telavox','+3289123456','calls','${CREW}',${PROOF})`)).rejects.toThrow(/beheerder/);
    await expect(db.exec(`SELECT public.communication_source_verify('${T}','telavox','+3289123456','calls','${OTHER_ADMIN}',${PROOF})`)).rejects.toThrow(/beheerder/);
    expect((await db.query(`SELECT 1 FROM public.communication_sources WHERE provider='telavox'`)).rows).toHaveLength(0);
  });
  it('bewaart geen opnameverwijzing zolang het opnamebeleid niet bevestigd is', async () => {
    await server(); calls = (await one<{ id: string }>(`SELECT public.communication_source_verify('${T}','telavox','+3289123456','calls','${ADMIN}',${PROOF}) AS id`)).id;
    await commit(calls, [call('k1')], '2026-12-02');
    await root();
    expect(await one<{ recording_ref: string | null; recording_state: string }>(`SELECT recording_ref, recording_state FROM public.customer_communication_events WHERE provider_id='k1'`)).toEqual({ recording_ref: null, recording_state: 'none' });
  });
  it('bewaart na bevestiging alleen de verwijzing, en een gemiste oproep zonder opname', async () => {
    await login(ADMIN); await db.exec(`SELECT public.communication_policy_save(ARRAY['info@test.be'], 365, true, 'Algemeen nummer', '+3289123456')`);
    await server(); await commit(calls, [call('k2'), call('k3', { status: 'missed', recording_ref: null, duration_seconds: 0 })], '2026-12-03');
    await root();
    expect((await one<{ recording_state: string }>(`SELECT recording_state FROM public.customer_communication_events WHERE provider_id='k2'`)).recording_state).toBe('available');
    expect((await one<{ recording_state: string }>(`SELECT recording_state FROM public.customer_communication_events WHERE provider_id='k3'`)).recording_state).toBe('none');
  });
  it('is voor niemand in de browser aanroepbaar, ook niet voor de beheerder', async () => {
    const id = await eventId('k2');
    for (const [uid, tenant] of [[ADMIN, T], [CREW, T], [CUSTOMER_USER, T], [OTHER_ADMIN, OTHER]] as const) {
      await login(uid, tenant);
      await expect(db.query('SELECT * FROM public.communication_recording_access($1::uuid,$2::uuid)', [id, uid])).rejects.toThrow(/permission denied/);
      await expect(db.query(`SELECT public.communication_recording_outcome($1::uuid,$2::uuid,'recording_failed','x')`, [id, uid])).rejects.toThrow(/permission denied/);
      await expect(db.query('SELECT * FROM public.communication_recording_open($1::uuid)', [id])).rejects.toThrow(/does not exist/);
    }
    expect(await audit()).toHaveLength(0);
  });
  it('geeft de server de verwijzing voor de beheerder van het eigen bedrijf en logt het beluisteren', async () => {
    const id = await eventId('k2');
    expect(await access(id, ADMIN)).toEqual({ allowed: true, reason: null, recording_ref: 'rec-key-1', line: '+3289123456', source_id: calls });
    const rows = await audit(); expect(rows.at(-1)).toMatchObject({ action: 'recording_play', actor_user_id: ADMIN, tenant_id: T, event_id: id });
  });
  it('weigert en logt een ploeg, een klant en de beheerder van een ander bedrijf, en geeft dan geen verwijzing', async () => {
    const id = await eventId('k2');
    for (const uid of [CREW, CUSTOMER_USER]) expect(await access(id, uid)).toEqual(denied('not_admin'));
    expect(await access(id, OTHER_ADMIN)).toEqual(denied('not_found'));
    await expect(access(id, NOBODY)).rejects.toThrow(/Bedrijf onbekend/);
    const rows = await audit();
    expect(rows.filter((r) => r.action === 'recording_denied')).toHaveLength(3);
    expect(rows.at(-1)).toMatchObject({ action: 'recording_denied', detail: 'not_found', tenant_id: OTHER, event_id: null, actor_user_id: OTHER_ADMIN });
  });
  it('weigert een gesprek zonder opname, een vervallen of verlopen opname en een ingetrokken beleid', async () => {
    expect((await access(await eventId('k3'), ADMIN)).reason).toBe('no_recording');
    const id = await eventId('k2');
    await root(); await db.exec(`UPDATE public.customer_communication_events SET recording_state='unavailable' WHERE id='${id}'`);
    expect((await access(id, ADMIN)).reason).toBe('unavailable');
    await root(); await db.exec(`UPDATE public.customer_communication_events SET recording_state='available', expires_at = now() - interval '1 minute' WHERE id='${id}'`);
    expect(await access(id, ADMIN)).toEqual(denied('expired'));
    await root(); await db.exec(`UPDATE public.customer_communication_events SET expires_at = now() + interval '300 days' WHERE id='${id}'`);
    await login(ADMIN); await db.exec(`SELECT public.communication_policy_save(ARRAY['info@test.be'], 365, false, 'Algemeen nummer', '+3289123456')`);
    expect(await access(id, ADMIN)).toEqual(denied('policy_unconfirmed'));
    await login(ADMIN); await db.exec(`SELECT public.communication_policy_save(ARRAY['info@test.be'], 365, true, 'Algemeen nummer', '+3289123456')`);
    expect((await access(id, ADMIN)).allowed).toBe(true);
  });
  it('weigert zodra de lijn niet meer bewezen is of de sleutel gewijzigd is, en stopt dan ook met bewaren', async () => {
    const id = await eventId('k2');
    await server(); await db.exec(`SELECT public.communication_source_unverify('${calls}','telavox_credential_changed')`);
    expect(await access(id, ADMIN)).toEqual(denied('source_blocked'));
    await server(); await expect(commit(calls, [call('k4')], '2026-12-04')).rejects.toThrow(/source_unverified.*telavox_identity_unproven/);
    const s = await source(calls); expect(s.alert_code).toBe('telavox_credential_changed'); expect(s.verified_at).toBeNull();
    await login(ADMIN); await expect(db.exec(`SELECT public.communication_backfill_authorize('${calls}', CURRENT_DATE - 5)`)).rejects.toThrow(/nog niet gecontroleerd/);
    await root(); expect(Number((await one<{ n: string }>(`SELECT count(*) AS n FROM public.customer_communication_events WHERE source_id='${calls}'`)).n)).toBe(3);
    await server(); await db.exec(`SELECT public.communication_source_verify('${T}','telavox','+3289123456','calls','${ADMIN}',${PROOF})`);
    expect((await access(id, ADMIN)).allowed).toBe(true);
  });
  it('legt vast wat er na de toestemming bij de aanbieder gebeurde, en alleen voor de eigen beheerder', async () => {
    const id = await eventId('k2'); await server();
    await expect(db.exec(`SELECT public.communication_recording_outcome('${id}','${OTHER_ADMIN}','recording_failed','http_500')`)).rejects.toThrow(/beheerder/);
    await expect(db.exec(`SELECT public.communication_recording_outcome('${id}','${ADMIN}','iets_anders','x')`)).rejects.toThrow(/Ongeldige uitkomst/);
    await db.exec(`SELECT public.communication_recording_outcome('${id}','${ADMIN}','recording_failed','http_500')`);
    await db.exec(`SELECT public.communication_recording_outcome('${id}','${ADMIN}','recording_unavailable','http_404')`);
    expect((await audit()).slice(-2).map((r) => [r.action, r.detail])).toEqual([['recording_failed', 'http_500'], ['recording_unavailable', 'http_404']]);
    expect((await access(id, ADMIN)).reason).toBe('unavailable');
  });
  it('houdt het logboek van handmatige opnames buiten deze wijziging', () => {
    expect(migration + hardening).not.toMatch(/customer_communication_audit|customer_communications\b|storage\.objects/);
  });
});

describe('bewaartermijn', () => {
  it('wist alleen verlopen regels van het eigen bedrijf', async () => {
    await root(); await db.exec(`UPDATE public.customer_communication_events SET expires_at = now() - interval '1 day' WHERE provider_id IN ('m3') OR tenant_id='${OTHER}'`);
    await server();
    expect((await one<{ n: number }>(`SELECT public.communication_retention_purge('${T}') AS n`)).n).toBe(1);
    await root();
    expect(Number((await one<{ n: string }>(`SELECT count(*) AS n FROM public.customer_communication_events WHERE tenant_id='${OTHER}'`)).n)).toBe(1);
    expect(Number((await one<{ n: string }>(`SELECT count(*) AS n FROM public.customer_communication_events WHERE tenant_id='${T}'`)).n)).toBe(5);
  });
});

describe('vertrouwde contactkoppelingen', () => {
  const mapAs = (actor: string, tenant: string, customer: string, kind: string, value: string) => one<{ id: string }>(`SELECT public.communication_contact_map($1::uuid,$2::uuid,$3,$4,$5::uuid) AS id`, [tenant, customer, kind, value, actor]);
  const mapping = async (id: string) => { await root(); return one<{ valid_from: string; valid_until: string | null; ended_reason: string | null; provenance: string; verified_by: string }>('SELECT * FROM public.customer_contact_mappings WHERE id=$1', [id]); };
  const linked = async (provider: string) => { await root(); return (await db.query(`SELECT 1 FROM public.customer_communication_events WHERE provider_id=$1`, [provider])).rows.length; };
  let m2 = '';
  beforeAll(async () => {
    await root();
    await db.exec(`INSERT INTO public.customers(id,tenant_id,name,email,billing_email,phone,contacts) VALUES
      ('${C2}','${T}','Tweede','tweede@test.be; Boek@Test.be',null,'+32 89 55 66 77','[{"name":"Jan","phone":"0471/22.33.44"}]'),
      ('${C3}','${T}','Derde','gedeeld@test.be',null,null,null),('${C4}','${T}','Vierde','gedeeld@test.be',null,null,null)`);
  });
  it('is voor niemand in de browser te schrijven; alleen de beheerder van het eigen bedrijf leest ze', async () => {
    await login(ADMIN);
    await expect(mapAs(ADMIN, T, C2, 'email', 'tweede@test.be')).rejects.toThrow(/permission denied/);
    await expect(db.exec(`INSERT INTO public.customer_contact_mappings(tenant_id,customer_id,kind,value,provenance,valid_from,verified_by) VALUES('${T}','${C2}','email','x@test.be','admin_confirmed',now(),'${ADMIN}')`)).rejects.toThrow(/permission denied/);
    await expect(db.exec(`UPDATE public.customer_contact_mappings SET valid_from='2020-01-01'`)).rejects.toThrow(/permission denied/);
    await expect(db.exec(`SELECT public.communication_contact_bulk_confirm('${T}','${ADMIN}')`)).rejects.toThrow(/permission denied/);
    expect((await db.query('SELECT id FROM public.customer_contact_mappings')).rows).toHaveLength(2);
    for (const [uid, tenant] of [[CREW, T], [CUSTOMER_USER, T], [NOBODY, null]] as const) { await login(uid, tenant); expect((await db.query('SELECT id FROM public.customer_contact_mappings')).rows).toHaveLength(0); }
    await login(OTHER_ADMIN, OTHER); expect((await db.query<{ id: string }>('SELECT id FROM public.customer_contact_mappings')).rows.map((r) => r.id)).toEqual([OM]);
  });
  it('bevestigt alleen een gegeven dat op de fiche staat, door de eigen beheerder, geldig vanaf nu', async () => {
    await server();
    await expect(mapAs(CREW, T, C2, 'email', 'tweede@test.be')).rejects.toThrow(/beheerder/);
    await expect(mapAs(OTHER_ADMIN, T, C2, 'email', 'tweede@test.be')).rejects.toThrow(/beheerder/);
    await expect(mapAs(OTHER_ADMIN, OTHER, C2, 'email', 'tweede@test.be')).rejects.toThrow(/ander bedrijf|hoort niet bij dit bedrijf/);
    await expect(mapAs(ADMIN, T, C2, 'email', 'vreemd@test.be')).rejects.toThrow(/CONTACT_NOT_ON_RECORD/);
    await expect(mapAs(ADMIN, T, C2, 'phone', '+32470999888')).rejects.toThrow(/CONTACT_NOT_ON_RECORD/);
    m2 = (await mapAs(ADMIN, T, C2, 'email', 'boek@test.be')).id;
    expect((await mapAs(ADMIN, T, C2, 'email', 'boek@test.be')).id).toBe(m2);
    await mapAs(ADMIN, T, C2, 'phone', '+3289556677'); await mapAs(ADMIN, T, C2, 'phone', '+32471223344');
    const m = await mapping(m2);
    expect(m.provenance).toBe('admin_confirmed'); expect(m.verified_by).toBe(ADMIN); expect(m.valid_until).toBeNull();
    expect(Math.abs(Date.parse(m.valid_from) - Date.now())).toBeLessThan(60_000);
  });
  it('weigert een adres dat bij meer dan één klant staat', async () => {
    await server();
    await expect(mapAs(ADMIN, T, C3, 'email', 'gedeeld@test.be')).rejects.toThrow(/CONTACT_CONFLICT/);
    await expect(mapAs(ADMIN, T, C4, 'email', 'gedeeld@test.be')).rejects.toThrow(/CONTACT_CONFLICT/);
  });
  it('koppelt niets van vóór de bevestiging, ook niet bij ouder ophalen', async () => {
    await server();
    const before = { ...mail('old-1', C2), mapping_id: m2, counterpart: 'boek@test.be', occurred_at: '2026-06-01T10:00:00Z' };
    const after = { ...mail('new-1', C2), mapping_id: m2, counterpart: 'boek@test.be', occurred_at: new Date(Date.now() + 1000).toISOString() };
    expect((await commit(inbox, [before, after], 'cursor-m1')).r).toEqual({ inserted: 1, duplicates: 0, rejected: 1 });
    expect(await linked('old-1')).toBe(0); expect(await linked('new-1')).toBe(1);
    expect((await source(inbox)).cursor).toBe('cursor-m1');
  });
  it('weigert een gebeurtenis zonder koppeling, met de koppeling van een andere klant of met een ander adres', async () => {
    await server();
    const base = { ...mail('bad', C2), counterpart: 'boek@test.be', occurred_at: new Date(Date.now() + 1000).toISOString() };
    for (const [i, e] of [{ ...base, mapping_id: null }, { ...base, mapping_id: M }, { ...base, mapping_id: m2, counterpart: 'tweede@test.be' }, { ...base, mapping_id: OM }, { ...mail('bad', C), mapping_id: m2 }].entries())
      expect((await commit(inbox, [{ ...e, provider_id: `bad-${i}` }], 'cursor-m2')).r).toEqual({ inserted: 0, duplicates: 0, rejected: 1 });
    await root(); expect((await db.query(`SELECT 1 FROM public.customer_communication_events WHERE provider_id LIKE 'bad-%'`)).rows).toHaveLength(0);
  });
  it('sluit de koppeling zodra het adres van de fiche verdwijnt; wat daarna komt wordt niet meer gekoppeld', async () => {
    await login(ADMIN, T); await root();
    await db.exec(`UPDATE public.customers SET email='tweede@test.be' WHERE id='${C2}'`);
    const m = await mapping(m2); expect(m.ended_reason).toBe('contact_changed'); expect(m.valid_until).not.toBeNull();
    await server();
    const later = { ...mail('late-1', C2), mapping_id: m2, counterpart: 'boek@test.be', occurred_at: new Date(Date.now() + 5000).toISOString() };
    expect((await commit(inbox, [later], 'cursor-m3')).r).toEqual({ inserted: 0, duplicates: 0, rejected: 1 });
    expect(await linked('new-1')).toBe(1);
    await root(); expect((await db.query(`SELECT 1 FROM public.customer_contact_mappings WHERE customer_id='${C2}' AND kind='phone' AND valid_until IS NULL`)).rows).toHaveLength(2);
    await db.exec(`UPDATE public.customers SET contacts='[]' WHERE id='${C2}'`);
    expect((await db.query<{ value: string }>(`SELECT value FROM public.customer_contact_mappings WHERE customer_id='${C2}' AND kind='phone' AND valid_until IS NULL`)).rows.map((r) => r.value)).toEqual(['+3289556677']);
  });
  it('koppelt een adres dat naar een andere klant verhuisde nergens meer aan', async () => {
    await root(); await db.exec(`UPDATE public.customers SET email='boek@test.be' WHERE id='${C3}'; UPDATE public.customers SET email='vierde@test.be' WHERE id='${C4}'`);
    await server(); const moved = (await mapAs(ADMIN, T, C3, 'email', 'boek@test.be')).id;
    const now = new Date(Date.now() + 1000).toISOString();
    expect((await commit(inbox, [{ ...mail('moved-1', C3), mapping_id: moved, counterpart: 'boek@test.be', occurred_at: now }], 'cursor-m4')).r).toEqual({ inserted: 0, duplicates: 0, rejected: 1 });
    expect(await linked('moved-1')).toBe(0);
  });
  it('trekt een koppeling in, alleen door de eigen beheerder', async () => {
    await server();
    const id = (await one<{ id: string }>(`SELECT id FROM public.customer_contact_mappings WHERE customer_id='${C2}' AND value='+3289556677'`)).id;
    await expect(db.exec(`SELECT public.communication_contact_revoke('${id}','${OTHER_ADMIN}')`)).rejects.toThrow(/beheerder/);
    await expect(db.exec(`SELECT public.communication_contact_revoke('${id}','${CREW}')`)).rejects.toThrow(/beheerder/);
    await db.exec(`SELECT public.communication_contact_revoke('${id}','${ADMIN}')`);
    expect((await mapping(id)).ended_reason).toBe('revoked');
  });
});

describe('eenmalig bevestigen met aantoonbare herkomst', () => {
  const P1 = '00000000-0000-4000-8000-000000000021', P2 = '00000000-0000-4000-8000-000000000022', P3 = '00000000-0000-4000-8000-000000000023', P4 = '00000000-0000-4000-8000-000000000024', P5 = '00000000-0000-4000-8000-000000000025', P6 = '00000000-0000-4000-8000-000000000026';
  beforeAll(async () => {
    await root();
    await db.exec(`INSERT INTO public.customers(id,tenant_id,name,email,billing_email,syndicus_email) VALUES
      ('${P1}','${T}','Portaal','portaal@test.be',null,null),('${P2}','${T}','Factuur','contact@test.be','facturen@test.be',null),('${P3}','${T}','Alleen fiche','fiche@test.be',null,null),
      ('${P4}','${T}','Nooit aangemeld','nooit@test.be',null,null),('${P5}','${T}','VME','vme@test.be',null,'beheer@syndicus.be'),('${P6}','${T}','Dubbel','dubbel@test.be',null,null);
      INSERT INTO public.customers(id,tenant_id,name,email) VALUES('00000000-0000-4000-8000-000000000027','${T}','Dubbel 2','dubbel@test.be'),('00000000-0000-4000-8000-000000000028','${T}','Via syndicus','beheer@syndicus.be');
      INSERT INTO public.customer_portal_accounts(tenant_id,customer_id,email,active,created_at,last_login_at,revoked_at) VALUES
        ('${T}','${P1}','Portaal@Test.be',true,'2026-03-01','2026-03-02',null),('${T}','${P4}','nooit@test.be',true,'2026-03-01',null,null),
        ('${T}','${P3}','oud@test.be',true,'2026-03-01','2026-03-02',null),('${T}','${P6}','dubbel@test.be',true,'2026-03-01','2026-03-02',null),
        ('${T}','00000000-0000-4000-8000-000000000028','beheer@syndicus.be',true,'2026-03-01','2026-03-02',null),('${OTHER}','${OC}','klant@test.be',true,'2026-03-01','2026-03-02',null);
      INSERT INTO public.work_orders(id,tenant_id,customer_id) VALUES('00000000-0000-4000-8000-000000000031','${T}','${P2}'),('00000000-0000-4000-8000-000000000032','${T}','${P3}');
      INSERT INTO public.invoices(tenant_id,work_order_id,number,sent_to,sent_at,paid_at) VALUES
        ('${T}','00000000-0000-4000-8000-000000000031','20260010','facturen@test.be','2026-05-10','2026-05-20'),('${T}','00000000-0000-4000-8000-000000000031','20260004','facturen@test.be','2026-04-10','2026-04-20'),
        ('${T}','00000000-0000-4000-8000-000000000032','20260011','fiche@test.be','2026-05-10',null);`);
  });
  it('is alleen voor de server en de eigen beheerder', async () => {
    await server();
    await expect(db.exec(`SELECT public.communication_contact_bulk_confirm('${T}','${OTHER_ADMIN}')`)).rejects.toThrow(/beheerder/);
    await expect(db.exec(`SELECT public.communication_contact_bulk_confirm('${T}','${CREW}')`)).rejects.toThrow(/beheerder/);
  });
  it('neemt alleen adressen met herkomst, vanaf de datum van dat bewijs, en slaat gedeelde, onbewezen en syndicusadressen over', async () => {
    await server();
    const rows = (await db.query<{ customer_id: string; value: string; provenance: string; evidence: string; day: string }>(`SELECT customer_id, value, provenance, evidence, to_char(valid_from,'YYYY-MM-DD') AS day FROM public.communication_contact_bulk_candidates('${T}') ORDER BY value`)).rows;
    expect(rows).toEqual([
      { customer_id: P2, value: 'facturen@test.be', provenance: 'paid_invoice_delivery', evidence: 'Factuur 20260004', day: '2026-04-10' },
      { customer_id: P1, value: 'portaal@test.be', provenance: 'portal_login', evidence: 'Klantportaal', day: '2026-03-01' },
    ]);
    expect((await one<{ n: number }>(`SELECT public.communication_contact_bulk_confirm('${T}','${ADMIN}') AS n`)).n).toBe(2);
    expect((await one<{ n: number }>(`SELECT public.communication_contact_bulk_confirm('${T}','${ADMIN}') AS n`)).n).toBe(0);
    await root(); expect((await db.query(`SELECT 1 FROM public.customer_contact_mappings WHERE tenant_id='${OTHER}' AND provenance<>'admin_confirmed'`)).rows).toHaveLength(0);
  });
  it('koppelt met zo een bewijs ook ouder werk, maar nooit van vóór de datum van het bewijs', async () => {
    await server();
    const id = (await one<{ id: string }>(`SELECT id FROM public.customer_contact_mappings WHERE value='portaal@test.be'`)).id;
    const e = (provider: string, at: string) => ({ ...mail(provider, P1), mapping_id: id, counterpart: 'portaal@test.be', occurred_at: at });
    expect((await commit(inbox, [e('proof-before', '2026-02-20T10:00:00Z'), e('proof-after', '2026-03-05T10:00:00Z')], 'cursor-p1')).r).toEqual({ inserted: 1, duplicates: 0, rejected: 1 });
  });
});

describe('dezelfde mail maar één keer', () => {
  it('telt een mail die naar een andere map van dezelfde mailbox ging niet opnieuw', async () => {
    await server();
    const sent = (await one<{ id: string }>(`SELECT public.communication_source_verify('${T}','outlook','info@test.be','sentitems','${ADMIN}') AS id`)).id;
    expect((await commit(sent, [mail('m1')], 'sent-1')).r).toEqual({ inserted: 0, duplicates: 1, rejected: 0 });
  });
  it('telt dezelfde mail in een tweede mailbox van het bedrijf niet opnieuw, maar wel in een ander bedrijf', async () => {
    await login(ADMIN); await db.exec(`SELECT public.communication_policy_save(ARRAY['info@test.be','afspraak@test.be'], 365, true, 'Algemeen nummer', '+3289123456')`);
    await server();
    const second = (await one<{ id: string }>(`SELECT public.communication_source_verify('${T}','outlook','afspraak@test.be','inbox','${ADMIN}') AS id`)).id;
    const key = { dedupe_key: 'mail:<abc@klant.test>' };
    expect((await commit(inbox, [mail('d1', C, key)], 'cursor-d1')).r).toEqual({ inserted: 1, duplicates: 0, rejected: 0 });
    expect((await commit(second, [mail('d1-in-andere-mailbox', C, key)], 'second-1')).r).toEqual({ inserted: 0, duplicates: 1, rejected: 0 });
    expect((await commit(otherInbox, [mail('d1-ander-bedrijf', OC, key)], 'other-2')).r).toEqual({ inserted: 1, duplicates: 0, rejected: 0 });
    expect((await source(second)).cursor).toBe('second-1');
  });
});
