import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

/**
 * Portal API for www.riory.be/klantportaal. The portal UI lives on the official website;
 * this app only serves the data. Browser calls are limited to riory.be origins and every
 * data action requires the customer's own Supabase session token.
 */

const emailField = z
  .string()
  .trim()
  .email()
  .max(254)
  .refine((v) => !v.includes("*"));
const loginInput = z.object({ email: emailField, kind: z.enum(["login", "reset"]).optional() });
const passwordLoginInput = z.object({ email: emailField, password: z.string().min(1).max(200) });
const setPasswordInput = z.object({
  token: z.string().regex(/^[a-zA-Z0-9_-]{32,512}$/),
  password: z.string().min(1).max(200),
});
const exchangeInput = z.object({ token: z.string().regex(/^[a-zA-Z0-9_-]{32,512}$/) });
const documentInput = z.object({
  type: z.enum(["factuur", "werkbon"]),
  // Real documents use UUIDs; "demo-…" ids are the in-memory examples for the test account.
  id: z.union([z.string().uuid(), z.string().regex(/^demo-[a-z-]{2,30}$/)]),
});
const appointmentInput = z.object({
  description: z
    .string()
    .trim()
    .min(5, "Omschrijf kort het probleem of de gewenste werken.")
    .max(2000),
  preferredWindow: z.string().trim().max(120).optional(),
  contactPhone: z.string().trim().max(40).optional(),
  urgent: z.boolean().optional(),
  worksiteDifferent: z.boolean().optional(),
  worksiteStreet: z.string().trim().max(120).optional(),
  worksiteHouseNumber: z.string().trim().max(20).optional(),
  worksitePostalCode: z.string().trim().max(20).optional(),
  worksiteCity: z.string().trim().max(80).optional(),
  projectName: z.string().trim().max(120).optional(),
  projectId: z.string().uuid().optional(),
  siteContactName: z.string().trim().max(80).optional(),
  siteContactPhone: z.string().trim().max(40).optional(),
  saveContact: z.boolean().optional(),
  customerId: z.string().uuid().optional(),
  service: z.string().max(40).optional(),
  photos: z
    .array(z.string().max(2_000_000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/))
    .max(4)
    .optional(),
});
const paymentInput = z.object({
  invoiceId: z.union([z.string().uuid(), z.string().regex(/^demo-[a-z-]{2,30}$/)]),
});
const optText = (max: number) => z.string().trim().max(max).optional();
const profileInput = z.object({
  customerId: z.string().uuid(),
  name: z.string().trim().min(2, "Vul uw naam in.").max(120),
  phone: optText(40),
  street: optText(120),
  house_number: optText(20),
  postal_code: optText(20),
  city: optText(80),
  billing_email: z
    .union([z.literal(""), z.string().trim().email("Ongeldig factuur-e-mailadres.").max(254)])
    .optional(),
});
const invoiceRequestInput = z.object({
  message: z.string().trim().min(3, "Zeg welke factuur u zoekt.").max(1000),
});

const quoteDecisionInput = z.object({
  quoteId: z.string().uuid(),
  decision: z.enum(["akkoord", "geweigerd"]),
  name: z.string().trim().max(120).optional(),
  signature: z.string().max(400_000).optional(),
  options: z.array(z.number().int().min(0).max(499)).max(100).optional(),
  reason: z.string().trim().max(1000).optional(),
});
const cancelInput = z.object({
  workOrderId: z.string().uuid(),
  reason: z.string().trim().max(500).optional(),
});

const problemInput = z
  .object({
    topics: z.array(z.string().trim().min(1).max(80)).max(7).default([]),
    message: z.string().trim().max(2000).default(""),
    page: z.string().trim().max(120).optional(),
    userAgent: z.string().trim().max(300).optional(),
  })
  .refine((v) => v.topics.length > 0 || v.message.length >= 5, {
    message: "Kies wat er misloopt of beschrijf het probleem.",
  });

async function corsHeaders(request: Request): Promise<Record<string, string>> {
  const { portalOriginAllowed } = await import("@/lib/customer-portal");
  const origin = request.headers.get("Origin");
  const base: Record<string, string> = {
    "Cache-Control": "private, no-store",
    Vary: "Origin, Authorization",
  };
  if (!portalOriginAllowed(origin)) return base;
  return {
    ...base,
    "Access-Control-Allow-Origin": origin!,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Expose-Headers": "Content-Disposition",
    "Access-Control-Max-Age": "600",
  };
}

