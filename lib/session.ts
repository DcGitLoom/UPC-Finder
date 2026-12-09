import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/*
 * Passcode session cookie (Phases 1-3).
 * Value: "v1.<expiresAtMs>.<signature>". The signature is an HMAC of the
 * version, expiry and passcode, keyed with SESSION_SECRET, so changing either
 * the passcode or the secret signs everyone out.
 */
export const SESSION_COOKIE = "pcf_session";
export const SESSION_MAX_AGE_S = 30 * 24 * 60 * 60; // 30 days

function sign(expiresAt: number, secret: string, passcode: string): string {
  return createHmac("sha256", secret).update(`v1.${expiresAt}.${passcode}`).digest("base64url");
}

/** Constant-time string comparison (hashes first so lengths always match). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function createSessionValue(secret: string, passcode: string, now = Date.now()): string {
  const expiresAt = now + SESSION_MAX_AGE_S * 1000;
  return `v1.${expiresAt}.${sign(expiresAt, secret, passcode)}`;
}

export function verifySessionValue(
  value: string | undefined,
  secret: string,
  passcode: string,
  now = Date.now(),
): boolean {
  if (!value) return false;
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const expiresAt = Number(parts[1]);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return false;
  return safeEqual(parts[2], sign(expiresAt, secret, passcode));
}
