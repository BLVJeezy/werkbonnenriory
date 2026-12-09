import type { PilotTransport } from "../transport";

/**
 * Het enige loket van het platformbeheer: uitsluitend benoemde beheerfuncties, geen enkele
 * tabel. Elke functie kijkt in de database zelf na of de aanvrager platformbeheerder is.
 */
export const PLATFORM_RPCS = [
  "platform_admin_whoami",
  "platform_admin_overview",
  "platform_admin_company",
  "platform_admin_create_company",
  "platform_admin_add_member",
  "platform_admin_set_member",
  "platform_admin_set_company_active",
  "platform_admin_set_modules",
] as const;
export type PlatformRpc = (typeof PLATFORM_RPCS)[number];

export type PlatformTransport = {
  auth: PilotTransport["auth"];
  rpc<T>(fn: PlatformRpc, args: Record<string, unknown>): Promise<T>;
};