export const Route = createFileRoute("/api/public/portal/$action")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) =>
        new Response(null, { status: 204, headers: await corsHeaders(request) }),
      POST: async ({ request, params }) => {
        const headers = await corsHeaders(request);
        const reply = (body: unknown, status = 200) => Response.json(body, { status, headers });
        if (!headers["Access-Control-Allow-Origin"]) return reply({ error: "Geen toegang." }, 403);

        let body: unknown;
        try {
          const raw = await request.text();
          // A drawn signature (quote approval) is a PNG data URL; everything else is small.
          const limit =
            params.action === "appointment"
              ? 8_500_000 // up to 4 compressed photos
              : params.action === "quote-decision"
                ? 450_000
                : 8192;
          if (raw.length > limit) return reply({ error: "Aanvraag te groot." }, 413);
          body = raw ? JSON.parse(raw) : {};
        } catch {
          return reply({ error: "Ongeldige aanvraag." }, 400);
        }

        const supabaseAdmin = await (await import("@/lib/tenant.server")).homeTenantDb();
        const portal = await import("@/lib/customer-portal.server");

        if (params.action === "login") {
          const parsed = loginInput.safeParse(body);
          if (!parsed.success) return reply({ error: "Vul een geldig e-mailadres in." }, 400);
          const started = Date.now();
          try {
            const ip =
              request.headers.get("cf-connecting-ip") ??
              request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
              null;
            await portal.requestPortalLoginLink(
              supabaseAdmin,
              parsed.data.email,
              parsed.data.kind ?? "login",
              ip,
            );
          } catch (e) {
            console.error("portal login request", e instanceof Error ? e.message : e);
          }
          // Equal response time for known and unknown addresses, so timing reveals nothing.
          // Long enough to cover creating an account and sending the mail.
          const wait = 4000 - (Date.now() - started);
          if (wait > 0) await new Promise((r) => setTimeout(r, wait));
          return reply({ ok: true });
        }

        if (params.action === "password-login") {
          const parsed = passwordLoginInput.safeParse(body);
          if (!parsed.success) return reply({ error: "Vul uw e-mailadres en wachtwoord in." }, 400);
          const started = Date.now();
          let token: Awaited<ReturnType<typeof portal.portalPasswordLogin>> = null;
          let lockMessage: string | null = null;
          try {
            token = await portal.portalPasswordLogin(
              supabaseAdmin,
              parsed.data.email,
              parsed.data.password,
            );
          } catch (e) {
            lockMessage = e instanceof Error ? e.message : "Inloggen mislukt.";
          }
          // Same response time whether the address exists or not.
          const wait = 1200 - (Date.now() - started);
          if (wait > 0) await new Promise((r) => setTimeout(r, wait));
          if (token) return reply(token);
          if (lockMessage) return reply({ error: lockMessage }, lockMessage.includes("testaccount") ? 503 : 429);
          return reply({ error: "E-mailadres of wachtwoord klopt niet." }, 401);
        }
        if (params.action === "set-password") {
          const parsed = setPasswordInput.safeParse(body);
          if (!parsed.success) return reply({ error: "Ongeldige link." }, 400);
          try {
            const result = await portal.setPortalPassword(
              supabaseAdmin,
              parsed.data.token,
              parsed.data.password,
            );
            if (!result) return reply({ error: "Deze link is verlopen of al gebruikt. Vraag een nieuwe aan." }, 401);
            return reply(result);
          } catch (e) {
            return reply({ error: e instanceof Error ? e.message : "Wachtwoord instellen mislukt." }, 400);
          }
        }
        if (params.action === "exchange") {
          const parsed = exchangeInput.safeParse(body);
          if (!parsed.success) return reply({ error: "Ongeldige inloglink." }, 400);
          try {
            const result = await portal.exchangePortalLoginToken(supabaseAdmin, parsed.data.token);
            if (!result) return reply({ error: "Deze inloglink is verlopen of al gebruikt." }, 401);
            return reply(result);
          } catch (e) {
            return reply({ error: e instanceof Error ? e.message : "Inloggen mislukt." }, 403);
          }
        }

        // Riory admin (www.riory.be/admin): checked against riory.be's own login, never a portal token.
        if (
          params.action === "admin-stats" ||
          params.action === "admin-automations" ||
          params.action === "admin-invites" ||
          params.action === "admin-invite"
        ) {
          const {
            verifyRioryAdmin,
            portalAdminStats,
            savePortalAutomations,
            portalInviteCandidates,
            portalInviteMail,
            sendPortalInvites,
            PORTAL_INVITE_BATCH,
          } = await import("@/lib/customer-portal-extras.server");
          const adminToken = request.headers.get("Authorization")?.match(/^Bearer (\S{20,4096})$/)?.[1];
          if (!adminToken || adminToken.startsWith("rp1.") || !(await verifyRioryAdmin(adminToken)))
            return reply({ error: "Alleen voor beheerders." }, 403);
          if (params.action === "admin-stats") return reply(await portalAdminStats(supabaseAdmin));
          if (params.action === "admin-invites")
            return reply({
              candidates: await portalInviteCandidates(supabaseAdmin),
              batch: PORTAL_INVITE_BATCH,
              preview: {
                klant: portalInviteMail("klant", "klant@voorbeeld.be"),
                werven: portalInviteMail("werven", "syndicus@voorbeeld.be"),
              },
            });
          if (params.action === "admin-invite") {
            const parsed = z
              .object({ emails: z.array(z.string().email()).min(1).max(PORTAL_INVITE_BATCH) })
              .safeParse(body);
            if (!parsed.success) return reply({ error: "Ongeldige selectie." }, 400);
            return reply({ results: await sendPortalInvites(supabaseAdmin, parsed.data.emails) });
          }
          const parsed = z
            .object({
              appointment_reminder: z.boolean(),
              review_request: z.boolean(),
              maintenance_reminder: z.boolean(),
            })
            .safeParse(body);
          if (!parsed.success) return reply({ error: "Ongeldige instelling." }, 400);
          return reply(await savePortalAutomations(supabaseAdmin, parsed.data));
        }

        // Data actions only accept a portal token, never a Supabase session.
        const token = request.headers
          .get("Authorization")
          ?.match(/^Bearer (rp1\.\S{20,4096})$/)?.[1];
        if (!token) return reply({ error: "Niet ingelogd." }, 401);
        const claims = await portal.verifyPortalRequestToken(token);
        if (!claims) return reply({ error: "Sessie verlopen. Log opnieuw in." }, 401);
        const userId = claims.uid;
        const email = claims.email;

        try {
          if (params.action === "password") {
            const parsed = z.object({ password: z.string().min(1).max(200) }).safeParse(body);
            if (!parsed.success) return reply({ error: "Ongeldig wachtwoord." }, 400);
            return reply(
              await portal.setOwnPortalPassword(supabaseAdmin, claims.uid, claims.email, parsed.data.password),
            );
          }
          if (params.action === "overview") {
            return reply(await portal.buildPortalOverview(supabaseAdmin, userId, email));
          }
          if (params.action === "document") {
            const parsed = documentInput.safeParse(body);
            if (!parsed.success) return reply({ error: "Ongeldige aanvraag." }, 400);
            const { pdf, filename } = await portal.buildPortalDocument(
              supabaseAdmin,
              userId,
              email,
              parsed.data,
            );
            return new Response(new Blob([new Uint8Array(pdf)], { type: "application/pdf" }), {
              headers: {
                ...headers,
                "Content-Type": "application/pdf",
                "Content-Disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
              },
            });
          }
          if (params.action === "appointment") {
            const parsed = appointmentInput.safeParse(body);
            if (!parsed.success) {
              return reply(
                { error: parsed.error.issues[0]?.message ?? "Ongeldige aanvraag." },
                400,
              );
            }
            return reply(
              await portal.createPortalAppointment(supabaseAdmin, userId, email, parsed.data),
            );
          }
          if (params.action === "profile") {
            const parsed = profileInput.safeParse(body);
            if (!parsed.success) {
              return reply(
                { error: parsed.error.issues[0]?.message ?? "Ongeldige gegevens." },
                400,
              );
            }
            return reply(
              await portal.updatePortalProfile(supabaseAdmin, userId, email, parsed.data),
            );
          }
          if (params.action === "payment") {
            const parsed = paymentInput.safeParse(body);
            if (!parsed.success) return reply({ error: "Ongeldige factuur." }, 400);
            return reply(await portal.portalInvoicePayment(supabaseAdmin, userId, email, parsed.data.invoiceId));
          }
          if (params.action === "documents") {
            return reply(await portal.portalDocumentVault(supabaseAdmin, userId, email));
          }
          if (params.action === "quote-decision") {
            const parsed = quoteDecisionInput.safeParse(body);
            if (!parsed.success) return reply({ error: "Ongeldige beslissing." }, 400);
            return reply(await portal.decidePortalQuote(supabaseAdmin, userId, email, parsed.data));
          }
          if (params.action === "appointment-cancel") {
            const parsed = cancelInput.safeParse(body);
            if (!parsed.success) return reply({ error: "Ongeldige annulering." }, 400);
            return reply(await portal.cancelPortalAppointment(supabaseAdmin, userId, email, parsed.data));
          }
          if (params.action === "problem") {
            const parsed = problemInput.safeParse(body);
            if (!parsed.success) {
              return reply(
                { error: parsed.error.issues[0]?.message ?? "Ongeldige melding." },
                400,
              );
            }
            return reply(await portal.reportPortalProblem(supabaseAdmin, userId, email, parsed.data));
          }
          if (params.action === "invoice-request") {
            const parsed = invoiceRequestInput.safeParse(body);
            if (!parsed.success) {
              return reply(
                { error: parsed.error.issues[0]?.message ?? "Ongeldige aanvraag." },
                400,
              );
            }
            return reply(
              await portal.requestPortalInvoiceCopy(
                supabaseAdmin,
                userId,
                email,
                parsed.data.message,
              ),
            );
          }
          return reply({ error: "Onbekende actie." }, 404);
        } catch (e) {
          const message = e instanceof Error ? e.message : "Er ging iets mis.";
          const status = /Voorbeeldweergave/.test(message)
            ? 409
            : /toegang|medewerkersaccount/i.test(message)
              ? 403
              : 400;
          return reply({ error: message }, status);
        }
      },
    },
  },
});
