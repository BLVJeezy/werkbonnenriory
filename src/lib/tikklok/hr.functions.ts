import { brusselsMidnight } from "@/lib/employee-portal";
import { checkClock, SUSPECT_CODES, type ReportWarning } from "@/lib/tikklok/clock-checks";
import { loadClockEntries, loadHourRecords } from "@/lib/tikklok/clock-entries.server";
import { hourFacts, type HourRecords } from "@/lib/tikklok/hour-facts";
import { assertReliable, overtimeLedger, weekLedger } from "@/lib/tikklok/overtime-weeks";
import { addDays, brusselsDay, regimeForWeek, SCHEDULE_KEYS, toRegime, weekStartOf } from "@/lib/tikklok/overtime-rules";
import { paidHolidayDates } from "@/lib/tikklok/paid-holidays";
import { createServerFn } from "@tanstack/react-start";
import { compare } from "bcryptjs";
import { requireApprovedDevice } from "@/lib/tikklok/device-access.server";

const MAX_FILE_BYTES = 8 * 1024 * 1024;

export const EMPLOYEE_DOCUMENT_TYPES = [
  { value: "contract", label: "Contract" },
  { value: "id_card", label: "Identiteitskaart" },
  { value: "passport", label: "Paspoort" },
  { value: "drivers_license", label: "Rijbewijs" },
  { value: "diploma", label: "Diploma" },
  { value: "medical", label: "Medisch attest" },
  { value: "sick_note", label: "Ziektebriefje" },
  { value: "other", label: "Overig" },
] as const;

const UPLOADABLE_TYPES = new Set(EMPLOYEE_DOCUMENT_TYPES.map((t) => t.value));

const pinValidator = (data: { pin: string; deviceToken: string }) => {
  const pin = (data?.pin ?? "").trim();
  if (!/^\d{4,8}$/.test(pin)) throw new Error("Ongeldige PIN");
  const deviceToken = (data?.deviceToken ?? "").trim();
  if (!/^[A-Za-z0-9_-]{40,100}$/.test(deviceToken)) throw new Error("Dit toestel is niet goedgekeurd");
  return { pin, deviceToken };
};

/** Verifies the PIN and makes sure the person is a payrolled employee (no contractor). */
async function requireStaffEmployee(pin: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: employees, error } = await supabaseAdmin
    .from("tk_employees")
    .select("id, name, pin")
    .eq("active", true);
  if (error) throw new Error("Databasefout");
  let employee: { id: string; name: string } | undefined;
  for (const candidate of employees ?? []) {
    if (await compare(pin, candidate.pin)) {
      employee = { id: candidate.id, name: candidate.name };
      break;
    }
  }
  if (!employee) throw new Error("PIN niet herkend");

  const { data: profile } = await supabaseAdmin
    .from("tk_employee_profiles")
    .select(
      "is_contractor, job_title, department, contract_type, employment_start_date, weekly_hours, daily_schedule, overtime_calculation_mode, employment_status, email, phone",
    )
    .eq("employee_id", employee.id)
    .maybeSingle();

  if (profile?.is_contractor) {
    throw new Error("Het personeelsdossier is enkel beschikbaar voor vaste medewerkers, niet voor onderaanneming.");
  }

  return { employee, profile, supabaseAdmin };
}

