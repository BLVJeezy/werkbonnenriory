ALTER TABLE public.settings
  ADD COLUMN IF NOT EXISTS mailbox_invoice text,
  ADD COLUMN IF NOT EXISTS mailbox_appointment text,
  ADD COLUMN IF NOT EXISTS mailbox_general text;