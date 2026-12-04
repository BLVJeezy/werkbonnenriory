import type { ReactNode } from "react";

export const inputClass =
  "h-11 w-full rounded-md border border-input bg-background px-3 text-base text-foreground focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-ring";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1 text-sm font-semibold text-foreground">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function Panel({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-card p-4 text-card-foreground">
      <div className="mb-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <h2 className="truncate text-lg font-extrabold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Message({ children }: { children: ReactNode }) {
  return <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">{children}</p>;
}

export function CenterCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4 py-10 text-foreground">
      <div className="w-full max-w-md rounded-lg border border-border bg-card p-6 text-card-foreground">
        <h1 className="text-2xl font-black">{title}</h1>
        <div className="mt-3 space-y-4 text-sm">{children}</div>
      </div>
    </div>
  );
}

export function NoAccess() {
  return <Message>U heeft geen toegang tot dit onderdeel.</Message>;
}
