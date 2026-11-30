import { createFileRoute } from "@tanstack/react-router";
import { MyDocuments } from "@/components/employee-portal/MyDocuments";

export const Route = createFileRoute("/_authenticated/mijn-documenten")({
  head: () => ({
    meta: [
      { title: "Mijn documenten — Riory Werkbonnen" },
      { name: "description", content: "Je contract en de documenten die met jou gedeeld zijn." },
      { property: "og:title", content: "Mijn documenten — Riory Werkbonnen" },
      { property: "og:description", content: "Je contract en de documenten die met jou gedeeld zijn." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: MyDocuments,
});
