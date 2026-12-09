// Ingang van het losse bouwdoel van het platformbeheer: een eigen artefact op een eigen adres,
// dicht zonder geldige instellingen. Bevat geen schermen van de bedrijven en niets van de bestaande app.
import { createPlatformTransport } from "@/lib/bedrijven/platform/client";
import { platformConfigFromBuild } from "@/lib/bedrijven/platform/config";
import { mountPlatform } from "./mount";
import "@/styles.css";

const config = platformConfigFromBuild(window.location.origin);
mountPlatform(config.ok ? { state: "ready", transport: createPlatformTransport(config) } : { state: "closed" });
