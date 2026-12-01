import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Download, LoaderCircle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { getMyDocumentDownload } from "@/lib/tikklok/hr.functions";
import { deliverFile } from "@/lib/tikklok/file-download";

export function StaffDocumentDownload({ document, pin, deviceToken }: {
  document: { id: string; file_name: string };
  pin: string;
  deviceToken: string;
}) {
  const getDownload = useServerFn(getMyDocumentDownload);
  const file = useQuery({
    queryKey: ["my-document-file", document.id],
    queryFn: async ({ signal }) => {
      const { url } = await getDownload({ data: { pin, deviceToken, id: document.id } });
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error("Document kon niet worden geladen");
      return response.blob();
    },
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  if (file.isError) return <Button size="sm" variant="outline" onClick={() => void file.refetch()} aria-label={`Opnieuw laden: ${document.file_name}`}><RefreshCw className="h-4 w-4" /> Opnieuw laden</Button>;
  return <Button size="sm" variant="outline" disabled={!file.data} aria-label={`Download ${document.file_name}`} onClick={() => {
    if (!file.data) return;
    void deliverFile(file.data, document.file_name).catch(() => toast.error("Download mislukt. Probeer opnieuw."));
  }}>{file.data ? <Download className="h-4 w-4" /> : <LoaderCircle className="h-4 w-4 animate-spin" />}{file.data ? "Download" : "Laden…"}</Button>;
}