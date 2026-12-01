import { createFileRoute } from "@tanstack/react-router";
import { PayrollPage } from "@/components/payroll/PayrollPage";

export const Route = createFileRoute("/_authenticated/loonbetalingen")({
  head: () => ({
    meta: [
      { title: "Loonbetalingen — Riory Werkbonnen" },
      { name: "description", content: "Opdrachtenlijsten van het sociaal secretariaat, SEPA-bestand per lijst en loonbrieven per medewerker." },
      { property: "og:title", content: "Loonbetalingen — Riory Werkbonnen" },
      { property: "og:description", content: "Opdrachtenlijsten, SEPA-bestand per lijst en loonbrieven per medewerker." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: PayrollPage,
});
