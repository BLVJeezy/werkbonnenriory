import type { PilotTransport } from "./transport";
import { PilotError } from "./transport";

/** Alle lees- en schrijfbewerkingen van de bedrijvenomgeving. Wie wat mag, beslist de database; dit bestand geeft alleen door. */
export type CompanyRole = "owner" | "planner" | "technician";
export type Company = { id: string; name: string; org_number: string | null; work_order_prefix: string };
export type Membership = { company: Company; role: CompanyRole; displayName: string };
export type Member = { user_id: string; role: CompanyRole; display_name: string; active: boolean };
export type Customer = {
  id: string; name: string; street: string; house_number: string; postal_code: string; city: string;
  phone: string; email: string; notes: string;
};
export type Activity = { id: string; name: string; hourly_rate: number; active: boolean };
export type WorkOrderStatus = "gepland" | "bezig" | "afgewerkt";
export type WorkOrder = {
  id: string; number: number; customer_id: string; activity_id: string | null; assigned_user_id: string | null;
  description: string; scheduled_date: string | null; status: WorkOrderStatus; work_notes: string; completed_at: string | null;
};
export type Job = {
  id: string; number: number; status: WorkOrderStatus; scheduled_date: string | null; description: string; work_notes: string;
  completed_at: string | null; customer_name: string; street: string; house_number: string; postal_code: string; city: string;
  phone: string; activity_name: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string) => UUID.test(value);
const company = (id: string) => {
  if (!isUuid(id)) throw new PilotError("Geen toegang", "42501");
  return id;
};
/** Datums komen als tekst of als datumobject terug, afhankelijk van de verbinding. */
const day = (value: unknown): string | null => {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  return String(value).slice(0, 10);
};
const stamp = (value: unknown): string | null => (value === null || value === undefined ? null : value instanceof Date ? value.toISOString() : String(value));

const WORK_ORDER_COLUMNS = "id,number,customer_id,activity_id,assigned_user_id,description,scheduled_date,status,work_notes,completed_at";
const workOrder = (row: WorkOrder): WorkOrder => ({ ...row, number: Number(row.number), scheduled_date: day(row.scheduled_date), completed_at: stamp(row.completed_at) });

/** De bedrijven waarvan de ingelogde persoon actief lid is, met de eigen rol. Leeg = geen toegang. */
export async function myMemberships(t: PilotTransport): Promise<Membership[]> {
  const userId = await t.auth.userId();
  if (!userId) return [];
  const [companies, members] = await Promise.all([
    t.select<Company>("companies", { columns: "id,name,org_number,work_order_prefix", order: [{ column: "name" }] }),
    t.select<{ company_id: string; role: CompanyRole; display_name: string; active: boolean }>("company_members", {
      columns: "company_id,role,display_name,active", eq: { user_id: userId },
    }),
  ]);
  return companies.flatMap((c) => {
    const m = members.find((row) => row.company_id === c.id && row.active);
    return m ? [{ company: c, role: m.role, displayName: m.display_name }] : [];
  });
}

export const listMembers = async (t: PilotTransport, companyId: string) =>
  t.select<Member>("company_members", { columns: "user_id,role,display_name,active", eq: { company_id: company(companyId) }, order: [{ column: "display_name" }] });

export const listCustomers = async (t: PilotTransport, companyId: string) =>
  t.select<Customer>("company_customers", {
    columns: "id,name,street,house_number,postal_code,city,phone,email,notes", eq: { company_id: company(companyId) }, order: [{ column: "name" }],
  });

export async function listActivities(t: PilotTransport, companyId: string): Promise<Activity[]> {
  const rows = await t.select<Activity>("company_activities", { columns: "id,name,hourly_rate,active", eq: { company_id: company(companyId) }, order: [{ column: "name" }] });
  return rows.map((a) => ({ ...a, hourly_rate: Number(a.hourly_rate) }));
}

/** Werkbonnen van een periode (inclusief begin- en einddag) plus alles wat nog geen dag heeft. */
export async function listPlanning(t: PilotTransport, companyId: string, from: string, to: string): Promise<{ planned: WorkOrder[]; unplanned: WorkOrder[] }> {
  const eq = { company_id: company(companyId) };
  const [planned, unplanned] = await Promise.all([
    t.select<WorkOrder>("company_work_orders", { columns: WORK_ORDER_COLUMNS, eq, between: { column: "scheduled_date", from, to }, order: [{ column: "scheduled_date" }, { column: "number" }] }),
    t.select<WorkOrder>("company_work_orders", { columns: WORK_ORDER_COLUMNS, eq, isNull: "scheduled_date", order: [{ column: "number" }] }),
  ]);
  return { planned: planned.map(workOrder), unplanned: unplanned.map(workOrder) };
}

export async function myJobs(t: PilotTransport, companyId: string): Promise<Job[]> {
  const rows = await t.rpc<Job[]>("company_my_jobs", { _company: company(companyId) });
  return (rows ?? []).map((j) => ({ ...j, number: Number(j.number), scheduled_date: day(j.scheduled_date), completed_at: stamp(j.completed_at) }));
}

export type CustomerInput = Omit<Customer, "id"> & { id?: string | null };
export const saveCustomer = async (t: PilotTransport, companyId: string, c: CustomerInput) =>
  t.rpc<string>("company_save_customer", {
    _company: company(companyId), _id: c.id ?? null, _name: c.name, _street: c.street, _house_number: c.house_number,
    _postal_code: c.postal_code, _city: c.city, _phone: c.phone, _email: c.email, _notes: c.notes,
  });

export const saveActivity = async (t: PilotTransport, companyId: string, a: { id?: string | null; name: string; hourly_rate: number; active: boolean }) =>
  t.rpc<string>("company_save_activity", { _company: company(companyId), _id: a.id ?? null, _name: a.name, _hourly_rate: a.hourly_rate, _active: a.active });

export const createWorkOrder = async (t: PilotTransport, companyId: string, w: { customerId: string; activityId: string | null; description: string; scheduledDate: string | null; assigneeId: string | null }) =>
  t.rpc<string>("company_create_work_order", {
    _company: company(companyId), _customer: w.customerId, _activity: w.activityId, _description: w.description,
    _scheduled_date: w.scheduledDate, _assignee: w.assigneeId,
  });

export const planWorkOrder = async (t: PilotTransport, companyId: string, id: string, p: { scheduledDate: string | null; assigneeId: string | null; description: string }) =>
  t.rpc<null>("company_plan_work_order", { _company: company(companyId), _id: id, _scheduled_date: p.scheduledDate, _assignee: p.assigneeId, _description: p.description });

export const jobAction = async (t: PilotTransport, companyId: string, id: string, action: "start" | "note" | "complete", notes: string | null) =>
  t.rpc<null>("company_job_action", { _company: company(companyId), _id: id, _action: action, _notes: notes });

export const setMember = async (t: PilotTransport, companyId: string, m: Member) =>
  t.rpc<null>("company_set_member", { _company: company(companyId), _user: m.user_id, _role: m.role, _display_name: m.display_name, _active: m.active });

export const updateCompany = async (t: PilotTransport, companyId: string, c: { name: string; orgNumber: string; prefix: string }) =>
  t.rpc<null>("company_update_profile", { _company: company(companyId), _name: c.name, _org_number: c.orgNumber, _prefix: c.prefix });