export const getMyHrFile = createServerFn({ method: "POST" })
  .inputValidator(pinValidator)
  .handler(async ({ data }) => {
    await requireApprovedDevice(data.deviceToken);
    const { employee, profile, supabaseAdmin } = await requireStaffEmployee(data.pin);

    const { data: docs, error } = await supabaseAdmin
      .from("tk_employee_documents")
      .select("id, title, document_type, file_name, mime_type, file_size, expires_on, storage_path, created_at")
      .eq("employee_id", employee.id)
      .order("created_at", { ascending: false });
    if (error) throw new Error("Kon documenten niet ophalen");

    // A PIN must not become a backdoor to internal HR files: the same explicit document shares
    // apply on a shared approved device. No contents or long-lived URLs for internal items.
    const { data: shares, error: shareError } = await (supabaseAdmin as unknown as {
      from: (name: string) => { select: (columns: string) => { in: (column: string, ids: string[]) => PromiseLike<{ data: { document_id: string }[] | null; error: unknown }> } };
    }).from("tk_employee_document_shares").select("document_id").in("document_id", (docs ?? []).map(doc => doc.id));
    if (shareError) throw new Error("Delen van personeelsdocumenten is nog niet geactiveerd");
    const sharedIds = new Set((shares ?? []).map(s => s.document_id));
    // Metadata only: a file link is signed on request by getMyDocumentDownload.
    const documents = (docs ?? []).filter(doc => sharedIds.has(doc.id)).map(({ storage_path: _omit, ...document }) => document);

    const { data: contracts } = await supabaseAdmin
      .from("tk_employment_contracts")
      .select(
        "id, contract_type, status, job_title, starts_on, ends_on, body, employer_signed_name, employer_signed_at, employer_signature_image, employee_signed_name, employee_signed_at, employee_signature_image, created_at",
      )
      .eq("employee_id", employee.id)
      .in("status", ["awaiting_signature", "signed"])
      .order("created_at", { ascending: false });

    return {
      name: employee.name,
      contracts: contracts ?? [],
      profile: profile
        ? {
            job_title: profile.job_title,
            department: profile.department,
            contract_type: profile.contract_type,
            employment_start_date: profile.employment_start_date,
            weekly_hours: profile.weekly_hours,
            employment_status: profile.employment_status,
            email: profile.email,
            phone: profile.phone,
          }
        : null,
      documents,
    };
  });

export const uploadMyDocument = createServerFn({ method: "POST" })
  .inputValidator(
    (data: {
      pin: string;
      deviceToken: string;
      documentType: string;
      title: string;
      fileName: string;
      mimeType: string;
      contentBase64: string;
      expiresOn?: string | null;
    }) => {
      const base = pinValidator(data);
      const documentType = (data.documentType ?? "other").trim();
      if (!UPLOADABLE_TYPES.has(documentType as never)) throw new Error("Ongeldig documenttype");
      const title = (data.title ?? "").trim().slice(0, 150);
      const fileName = (data.fileName ?? "").trim().slice(0, 200);
      if (!title || !fileName) throw new Error("Titel en bestandsnaam zijn verplicht");
      const contentBase64 = (data.contentBase64 ?? "").replace(/^data:[^;]+;base64,/, "");
      if (!contentBase64) throw new Error("Bestand ontbreekt");
      if (contentBase64.length * 0.75 > MAX_FILE_BYTES) throw new Error("Bestand is groter dan 8 MB");
      const expiresOn = data.expiresOn && /^\d{4}-\d{2}-\d{2}$/.test(data.expiresOn) ? data.expiresOn : null;
      return {
        ...base,
        documentType,
        title,
        fileName,
        mimeType: (data.mimeType || "application/octet-stream").slice(0, 120),
        contentBase64,
        expiresOn,
      };
    },
  )
  .handler(async ({ data }) => {
    await requireApprovedDevice(data.deviceToken);
    const { employee, supabaseAdmin } = await requireStaffEmployee(data.pin);

    const bytes = Buffer.from(data.contentBase64, "base64");
    if (bytes.byteLength === 0) throw new Error("Bestand is leeg");
    if (bytes.byteLength > MAX_FILE_BYTES) throw new Error("Bestand is groter dan 8 MB");
    // Het type komt uit de inhoud van het bestand zelf, niet uit wat het toestel meldt.
    const { sniffDocumentType } = await import("@/lib/tikklok/document-type");
    const mimeType = sniffDocumentType(bytes);
    if (!mimeType) throw new Error("Alleen een foto (JPEG, PNG, WebP, HEIC) of een pdf kan worden opgeladen");

    const safeName = data.fileName.replace(/[^A-Za-z0-9._-]/g, "_");
    const path = `${employee.id}/${Date.now()}-${safeName}`;

    const { error: uploadError } = await supabaseAdmin.storage
      .from("tikklok-documents")
      .upload(path, bytes, { contentType: mimeType, upsert: false });
    if (uploadError) throw new Error("Uploaden mislukt");

    const { error } = await supabaseAdmin.from("tk_employee_documents").insert({
      employee_id: employee.id,
      title: data.title,
      document_type: data.documentType,
      storage_path: path,
      file_name: data.fileName,
      mime_type: mimeType,
      file_size: bytes.byteLength,
      expires_on: data.expiresOn,
    });
    if (error) {
      await supabaseAdmin.storage.from("tikklok-documents").remove([path]);
      throw new Error("Document registreren mislukt");
    }

    return { ok: true, name: employee.name };
  });

