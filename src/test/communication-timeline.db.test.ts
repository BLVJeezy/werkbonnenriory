import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import migration from '../../drizzle/migrations/0226_customer_communication_timeline.sql?raw';
import blockersFix from '../../drizzle/migrations/0227_communication_source_blockers_fix.sql?raw';

const T = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002';
const ADMIN = '00000000-0000-4000-8000-000000000009', OTHER_ADMIN = '00000000-0000-4000-8000-000000000007';
const CREW = '00000000-0000-4000-8000-000000000008', CUSTOMER_USER = '00000000-0000-4000-8000-000000000006', NOBODY = '00000000-0000-4000-8000-000000000005';
const C = '00000000-0000-4000-8000-000000000011', OC = '00000000-0000-4000-8000-000000000012';
let db: PGlite; let inbox = ''; let calls = ''; let otherInbox = '';

const login = async (uid: string, tenant: string | null = T) => { await db.exec(`RESET ROLE; SELECT set_config('test.uid','${uid}',false), set_config('test.tenant','${tenant ?? ''}',false); SET ROLE authenticated;`); };
const server = async () => { await db.exec(`RESET ROLE; SELECT set_config('test.uid','',false), set_config('test.tenant','',false); SET ROLE service_role;`); };
const root = async () => { await db.exec(`RESET ROLE; SELECT set_config('test.uid','',false), set_config('test.tenant','',false);`); };
const one = async <R>(sql: string, params: unknown[] = []) => (await db.query<R>(sql, params)).rows[0]!;
const mail = (id: string, customer = C, extra: Record<string, unknown> = {}) => ({ customer_id: customer, kind: 'mail', direction: 'inbound', status: 'received', occurred_at: '2026-12-01T10:00:00Z', provider_id: id, subject: 'Vraag', web_link: 'https://outlook.office365.com/owa/?ItemID=x', has_attachments: false, counterpart: 'klant@test.be', match_source: 'customer.email', ...extra });
const call = (id: string, extra: Record<string, unknown> = {}) => ({ customer_id: C, kind: 'call', direction: 'inbound', status: 'answered', occurred_at: '2026-12-02T10:00:00Z', provider_id: id, counterpart: '+32470123456', match_source: 'phone', duration_seconds: 65, recording_ref: 'rec-key-1', ...extra });
const commit = (source: string, events: unknown[], cursor: string | null = 'c1', removed: string[] = []) => one<{ r: { inserted: number; duplicates: number } }>(`SELECT public.communication_sync_commit($1::uuid,$2::jsonb,$3::text[],$4,$5,0) AS r`, [source, JSON.stringify(events), removed, cursor, events.length]);
const source = (id: string) => one<{ cursor: string | null; consecutive_failures: number; last_error_code: string | null; alert_code: string | null; alert_at: string | null; alert_seen_at: string | null; next_attempt_at: string | null; last_success_at: string | null; linked_count: string; duplicate_count: string; verified_at: string | null }>(`SELECT * FROM public.communication_sources WHERE id=$1`, [id]);
const countEvents = async () => Number((await one<{ n: string }>('SELECT count(*) AS n FROM public.customer_communication_events')).n);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION public.has_role(u uuid,r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT r='admin' AND u IN ('${ADMIN}'::uuid,'${OTHER_ADMIN}'::uuid) $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.tenant',true),'')::uuid $$;
    CREATE FUNCTION public.default_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT public.current_tenant_id() $$;
    CREATE TABLE public.tenants(id uuid PRIMARY KEY); INSERT INTO public.tenants VALUES('${T}'),('${OTHER}');
    CREATE TABLE public.customers(id uuid PRIMARY KEY, tenant_id uuid, name text);
    INSERT INTO public.customers VALUES('${C}','${T}','Klant'),('${OC}','${OTHER}','Ander'); GRANT ALL ON public.customers TO service_role;
    CREATE FUNCTION public.set_tenant_id() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.tenant_id IS NULL THEN NEW.tenant_id:=public.default_tenant_id(); END IF; RETURN NEW; END $$;
    CREATE FUNCTION public.tk_tenant_from_parent() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE v uuid; BEGIN EXECUTE format('SELECT tenant_id FROM public.%I WHERE id=$1',TG_ARGV[0]) INTO v USING (to_jsonb(NEW)->>TG_ARGV[1])::uuid;
      IF v IS NOT NULL AND NEW.tenant_id IS NOT NULL AND NEW.tenant_id<>v THEN RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf geweigerd' USING ERRCODE='42501'; END IF; NEW.tenant_id:=coalesce(v,NEW.tenant_id); RETURN NEW; END $$;
    CREATE FUNCTION public.tg_tenant_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF auth.uid() IS NOT NULL AND OLD.tenant_id IS DISTINCT FROM public.current_tenant_id() THEN RAISE EXCEPTION 'TENANT_MISMATCH' USING ERRCODE='42501'; END IF; IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;`);
  await db.exec(migration); await db.exec(blockersFix);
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
    expect((await commit(inbox, [mail('m1'), mail('m2')], 'cursor-1')).r).toEqual({ inserted: 2, duplicates: 0 });
    expect((await commit(inbox, [mail('m1', C, { subject: 'Gewijzigd' }), mail('m3')], 'cursor-2')).r).toEqual({ inserted: 1, duplicates: 1 });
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
  it('geeft de cursor en de opnameverwijzing aan niemand in de browser', async () => {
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
    await expect(db.exec(`SELECT public.communication_backfill_authorize('${inbox}', CURRENT_DATE - 366)`)).rejects.toThrow(/laatste 365 dagen/);
    await expect(db.exec(`SELECT public.communication_backfill_authorize('${inbox}', CURRENT_DATE + 1)`)).rejects.toThrow(/laatste 365 dagen/);
    await db.exec(`SELECT public.communication_backfill_authorize('${inbox}', CURRENT_DATE - 30)`);
    await root();
    const s = await one<{ backfill_authorized_by: string; cursor: string | null; backfill_done_at: string | null }>(`SELECT * FROM public.communication_sources WHERE id=$1`, [inbox]);
    expect(s.backfill_authorized_by).toBe(ADMIN); expect(s.cursor).toBeNull(); expect(s.backfill_done_at).toBeNull();
    expect(await countEvents()).toBe(4);
  });
});

describe('opnames', () => {
  const open = (id: string) => one<{ allowed: boolean; reason: string | null; recording_ref: string | null }>('SELECT * FROM public.communication_recording_open($1::uuid)', [id]);
  const eventId = async (provider: string) => { await root(); return (await one<{ id: string }>(`SELECT id FROM public.customer_communication_events WHERE provider_id=$1 AND tenant_id='${T}'`, [provider])).id; };
  const audit = async () => { await root(); return (await db.query<{ action: string; detail: string | null; actor_user_id: string; tenant_id: string; event_id: string | null }>('SELECT * FROM public.communication_event_audit ORDER BY created_at, id')).rows; };
  it('bewaart geen opnameverwijzing zolang het opnamebeleid niet bevestigd is', async () => {
    await server(); calls = (await one<{ id: string }>(`SELECT public.communication_source_verify('${T}','telavox','+3289123456','calls','${ADMIN}') AS id`)).id;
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
  it('geeft de beheerder de verwijzing en logt het beluisteren', async () => {
    const id = await eventId('k2'); await login(ADMIN);
    expect(await open(id)).toEqual({ allowed: true, reason: null, recording_ref: 'rec-key-1' });
    const rows = await audit(); expect(rows.at(-1)).toMatchObject({ action: 'recording_play', actor_user_id: ADMIN, tenant_id: T, event_id: id });
  });
  it('weigert en logt een ploeg, een klant en de beheerder van een ander bedrijf', async () => {
    const id = await eventId('k2');
    for (const uid of [CREW, CUSTOMER_USER]) { await login(uid); expect(await open(id)).toEqual({ allowed: false, reason: 'not_admin', recording_ref: null }); }
    await login(OTHER_ADMIN, OTHER); expect(await open(id)).toEqual({ allowed: false, reason: 'not_found', recording_ref: null });
    await login(NOBODY, null); await expect(open(id)).rejects.toThrow(/Bedrijf onbekend/);
    const rows = await audit();
    expect(rows.filter((r) => r.action === 'recording_denied')).toHaveLength(3);
    expect(rows.at(-1)).toMatchObject({ action: 'recording_denied', detail: 'not_found', tenant_id: OTHER, event_id: null, actor_user_id: OTHER_ADMIN });
  });
  it('weigert een gesprek zonder opname, een vervallen opname en een ingetrokken beleid', async () => {
    await login(ADMIN);
    expect((await open(await eventId('k3').then(async (v) => { await login(ADMIN); return v; }))).reason).toBe('no_recording');
    const id = await eventId('k2');
    await server(); await db.exec(`UPDATE public.customer_communication_events SET recording_state='unavailable' WHERE id='${id}'`);
    await login(ADMIN); expect((await open(id)).reason).toBe('unavailable');
    await server(); await db.exec(`UPDATE public.customer_communication_events SET recording_state='available' WHERE id='${id}'`);
    await login(ADMIN); await db.exec(`SELECT public.communication_policy_save(ARRAY['info@test.be'], 365, false, 'Algemeen nummer', '+3289123456')`);
    expect((await open(id)).reason).toBe('policy_unconfirmed');
  });
  it('houdt het logboek van handmatige opnames buiten deze wijziging', () => {
    expect(migration).not.toMatch(/customer_communication_audit|customer_communications\b|storage\.objects/);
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
