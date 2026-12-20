-- Wat de app toont, afdrukt en gebruikt voor Route en volgorde: het leveradres als het er is, anders het oorspronkelijke adres — nooit een mengvorm.
-- security_invoker: de RLS van delivery_stops (bedrijf, beheerder of toegewezen uitvoerder) blijft gelden.
CREATE VIEW public.delivery_stop_list WITH (security_invoker = true) AS
SELECT s.id, s.round_id, s.customer_name, s.contact_person,
       CASE WHEN s.delivery_street IS NULL THEN s.street ELSE s.delivery_street END AS street,
       CASE WHEN s.delivery_street IS NULL THEN s.house_number ELSE s.delivery_house_number END AS house_number,
       CASE WHEN s.delivery_street IS NULL THEN s.postal_code ELSE s.delivery_postal_code END AS postal_code,
       CASE WHEN s.delivery_street IS NULL THEN s.city ELSE s.delivery_city END AS city,
       (s.delivery_street IS NOT NULL) AS has_delivery_address,
       s.status, s.note, s.done_at, s.position, s.reorder_hint
  FROM public.delivery_stops s;
REVOKE ALL ON public.delivery_stop_list FROM PUBLIC, anon;
GRANT SELECT ON public.delivery_stop_list TO authenticated, service_role;