// ---------------------------------------------------------------------------
// Overuren & vakantie-aanvragen (enkel vast personeel)
// ---------------------------------------------------------------------------

export const LEAVE_REQUEST_TYPES = [
  { value: "vacation", label: "Vakantie" },
  { value: "overtime_recovery", label: "Recuperatie overuren" },
  { value: "unpaid", label: "Onbetaald verlof" },
] as const;

const LEAVE_TYPES = new Set(LEAVE_REQUEST_TYPES.map((t) => t.value));
/** Oudere korte weken staan niet meer in het tekortenlogboek; het saldo zelf heeft geen vervaldatum. */
const LOOKBACK_WEEKS = 26;
const HISTORY_START = "2000-01-01";

/** Monday (yyyy-mm-dd) of the Brussels week the instant falls in. */
const weekStartKey = (instant: string) => weekStartOf(brusselsDay(instant));

type OvertimeSummary = {
  weeklyHours: number | null;
  startDate: string | null;
  measurementStart: string | null;
  measurementEnd: string | null;
  registeredWorkdays: number;
  totalWorkedMinutes: number;
  totalExpectedMinutes: number;
  deficitMinutes: number;
  balanceMinutes: number;
  overtimeMinutes: number;
  extraMinutes: number;
  recoveredMinutes: number;
  paidMinutes: number;
  usesPersonalSchedule: boolean;
  calculationMode: "daily" | "weekly";
  /** Wat het saldo onzeker maakt; zolang dit er is wordt niets teruggenomen, uitbetaald of als loon bewaard. */
  suspect: ReportWarning[];
  /** Wat verder nog openstaat en het saldo kan doen wijzigen, zoals een vergeten uittik of een aanvraag in behandeling. */
  unsettled: ReportWarning[];
  /** Maandag van 26 weken geleden. */
  windowStart: string;
  /** Afgeboekte minuten waarvan de opbouw niet te reconstrueren is; ze verlagen het saldo niet. */
  missingMinutes: number;
  /** Ontbrekend beginsaldo per week. */
  missing: { weekStart: string; minutes: number }[];
  /** Deel van het saldo uit weken vóór `windowStart`. */
  olderMinutes: number;
  weeks: {
    weekStart: string;
    workedMinutes: number;
    expectedMinutes: number;
    diffMinutes: number;
    surplusMinutes: number;
    deficitMinutes: number;
    /** Tekort dat door goedgekeurd verlof gedekt is. */
    coveredMinutes: number;
    /** Nog iets na te kijken: er is geen tekort vastgesteld. */
    undetermined: boolean;
    slices: { date: string; workedMinutes: number; startedAt: number }[];
    registeredWorkdays: number;
    isCurrentWeek: boolean;
    extraMinutes: number;
    recoveredMinutes: number;
    paidMinutes: number;
    openMinutes: number;
    days: {
      date: string;
      workedMinutes: number;
      expectedMinutes: number;
      diffMinutes: number;
    }[];
  }[];
};

