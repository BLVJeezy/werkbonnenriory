// Ingang van het losse bouwdoel van de bedrijvenomgeving. De laag op /bedrijven is het echte
// routebestand: dicht zonder geldige instellingen, anders de eigen backend met eigen login.
import { Route as Shell } from "@/routes/bedrijven";
import { createBedrijvenRouter, mountBedrijven } from "./router";
import "@/styles.css";

mountBedrijven(createBedrijvenRouter((parent) => Shell.update({ getParentRoute: parent, path: "/bedrijven" } as never)));
