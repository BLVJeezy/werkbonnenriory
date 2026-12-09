import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { customerPatch, type CustomerFormValues, type CustomerRow } from "@/lib/customers";
import { useRole } from "@/lib/use-role";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const FIELDS: { key: keyof CustomerRow; label: string; type?: string }[] = [
  { key: "name", label: "Naam" }, { key: "street", label: "Straat" },
  { key: "house_number", label: "Nr." }, { key: "postal_code", label: "Postcode" },
  { key: "city", label: "Plaats" }, { key: "phone", label: "Telefoon", type: "tel" },
  { key: "email", label: "E-mail", type: "email" },
  { key: "billing_email", label: "E-mail facturatie", type: "email" },
  { key: "vat_number", label: "Btw-nummer" },
];

export function QuickCustomer({ onCreated }: { onCreated: (customer: CustomerRow & { id: string }) => void }) {
  const role = useRole();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<CustomerFormValues>({});
  const [busy, setBusy] = useState(false);
  if (role !== "admin") return null;
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const patch = customerPatch(form);
    if (!patch.name || busy) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.from("customers").insert({ ...patch, name: patch.name }).select("*").single();
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["customers"] });
      onCreated(data);
      setOpen(false);
      setForm({});
      toast.success("Klant toegevoegd en geselecteerd");
    } catch (error) {
      toast.error(error && typeof error === "object" && "code" in error && error.code === "23505" ? "Deze klant bestaat al. Kies de bestaande klant." : "Klant kon niet worden opgeslagen");
    } finally { setBusy(false); }
  };
  return <>
    <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>Nieuwe klant</Button>
    <Dialog open={open} onOpenChange={(value) => { if (!busy) setOpen(value); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Nieuwe klant</DialogTitle></DialogHeader>
        <form onSubmit={(event) => void save(event)} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {FIELDS.map((field) => <div key={field.key} className="space-y-1">
              <Label htmlFor={`nieuwe-factuurklant-${field.key}`}>{field.label}</Label>
              <Input id={`nieuwe-factuurklant-${field.key}`} required={field.key === "name"} type={field.type ?? "text"} value={form[field.key] ?? ""} onChange={(event) => setForm((value) => ({ ...value, [field.key]: event.target.value }))} />
            </div>)}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>Annuleren</Button>
            <Button type="submit" disabled={busy || !form.name?.trim()}>{busy ? "Opslaan…" : "Klant toevoegen"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}