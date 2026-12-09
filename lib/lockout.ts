/*
 * Wrong-passcode lockout: 10 wrong tries from one IP address locks it out for
 * 15 minutes. IP addresses live only in this server's memory; they are never
 * written to disk or a database.
 *
 * Best-effort: each server instance has its own memory and a restart clears
 * it. Good enough while one person tests; sign-in replaces the passcode
 * before the Phase 4 pilot.
 */
export const MAX_TRIES = 10;
export const LOCK_MS = 15 * 60 * 1000;
const MAX_ENTRIES = 10_000;

type Entry = { fails: number; lastFailAt: number; lockedUntil: number };

export class Lockout {
  private entries = new Map<string, Entry>();

  isLocked(ip: string, now = Date.now()): boolean {
    const e = this.entries.get(ip);
    return !!e && e.lockedUntil > now;
  }

  /** Record a wrong try. Returns true if this try locked the IP out. */
  recordFailure(ip: string, now = Date.now()): boolean {
    this.prune(now);
    let e = this.entries.get(ip);
    // Wrong tries older than the lock window are forgotten.
    if (!e || now - e.lastFailAt > LOCK_MS) e = { fails: 0, lastFailAt: now, lockedUntil: 0 };
    e.fails += 1;
    e.lastFailAt = now;
    if (e.fails >= MAX_TRIES) {
      e.fails = 0;
      e.lockedUntil = now + LOCK_MS;
    }
    this.entries.set(ip, e);
    return e.lockedUntil > now;
  }

  reset(ip: string): void {
    this.entries.delete(ip);
  }

  private prune(now: number): void {
    if (this.entries.size < MAX_ENTRIES) return;
    for (const [ip, e] of this.entries) {
      if (e.lockedUntil <= now && now - e.lastFailAt > LOCK_MS) this.entries.delete(ip);
    }
  }
}

/** Client IP as Vercel reports it. Used only for the lockout, never stored. */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}
