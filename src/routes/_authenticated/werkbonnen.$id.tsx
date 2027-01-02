import { SearchableSelect } from "@/components/SearchableSelect";
import { parseContacts, upsertContact } from "@/lib/customer-contacts";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Database, Json } from "@/integrations/supabase/types";
import { SignaturePad } from "@/components/SignaturePad";
import { formatDuration, totalSeconds } from "@/lib/time";
import { clearAppEntry, isRestoredWorkOrder } from "@/lib/cold-entry";
import { SiteAddressFields } from "@/components/SiteAddressFields";
import { destinationAddress, destinationLabel, destinationLines, formatAddress, type AddressParts, type SiteAddressParts } from "@/lib/address";
import { useCrewRestricted, useIsEmployee, usePerms, useRole } from "@/lib/use-role";
import { billableHours, computeTotals, euro, VAT_RATES } from "@/lib/billing";
import { noInterventionFee } from "@/lib/invoice";
import { computeDistance } from "@/lib/distance.functions";
import { TaskActions } from "@/components/TaskActions";
import { WorkOrderPhotos } from "@/components/WorkOrderPhotos";
import { WorkOrderGroundPlans } from "@/components/WorkOrderGroundPlans";
import { WorkOrderVideos } from "@/components/WorkOrderVideos";
import { sendWerkbonEmail } from "@/lib/werkbon-mail.functions";
import { bestekFromWorkOrder, quoteFromTask } from "@/lib/quotes.functions";
import { useServerFn } from "@tanstack/react-start";
import { completeTask } from "@/lib/task-completion";
import { werkbonNr } from "@/lib/werkbon-number";
import { requestedOn } from "@/lib/requested-on";
import { workOrderVatNumberPatch } from "@/lib/vat-number";
import { AppointmentPanel } from '@/components/AppointmentPanel';
import { removeWorkOrderPayment } from '@/lib/work-order-payment.functions';
import { paymentDifferenceText, receivedPayment } from '@/lib/work-order-payment';
import { ReassignCustomer } from '@/components/ReassignCustomer';
import { DocumentReport } from '@/components/DocumentReport';
import { isUrgentOpen, URGENT_RING } from '@/lib/urgent';
import { WorkOrderPreview } from '@/components/WorkOrderPreview';
import { startCcvPayment } from '@/lib/ccv.functions';
import { FirstCustomerLabel } from '@/components/FirstCustomerLabel';
import { OnderwegWhatsApp } from '@/components/OnderwegWhatsApp';
import { SearchSelect } from '@/components/SearchSelect';
import { materialChoices } from '@/lib/material-options';
import { InsuranceReportPanel } from '@/components/InsuranceReportPanel';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { completionView, type CompletionChoice } from '@/lib/work-order-completion-view';

