import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { jobAction, myJobs, type Job } from "@/lib/bedrijven/api";
import { addressLine, canOpen, dayLabel, STATUS_LABEL, workOrderLabel } from "@/lib/bedrijven/rules";
import { useCompany, usePilot, useSave } from "./context";
import { inputClass, Message, NoAccess, Panel } from "./parts";

function JobCard({ job }: { job: Job }) {
  const { transport } = usePilot();
  const { company } = useCompany();
  const save = useSave(company.id);
  const [notes, setNotes] = useState(job.work_notes);
  const done = job.status === "afgewerkt";
  const address = addressLine(job);
  return (
    <li className="rounded-md border border-border bg-background p-3" data-testid="mijn-werkbon">
      <p className="font-bold"><span className="font-mono text-sm">{workOrderLabel(company.work_order_prefix, job.number)}</span> · {job.customer_name}</p>
      <p className="text-sm text-muted-foreground">
        {[job.scheduled_date ? dayLabel(job.scheduled_date) : "Nog geen dag", job.activity_name, STATUS_LABEL[job.status]].filter(Boolean).join(" · ")}
      </p>
      {address ? <p className="mt-1 text-sm">{address}</p> : null}
      {job.phone ? <p className="text-sm"><a className="font-semibold text-primary underline" href={`tel:${job.phone}`}>{job.phone}</a></p> : null}
      {job.description ? <p className="mt-2 whitespace-pre-wrap text-sm">{job.description}</p> : null}
      {done ? (
        job.work_notes ? <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">Notitie: {job.work_notes}</p> : null
      ) : (
        <div className="mt-3 space-y-2">
          <label className="block space-y-1 text-sm font-semibold">
            <span>Notitie bij {workOrderLabel(company.work_order_prefix, job.number)}</span>
            <textarea className={`${inputClass} h-20 py-2`} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            {job.status === "gepland" ? <Button variant="outline" onClick={() => save(() => jobAction(transport, company.id, job.id, "start", null), "Gestart")}>Starten</Button> : null}
            <Button variant="outline" onClick={() => save(() => jobAction(transport, company.id, job.id, "note", notes), "Notitie bewaard")}>Notitie bewaren</Button>
            <Button onClick={() => save(() => jobAction(transport, company.id, job.id, "complete", notes), "Werkbon afgewerkt")}>Afwerken</Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Uitvoering: alleen de werkbonnen die aan de ingelogde persoon zijn toegewezen. */
export function MyJobsScreen() {
  const { transport } = usePilot();
  const { company, role } = useCompany();
  const allowed = canOpen(role, "mijn-werk", company);
  const jobs = useQuery({ queryKey: ["bedrijven", company.id, "mijn-werk"], queryFn: () => myJobs(transport, company.id), enabled: allowed });
  if (!allowed) return <NoAccess />;
  const open = (jobs.data ?? []).filter((j) => j.status !== "afgewerkt");
  const done = (jobs.data ?? []).filter((j) => j.status === "afgewerkt");
  return (
    <>
      <Panel title="Mijn werk">
        {jobs.isPending ? <Message>Laden…</Message> : jobs.isError ? <Message>Uw werk kon niet geladen worden.</Message> : open.length ? (
          <ul className="space-y-2">{open.map((j) => <JobCard key={`${j.id}-${j.work_notes}-${j.status}`} job={j} />)}</ul>
        ) : <Message>Er is niets aan u toegewezen.</Message>}
      </Panel>
      {done.length ? (
        <Panel title="Afgewerkt"><ul className="space-y-2">{done.map((j) => <JobCard key={j.id} job={j} />)}</ul></Panel>
      ) : null}
    </>
  );
}
