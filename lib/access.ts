import "server-only";
import { Lockout } from "./lockout";
import { SESSION_COOKIE, SESSION_MAX_AGE_S, createSessionValue, safeEqual, verifySessionValue } from "./session";

/*
 * THE access module. Every route asks this file who the caller is.
 * Phases 1-3: a shared store passcode. Before Phase 4, only this file changes
 * (to Supabase Google sign-in + email allowlist + daily caps); routes and scan
 * logic stay the same.
 */

export type Caller = { userId: string | null; role: "associate" | "admin" };
export type AccessResult = { ok: true; caller: Caller } | { ok: false; reason: "locked_out" | "signed_out" };

export const MIN_PASSCODE_LENGTH = 8;
const MIN_SECRET_LENGTH = 32;

type Env = Record<string, string | undefined>;
type Config = { passcode: string; secret: string };

/** Returns null (and logs) if the passcode or secret is missing or too short. */
export function readConfig(env: Env = process.env): Config | null {
  const passcode = env.STORE_PASSCODE ?? "";
  const secret = env.SESSION_SECRET ?? "";
  if (passcode.length < MIN_PASSCODE_LENGTH) {
    console.error(`[access] STORE_PASSCODE must be at least ${MIN_PASSCODE_LENGTH} characters. Unlocking is disabled.`);
    return null;
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    console.error(`[access] SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters. Unlocking is disabled.`);
    return null;
  }
  return { passcode, secret };
}

/** Check a session cookie value. Used by routes (request.cookies) and pages (cookies()). */
export function checkAccessCookie(cookieValue: string | undefined, env: Env = process.env, now = Date.now()): AccessResult {
  const config = readConfig(env);
  if (config && verifySessionValue(cookieValue, config.secret, config.passcode, now)) {
    return { ok: true, caller: { userId: null, role: "associate" } };
  }
  return { ok: false, reason: "signed_out" };
}

export function checkAccess(request: { cookies: { get(name: string): { value: string } | undefined } }): AccessResult {
  return checkAccessCookie(request.cookies.get(SESSION_COOKIE)?.value);
}

export type UnlockResult =
  | { ok: true; cookie: { name: string; value: string; maxAge: number } }
  | { ok: false; reason: "locked_out" | "wrong" | "setup" };

const lockout = new Lockout();

export function unlock(
  passcode: unknown,
  ip: string,
  env: Env = process.env,
  now = Date.now(),
  locks: Lockout = lockout,
): UnlockResult {
  if (locks.isLocked(ip, now)) return { ok: false, reason: "locked_out" };
  const config = readConfig(env);
  if (!config) return { ok: false, reason: "setup" };
  if (typeof passcode !== "string" || passcode.length > 200 || !safeEqual(passcode, config.passcode)) {
    const nowLocked = locks.recordFailure(ip, now);
    return { ok: false, reason: nowLocked ? "locked_out" : "wrong" };
  }
  locks.reset(ip);
  return {
    ok: true,
    cookie: { name: SESSION_COOKIE, value: createSessionValue(config.secret, config.passcode, now), maxAge: SESSION_MAX_AGE_S },
  };
}