export const Route = createFileRoute("/_authenticated/werkbonnen/$id")({
  head: () => ({ meta: [{ title: "Werkbon — Riory" }, { name: "description", content: "Klant en werfadres, tijdregistratie, materialen en aftekenen van een Riory-werkbon." }, { property: "og:title", content: "Werkbon — Riory" }, { property: "og:description", content: "Klant en werfadres, tijdregistratie, materialen en aftekenen van een Riory-werkbon." }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" }] }),
  component: Detail,
});

function Detail() {
  const { id } = Route.useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const startCcv = useServerFn(startCcvPayment);
  const key = ["work_order", id];
  // Een ploeg met verborgen prijzen of klantgegevens leest via de afgeschermde functies; de rest zoals altijd.
  const restricted = useCrewRestricted();
  const { data } = useQuery({
    queryKey: [...key, restricted],
    enabled: restricted !== null,
    queryFn: async () => {
      const [w, t, m, techs, prods, acts, st] = await Promise.all([
        restricted ? supabase.rpc("crew_work_orders").eq("id", id).single() : supabase.from("work_orders").select("*").eq("id", id).single(),
        supabase.from("time_entries").select("*").eq("work_order_id", id).order("started_at"),
        restricted ? supabase.rpc("crew_materials", { _work_order: id }).order("created_at") : supabase.from("materials").select("*").eq("work_order_id", id).order("created_at"),
        supabase.from("technicians").select("*").order("name"),
        restricted ? supabase.rpc("crew_products").order("name") : supabase.from("products").select("*").order("name"),
        restricted ? supabase.rpc("crew_activities").order("name") : supabase.from("activities").select("*").order("name"),
        supabase.rpc("company_settings").maybeSingle(),
      ]);
      // Vrij beroep van de gekoppelde klant: die klant krijgt altijd 21% btw, ook met een btw-nummer.
      const cid = (w.data as { customer_id?: string | null } | null)?.customer_id;
      const cust = cid ? await supabase.from("customers").select("vrij_beroep, contacts").eq("id", cid).maybeSingle() : { data: null };
      return {
        wo: w.data,
        times: t.data ?? [],
        mats: m.data ?? [],
        techs: techs.data ?? [],
        prods: prods.data ?? [],
        acts: acts.data ?? [],
        settings: st.data,
        vrijBeroep: !!cust.data?.vrij_beroep,
        contacts: parseContacts(cust.data?.contacts),
      };
    },
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ["work_orders"] });
  };

  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const role = useRole();
  const personalEmployee = useIsEmployee();
  const [signing, setSigning] = useState(false);
  const [completion, setCompletion] = useState<{ id: string; choice: CompletionChoice }>({ id, choice: null });
  const completionChoice = completion.id === id ? completion.choice : null;
  const basePerms = usePerms() ?? { showPrices: false, showContact: false, canPayment: false, showSigned: false };
  const { perms, showSigning } = completionView(basePerms, completionChoice, data?.wo?.status === "afgetekend", signing);
  const money = (n: number) => (perms.showPrices ? euro(n) : "");
  const [mat, setMat] = useState({ productId: "", quantity: "1" });
  const [signature, setSignature] = useState<string | null>(null);
  const [signedName, setSignedName] = useState("");
  function chooseCompletion(choice: CompletionChoice) {
    setCompletion({ id, choice });
    setSigning(false);
    setSignature(null);
    setSignedName("");
  }
  const calcKm = useServerFn(computeDistance);
  const mailWerkbon = useServerFn(sendWerkbonEmail);
  const makeQuote = useServerFn(quoteFromTask);
  const makeBestek = useServerFn(bestekFromWorkOrder);
  const removePayment = useServerFn(removeWorkOrderPayment);
  const [removingPayment,setRemovingPayment] = useState(false);
  const [timerBusy, setTimerBusy] = useState(false);
  const [timeToDelete, setTimeToDelete] = useState<string | null>(null);
  const [timeBusy, setTimeBusy] = useState(false);
  const [payAsk, setPayAsk] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  // Werkelijk ontvangen bedrag en optionele terminalbon: apart ingevuld, nooit gelijkgezet aan het werkbontotaal.
  const [payAmount, setPayAmount] = useState("");
  const [payRef, setPayRef] = useState("");
  const [kmTried, setKmTried] = useState<string | null>(null);
  const woAddr = data?.wo ? destinationAddress(data.wo) : null;
  // Een al afgerekende bon blijft zoals hij betaald is; de beheerder kan de kilometers daar zelf invullen.
  const needKm = !!data?.wo && data.wo.distance_km == null && !data.wo.paid_at && !!woAddr;
  // Zolang de kilometers berekend worden mag er niet afgerekend worden, anders ontbreken ze in het bedrag.
  const [kmBusy, setKmBusy] = useState(false);
  useEffect(() => {
    if (!needKm || kmTried === woAddr) return;
    setKmTried(woAddr);
    setKmBusy(true);
    calcKm({ data: { id } })
      .then((r) => r.km != null && refresh())
      .catch(() => {})
      .finally(() => setKmBusy(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needKm, woAddr]);

  // Zet een bij het opstarten herstelde werkbon niet terug open. Een afgewerkte bon
  // stuurt de ploeg of admin dan terug naar de takenlijst; een bon waar nog gewerkt
  // wordt blijft open staan. Bewust klikken in de app telt niet als herstellen.
  useEffect(() => {
    if (!data?.wo) return;
    if (!isRestoredWorkOrder(`/werkbonnen/${id}`)) return;
    clearAppEntry();
    if (data.wo.status === "afgetekend" && !data.times.some((t) => !t.ended_at)) {
      navigate({ to: "/kalender", search: {}, replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, id, navigate]);


  if (!data?.wo) return <p className="text-muted-foreground">Laden…</p>;
  const { wo, times, mats, techs, acts, settings } = data;
  const locked = wo.status === "afgetekend";
  const isAdmin = role === "admin";
  const prods = data.prods.filter((p) => isAdmin || !p.admin_only);
  const infoLocked = !isAdmin;
  const matLocked = locked && !isAdmin;
  const kind = locked ? "Werkbon" : "Taak";
  const saveAddr = (patch: Partial<Record<"street" | "house_number" | "postal_code" | "city", string>>) =>
    update({ ...patch, address: formatAddress({ ...wo, ...patch }), distance_km: null });
  const running = times.find((t) => !t.ended_at);
  const total = totalSeconds(times, now);
  const activity = acts.find((a) => a.id === wo.activity_id);
  const totals = computeTotals({
    seconds: total,
    hourlyRate: Number(activity?.hourly_rate ?? 0),
    distanceKm: wo.distance_km == null ? null : Number(wo.distance_km),
    kmRate: Number(settings?.km_rate ?? 0),
    materials: mats.map((m) => ({ quantity: Number(m.quantity), unit_price: Number(m.unit_price) })),
    vatRate: Number(wo.vat_rate),
    warranty: wo.warranty,
    flatLabour: noInterventionFee(wo, activity ?? null),
  });

  async function update(patch: Database["public"]["Tables"]["work_orders"]["Update"]) {
    const { error } = personalEmployee
      ? await (supabase as unknown as { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ error: { message: string } | null }> })
          .rpc("tk_my_execute_work_order", { p_work_order_id: id, p_patch: patch })
      : restricted
        ? await supabase.rpc("crew_execute_work_order", { _id: id, _patch: patch as Json })
        : await supabase.from("work_orders").update(patch).eq("id", id);
    if (error) toast.error(error.message);
    refresh();
    // Een nieuw ingetypt project werd bij de klant bewaard: laat de projectenlijst meeverversen.
    if ("project_name" in patch) qc.invalidateQueries({ queryKey: ["customer_projects"] });
    return !error;
  }

  async function mailNaarKlant() {
    // Met verborgen klantgegevens kent het toestel het mailadres niet; de server weet of er een is.
    if (!wo.email && basePerms.showContact) return;
    const r = await mailWerkbon({ data: { workOrderId: id } });
    if (r.sent) toast.success(wo.email ? `Werkbon gemaild naar ${wo.email}` : "Werkbon gemaild naar de klant");
    else if (r.reason === "no_email") return;
    else if (r.reason === "reconnect_required") toast.error("Koppel de mailbox info@riory.be opnieuw om te kunnen mailen");
    else if (r.reason === "mailbox_not_connected") toast.error("Koppel eerst de mailbox info@riory.be op de kalenderpagina");
    else toast.error("Mail versturen mislukt");
  }

  async function toggleTimer() {
    // Eén tik tegelijk: een tweede tik terwijl de eerste nog onderweg is, startte vroeger een tweede klok.
    if (timerBusy) return;
    setTimerBusy(true);
    const { error } = running
      ? await supabase.from("time_entries").update({ ended_at: new Date().toISOString() }).eq("id", running.id)
      : await supabase.from("time_entries").insert({ work_order_id: id });
    // 23505 = de klok liep al (bv. gestart op een ander toestel); dan volstaat verversen.
    if (error && error.code !== "23505") toast.error(running ? "Tijd stoppen is niet gelukt. Probeer opnieuw." : "Tijd starten is niet gelukt. Probeer opnieuw.");
    await refresh();
    setTimerBusy(false);
  }

  async function deleteTime(entryId: string) {
    setTimeBusy(true);
    const { data: gone, error } = await supabase.from("time_entries").delete().eq("id", entryId).select("id");
    setTimeBusy(false);
    setTimeToDelete(null);
    if (error || !gone?.length) toast.error("Deze tijdregistratie kon niet verwijderd worden.");
    else toast.success("Tijdregistratie verwijderd");
    refresh();
  }

  async function finishTask(patch: Database["public"]["Tables"]["work_orders"]["Update"]) {
    try {
      await completeTask({
        save: () => update(patch),
        mail: mailNaarKlant,
        afterSaved: async () => {
          if (role === "technician") await navigate({ to: "/kalender", search: {} });
        },
      });
    } catch {
      toast.error("Taak afgerond, maar de werkbonmail kon niet verstuurd worden");
    }
  }

  return (
    <div className="space-y-5">
      {isUrgentOpen(wo) && (
        <div className={`no-print rounded-xl bg-destructive p-4 text-destructive-foreground shadow-sm ${URGENT_RING}`}>
          <p className="animate-pulse text-lg font-black uppercase">⚠ Dringend — vandaag helpen</p>
          <p className="text-sm">Deze opdracht werd als dringend aangeduid. Behandel ze met voorrang.</p>
        </div>
      )}
      <div className="space-y-3 rounded-xl border border-border/90 bg-card p-4 shadow-xs sm:p-5">
        <div className="no-print">
          <Link to="/kalender" className="inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground">
            {isAdmin ? "← Terug naar kalender" : "← Terug naar kalender"}
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-black tracking-tight text-foreground sm:text-3xl">{kind} {werkbonNr(wo.number)}</h1>
          <span className="rounded-md bg-accent px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide text-accent-foreground">{wo.status}</span>
          {isAdmin && <span className="no-print text-sm text-muted-foreground">{requestedOn(wo)}</span>}
          {wo.first_customer && <FirstCustomerLabel />}
          {!locked && wo.reopened_at && <span className="rounded-md bg-destructive px-2.5 py-0.5 text-xs font-bold text-destructive-foreground">Heropend — opnieuw laten aftekenen</span>}
          <div className="no-print ml-auto flex flex-wrap gap-2">
            {(role === 'admin' || role === 'technician') && wo.status === 'afgetekend' && <WorkOrderPreview workOrderId={id} />}
            <Button variant="outline" size="sm" onClick={() => window.print()}>Afdrukken</Button>
            {isAdmin && locked && <DocumentReport id={id} type="werkbon" />}
            {locked && wo.email && (
              <Button variant="outline" size="sm" onClick={mailNaarKlant}>Mail naar klant</Button>
            )}
            {isAdmin && locked && (
            <Button variant="outline" onClick={() => confirm("Je kunt deze werkbon als admin gewoon aanpassen zonder heropenen.\n\nToch heropenen? Dan wordt de handtekening definitief gewist en moet de klant opnieuw aftekenen.") && update({ status: wo.technician_id ? "toegewezen" : "nieuw", signature: null, signed_name: null, signed_at: null })}>
              Heropenen (wist handtekening)
            </Button>
          )}
          {role === "technician" && locked && !wo.paid_at && (
            <Button variant="outline" onClick={async () => {
              if (!confirm("Bon heropenen om iets aan te vullen? De klant moet daarna opnieuw aftekenen.")) return;
              const { error } = await supabase.rpc("tech_reopen_work_order", { _id: id });
              if (error) { toast.error(error.message); return; }
              toast.success("Bon heropend");
              refresh(); qc.invalidateQueries({ queryKey: ["work_orders"] });
            }}>Heropenen</Button>
          )}
          {isAdmin && !locked && (
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  const q = await makeQuote({ data: { workOrderId: id } });
                  refresh();
                  qc.invalidateQueries({ queryKey: ["quotes"] });
                  toast.success(`Offerte ${q.number} aangemaakt — vul ze verder aan`);
                  navigate({ to: "/offertes", search: { bewerk: q.id } });
                } catch (e) { toast.error(e instanceof Error ? e.message : "Offerte maken mislukt"); }
              }}
            >
              Omzetten naar offerte
            </Button>
          )}
          {isAdmin && locked && (
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  const q = await makeBestek({ data: { workOrderId: id } });
                  qc.invalidateQueries({ queryKey: ["quotes"] });
                  toast.success(`Bestek ${q.number} aangemaakt — vul het verder aan`);
                  navigate({ to: "/offertes", search: { bewerk: q.id } });
                } catch (e) { toast.error(e instanceof Error ? e.message : "Bestek maken mislukt"); }
              }}
            >
              Bestek voor verzekering maken
            </Button>
          )}
          {isAdmin && (
            <Button
              variant="destructive"
              onClick={async () => {
                if (!confirm(`${kind} ${werkbonNr(wo.number)} definitief verwijderen?`)) return;
                const { error } = await supabase.from("work_orders").delete().eq("id", id);
                if (error) { toast.error(error.message); return; }
                qc.invalidateQueries({ queryKey: ["work_orders"] });
                toast.success("Verwijderd");
                navigate({ to: "/kalender" });
              }}
            >
              Verwijderen
            </Button>
          )}
          </div>
        </div>
      </div>

      <Tabs defaultValue="werkbon">
      {isAdmin && locked && <TabsList className="h-auto flex-wrap"><TabsTrigger value="werkbon">Werkbon</TabsTrigger><TabsTrigger value="verzekering">Verzekeringsverslag</TabsTrigger></TabsList>}
      {isAdmin && locked && <TabsContent value="verzekering"><InsuranceReportPanel key={id} id={id} notes={wo.work_notes} initialText={wo.insurance_report_text} email={wo.email} /></TabsContent>}
      <TabsContent value="werkbon" className="space-y-6">
      {(isAdmin || role === "technician") && !locked && <OnderwegWhatsApp workOrderId={id} />}

      <section className="grid gap-4 rounded-md border-2 border-primary bg-card p-4 sm:grid-cols-[1fr_10rem]">
        <div className="min-w-0 space-y-1">
          <Label>Activiteit</Label>
          <SearchableSelect
            className="h-10 w-full rounded-md border bg-background px-2 text-lg font-bold"
            value={wo.activity_id ?? ""}
            disabled={infoLocked}
            onChange={(e) => update({ activity_id: e.target.value || null })}
          >
            <option value="">{acts.length ? "— Kies activiteit —" : "Nog geen activiteiten (zie Tarieven)"}</option>
            {acts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}{perms.showPrices && (a.hourly_rate === null ? " — geen tarief" : ` — ${money(Number(a.hourly_rate))}/u`)}
              </option>
            ))}
          </SearchableSelect>
        </div>
        <div className="min-w-0 space-y-1">
          <Label>Btw-tarief</Label>
          <SearchableSelect
            className="h-10 w-full rounded-md border bg-background px-2 text-lg font-bold"
            value={String(Number(wo.vat_rate))}
            disabled={infoLocked}
            onChange={(e) => update({ vat_rate: Number(e.target.value) })}
          >
            {VAT_RATES.map((r) => (
              <option key={r} value={r}>
                {r}%
              </option>
            ))}
          </SearchableSelect>
        </div>
      </section>

      <div className="relative pt-12"><TaskActions id={id} address={destinationAddress(wo)} phone={perms.showContact ? wo.phone : null} contactPhone={wo.site_contact_phone} contactName={wo.site_contact_name} runningEntryId={running?.id ?? null} showTimer={false} manualTime={!!techs.find((t) => t.id === wo.technician_id)?.manual_time_entry} noAnswerAt={wo.no_answer_at} /></div>

      <section className="grid gap-4 rounded-xl border border-border/90 bg-card p-4 shadow-xs sm:grid-cols-2 sm:p-5">
        <div className="min-w-0 space-y-2">
          <Field label="Klant" value={wo.customer_name} disabled={infoLocked} onSave={(v) => update({ customer_name: v })} />
          {isAdmin && <ReassignCustomer wo={{ ...wo, vat_rate: Number(wo.vat_rate) }} onDone={() => {
            refresh();
            qc.invalidateQueries({ queryKey: ["invoices"] });
            qc.invalidateQueries({ queryKey: ["quotes"] });
            qc.invalidateQueries({ queryKey: ["customer_projects"] });
          }} />}
        </div>
        <Field label="Project" value={wo.project_name ?? ""} disabled={infoLocked} onSave={(v) => update({ project_name: v.trim() || null })} />
        {(isAdmin || perms.showContact) && <Field label="Btw-nummer klant" value={wo.vat_number ?? ""} disabled={infoLocked} onSave={(v) => update(workOrderVatNumberPatch(v, Number(wo.vat_rate), { postalCode: wo.postal_code, vrijBeroep: data?.vrijBeroep }))} />}
        {isAdmin ? (
          <>
            <div className="grid grid-cols-[1fr_6rem] gap-3">
              <Field label="Straat" value={wo.street ?? (wo.house_number || wo.city ? "" : wo.address ?? "")} onSave={(v) => saveAddr({ street: v })} />
              <Field label="Nr." value={wo.house_number ?? ""} onSave={(v) => saveAddr({ house_number: v })} />
            </div>
            <div className="grid grid-cols-[6rem_1fr] gap-3">
              <Field label="Postcode" value={wo.postal_code ?? ""} onSave={(v) => saveAddr({ postal_code: v })} />
              <Field label="Plaats" value={wo.city ?? ""} onSave={(v) => saveAddr({ city: v })} />
            </div>
            <SiteAddressFields
              value={wo}
              saveOnBlur
              contacts={data?.contacts}
              onSaveContact={wo.customer_id ? async (c) => {
                const { error } = await supabase.from("customers").update({ contacts: upsertContact(data?.contacts ?? [], c) }).eq("id", wo.customer_id!);
                if (error) toast.error(error.message); else { toast.success(`${c.name || c.phone} bewaard bij de klant`); qc.invalidateQueries(); }
              } : undefined}
              onChange={(patch) => update("site_contact_name" in patch || "site_contact_phone" in patch ? patch : { ...patch, distance_km: null })}
            />
          </>
        ) : (
          <ReadOnlyAddress wo={wo} />
        )}
        {perms.showContact && <Field label="Telefoon" value={wo.phone ?? ""} disabled={infoLocked} onSave={(v) => update({ phone: v })} />}
        {perms.showContact && <Field label="E-mail" value={wo.email ?? ""} disabled={infoLocked} onSave={(v) => update({ email: v })} />}
        {perms.showContact && <Field label="E-mail facturatie" value={wo.billing_email ?? ""} disabled={infoLocked} onSave={(v) => update({ billing_email: v.trim() || null })} />}
        <div className="space-y-1 sm:col-span-2">
          <Label>Omschrijving</Label>
          {isAdmin ? (
            <Textarea
              defaultValue={wo.description ?? ""}
              disabled={infoLocked}
              onBlur={(e) => e.target.value !== (wo.description ?? "") && update({ description: e.target.value })}
            />
          ) : (
            <p className="whitespace-pre-wrap break-words text-base leading-relaxed [overflow-wrap:anywhere]">{wo.description || "Geen omschrijving"}</p>
          )}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Uitgevoerde werken (door de ploeg)</Label>
          <Textarea
            key={wo.work_notes ?? ""}
            rows={4}
            placeholder="Beschrijf hier wat er gedaan werd…"
            defaultValue={wo.work_notes ?? ""}
            disabled={matLocked}
            onBlur={(e) => e.target.value !== (wo.work_notes ?? "") && update({ work_notes: e.target.value.trim() || null })}
          />
        </div>
        <div className="space-y-1">
          <Label>Ploeg</Label>
          <SearchableSelect
            className="h-9 w-full rounded-md border bg-background px-2"
            value={wo.technician_id ?? ""}
            disabled={infoLocked}
            onChange={(e) =>
              update({ technician_id: e.target.value || null, status: e.target.value ? "toegewezen" : "nieuw" })
            }
          >
            <option value="">— Niet toegewezen —</option>
            {techs.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </SearchableSelect>
        </div>
        {wo.source_subject && (
          <div className="text-sm text-muted-foreground sm:self-end">Mail: “{wo.source_subject}”</div>
        )}
      </section>

      <label className="flex cursor-pointer items-center gap-3 rounded-md border-2 border-primary bg-card p-4 text-lg font-bold">
        <input
          type="checkbox"
          className="h-6 w-6 accent-[var(--primary)]"
          checked={wo.warranty}
          disabled={!isAdmin && (locked || !!wo.paid_at)}
          onChange={(e) => update({ warranty: e.target.checked })}
        />
        Onder garantie
        <span className="text-sm font-normal text-muted-foreground">(eerste uur en kilometers niet aangerekend)</span>
      </label>

      <section className="rounded-xl border border-border/90 bg-card p-4 shadow-xs sm:p-5">
        <h2 className="mb-3 text-base font-bold uppercase tracking-wider text-muted-foreground">Tijd</h2>
        <div className="flex flex-wrap items-center gap-4">
          <div className="font-mono text-4xl font-semibold tabular-nums">{formatDuration(total)}</div>
          {!locked && (
            <Button size="lg" variant={running ? "destructive" : "default"} disabled={timerBusy} onClick={toggleTimer} className="min-h-12 min-w-36 text-lg font-semibold">
              {running ? "■ Stop" : "▶ Start"}
            </Button>
          )}
        </div>
        {times.length > 0 && !isAdmin && (
          <ul className="mt-3 space-y-1 font-mono text-sm text-muted-foreground">
            {times.map((t) => (
              <li key={t.id}>
                {new Date(t.started_at).toLocaleString("nl-BE")} →{" "}
                {t.ended_at ? new Date(t.ended_at).toLocaleTimeString("nl-BE") : "bezig"} (
                {formatDuration(totalSeconds([t], now))})
              </li>
            ))}
          </ul>
        )}
        {isAdmin && (
          <div className="mt-3 space-y-2">
            {times.map((t) => (
              <div key={t.id + t.started_at + (t.ended_at ?? "")} className="flex flex-wrap items-center gap-2 font-mono text-sm">
                <Input
                  type="datetime-local"
                  className="w-56"
                  defaultValue={toLocalInput(t.started_at)}
                  onBlur={async (e) => {
                    if (!e.target.value || e.target.value === toLocalInput(t.started_at)) return;
                    const { error } = await supabase.from("time_entries").update({ started_at: new Date(e.target.value).toISOString() }).eq("id", t.id);
                    if (error) toast.error(error.message);
                    refresh();
                  }}
                />
                →
                <Input
                  type="datetime-local"
                  className="w-56"
                  defaultValue={t.ended_at ? toLocalInput(t.ended_at) : ""}
                  onBlur={async (e) => {
                    if (!e.target.value || (t.ended_at && e.target.value === toLocalInput(t.ended_at))) return;
                    const { error } = await supabase.from("time_entries").update({ ended_at: new Date(e.target.value).toISOString() }).eq("id", t.id);
                    if (error) toast.error(error.message);
                    refresh();
                  }}
                />
                <span className="text-muted-foreground">({formatDuration(totalSeconds([t], now))})</span>
                {timeToDelete === t.id ? (
                  <span className="flex flex-wrap items-center gap-2 font-sans">
                    <Button size="sm" variant="destructive" className="min-h-11 sm:min-h-8" disabled={timeBusy} onClick={() => deleteTime(t.id)}>
                      Ja, verwijderen
                    </Button>
                    <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" disabled={timeBusy} onClick={() => setTimeToDelete(null)}>
                      Annuleren
                    </Button>
                  </span>
                ) : (
                  <Button size="sm" variant="outline" className="min-h-11 font-sans text-destructive sm:min-h-8" onClick={() => setTimeToDelete(t.id)}>
                    Verwijderen
                  </Button>
                )}
              </div>
            ))}
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                const end = new Date();
                const start = new Date(end.getTime() - 3600_000);
                const { error } = await supabase.from("time_entries").insert({ work_order_id: id, started_at: start.toISOString(), ended_at: end.toISOString() });
                if (error) toast.error(error.message);
                refresh();
              }}
            >
              + Tijd toevoegen
            </Button>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-border/90 bg-card p-4 shadow-xs sm:p-5">
        <h2 className="mb-3 text-base font-bold uppercase tracking-wider text-muted-foreground">Materialen</h2>
        <ul className="mb-3 divide-y">
          {mats.length === 0 && <li className="py-2 text-muted-foreground">Nog geen materialen.</li>}
          {mats.map((m) => (
            <li key={m.id} className="flex items-center gap-3 py-2">
              <span className="w-20 font-mono">
                {m.quantity} {m.unit}
              </span>
              <span className="flex-1">{m.name}</span>
              <span className="font-mono text-sm">{money(Number(m.quantity) * Number(m.unit_price))}</span>
              {!matLocked && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    const { error } = restricted
                      ? await supabase.rpc("crew_remove_material", { _id: m.id })
                      : await supabase.from("materials").delete().eq("id", m.id);
                    if (error) toast.error(error.message);
                    refresh();
                  }}
                >
                  ✕
                </Button>
              )}
            </li>
          ))}
        </ul>
        {!matLocked && (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              const p = prods.find((x) => x.id === mat.productId);
              if (!p) {
                toast.warning("Kies eerst een product.");
                return;
              }
              const { error } = restricted
                ? await supabase.rpc("crew_add_material", { _work_order: id, _product: p.id, _quantity: Number(mat.quantity) || 1 })
                : await supabase
                    .from("materials")
                    .insert({ work_order_id: id, product_id: p.id, name: p.name, quantity: Number(mat.quantity) || 1, unit: p.unit, unit_price: Number(p.price) });
              if (error) {
                toast.error(error.message);
                return;
              }
              setMat({ productId: "", quantity: "1" });
              refresh();
            }}
          >
            {prods.length === 0 ? (
              <p className="flex-1 py-2 text-sm text-muted-foreground">
                {isAdmin ? "Nog geen producten aangemaakt. Voeg ze toe via Producten." : "Er zijn nog geen producten aan deze ploeg toegewezen."}
              </p>
            ) : (
              <>
                <SearchSelect
                  className="min-w-0 flex-1 basis-full sm:basis-auto"
                  placeholder="Kies product…"
                  searchPlaceholder="Zoek product of alias…"
                  value={mat.productId}
                  onChange={(productId) => setMat({ ...mat, productId })}
                  options={materialChoices(prods, perms.showPrices)}
                />
                <Input className="w-20" type="number" step="any" min="0" value={mat.quantity} onChange={(e) => setMat({ ...mat, quantity: e.target.value })} aria-label="Aantal" />
                <Button>Toevoegen</Button>
              </>
            )}
          </form>
        )}
      </section>


      <WorkOrderPhotos workOrderId={id} locked={matLocked} />
      <WorkOrderGroundPlans workOrderId={id} customerId={wo.customer_id ?? null} projectId={wo.project_id ?? null} locked={matLocked} />
      {isAdmin && <WorkOrderVideos workOrderId={id} customerId={wo.customer_id ?? null} hasEmail={!!wo.email} />}
      {isAdmin && !locked && <AppointmentPanel id={id} external={!!techs.find(t=>t.id===wo.technician_id)?.external_planning} scheduled={!!wo.scheduled_date} />}

      {!locked && <section className="no-print space-y-3 border-t pt-4">
        <h2 className="text-lg font-black uppercase">Afronden</h2>
        <div className="flex flex-wrap gap-2">
          {basePerms.canPayment && <Button size="lg" variant={completionChoice === "afrekenen" ? "default" : "outline"} aria-pressed={completionChoice === "afrekenen"} onClick={() => chooseCompletion("afrekenen")}>Betalen</Button>}
          <Button size="lg" variant={completionChoice === "aftekenen" ? "default" : "outline"} aria-pressed={completionChoice === "aftekenen"} onClick={() => chooseCompletion("aftekenen")}>Aftekenen</Button>
          {completionChoice && <Button size="lg" variant="ghost" onClick={() => chooseCompletion(null)}>Annuleren</Button>}
        </div>
      </section>}

      {(perms.showPrices || perms.canPayment) && <section className="rounded-xl border border-border/90 bg-card p-4 shadow-xs sm:p-5">
        <h2 className="mb-3 text-base font-bold uppercase tracking-wider text-muted-foreground">Afrekening</h2>
        {perms.showPrices && <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 font-mono text-sm">
          <dt>
            {wo.no_intervention ? <>Forfait niet gestarte interventie</> : <>Arbeid: {billableHours(total).toLocaleString("nl-BE")} u{wo.warranty && " − 1 u garantie"} × {activity?.hourly_rate === null ? "geen tarief" : euro(Number(activity?.hourly_rate ?? 0))}</>}
            {!activity && <span className="text-destructive"> (kies activiteit)</span>}
          </dt>
          <dd className="text-right">{euro(totals.labour)}</dd>
          <dt>
            Kilometers:{" "}
            {wo.distance_km == null
              ? woAddr
                ? kmBusy ? "berekenen…" : wo.paid_at ? "niet aangerekend" : "adres niet gevonden"
                : "geen adres"
              : `${Number(wo.distance_km).toLocaleString("nl-BE")} km heen en terug × ${euro(Number(settings?.km_rate ?? 0))}${wo.warranty ? " (garantie: gratis)" : ""}`}
          </dt>
          <dd className="text-right">{euro(totals.km)}</dd>
          <dt>Materialen</dt>
          <dd className="text-right">{euro(totals.materials)}</dd>
          <dt className="border-t pt-1">Totaal excl. btw</dt>
          <dd className="border-t pt-1 text-right">{euro(totals.net)}</dd>
          <dt>Btw {Number(wo.vat_rate)}%</dt>
          <dd className="text-right">{euro(totals.vat)}</dd>
          <dt className="text-lg font-black">Te betalen</dt>
          <dd className="text-right text-lg font-black">{euro(totals.total)}</dd>
        </dl>}
        {perms.showPrices && <p className="mt-2 text-xs text-muted-foreground">Eerste uur volledig, daarna per begonnen kwartier.</p>}
        {isAdmin && (
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <Field
              label="Kilometers (heen en terug)"
              value={wo.distance_km == null ? "" : String(wo.distance_km)}
              onSave={(v) => update({ distance_km: v.trim() === "" ? null : Number(v.replace(",", ".")) })}
            />
            {wo.paid_at && (
              <>
                <Field
                  label="Werkelijk ontvangen (€)"
                  value={String(wo.paid_amount ?? "")}
                  onSave={(v) => { const r = receivedPayment(v, totals.total); if (r.error) return void toast.error(r.error); update({ paid_amount: r.amount }); }}
                />
                <Field
                  label="Referentie terminalbon (optioneel)"
                  value={wo.paid_terminal_ref ?? ""}
                  onSave={(v) => update({ paid_terminal_ref: v.trim() || null })}
                />
                <div className="space-y-1">
                  <Label>Betaalwijze</Label>
                  <SearchableSelect
                    className="h-9 w-full rounded-md border bg-background px-2"
                    value={wo.paid_method ?? ""}
                    onChange={(e) => update({ paid_method: e.target.value })}
                  >
                    {["cash", "Bancontact", "overschrijving"].map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </SearchableSelect>
                </div>
              </>
            )}
          </div>
        )}
        <div className="mt-4 space-y-2">
          {isAdmin && wo.paid_at && <Button variant="destructive" disabled={removingPayment} onClick={async()=>{
            if(!confirm(`Betaling van ${euro(Number(wo.paid_amount))} verwijderen? Deze werkbon blijft afgesloten; de handtekening en werkgegevens blijven behouden. Eventuele factuurbetalingen blijven ongewijzigd.`))return;
            setRemovingPayment(true);
            try {await removePayment({data:{id}});refresh();qc.invalidateQueries({queryKey:['invoices']});toast.success('Betaling verwijderd; werkbon staat niet meer als betaald');}
            catch(e){toast.error(e instanceof Error?e.message:'Betaling verwijderen mislukt');}
            finally{setRemovingPayment(false);}
          }}>{removingPayment?'Verwijderen…':'Betaling verwijderen'}</Button>}
          {!perms.canPayment ? null : wo.paid_at ? (
            <p className="rounded bg-accent p-3 font-bold text-accent-foreground">
              Werkelijk ontvangen: {euro(Number(wo.paid_amount))} via {wo.paid_method} op {new Date(wo.paid_at).toLocaleString("nl-BE")}
              {wo.paid_terminal_ref ? ` · terminalbon ${wo.paid_terminal_ref}` : ""}
              {perms.showPrices && Math.abs(Number(wo.paid_amount) - totals.total) > 0.005 && (
                <span className="mt-1 block text-sm font-semibold">Werkbontotaal {euro(totals.total)} · {paymentDifferenceText(Math.round((totals.total - Number(wo.paid_amount)) * 100) / 100, euro)}. Dit verschil blijft staan en wordt niet gelijkgezet.</span>
              )}
              {isAdmin && wo.paid_method !== "cash" && <span className="mt-1 block text-xs font-normal">Betaald op de werkbon is nog niet afgeletterd: dat gebeurt op Bank met de echte ontvangst.</span>}
            </p>
          ) : !locked ? (
            <>
              <Label>Direct afrekenen met de klant</Label>
              <div className="flex flex-wrap gap-2">
                {["cash", "Bancontact", "overschrijving"].map((m) => (
                  <Button
                    key={m}
                    variant="outline"
                    disabled={!!running || kmBusy}
                    onClick={() => { setPayAmount(totals.total.toFixed(2).replace(".", ",")); setPayRef(""); setPayAsk(m); }}
                  >
                    Betaald met {m}
                  </Button>
                ))}
                {!!techs.find((t) => t.id === wo.technician_id)?.ccv_terminal_id && (
                  <Button
                    disabled={!!running || kmBusy}
                    onClick={async () => {
                      try { await startCcv({ data: { workOrderId: id } }); }
                      catch (e) { toast.error(e instanceof Error ? e.message : "CCV-betaling starten mislukt"); }
                    }}
                  >
                    Afrekenen via CCV ({euro(totals.total)})
                  </Button>
                )}
              </div>
              {running && <p className="text-sm text-muted-foreground">Stop eerst de tijd.</p>}
              {kmBusy && <p className="text-sm text-muted-foreground">Kilometers worden berekend, even geduld…</p>}
              {/* Bevestiging in de app zelf: een browservenster (confirm) wordt in sommige omgevingen stil geweigerd. */}
              <AlertDialog open={!!payAsk} onOpenChange={(open) => { if (!open && !paying) setPayAsk(null); }}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Betaling via {payAsk} noteren</AlertDialogTitle>
                    <AlertDialogDescription>Werkbontotaal {euro(totals.total)}. Vul in wat je werkelijk ontvangen hebt en bevestig. De taak wordt dan afgesloten als werkbon.</AlertDialogDescription>
                  </AlertDialogHeader>
                  {(() => { const r = receivedPayment(payAmount, totals.total); const verschil = r.error ? "" : paymentDifferenceText(r.difference, euro); return (
                    <div className="space-y-3">
                      <div className="space-y-1">
                        <Label htmlFor="pay-amount">{payAsk === "Bancontact" ? "Werkelijk op terminal ontvangen (€)" : "Werkelijk ontvangen (€)"}</Label>
                        <Input id="pay-amount" inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} disabled={paying} />
                        {r.error ? <p className="text-sm text-destructive">{r.error}</p> : verschil ? <p className="rounded border border-warning/30 bg-warning/10 p-2 text-sm font-semibold">Let op: {verschil}. Het verschil blijft zichtbaar en wordt niet weggewerkt.</p> : <p className="text-xs text-muted-foreground">Gelijk aan het werkbontotaal.</p>}
                      </div>
                      {payAsk === "Bancontact" && (
                        <div className="space-y-1">
                          <Label htmlFor="pay-ref">Referentie terminalbon (optioneel)</Label>
                          <Input id="pay-ref" value={payRef} onChange={(e) => setPayRef(e.target.value)} disabled={paying} maxLength={60} />
                        </div>
                      )}
                    </div>
                  ); })()}
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={paying}>Annuleren</AlertDialogCancel>
                    <Button
                      disabled={paying || !payAsk || !!receivedPayment(payAmount, totals.total).error}
                      onClick={async () => {
                        const r = receivedPayment(payAmount, totals.total);
                        if (!payAsk || r.error) return;
                        const at = new Date().toISOString();
                        setPaying(true);
                        try {
                          await finishTask({ paid_method: payAsk, paid_amount: r.amount, paid_at: at, status: "afgetekend", signed_at: at, ...(payAsk === "Bancontact" && payRef.trim() ? { paid_terminal_ref: payRef.trim() } : {}) });
                        } finally {
                          setPaying(false);
                          setPayAsk(null);
                        }
                      }}
                    >
                      {paying ? "Opslaan…" : receivedPayment(payAmount, totals.total).error ? "Ja, ontvangen" : `Ja, ${euro(receivedPayment(payAmount, totals.total).amount)} ontvangen`}
                    </Button>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Niet ter plaatse afgerekend.</p>
          )}
        </div>
      </section>}

      {showSigning && <section className="rounded-md border-2 border-primary bg-card p-4">
        <h2 className="mb-3 text-lg font-black uppercase">Aftekenen</h2>
        {locked ? (
          <div className="space-y-2">
            {wo.signature && <img src={wo.signature} alt="Handtekening klant" className="h-40 rounded border bg-background" />}
            <p>
              {wo.signed_name ? <>Afgetekend door <strong>{wo.signed_name}</strong></> : wo.paid_at ? "Afgesloten na betaling" : "Werkbon afgesloten"} op {wo.signed_at && new Date(wo.signed_at).toLocaleString("nl-BE")}
            </p>
            {isAdmin && <Button size="sm" variant={wo.no_intervention ? "default" : "outline"} aria-pressed={!!wo.no_intervention} onClick={() => update({ no_intervention: !wo.no_intervention })}>{wo.no_intervention ? "✓ Geen interventie mogelijk (ongedaan maken)" : "Geen interventie mogelijk"}</Button>}
          </div>
        ) : !signing ? (
          <div className="flex flex-wrap gap-2">
            <Button size="lg" disabled={!!running} onClick={() => setSigning(true)}>Klant laten aftekenen</Button>
            <Button size="lg" variant="outline" disabled={!!running} onClick={async () => {
              if (!confirm("Niemand aanwezig om af te tekenen. Bon afsluiten zonder handtekening?")) return;
              await finishTask({ signature: null, signed_name: "Niemand aanwezig", signed_at: new Date().toISOString(), status: "afgetekend" });
            }}>Niemand aanwezig</Button>
            <Button size="lg" variant={wo.no_intervention ? "default" : "outline"} aria-pressed={!!wo.no_intervention} onClick={async () => {
              if (!wo.no_intervention && !confirm(`Geen interventie mogelijk? Dan wordt een forfait${perms.showPrices ? ` van ${euro(Number(activity?.no_intervention_fee ?? 80))}` : ""} aangerekend in plaats van de gewerkte uren.`)) return;
              await update({ no_intervention: !wo.no_intervention });
            }}>{wo.no_intervention ? "✓ Geen interventie mogelijk (ongedaan maken)" : "Geen interventie mogelijk"}</Button>
            {running && <p className="w-full text-sm text-muted-foreground">Stop eerst de tijd.</p>}
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Prijzen zijn verborgen zolang de klant aftekent.</p>
            <SignaturePad onChange={setSignature} />
            <Input placeholder="Naam klant" value={signedName} onChange={(e) => setSignedName(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              <Button
                size="lg"
                disabled={!signature || !signedName || !!running}
                onClick={async () => {
                  await finishTask({ signature, signed_name: signedName, signed_at: new Date().toISOString(), status: "afgetekend" });
                }}
              >
                Aftekenen → werkbon
              </Button>
              <Button size="lg" variant="outline" onClick={() => chooseCompletion(null)}>Annuleren</Button>
            </div>
          </div>
        )}
      </section>}
      </TabsContent>
      </Tabs>
    </div>
  );
}

