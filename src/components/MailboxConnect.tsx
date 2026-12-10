import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { useCompanyIdentity } from "@/lib/use-company-identity";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { completeOutlookConnect, disconnectOutlook, outlookStatus, startOutlookConnect } from "@/lib/outlook.functions";
import {
  completeWerkbonMailboxConnect,
  disconnectWerkbonMailbox,
  startWerkbonMailboxConnect,
  WERKBON_MAILBOX_ADDRESS,
  werkbonMailboxStatus,
} from "@/lib/werkbon-mailbox.functions";
import { MAILBOX_ADDRESS } from "@/lib/mailbox.functions";
import { completeVendorMailboxConnect, disconnectVendorMailbox, startVendorMailboxConnect, VENDOR_MAILBOX_ADDRESS, vendorMailboxStatus } from "@/lib/vendor-invoice/vendor-intake.functions";
import { completeInvoiceMailboxConnect, disconnectInvoiceMailbox, startInvoiceMailboxConnect, INVOICE_MAILBOX_ADDRESS, invoiceMailboxStatus } from "@/lib/invoice-mailbox.functions";

function waitForCode(popup: Window) {
  return new Promise<string | null>((resolve, reject) => {
    const cleanup = () => {
      window.removeEventListener("message", onMsg);
      window.clearInterval(poll);
    };
    const onMsg = (e: MessageEvent) => {
      const t = e.data?.type;
      if (e.origin !== window.location.origin || e.source !== popup || e.data?.connectorId !== "microsoft_outlook") return;
      if (t !== "appUserConnectorOAuthComplete" && t !== "appUserConnectorOAuthFailed") return;
      cleanup();
      if (t === "appUserConnectorOAuthComplete") resolve(typeof e.data.code === "string" ? e.data.code : null);
      else reject(new Error("Aanmelden bij Microsoft is mislukt."));
    };
    window.addEventListener("message", onMsg);
    const poll = window.setInterval(() => {
      if (!popup.closed) return;
      cleanup();
      reject(new Error("Aanmeldvenster gesloten voor het klaar was."));
    }, 500);
  });
}

type MailboxFns = {
  status: any;
  start: any;
  complete: any;
  disconnect: any;
};

/** Admin signs in once with the mailbox account itself. */
/** `typed` is an address filled in but not saved yet; `beforeConnect` saves it so the sign-in asks for that address. */
export type PendingMailbox = { typed?: string | undefined; beforeConnect?: (() => Promise<void>) | undefined };

function MailboxConnectCard({ mailbox: fixedMailbox, queryKey, fns, typed, beforeConnect }: { mailbox: string; queryKey: string; fns: MailboxFns } & PendingMailbox) {
  const { home } = useCompanyIdentity();
  const qc = useQueryClient();
  const status = useServerFn(fns.status);
  const start = useServerFn(fns.start);
  const complete = useServerFn(fns.complete);
  const disconnect = useServerFn(fns.disconnect);
  const [busy, setBusy] = useState(false);
  const { data } = useQuery({ queryKey: [queryKey], queryFn: () => status() });

  async function refreshStatus() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: [queryKey] }),
      ...(queryKey === "invoice_mailbox_status" ? [qc.invalidateQueries({ queryKey: ["invoice-mailbox-status"] })] : []),
    ]);
  }

  async function connect() {
    const popup = window.open("", "lovable-oauth", "width=600,height=720");
    if (!popup) { toast.error("Pop-up geblokkeerd. Sta pop-ups toe en probeer opnieuw."); return; }
    setBusy(true);
    try {
      await beforeConnect?.();
      const { authorizationUrl } = await start();
      const wait = waitForCode(popup);
      popup.location.href = authorizationUrl;
      const code = await wait;
      if (code) await complete({ data: { code } });
      await refreshStatus();
      toast.success("Mailbox gekoppeld");
    } catch (e) {
      popup.close();
      toast.error(e instanceof Error ? e.message : "Koppelen mislukt");
    } finally {
      setBusy(false);
    }
  }

  // De factuurmailbox hangt af van het bedrijf; de server zegt welk adres verwacht wordt.
  const mailbox: string = typed || ((data && "expected" in data && typeof data.expected === "string" ? data.expected : null) ?? (home ? fixedMailbox : "je bedrijf"));
  const known = !!typed || (!!data && "expected" in data && !!data.expected);
  const wrong = data?.mailbox && data.mailbox.toLowerCase() !== mailbox.toLowerCase();
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {data?.connected ? (
        <>
          <span className={wrong ? "font-bold text-destructive" : "text-muted-foreground"}>
            Gekoppeld: {data.mailbox ?? "mailbox"}
            {wrong && ` (verwacht ${mailbox})`}
          </span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={connect}>Opnieuw koppelen</Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={async () => {
              if (!confirm("Mailbox ontkoppelen?")) return;
              await disconnect();
              await refreshStatus();
            }}
          >
            Ontkoppelen
          </Button>
        </>
      ) : (
        <Button size="sm" variant="outline" disabled={busy || !data || (!home && !known)} onClick={connect}>
          {data && "reconnectRequired" in data && data.reconnectRequired ? "Mailbox opnieuw koppelen" : `Mailbox koppelen (${mailbox})`}
        </Button>
      )}
    </div>
  );
}

/** afspraak@riory.be — inbox waar klantmails uit geïmporteerd worden. */
export function MailboxConnect(pending: PendingMailbox) {
  return (
    <MailboxConnectCard
      mailbox={MAILBOX_ADDRESS}
      queryKey="outlook_status"
      {...pending}
      fns={{ status: outlookStatus, start: startOutlookConnect, complete: completeOutlookConnect, disconnect: disconnectOutlook }}
    />
  );
}

/** info@riory.be — afzender van de werkbonmail naar de klant. */
export function WerkbonMailboxConnect(pending: PendingMailbox) {
  return (
    <MailboxConnectCard
      mailbox={WERKBON_MAILBOX_ADDRESS}
      queryKey="werkbon_mailbox_status"
      {...pending}
      fns={{ status: werkbonMailboxStatus, start: startWerkbonMailboxConnect, complete: completeWerkbonMailboxConnect, disconnect: disconnectWerkbonMailbox }}
    />
  );
}

/** yordi@riory.be — alleen lezen, voor de eigen Lovable-facturen. */
export function VendorMailboxConnect() {
  return <MailboxConnectCard mailbox={VENDOR_MAILBOX_ADDRESS} queryKey="vendor_mailbox_status" fns={{ status: vendorMailboxStatus, start: startVendorMailboxConnect, complete: completeVendorMailboxConnect, disconnect: disconnectVendorMailbox }} />;
}

export function InvoiceMailboxConnect(pending: PendingMailbox) {
  return <MailboxConnectCard mailbox={INVOICE_MAILBOX_ADDRESS} queryKey="invoice_mailbox_status" {...pending} fns={{ status: invoiceMailboxStatus, start: startInvoiceMailboxConnect, complete: completeInvoiceMailboxConnect, disconnect: disconnectInvoiceMailbox }} />;
}
