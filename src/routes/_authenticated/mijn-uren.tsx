import { createFileRoute } from "@tanstack/react-router";
import { MyHours } from "@/components/employee-portal/MyHours";

export const Route = createFileRoute("/_authenticated/mijn-uren")({
  head: () => ({
    meta: [
      { title: "Mijn uren — Riory Werkbonnen" },
      { name: "description", content: "Je geregistreerde werkuren bij Riory." },
      { property: "og:title", content: "Mijn uren — Riory Werkbonnen" },
      { property: "og:description", content: "Je geregistreerde werkuren bij Riory." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: MyHours,
});