export async function buildOvertime(
  supabaseAdmin: any,
  employeeId: string,
  weeklyHours: number | null,
  startDate: string | null = null,
  dailySchedule: unknown = null,
  calculationMode: "daily" | "weekly" = "daily",
  allWeeks = false,
  loaded?: HourRecords,
): Promise<OvertimeSummary> {
  const now = new Date();
  const currentWeek = weekStartKey(now.toISOString());
  const windowStart = addDays(currentWeek, -LOOKBACK_WEEKS * 7);
  const { data: person, error: personError } = await supabaseAdmin.from("tk_employee_profiles").select("is_contractor, employment_status").eq("employee_id", employeeId).maybeSingle();
  if (personError) throw new Error("Dossiergegevens konden niet worden geladen");
  const contractor = !!person?.is_contractor;
  // Werknemers: opbouw en afboekingen over dezelfde periode, vanaf de startdatum. Onderaannemers houden de bestaande berekening.
  const firstDay = contractor ? (startDate && startDate > windowStart ? startDate : windowStart) : startDate ?? HISTORY_START;
  const [records, entries] = await Promise.all([loaded ?? loadHourRecords(supabaseAdmin, employeeId), loadClockEntries(supabaseAdmin, employeeId, brusselsMidnight(firstDay))]);
  const expectedMinutes = weeklyHours != null ? Math.round(weeklyHours * 60) : null;
  const currentRegime = toRegime(weeklyHours, dailySchedule);
  const usesPersonalSchedule = currentRegime.personal;
  // Adjustments are booked against a source week. Weeks entirely before the start date no longer count, so their bookings don't either.
  const adjustments = records.adjustments.filter((item) => !startDate || addDays(String(item.source_week), 6) >= startDate);
  const adjustedByWeek = new Map<string, { extra: number; recovered: number; paid: number }>();
  for (const adjustment of adjustments) {
    const key = weekStartOf(String(adjustment.source_week));
    const current = adjustedByWeek.get(key) ?? { extra: 0, recovered: 0, paid: 0 };
    if (adjustment.adjustment_type === "paid") current.paid += Number(adjustment.minutes);
    else if (adjustment.adjustment_type === "extra") current.extra += Number(adjustment.minutes);
    else current.recovered += Number(adjustment.minutes);
    adjustedByWeek.set(key, current);
  }

  const clock = checkClock(entries, now.getTime());
  const counted = clock.counted.filter((e) => e.day >= firstDay).map((e) => ({ ...e, minutes: contractor ? e.rawMinutes : e.minutes }));
  const perWeek = new Map<string, Map<string, number>>();
  for (const entry of counted) {
    const perDay = perWeek.get(weekStartOf(entry.day)) ?? new Map<string, number>();
    perDay.set(entry.day, (perDay.get(entry.day) ?? 0) + entry.minutes);
    perWeek.set(weekStartOf(entry.day), perDay);
  }

  const gridStart = [...perWeek.keys()].sort()[0] ?? currentWeek, gridEnd = addDays(currentWeek, 6);
  const facts = contractor ? null : hourFacts({
    ...records, now: now.toISOString(), entries, employee: { active: true },
    profile: { weekly_hours: weeklyHours, daily_schedule: dailySchedule, employment_start_date: startDate, overtime_calculation_mode: calculationMode, employment_status: person?.employment_status ?? null },
  }, { gridStart, gridEnd, first: gridStart, last: gridEnd });

  // Bestaande weekregel voor onderaannemers: het laatste rooster van de week geldt voor de hele week.
  const holidayDays = paidHolidayDates(records.holidayParameters);
  const isSickDay = (date: string) => records.absences.some((a) => a.absence_type === "sick" && a.status === "approved" && date >= String(a.starts_on) && date <= String(a.ends_on));
  const legacyExpected = (date: string) => {
    const regime = regimeForWeek(records.history, currentRegime, weekStartOf(date));
    return regime.expectedMinutes == null || (startDate && date < startDate) || holidayDays(date) || isSickDay(date) ? 0 : Math.round(regime.schedule[SCHEDULE_KEYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7] ?? "mon"] * 60);
  };

  const weeks = [...perWeek.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([weekStart, perDay]) => {
      const judged = facts?.judgeWeek(weekStart) ?? null;
      const known = judged ? judged.surplus != null : regimeForWeek(records.history, currentRegime, weekStart).expectedMinutes != null;
      const days = SCHEDULE_KEYS.map((_, index) => {
        const date = addDays(weekStart, index);
        const worked = perDay.get(date) ?? 0;
        const expected = facts ? facts.expectedOn(date) : legacyExpected(date);
        return { date, workedMinutes: worked, expectedMinutes: expected, diffMinutes: !known || calculationMode === "weekly" ? 0 : worked - expected };
      });
      const worked = days.reduce((sum, day) => sum + day.workedMinutes, 0);
      const expected = days.reduce((sum, day) => sum + day.expectedMinutes, 0);
      const adjusted = adjustedByWeek.get(weekStart) ?? { extra: 0, recovered: 0, paid: 0 };
      const diff = known ? worked - expected : 0;
      // Only a surplus is built-up overtime. A week with fewer hours than the
      // contract is reported as information but never reduces the balance:
      // already earned overtime cannot be cancelled out by a short week.
      const surplus = Math.max(0, diff);
      return {
        weekStart,
        workedMinutes: worked,
        expectedMinutes: known ? expected : 0,
        diffMinutes: diff,
        surplusMinutes: surplus,
        deficitMinutes: judged ? judged.short ?? 0 : Math.max(0, -diff),
        coveredMinutes: judged?.cover ?? 0,
        undetermined: judged?.undetermined ?? false,
        slices: judged?.slices ?? days.map((d) => ({ date: d.date, workedMinutes: d.workedMinutes, startedAt: Date.parse(`${d.date}T12:00:00Z`) })),
        registeredWorkdays: perDay.size,
        isCurrentWeek: weekStart === currentWeek,
        extraMinutes: adjusted.extra,
        recoveredMinutes: adjusted.recovered,
        paidMinutes: adjusted.paid,
        openMinutes: Math.max(0, surplus + adjusted.extra - adjusted.recovered - adjusted.paid),
        days,
      };
    });
  // Een correctie op een week zonder registraties hoort bij het saldo, maar bewijst geen gewerkte of gemiste uren.
  const correctedOnly = [...adjustedByWeek].filter(([weekStart]) => !perWeek.has(weekStart) && (!contractor || weekStart >= windowStart)).map(([weekStart, adjusted]) => ({
    weekStart, workedMinutes: 0, expectedMinutes: 0, diffMinutes: 0, surplusMinutes: 0, deficitMinutes: 0, coveredMinutes: 0, undetermined: false, slices: [], registeredWorkdays: 0,
    isCurrentWeek: weekStart === currentWeek, extraMinutes: adjusted.extra, recoveredMinutes: adjusted.recovered, paidMinutes: adjusted.paid,
    openMinutes: Math.max(0, adjusted.extra - adjusted.recovered - adjusted.paid), days: [],
  }));
  const listed = [...weeks, ...correctedOnly].sort((a, b) => b.weekStart.localeCompare(a.weekStart));

  const closedWeeks = weeks.filter((week) => !week.isCurrentWeek);
  // With a variable weekly schedule, already-earned overtime in the current
  // week is certain once the weekly target is reached. Include that surplus,
  // but never turn an unfinished week into a negative balance.
  const currentEarnedWeek =
    calculationMode === "weekly"
      ? weeks.find((week) => week.isCurrentWeek && week.diffMinutes > 0) ?? null
      : null;
  const balanceWeeks = currentEarnedWeek ? [...closedWeeks, currentEarnedWeek] : closedWeeks;
  const chronologicalClosedWeeks = [...closedWeeks].sort((a, b) => (a.weekStart > b.weekStart ? 1 : -1));
  const measurementStart = chronologicalClosedWeeks[0]?.weekStart ?? null;
  const lastClosedWeek = chronologicalClosedWeeks.at(-1);
  const measurementEnd = lastClosedWeek ? addDays(lastClosedWeek.weekStart, 6) : null;
  const totalWorkedMinutes = balanceWeeks.reduce((sum, week) => sum + week.workedMinutes, 0);
  const totalExpectedMinutes = balanceWeeks.reduce((sum, week) => sum + week.expectedMinutes, 0);
  const registeredWorkdays = balanceWeeks.reduce((sum, week) => sum + week.registeredWorkdays, 0);

  const extraMinutes = adjustments
    .filter((item) => item.adjustment_type === "extra")
    .reduce((sum, item) => sum + Number(item.minutes), 0);
  const deficitMinutes = balanceWeeks.reduce((sum, week) => sum + week.deficitMinutes, 0);
  const overtimeMinutes =
    contractor && expectedMinutes == null
      ? extraMinutes
      : balanceWeeks.reduce((sum, week) => sum + week.surplusMinutes, 0) + extraMinutes;

  const recoveredMinutes = adjustments
    .filter((item) => item.adjustment_type === "recovered")
    .reduce((sum, item) => sum + Number(item.minutes), 0);
  const paidMinutes = adjustments
    .filter((item) => item.adjustment_type === "paid")
    .reduce((sum, item) => sum + Number(item.minutes), 0);

  const suspect: ReportWarning[] = facts ? facts.warnings.flatMap((w) => {
    if (SUSPECT_CODES.has(w.code)) return [w];
    // Een onbekend rooster maakt het saldo alleen onzeker in weken met registraties.
    const days = w.code === "schedule-unknown" || w.code === "schedule-split" ? w.days.filter((d) => perWeek.has(weekStartOf(d))) : [];
    return days.length ? [{ ...w, days }] : [];
  }) : [];
  let balanceMinutes = Math.max(0, overtimeMinutes - recoveredMinutes - paidMinutes), missing: { weekStart: string; minutes: number }[] = [], missingMinutes = 0, olderMinutes = 0;
  if (facts) {
    const noShowWeeks = new Set(records.incidents.filter((i) => i.incident_type === "no_show").map((i) => weekStartOf(i.occurred_on)));
    // Van een week waarin de startdatum valt of het rooster ontbreekt, is niet alles bekend.
    const incomplete = (w: string) => (startDate != null && w < startDate && addDays(w, 6) >= startDate) || facts.judgeWeek(w).surplus == null;
    const ledger = overtimeLedger(listed.map((w) => ({
      weekStart: w.weekStart,
      earnedMinutes: w.extraMinutes + (balanceWeeks.some((b) => b.weekStart === w.weekStart) ? w.surplusMinutes : 0),
      handledMinutes: w.recoveredMinutes + w.paidMinutes,
      proven: noShowWeeks.has(w.weekStart) || (w.registeredWorkdays > 0 && !incomplete(w.weekStart)),
    })));
    ({ balanceMinutes, missing, missingMinutes } = ledger);
    for (const m of missing) suspect.push({
      id: `opening:${m.weekStart}`, level: "check", code: "opening-balance", days: [], entryIds: [], target: "overtime",
      text: `In de week van ${m.weekStart.split("-").reverse().join("/")} is ${Math.floor(m.minutes / 60)}u${String(m.minutes % 60).padStart(2, "0")} teruggenomen of uitbetaald, maar de opbouw daarvan is niet terug te vinden. Dit is niet van latere overuren afgetrokken. Boek een beginsaldo met een verantwoording, of corrigeer de afboeking.`,
    });
    olderMinutes = Math.min(balanceMinutes, weekLedger(listed, calculationMode, recoveredMinutes, paidMinutes - missingMinutes).filter((r) => r.week.weekStart < windowStart).reduce((n, r) => n + r.open, 0));
  }

  return {
    weeklyHours,
    startDate,
    measurementStart,
    measurementEnd,
    registeredWorkdays,
    totalWorkedMinutes,
    totalExpectedMinutes,
    deficitMinutes,
    balanceMinutes,
    overtimeMinutes,
    extraMinutes,
    recoveredMinutes,
    paidMinutes,
    usesPersonalSchedule,
    calculationMode,
    suspect,
    unsettled: facts ? facts.warnings.filter((w) => w.level === "check" && !suspect.some((s) => s.id === w.id)) : [],
    windowStart,
    missingMinutes,
    missing,
    olderMinutes,
    weeks: allWeeks ? listed : listed.slice(0, 12),
  };
}

