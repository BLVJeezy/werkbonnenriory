import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Mail } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { sendLoginInvitationEmail } from "@/lib/login-invitation-email.functions";
import type { LoginInvitationKind } from "@/lib/login-invitation-email";

export function LoginEmailInvite({ id, name, kind, initialEmail = "" }: { id: string; name: string; kind: LoginInvitationKind; initialEmail?: string }) {
  const send = useServerFn(sendLoginInvitationEmail);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState(initialEmail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <>
    <Button type="button" variant="outline" size="sm" onClick={() => { setError(""); setOpen(true); }}><Mail className="size-4" />Uitnodigen via mail</Button>
    <Dialog open={open} onOpenChange={(value) => { if (!busy) setOpen(value); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{name} uitnodigen via mail</DialogTitle><DialogDescription>Verstuur vanuit de eigen bedrijfsmailbox een persoonlijke link om zelf een wachtwoord te kiezen. {kind === "crew" || kind === "employee" ? "De link is 72 uur geldig." : "De link is tijdelijk geldig en eenmaal te gebruiken."} Een eerdere uitnodigingslink vervalt; de loginnaam en rechten blijven behouden.</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={async (e) => {
          e.preventDefault(); if (busy) return; setBusy(true); setError("");
          try { const result = await send({ data: { id, kind, email } }); toast.success(`Uitnodiging aanvaard door Outlook voor ${result.email}`); setOpen(false); }
          catch (e) { setError(e instanceof Error ? e.message : "Versturen mislukt. Controleer de mailboxkoppeling."); }
          finally { setBusy(false); }
        }}>
          <label className="block space-y-2"><span>E-mailadres ontvanger</span><Input type="email" autoComplete="email" required maxLength={254} disabled={busy} readOnly={kind === "admin"} value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <p className="text-sm text-muted-foreground">Controleer het adres: deze link geeft toegang om het wachtwoord van {name} te kiezen. Er wordt geen wachtwoord gemaild.</p>
          <div className="flex flex-wrap gap-2"><Button type="submit" disabled={busy}>{busy ? "Versturen…" : "Uitnodiging versturen"}</Button><Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>Annuleren</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}