DO $fn$
DECLARE d text;
BEGIN
 SELECT pg_get_functiondef('public.platform_import_trial(jsonb,text)'::regprocedure) INTO d;
 IF position('billing_email,match_key,identity_key,customer_number' in d)=0 OR position('nullif(c->>''match_key'',''''),nullif(c->>''identity_key'',''''),' in d)=0 THEN RAISE EXCEPTION 'Onverwachte importfunctie'; END IF;
 d:=replace(d,'billing_email,match_key,identity_key,customer_number','billing_email,customer_number');
 d:=replace(d,'nullif(c->>''match_key'',''''),nullif(c->>''identity_key'',''''),','');
 EXECUTE d;
END $fn$;