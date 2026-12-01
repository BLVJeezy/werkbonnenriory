import { createFileRoute } from "@tanstack/react-router";
import { MyNotices } from "@/components/employee-portal/Notices";

export const Route = createFileRoute("/_authenticated/meldingen")({
  head: () => ({
    meta: [
      { title: "Meldingen — Riory Werkbonnen" },
      { name: "description", content: "Je herinneringen uit de personeelsagenda van Riory." },
      { property: "og:title", content: "Meldingen — Riory Werkbonnen" },
      { property: "og:description", content: "Je herinneringen uit de personeelsagenda van Riory." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: MyNotices,
});
