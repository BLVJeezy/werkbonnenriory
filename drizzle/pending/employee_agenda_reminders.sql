-- Herinneringen bij de interne personeelsagenda — NOG NIET TOEGEPAST.
-- Staat bewust buiten drizzle/migrations en het journaal. Additief en onafhankelijk van de
-- andere bestanden in deze map. Alleen meldingen in de app: geen mail, sms of push en geen
-- nieuwe geplande taak. De bestaande verjaardagsmail blijft ongewijzigd.

-- 1. Extra instellingen per agenda-item, in een eigen tabel: tk_import_snapshot vergelijkt
--    tk_calendar_events rij per rij, dus die tabel krijgt geen kolommen bij.
--    lead_days      dagen vooraf (1–60) waarop een herinnering verschijnt, vanaf 00:00 Brussel.
--    event_time     optioneel beginuur in Brusselse tijd; leeg = item voor de hele dag.
--    lead_minutes   minuten vóór het beginuur (5–1440); alleen met een beginuur.
--    skipped_dates  afzonderlijk geannuleerde dagen van een herhaling.
--    cancelled_at   het hele item is geannuleerd: openstaande meldingen verdwijnen.
CREATE TABLE public.tk_calendar_event_reminders (
  event_id uuid PRIMARY KEY REFERENCES public.tk_calendar_events(id) ON DELETE CASCADE,
  lead_days integer[] NOT NULL DEFAULT '{}',
  event_time time,
  lead_minutes integer[] NOT NULL DEFAULT '{}',
  skipped_dates date[] NOT NULL DEFAULT '{}',
  cancelled_at timestamptz,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tk_reminder_lead_days CHECK (cardinality(lead_days) <= 5 AND 1 <= ALL (lead_days) AND 60 >= ALL (lead_days)),
  CONSTRAINT tk_reminder_lead_minutes CHECK (cardinality(lead_minutes) <= 5 AND 5 <= ALL (lead_minutes) AND 1440 >= ALL (lead_minutes)),
  CONSTRAINT tk_reminder_minutes_need_time CHECK (cardinality(lead_minutes) = 0 OR event_time IS NOT NULL),
  CONSTRAINT tk_reminder_skipped CHECK (cardinality(skipped_dates) <= 366)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tk_calendar_event_reminders TO authenticated;
GRANT ALL ON public.tk_calendar_event_reminders TO service_role;
ALTER TABLE public.tk_calendar_event_reminders ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tk_admin_manage" ON public.tk_calendar_event_reminders FOR ALL TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));

-- 2. Bevestigingen blijven in tk_calendar_notification_reads. De bestaande primaire sleutel
--    (employee_id, notification_key, occurrence_date) garandeert dat twee toestellen die
--    tegelijk bevestigen samen precies één rij achterlaten; daar wijzigt niets aan.
--    Sleutels: 'event:<id>' (de dag zelf, zoals vandaag), 'event:<id>:d<N>' (N dagen vooraf),
--    'event:<id>:m<N>' (N minuten vooraf), 'birthday:<id>'. occurrence_date = de dag van het item.
