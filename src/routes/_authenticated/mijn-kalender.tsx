import { createFileRoute } from "@tanstack/react-router";
import { MyCalendar } from "@/components/employee-portal/MyCalendar";

export const Route = createFileRoute("/_authenticated/mijn-kalender")({
  head: () => ({
    meta: [
      { title: "Mijn kalender — Riory Werkbonnen" },
      { name: "description", content: "Je taken, verlof en activiteiten in één kalender." },
      { property: "og:title", content: "Mijn kalender — Riory Werkbonnen" },
      { property: "og:description", content: "Je taken, verlof en activiteiten in één kalender." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: MyCalendar,
});
