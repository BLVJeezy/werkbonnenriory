import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { documentMode } from './company-documents';
export const DOCUMENT_MODE_KEY = ['documentkeuze'] as const;
export function useCompanyDocuments() {
  const query = useQuery({ queryKey: DOCUMENT_MODE_KEY, queryFn: async () => {
    const { data, error } = await supabase.rpc('my_document_mode');
    if (error) throw error;
    return documentMode(data);
  }, staleTime: 60_000 });
  return { mode: query.data ?? 'werkbon', ready: !query.isPending, error: query.error };
}