export const getMyOvertime = createServerFn({ method: "POST" })
  .inputValidator(pinValidator)
  .handler(async ({ data }) => {
    await requireApprovedDevice(data.deviceToken);
    const { employee, profile, supabaseAdmin } = await requireStaffEmployee(data.pin);
    const overtime = await buildOvertime(
      supabaseAdmin,
      employee.id,
      profile?.weekly_hours ?? null,
      profile?.employment_start_date ?? null,
      profile?.daily_schedule ?? null,
      profile?.overtime_calculation_mode === "weekly" ? "weekly" : "daily",
    );

    const { data: requests } = await supabaseAdmin
      .from("tk_leave_requests")
      .select("id, request_type, starts_on, ends_on, hours, note, status, review_note, reviewed_at, created_at")
      .eq("employee_id", employee.id)
      .order("created_at", { ascending: false })
      .limit(50);

    return { name: employee.name, overtime, requests: requests ?? [] };
  });

export const submitLeaveRequest = createServerFn({ method: "POST" })
  .inputValidator(
    (data: {
      pin: string;
      deviceToken: string;
      requestType: string;
      startsOn: string;
      endsOn: string;
      hours?: number | string | null;
      note?: string;
    }) => {
      const base = pinValidator(data);
      const requestType = (data.requestType ?? "vacation").trim();
      if (!LEAVE_TYPES.has(requestType as never)) throw new Error("Ongeldig type aanvraag");
      const dateRe = /^\d{4}-\d{2}-\d{2}$/;
      if (!dateRe.test(data.startsOn ?? "")) throw new Error("Ongeldige begindatum");
      if (!dateRe.test(data.endsOn ?? "")) throw new Error("Ongeldige einddatum");
      if (data.endsOn < data.startsOn) throw new Error("Einddatum moet na de begindatum liggen");
      let hours: number | null = null;
      if (requestType === "overtime_recovery") {
        const parsed = Number(String(data.hours ?? "").replace(",", "."));
        if (!Number.isFinite(parsed) || parsed <= 0) throw new Error("Geef het aantal uren recuperatie in");
        if (parsed > 200) throw new Error("Maximaal 200 uren per aanvraag");
        hours = Math.round(parsed * 100) / 100;
      }
      const note = typeof data.note === "string" ? data.note.trim().slice(0, 500) : "";
      return { ...base, requestType, startsOn: data.startsOn, endsOn: data.endsOn, hours, note: note || null };
    },
  )
  .handler(async ({ data }) => {
    await requireApprovedDevice(data.deviceToken);
    const { employee, profile, supabaseAdmin } = await requireStaffEmployee(data.pin);

    const { submitLeave } = await import("@/lib/tikklok/leave.server");
    await submitLeave(supabaseAdmin, employee.id, profile ? { ...profile, is_contractor: false } : null, { id: crypto.randomUUID(), requestType: data.requestType as "vacation" | "overtime_recovery" | "unpaid", startsOn: data.startsOn, endsOn: data.endsOn, hours: data.hours, note: data.note ?? "" });
    return { ok: true, name: employee.name };
  });

