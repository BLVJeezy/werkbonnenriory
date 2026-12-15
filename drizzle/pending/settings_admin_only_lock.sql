-- Stap 2: alleen de beheerder leest de bedrijfsinstellingen nog rechtstreeks; ploegen en marketing gebruiken company_settings().
-- Pas toepassen nadat de app met de nieuwe leesweg gepubliceerd is: de oude versie toont anders geen bedrijfsnaam en logo meer.
ALTER POLICY "settings read" ON public.settings USING (public.has_role(auth.uid(), 'admin'));
