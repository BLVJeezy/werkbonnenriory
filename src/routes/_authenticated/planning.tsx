import { createFileRoute } from "@tanstack/react-router";
import { PlanningBoard } from "@/components/employee-portal/PlanningBoard";

export const Route = createFileRoute("/_authenticated/planning")({
  head: () => ({
    meta: [
      { title: "Planning — Riory Werkbonnen" },
      { name: "description", content: "Bestaande taken tijdelijk inplannen en verplaatsen." },
      { property: "og:title", content: "Planning — Riory Werkbonnen" },
      { property: "og:description", content: "Bestaande taken tijdelijk inplannen en verplaatsen." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: PlanningBoard,
});
