export type ProductLine = { name: string; quantity: number; amount: number; source?: "app" | "simpla"; date?: string; invoiceNumber?: string; sourceProductId?: string; productId?: string };
export type ProductGroup = { key: string; label: string; match: (name: string) => boolean };

const n = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** Vaste dashboardgroepen: drie camera-inspecties apart, septische put, alle regenputreinigingen, riostoppen. */
export const PRODUCT_GROUPS: ProductGroup[] = [
  { key: "cam32", label: "Camera-inspectie 32-50", match: (s) => n(s).includes("camera-inspectie 32-50") },
  { key: "cam75", label: "Camera-inspectie 75-110", match: (s) => n(s).includes("camera-inspectie 75-110") },
  { key: "cam125", label: "Camera-inspectie 125-250", match: (s) => n(s).includes("camera-inspectie 125-250") },
  { key: "septisch", label: "Ledigen septische put", match: (s) => n(s).includes("septische") },
  { key: "regenput", label: "Reiniging regenputten", match: (s) => /regen(water)?put/.test(n(s)) && n(s).includes("reiniging") },
  { key: "riostop", label: "Riostoppen / inspectiepunten", match: (s) => n(s).includes("riostop") || n(s).includes("inspectiepunt") },
];

export function productRevenue(lines: ProductLine[], groups = PRODUCT_GROUPS) {
  return groups.map((g) => {
    const hit = lines.filter((l) => g.match(l.name));
    return {
      key: g.key, label: g.label,
      quantity: hit.reduce((s, l) => s + l.quantity, 0),
      amount: Math.round(hit.reduce((s, l) => s + l.amount, 0) * 100) / 100,
    };
  });
}

/** Only choose which existing groups are displayed; classification and totals remain unchanged. */
export function visibleProductGroups(raw: unknown): ProductGroup[] {
  if (!Array.isArray(raw)) return PRODUCT_GROUPS;
  return PRODUCT_GROUPS.filter((group) => raw.includes(group.key));
}

export type DashboardProduct = { id: string; name: string };
const productName = (value: string) => n(value.split(/\r?\n/)[0] ?? "").trim().replace(/\s+/g, " ");

/** Old snapshots have no catalogue ID: accept only an exact, unambiguous product name. */
export function linkedDashboardProduct(line: Pick<ProductLine, "name" | "productId">, products: DashboardProduct[]) {
  if (line.productId) return products.find(p => p.id === line.productId);
  const matches = products.filter(p => productName(p.name) === productName(line.name));
  return matches.length === 1 ? matches[0] : undefined;
}

/** Keep Riory's existing groups, but only where its own catalogue actually contains those products. */
export function companyProductGroups(products: DashboardProduct[], home: boolean): ProductGroup[] {
  const legacy = home ? PRODUCT_GROUPS.filter(g => products.some(p => g.match(p.name))) : [];
  return [...legacy, ...products.filter(p => !legacy.some(g => g.match(p.name))).map(p => ({
    key: p.id, label: p.name, match: (name: string) => linkedDashboardProduct({ name }, products)?.id === p.id,
  }))];
}

export function linkedProductLines(lines: ProductLine[], products: DashboardProduct[]): ProductLine[] {
  return lines.flatMap(line => {
    const product = linkedDashboardProduct(line, products);
    return product ? [{ ...line, name: product.name, productId: product.id }] : [];
  });
}

/** An inherited selection of obsolete Riory keys must not hide another company's own products. */
export function visibleCompanyProductGroups(groups: ProductGroup[], raw: unknown): ProductGroup[] {
  if (!Array.isArray(raw)) return groups;
  if (raw.length === 0) return [];
  const selected = groups.filter(g => raw.includes(g.key));
  return selected.length ? selected : groups;
}
