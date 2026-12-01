import { createFileRoute } from "@tanstack/react-router";
import { PayrollBookingPage } from "@/components/payroll-booking/PayrollBookingPage";

export const Route = createFileRoute("/_authenticated/loonfacturen")({
  head: () => ({
    meta: [
      { title: "Loonfacturen boeken — Riory Werkbonnen" },
      { name: "description", content: "Loonfacturen van het sociaal secretariaat boeken in het Divers dagboek en het Aankoopdagboek." },
      { property: "og:title", content: "Loonfacturen boeken — Riory Werkbonnen" },
      { property: "og:description", content: "Loonfacturen van het sociaal secretariaat boeken op basis van de originele boekhoudbijlage." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: PayrollBookingPage,
});
