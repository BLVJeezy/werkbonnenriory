alter table public.settings
  add column if not exists company_street text,
  add column if not exists company_house_number text,
  add column if not exists company_postal_code text,
  add column if not exists company_city text,
  add column if not exists company_email text,
  add column if not exists company_website text,
  add column if not exists company_phone text;