alter table public.settings
  add column if not exists disabled_modules text[] not null default '{}';
comment on column public.settings.disabled_modules is 'Onderdelen die de beheerder verborgen heeft. Leeg = alles zoals voorheen. Verbergt alleen schermen; verleent of ontneemt geen rechten en verwijdert geen gegevens.';