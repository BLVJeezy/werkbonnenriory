import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { requireHomeTenant } from "@/lib/home-tenant.middleware";
import { requireApprovedDevice } from '@/lib/tikklok/device-access.server';
import { findEmployeeByPin, pinValidator } from '@/lib/tikklok/pin-access.server';
import { brusselsDate, type CalendarEvent } from '@/lib/tikklok/calendar-rules';
import { acknowledgeNotices, loadReminders, noticesForEmployee, noticesForTerminal, saveReminder } from '@/lib/tikklok/notices.server';
import { LEAD_DAY_CHOICES, LEAD_MINUTE_CHOICES } from '@/lib/tikklok/notice-rules';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => {
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}, 'Ongeldige datum');
const reminderInput = z.object({
  lead_days: z.array(z.number().int().refine(n => (LEAD_DAY_CHOICES as readonly number[]).includes(n))).max(5).default([]),
  event_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().default(null),
  lead_minutes: z.array(z.number().int().refine(n => (LEAD_MINUTE_CHOICES as readonly number[]).includes(n))).max(5).default([]),
  skipped_dates: z.array(date).max(366).default([]),
  cancelled: z.boolean().default(false),
}).refine(v => v.lead_minutes.length === 0 || v.event_time !== null, 'Kies een beginuur voor een herinnering in minuten');
const eventInput = z.object({ reminder: reminderInput.optional(),  id: z.string().uuid().optional(), title: z.string().trim().min(1).max(120), body: z.string().trim().max(2000), event_date: date, employee_id: z.string().uuid().nullable(), notify_all: z.boolean(), popup_enabled: z.boolean(), recurrence_unit: z.enum(['none', 'daily', 'weekly', 'monthly', 'yearly']).default('none'), recurrence_interval: z.number().int().min(1).max(365).default(1), recurrence_until: date.nullable().default(null) }).refine(v => v.notify_all || v.employee_id !== null, 'Kies een medewerker of iedereen').refine(v => !v.recurrence_until || v.recurrence_until >= v.event_date, 'De einddatum moet op of na de begindatum liggen');

export const getCalendar = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth, requireHomeTenant]).handler(async ({ context }) => {
  const { data: allowed, error: roleError } = await context.supabase.rpc('has_role', { _user_id: context.userId, _role: 'admin' });
  if (roleError || !allowed) throw new Error('Geen beheerdersrechten');
  const [events, profiles, employees, settings] = await Promise.all([
    context.supabase.from('tk_calendar_events').select('*').order('event_date'),
    context.supabase.from('tk_employee_profiles').select('employee_id, birth_date'),
    context.supabase.from('tk_employees').select('id, name, active').eq('active', true).order('name'),
    context.supabase.from('tk_calendar_settings').select('birthday_notify_all').maybeSingle(),
  ]);
  if (events.error || profiles.error || employees.error || settings.error) throw new Error('Kalender ophalen mislukt');
  const reminders = await loadReminders(context.supabase);
  return { today: brusselsDate(), remindersReady: reminders.ready, reminders: reminders.rows, events: events.data ?? [], people: (employees.data ?? []).map(e => ({ id: e.id, name: e.name, birth_date: profiles.data?.find(p => p.employee_id === e.id)?.birth_date ?? null })), birthdayNotifyAll: settings.data?.birthday_notify_all ?? false };
});

export const saveCalendarEvent = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth, requireHomeTenant]).inputValidator((data: Omit<CalendarEvent, 'id'> & { id?: string; reminder?: z.input<typeof reminderInput> }) => eventInput.parse(data)).handler(async ({ data, context }) => {
  const { data: allowed, error: roleError } = await context.supabase.rpc('has_role', { _user_id: context.userId, _role: 'admin' });
  if (roleError || !allowed) throw new Error('Geen beheerdersrechten');
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const { id, reminder, ...values } = data;
  if (values.employee_id) {
    const { data: person } = await supabaseAdmin.from('tk_employees').select('id').eq('id', values.employee_id).eq('active', true).maybeSingle();
    if (!person) throw new Error('Medewerker niet gevonden');
  }
  const result = id ? await supabaseAdmin.from('tk_calendar_events').update(values).eq('id', id).select('id').single() : await supabaseAdmin.from('tk_calendar_events').insert({ ...values, created_by: context.userId }).select('id').single();
  if (result.error) throw new Error('Gebeurtenis opslaan mislukt');
  if (reminder) await saveReminder(supabaseAdmin, result.data.id, reminder, context.userId);
  return { ok: true };
});

export const deleteCalendarEvent = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth, requireHomeTenant]).inputValidator((data: { id: string }) => z.object({ id: z.string().uuid() }).parse(data)).handler(async ({ data, context }) => {
  const { data: allowed, error: roleError } = await context.supabase.rpc('has_role', { _user_id: context.userId, _role: 'admin' });
  if (roleError || !allowed) throw new Error('Geen beheerdersrechten');
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const { error } = await supabaseAdmin.from('tk_calendar_events').delete().eq('id', data.id);
  if (error) throw new Error('Verwijderen mislukt');
  return { ok: true };
});

export const saveBirthdayAudience = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth, requireHomeTenant]).inputValidator((data: { notifyAll: boolean }) => z.object({ notifyAll: z.boolean() }).parse(data)).handler(async ({ data, context }) => {
  const { data: allowed, error: roleError } = await context.supabase.rpc('has_role', { _user_id: context.userId, _role: 'admin' });
  if (roleError || !allowed) throw new Error('Geen beheerdersrechten');
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const { error } = await supabaseAdmin.from('tk_calendar_settings').upsert({ id: true, birthday_notify_all: data.notifyAll });
  if (error) throw new Error('Instelling opslaan mislukt');
  return { ok: true };
});

export const getPublicNotices = createServerFn({ method: 'POST' }).inputValidator((data: { deviceToken: string }) => z.object({ deviceToken: z.string().min(40).max(100) }).parse(data)).handler(async ({ data }) => {
  await requireApprovedDevice(data.deviceToken);
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  return { notices: await noticesForTerminal(supabaseAdmin) };
});

export const getMyCalendarNotices = createServerFn({ method: 'POST' }).inputValidator(pinValidator).handler(async ({ data }) => {
  await requireApprovedDevice(data.deviceToken);
  const { employee, supabaseAdmin } = await findEmployeeByPin(data.pin);
  return { notices: (await noticesForEmployee(supabaseAdmin, employee.id)).due };
});

export const acknowledgeCalendarNotices = createServerFn({ method: 'POST' }).inputValidator((data: { pin: string; deviceToken: string; keys: string[] }) => ({ ...pinValidator(data), keys: z.array(z.string().max(100)).max(100).parse(data.keys) })).handler(async ({ data }) => {
  await requireApprovedDevice(data.deviceToken);
  const { employee, supabaseAdmin } = await findEmployeeByPin(data.pin);
  // A key identifies one reminder; the day it belongs to comes from the server, not the terminal.
  const current = (await noticesForEmployee(supabaseAdmin, employee.id)).due;
  await acknowledgeNotices(supabaseAdmin, employee.id, current.filter(n => data.keys.includes(n.key)).map(n => ({ key: n.key, date: n.date })));
  return { ok: true };
});