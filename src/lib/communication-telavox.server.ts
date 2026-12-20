import { TELAVOX_BASE_URL, TELAVOX_SECRET } from "./communication-sync";

/**
 * Telavox CAPI access, behind one gate. Nothing in the app may call a history or recording endpoint except through
 * `telavoxGate`, which first has Telavox itself state which line the key belongs to and compares that with the one
 * business line the admin permitted. A working key proves nothing about whose line it is.
 */
export type TelavoxFetch = (path: string) => Promise<Response>;
export type TelavoxIdentity = { e164: string; method: string };
export type TelavoxProver = (fetch: TelavoxFetch) => Promise<TelavoxIdentity | null>;

/**
 * The documented operation that states which extension and number a key belongs to.
 *
 * The official specification (developer.telavox.com/api/spec/capi, v1.1.0, 144 paths, read 20 Dec 2026) has none:
 * - `/v1/extensions/users/me/...` only offers call history, recordings, transcriptions, profiles, dial, hangup and sms.
 *   History and recordings return real call data and carry no own number; profiles return `accountId`, `key` and
 *   settings, whose relation to an extension or number is not documented.
 * - `/v1/extensions/users` and `/v1/extensions/users/{user}` return `fixedNumber.e164Number`, but list every user the
 *   key can see and do not mark which one the key is.
 * So this returns null without making any request, and every Telavox source stays blocked, playback included.
 * Replace the body only with an operation Telavox documents as returning the caller's own extension and number.
 */
export const telavoxIdentity: TelavoxProver = async () => null;

/** Stable, non-reversible mark of the key that was in place when the line was proven. */
export async function credentialFingerprint(token: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`telavox-capi:${token}`)));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type TelavoxGateResult =
  | { ok: true; fetch: TelavoxFetch; identity: TelavoxIdentity; fingerprint: string }
  /** `revoke`: an earlier proof no longer holds, so the stored verification must be withdrawn. */
  | { ok: false; code: "secret_missing" | "telavox_line_unconfirmed" | "telavox_credential_changed" | "telavox_identity_unproven" | "telavox_line_mismatch"; revoke: boolean };

/**
 * `line` is the permitted business line. `stored` is what was recorded at the last verification; leave it out only
 * when verifying. The returned `fetch` is the only way to reach Telavox, and it exists only after the line is proven
 * with the key that is in place right now.
 */
export async function telavoxGate(input: { line: string | null | undefined; stored?: { identity_e164?: string | null; credential_fingerprint?: string | null } | null }, prove: TelavoxProver = telavoxIdentity, token: string | undefined = process.env[TELAVOX_SECRET]): Promise<TelavoxGateResult> {
  if (!token) return { ok: false, code: "secret_missing", revoke: false };
  if (!input.line) return { ok: false, code: "telavox_line_unconfirmed", revoke: false };
  const fingerprint = await credentialFingerprint(token);
  const checking = input.stored !== undefined;
  if (checking && (!input.stored?.credential_fingerprint || input.stored.credential_fingerprint !== fingerprint)) return { ok: false, code: "telavox_credential_changed", revoke: true };
  if (checking && input.stored?.identity_e164 !== input.line) return { ok: false, code: "telavox_identity_unproven", revoke: true };
  const call: TelavoxFetch = (path) => fetch(`${TELAVOX_BASE_URL}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, redirect: "error", cache: "no-store" });
  const identity = await prove(call).catch(() => null);
  if (!identity) return { ok: false, code: "telavox_identity_unproven", revoke: checking };
  if (identity.e164 !== input.line) return { ok: false, code: "telavox_line_mismatch", revoke: checking };
  return { ok: true, fetch: call, identity, fingerprint };
}
