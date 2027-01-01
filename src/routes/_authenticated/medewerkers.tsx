import { createFileRoute } from '@tanstack/react-router';
import { TikklokAdmin } from '@/components/tikklok/admin-screen';
import { useRole } from '@/lib/use-role';

export const Route = createFileRoute('/_authenticated/medewerkers')({
  head: () => ({ meta: [
    { title: 'Medewerkers — Riory Werkbonnen' },
    { name: 'description', content: 'Medewerkersbeheer en tijdklok van Riory.' },
    { property: 'og:title', content: 'Medewerkers — Riory Werkbonnen' },
    { property: 'og:description', content: 'Medewerkersbeheer en tijdklok van Riory.' },
    { property: 'og:type', content: 'website' },
    { name: 'twitter:card', content: 'summary' },
  ] }),
  component: Medewerkers,
});


function Medewerkers() {
  const role = useRole();
  if (role !== 'admin') return null;
  return <div className="h-full min-h-0 overflow-y-auto"><TikklokAdmin /></div>;
}