export const cancelMyLeaveRequest = createServerFn({ method: "POST" })
  .inputValidator((data: { pin: string; deviceToken: string; id: string }) => {
    const base = pinValidator(data);
    if (!data?.id) throw new Error("ID ontbreekt");
    return { ...base, id: data.id };
  })
  .handler(async ({ data }) => {
    await requireApprovedDevice(data.deviceToken);
    const { employee, supabaseAdmin } = await requireStaffEmployee(data.pin);
    const { error } = await supabaseAdmin
      .from("tk_leave_requests")
      .delete()
      .eq("id", data.id)
      .eq("employee_id", employee.id)
      .eq("status", "pending")
      // Een ingediend ziektebriefje blijft als bewijs staan.
      .neq("request_type", "sick");
    if (error) throw new Error("Intrekken mislukt");
    return { ok: true };
  });

// ---------------------------------------------------------------------------
// Contract digitaal ondertekenen (werknemer, via de tikklok)
// ---------------------------------------------------------------------------

export const signMyContract = createServerFn({ method: "POST" })
  .inputValidator((data: { pin: string; deviceToken: string; id: string; fullName: string; signatureImage: string }) => {
    const base = pinValidator(data);
    const signatureImage = String(data?.signatureImage ?? "");
    if (!signatureImage.startsWith("data:image/png;base64,") || signatureImage.length < 200) throw new Error("Teken eerst je handtekening");
    if (signatureImage.length > 400_000) throw new Error("Handtekening is te groot");
    if (!data?.id) throw new Error("ID ontbreekt");
    const fullName = (data.fullName ?? "").trim().slice(0, 120);
    if (fullName.length < 3) throw new Error("Typ je volledige naam om te ondertekenen");
    return { ...base, id: data.id, fullName, signatureImage };
  })
  .handler(async ({ data }) => {
    await requireApprovedDevice(data.deviceToken);
    const { employee, supabaseAdmin } = await requireStaffEmployee(data.pin);

    const { data: contract } = await supabaseAdmin
      .from("tk_employment_contracts")
      .select("id, status")
      .eq("id", data.id)
      .eq("employee_id", employee.id)
      .maybeSingle();
    if (!contract) throw new Error("Contract niet gevonden");
    if (contract.status !== "awaiting_signature") throw new Error("Dit contract kan niet (meer) ondertekend worden");

    const { error } = await supabaseAdmin
      .from("tk_employment_contracts")
      .update({
        status: "signed",
        employee_signed_name: data.fullName,
        employee_signature_image: data.signatureImage,
        employee_signed_at: new Date().toISOString(),
        employee_signed_device: data.deviceToken.slice(0, 12),
      })
      .eq("id", contract.id);
    if (error) throw new Error("Ondertekenen mislukt");
    return { ok: true };
  });

