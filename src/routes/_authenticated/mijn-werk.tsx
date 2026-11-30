import { createFileRoute } from "@tanstack/react-router";
import { MyWork } from "@/components/employee-portal/MyWork";

export const Route = createFileRoute("/_authenticated/mijn-werk")({
  head: () => ({
    meta: [
      { title: "Mijn werk — Riory Werkbonnen" },
      { name: "description", content: "Je tikklok, taken, uren en documenten bij Riory." },
      { property: "og:title", content: "Mijn werk — Riory Werkbonnen" },
      { property: "og:description", content: "Je tikklok, taken, uren en documenten bij Riory." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: MyWork,
});
