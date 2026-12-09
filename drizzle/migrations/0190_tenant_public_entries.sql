CREATE OR REPLACE FUNCTION public.review_completed_work_orders(_after timestamp with time zone, _after_id uuid, _limit integer)
 RETURNS TABLE(id uuid, completed_at timestamp with time zone, email text, customer_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT w.id, COALESCE(w.signed_at, w.paid_at) AS completed_at,
         NULLIF(btrim(COALESCE(NULLIF(btrim(w.email), ''), NULLIF(btrim(w.billing_email), ''))), '') AS email,
         NULLIF(btrim(w.customer_name), '') AS customer_name
  FROM public.work_orders w
  WHERE w.tenant_id = (SELECT public.default_tenant_id())
    AND w.status = 'afgetekend' AND COALESCE(w.signed_at, w.paid_at) IS NOT NULL
    AND COALESCE(w.subcontract_auto, false) = false
    AND (_after IS NULL OR (COALESCE(w.signed_at, w.paid_at), w.id) > (_after, _after_id))
  ORDER BY COALESCE(w.signed_at, w.paid_at), w.id
  LIMIT LEAST(GREATEST(_limit, 1), 101)
$function$;

CREATE OR REPLACE FUNCTION public.attribution_invoices(_after timestamp with time zone, _after_id uuid, _limit integer)
 RETURNS TABLE(id uuid, number text, kind text, status text, issue_date date, due_date date, sent_at timestamp with time zone, paid_at timestamp with time zone, paid_amount numeric, net numeric, vat numeric, total numeric, vat_rate numeric, credit_for uuid, created_at timestamp with time zone, updated_at timestamp with time zone, customer_id uuid, customer jsonb, lines jsonb, work_orders jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT i.id, i.number, i.kind, i.status, i.issue_date, i.due_date, i.sent_at, i.paid_at, i.paid_amount,
         i.net, i.vat, i.total, i.vat_rate, i.credit_for, i.created_at, i.updated_at,
         COALESCE(
           (SELECT w.customer_id FROM public.work_orders w
             WHERE w.id = ANY (array_prepend(i.work_order_id, COALESCE(i.extra_work_order_ids, '{}'::uuid[]))) AND w.customer_id IS NOT NULL
             ORDER BY w.id = i.work_order_id DESC LIMIT 1),
           (SELECT w.customer_id FROM public.invoices o JOIN public.work_orders w ON w.id = o.work_order_id WHERE o.id = i.credit_for)
         ) AS customer_id,
         i.customer, i.lines,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id', w.id, 'activity', a.name, 'signed_at', w.signed_at,
                     'postal_code', w.postal_code, 'first_customer', COALESCE(w.first_customer, false)) ORDER BY w.id = i.work_order_id DESC, w.id)
                   FROM public.work_orders w LEFT JOIN public.activities a ON a.id = w.activity_id
                   WHERE w.id = ANY (array_prepend(i.work_order_id, COALESCE(i.extra_work_order_ids, '{}'::uuid[])))), '[]'::jsonb) AS work_orders
  FROM public.invoices i
  WHERE i.tenant_id = (SELECT public.default_tenant_id())
    AND NOT (i.status = 'concept' AND i.sent_at IS NULL)
    AND (_after IS NULL OR (i.updated_at, i.id) > (_after, _after_id))
  ORDER BY i.updated_at, i.id
  LIMIT LEAST(GREATEST(_limit, 1), 101)
$function$;

CREATE OR REPLACE FUNCTION public.unsubscribe_newsletter(p_hash text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_email text; v_tenant uuid;
BEGIN
 SELECT email, tenant_id INTO v_email, v_tenant FROM public.newsletter_consents WHERE unsubscribe_hash=p_hash;
 IF v_email IS NULL THEN RETURN false; END IF;
 WITH changed AS (UPDATE public.newsletter_consents SET status='unsubscribed', updated_at=now(), evidence='Uitgeschreven via persoonlijke link' WHERE email=v_email AND tenant_id=v_tenant AND status='subscribed' RETURNING customer_id,email)
 INSERT INTO public.newsletter_consent_events(customer_id,email,status,evidence,tenant_id) SELECT customer_id,email,'unsubscribed','Uitgeschreven via persoonlijke link',v_tenant FROM changed;
 RETURN true;
END $function$;