export const getMyPendingContracts = createServerFn({ method: "POST" })
  .inputValidator((data: { pin: string; deviceToken: string }) => pinValidator(data))
  .handler(async ({ data }) => {
    await requireApprovedDevice(data.deviceToken);
    const { employee, supabaseAdmin } = await requireStaffEmployee(data.pin);
    const { data: rows } = await supabaseAdmin
      .from("tk_employment_contracts")
      .select("id, contract_type, body, employer_signed_name, employer_signed_at, employer_signature_image")
      .eq("employee_id", employee.id)
      .eq("status", "awaiting_signature")
      .order("created_at", { ascending: true });
    return { name: employee.name as string, contracts: rows ?? [] };
  });

/** Kiosk: download one own, explicitly shared document. The link is signed on request for 60 seconds. */
export const getMyDocumentDownload = createServerFn({ method: "POST" })
  .inputValidator((data: { pin: string; deviceToken: string; id: string }) => {
    const base = pinValidator(data);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.id)) throw new Error("Ongeldig document");
    return { ...base, id: data.id };
  })
  .handler(async ({ data }) => {
    await requireApprovedDevice(data.deviceToken);
    const { employee, supabaseAdmin } = await requireStaffEmployee(data.pin);
    const { data: document, error } = await supabaseAdmin.from("tk_employee_documents")
      .select("id, storage_path, file_name").eq("id", data.id).eq("employee_id", employee.id).maybeSingle();
    if (error || !document) throw new Error("Document niet beschikbaar");
    // Stricter than the standalone clock: internal HR items stay hidden unless the owner shared them.
    const { loose } = await import("@/lib/tikklok/pending-schema.server");
    const { data: share, error: shareError } = await loose(supabaseAdmin).from("tk_employee_document_shares").select("document_id").eq("document_id", document.id).maybeSingle();
    if (shareError || !share) throw new Error("Document niet beschikbaar");
    const { data: signed, error: signingError } = await supabaseAdmin.storage.from("tikklok-documents")
      .createSignedUrl(document.storage_path, 60, { download: document.file_name });
    if (signingError || !signed) throw new Error("Document kon niet worden geladen");
    const signedUrl = new URL(signed.signedUrl);
    const browserUrl = new URL(signedUrl.pathname + signedUrl.search, import.meta.env["VITE_SUPABASE_URL"]);
    return { url: browserUrl.toString() };
  });

