import type { PilotTransport } from "./transport";
import { PilotError } from "./transport";
import type { NewsletterProvider } from "./newsletter-provider";

/** Alle lees- en schrijfbewerkingen van de bedrijvenomgeving. Wie wat mag, beslist de database; dit bestand geeft alleen door. */
export type CompanyRole = "owner" | "planner" | "technician";
export type DocumentMode = "werkbonnen" | "leverbonnen" | "beide";
export type Company = { id: string; name: string; org_number: string | null; work_order_prefix: string; document_mode: DocumentMode; delivery_note_prefix: string; shop_orders_enabled: boolean; newsletter_provider?: NewsletterProvider; modules_off?: unknown };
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
    t.select<Company>("companies", { columns: "id,name,org_number,work_order_prefix,document_mode,delivery_note_prefix,shop_orders_enabled,newsletter_provider,modules_off", order: [{ column: "name" }] }),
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

export const setNewsletterProvider = async (t: PilotTransport, companyId: string, provider: NewsletterProvider) =>
  t.rpc<null>("company_set_newsletter_provider", { _company: company(companyId), _provider: provider });

// ---------- Leverbonnen: eigen document, eigen nummerreeks, zonder prijzen ----------

export type DeliveryNoteStatus = "concept" | "klaar" | "geleverd";
export type DeliveryNote = {
  id: string; number: number; customer_id: string; street: string; house_number: string; postal_code: string; city: string;
  delivery_date: string | null; order_reference: string; notes: string; status: DeliveryNoteStatus; delivered_at: string | null; shop_order_id: string | null;
};
export type DeliveryLine = { position: number; sku: string; description: string; quantity: number; unit: string };
export type DeliveryLineInput = { sku: string; description: string; quantity: number; unit: string };
export type DeliveryNoteInput = {
  id: string | null; customerId: string; street: string; house_number: string; postal_code: string; city: string;
  deliveryDate: string | null; orderReference: string; notes: string; lines: DeliveryLineInput[];
};

export async function listDeliveryNotes(t: PilotTransport, companyId: string): Promise<DeliveryNote[]> {
  const rows = await t.select<DeliveryNote>("company_delivery_notes", {
    columns: "id,number,customer_id,street,house_number,postal_code,city,delivery_date,order_reference,notes,status,delivered_at,shop_order_id",
    eq: { company_id: company(companyId) }, order: [{ column: "number", ascending: false }],
  });
  return rows.map((n) => ({ ...n, number: Number(n.number), delivery_date: day(n.delivery_date), delivered_at: stamp(n.delivered_at) }));
}

export async function listDeliveryLines(t: PilotTransport, companyId: string, noteId: string): Promise<DeliveryLine[]> {
  const rows = await t.select<DeliveryLine>("company_delivery_note_lines", {
    columns: "position,sku,description,quantity,unit", eq: { company_id: company(companyId), delivery_note_id: noteId }, order: [{ column: "position" }],
  });
  return rows.map((l) => ({ ...l, position: Number(l.position), quantity: Number(l.quantity) }));
}

export const saveDeliveryNote = async (t: PilotTransport, companyId: string, n: DeliveryNoteInput) =>
  t.rpc<string>("company_save_delivery_note", {
    _company: company(companyId), _id: n.id, _customer: n.customerId, _street: n.street, _house_number: n.house_number,
    _postal_code: n.postal_code, _city: n.city, _delivery_date: n.deliveryDate, _order_reference: n.orderReference, _notes: n.notes, _lines: n.lines,
  });

export const setDeliveryNoteStatus = async (t: PilotTransport, companyId: string, id: string, status: DeliveryNoteStatus) =>
  t.rpc<null>("company_set_delivery_note_status", { _company: company(companyId), _id: id, _status: status });

export const setDocumentMode = async (t: PilotTransport, companyId: string, d: { mode: DocumentMode; deliveryPrefix: string; shopOrders: boolean }) =>
  t.rpc<null>("company_set_document_mode", { _company: company(companyId), _mode: d.mode, _delivery_prefix: d.deliveryPrefix, _shop_orders: d.shopOrders });

// ---------- Webshopbestellingen en conceptfacturen (alleen de zaakvoerder) ----------

