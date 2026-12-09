import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/*
 * Passcode session cookie (Phases 1-3).
 * Value: "v2.<deviceId>.<expiresAtMs>.<signature>". The signature is an HMAC of
 * the device id, expiry and passcode, keyed with SESSION_SECRET, so it can't
 * be edited, and changing the passcode or the secret signs everyone out.
 * The device id is what the per-device scan limit counts; deleting the cookie
 * signs the phone out, so it can't be used to skip the limit.
 */
export const SESSION_COOKIE = "pcf_session";
export const SESSION_MAX_AGE_S = 30 * 24 * 60 * 60; // 30 days

function sign(deviceId: string, expiresAt: number, secret: string, passcode: string): string {
  return createHmac("sha256", secret).update(`v2.${deviceId}.${expiresAt}.${passcode}`).digest("base64url");
}

/** Constant-time string comparison (hashes first so lengths always match). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function newDeviceId(): string {
  return randomBytes(16).toString("base64url");
}

export function createSessionValue(
  secret: string,
  passcode: string,
  now = Date.now(),
  deviceId = newDeviceId(),
): string {
  const expiresAt = now + SESSION_MAX_AGE_S * 1000;
  return `v2.${deviceId}.${expiresAt}.${sign(deviceId, expiresAt, secret, passcode)}`;
}

/** Returns the device id if the cookie is valid and not expired, otherwise null. */
export function verifySessionValue(
  value: string | undefined,
  secret: string,
  passcode: string,
  now = Date.now(),
): string | null {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length !== 4 || parts[0] !== "v2") return null;
  const [, deviceId, expiresRaw, signature] = parts;
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(deviceId)) return null;
  const expiresAt = Number(expiresRaw);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return null;
  return safeEqual(signature, sign(deviceId, expiresAt, secret, passcode)) ? deviceId : null;
}
