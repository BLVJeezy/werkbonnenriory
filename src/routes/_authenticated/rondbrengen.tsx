import { createFileRoute } from "@tanstack/react-router";
import { Rondbrengen } from "@/components/Rondbrengen";

export const Route = createFileRoute("/_authenticated/rondbrengen")({
  head: () => ({
    meta: [
      { title: "Rondbrengen — Riory Werkbonnen" },
      { name: "description", content: "Rondbrenglijsten: adressen afvinken waar je geweest bent." },
      { property: "og:title", content: "Rondbrengen — Riory Werkbonnen" },
      { property: "og:description", content: "Rondbrenglijsten: adressen afvinken waar je geweest bent." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: Rondbrengen,
});