/** Kiosk: an employee reports their own sickness; it lands in the dossier as an unsent observation. */
export const reportMySickness = createServerFn({ method: "POST" })
  .inputValidator((data: { pin: string; deviceToken: string; startsOn: string; endsOn: string; note?: string }) => {
    const base = pinValidator(data);
    const valid = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;
    if (!valid(data.startsOn ?? "") || !valid(data.endsOn ?? "")) throw new Error("Ongeldige datum");
    if (data.endsOn < data.startsOn) throw new Error("Einddatum ligt vóór de startdatum");
    return { ...base, startsOn: data.startsOn, endsOn: data.endsOn, note: (data.note ?? "").trim().slice(0, 500) };
  })
  .handler(async ({ data }) => {
    await requireApprovedDevice(data.deviceToken);
    const { findEmployeeByPin } = await import("@/lib/tikklok/pin-access.server");
    const { employee, supabaseAdmin } = await findEmployeeByPin(data.pin);
    const observation = `Ziekmelding door medewerker via tikklok${data.note ? `: ${data.note}` : ""}`;
    const { error } = await supabaseAdmin.rpc("tk_record_employee_incident", { p_id: crypto.randomUUID(), p_employee: employee.id, p_type: "sick", p_date: data.startsOn, p_end: data.endsOn, p_minutes: 0, p_observation: observation, p_admin: employee.id, p_send: false });
    if (error) throw new Error("Ziekmelding opslaan mislukt");
    return { ok: true, name: employee.name };
  });