export type ShopSource = { id: string; name: string; platform: string; active: boolean };
export type ShopOrderStatus = "te_controleren" | "concept_klaar" | "elders_gefactureerd";
export type ShopOrder = {
  id: string; source_id: string; external_order_id: string; order_reference: string; status: ShopOrderStatus; review_reasons: string[];
  currency: string; grand_total: string | null; customer_name: string; duplicate_events: number; received_at: string | null;
};
/** Bedragen blijven tekst, precies zoals de winkel ze aanleverde: er wordt niets herrekend of afgerond. */
export type DraftInvoice = {
  id: string; shop_order_id: string; order_reference: string; currency: string; customer_name: string; customer_email: string; customer_vat_number: string;
  street: string; house_number: string; postal_code: string; city: string; country: string;
  shipping_description: string; shipping_net: string | null; shipping_tax: string | null; shipping_total: string | null;
  discount_description: string; discount_net: string | null; discount_tax: string | null; discount_total: string | null;
  net_total: string; tax_total: string; grand_total: string;
};
export type DraftInvoiceLine = {
  position: number; sku: string; description: string; quantity: string; unit_price: string | null; discount: string | null;
  tax_rate: string; net: string; tax: string; total: string;
};
export type IntakeResult = { order: string; status: ShopOrderStatus; duplicate: boolean };

const amount = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));

export const listShopSources = async (t: PilotTransport, companyId: string) =>
  t.select<ShopSource>("company_shop_sources", { columns: "id,name,platform,active", eq: { company_id: company(companyId) }, order: [{ column: "name" }] });

export async function listShopOrders(t: PilotTransport, companyId: string): Promise<ShopOrder[]> {
  const rows = await t.select<ShopOrder>("company_shop_orders", {
    columns: "id,source_id,external_order_id,order_reference,status,review_reasons,currency,grand_total,customer_name,duplicate_events,received_at",
    eq: { company_id: company(companyId) }, order: [{ column: "received_at", ascending: false }],
  });
  return rows.map((o) => ({ ...o, grand_total: amount(o.grand_total), duplicate_events: Number(o.duplicate_events), received_at: stamp(o.received_at), review_reasons: o.review_reasons ?? [] }));
}

const DRAFT_AMOUNTS = ["shipping_net", "shipping_tax", "shipping_total", "discount_net", "discount_tax", "discount_total"] as const;
export async function listDraftInvoices(t: PilotTransport, companyId: string): Promise<DraftInvoice[]> {
  const rows = await t.select<DraftInvoice>("company_draft_invoices", {
    columns: "id,shop_order_id,order_reference,currency,customer_name,customer_email,customer_vat_number,street,house_number,postal_code,city,country,"
      + "shipping_description,shipping_net,shipping_tax,shipping_total,discount_description,discount_net,discount_tax,discount_total,net_total,tax_total,grand_total",
    eq: { company_id: company(companyId) },
  });
  return rows.map((d) => {
    const out = { ...d, net_total: String(d.net_total), tax_total: String(d.tax_total), grand_total: String(d.grand_total) };
    for (const key of DRAFT_AMOUNTS) out[key] = amount(d[key]);
    return out;
  });
}

export async function listDraftInvoiceLines(t: PilotTransport, companyId: string, draftId: string): Promise<DraftInvoiceLine[]> {
  const rows = await t.select<DraftInvoiceLine>("company_draft_invoice_lines", {
    columns: "position,sku,description,quantity,unit_price,discount,tax_rate,net,tax,total",
    eq: { company_id: company(companyId), draft_invoice_id: draftId }, order: [{ column: "position" }],
  });
  return rows.map((l) => ({
    ...l, position: Number(l.position), quantity: String(l.quantity), unit_price: amount(l.unit_price), discount: amount(l.discount),
    tax_rate: String(l.tax_rate), net: String(l.net), tax: String(l.tax), total: String(l.total),
  }));
}

export const saveShopSource = async (t: PilotTransport, companyId: string, s: { id?: string | null; name: string; platform: string; active: boolean }) =>
  t.rpc<string>("company_save_shop_source", { _company: company(companyId), _id: s.id ?? null, _name: s.name, _platform: s.platform, _active: s.active });

/** Leest één bestelling in het neutrale formaat in. De database beslist: conceptfactuur, te controleren of al elders gefactureerd. */
export const intakeShopOrder = async (t: PilotTransport, companyId: string, sourceId: string, payload: Record<string, unknown>) =>
  t.rpc<IntakeResult>("company_intake_shop_order", { _company: company(companyId), _source: sourceId, _payload: payload });

export const deliveryNoteFromOrder = async (t: PilotTransport, companyId: string, orderId: string) =>
  t.rpc<string>("company_delivery_note_from_order", { _company: company(companyId), _order: orderId });
