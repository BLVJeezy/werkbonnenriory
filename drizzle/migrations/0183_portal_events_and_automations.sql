create table if not exists public.portal_events (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  kind text not null,
  email text,
  user_id uuid,
  customer_id uuid,
  work_order_id uuid,
  quote_id uuid,
  invoice_id uuid,
  dedupe_key text unique,
  meta jsonb not null default '{}'::jsonb
);
create index if not exists portal_events_kind_created_idx on public.portal_events (kind, created_at desc);
GRANT SELECT ON public.portal_events TO authenticated;
GRANT ALL ON public.portal_events TO service_role;
alter table public.portal_events enable row level security;
create policy "Admins read portal events" on public.portal_events for select to authenticated using (public.has_role(auth.uid(), 'admin'::app_role));

alter table public.settings add column if not exists portal_automations jsonb not null default '{"appointment_reminder": false, "review_request": false, "maintenance_reminder": false}'::jsonb;