/**
 * Adres voor de ploeg: volledig en leesbaar, in regels zoals op een envelop,
 * met de contactpersoon ter plaatse en het klantadres als dat afwijkt.
 */
function ReadOnlyAddress({ wo }: { wo: AddressParts & SiteAddressParts & { address?: string | null } }) {
  const lines = destinationLines(wo);
  const klant = formatAddress(wo);
  const bestemming = destinationAddress(wo);
  return (
    <div className="rounded-md border-2 border-primary bg-muted/30 p-3 sm:col-span-2">
      <div className="text-xs font-bold uppercase tracking-wide text-muted-foreground">{destinationLabel(wo)}</div>
      {lines.length ? (
        <div className="break-words text-lg font-bold leading-snug">{lines.map((l) => <div key={l}>{l}</div>)}</div>
      ) : (
        <div className="text-lg font-bold text-muted-foreground">Geen adres ingevuld</div>
      )}
      {!!wo.site_contact_name?.trim() && (
        <div className="mt-2 text-sm">
          Contactpersoon: <span className="font-semibold">{wo.site_contact_name}</span>
          {!!wo.site_contact_phone?.trim() && ` · ${wo.site_contact_phone}`}
        </div>
      )}
      {wo.use_site_address && !!klant && klant !== bestemming && (
        <div className="mt-1 text-sm text-muted-foreground">
          Klantadres: <span className="break-words">{klant}</span>
        </div>
      )}
    </div>
  );
}

function Field({ label, value, disabled, onSave }: { label: string; value: string; disabled?: boolean; onSave: (v: string) => void }) {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      <Input key={value} defaultValue={value} disabled={disabled} onBlur={(e) => e.target.value !== value && onSave(e.target.value)} />
    </div>
  );
}

function toLocalInput(iso: string) {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
