import "server-only";
import { createHmac } from "node:crypto";
import type { Redis } from "@upstash/redis";
import { Ratelimit } from "@upstash/ratelimit";
import { Lockout, LOCK_MS, MAX_TRIES } from "./lockout";
import { redisFromEnv } from "./redis";

/*
 * Server-side limits, shared by every server instance through Upstash Redis
 * (free tier). If the Upstash env vars are missing, or Upstash fails, the same
 * rules run in this server's memory instead (best-effort, per instance).
 *
 * - Passcode lockout: 10 wrong tries from one IP -> locked for 15 minutes.
 * - Scans per device: 10 per minute (device id comes from the signed session cookie).
 * - Store-wide daily cap: STORE_DAILY_CAP AI calls per day (default 450), resetting
 *   at midnight in STORE_TZ. Claude fallback calls count toward the same cap.
 * - Product databases, store-wide: Open Food Facts name searches 10 per minute (their
 *   rule); UPCitemdb free trial searches 90 per store day (their limit is 100/day).
 *
 * Privacy: IP addresses are never stored as-is. Only a keyed hash is kept, and
 * it expires after 15 minutes.
 */

export const DEVICE_SCANS_PER_MINUTE = 10;
export const OFF_SEARCHES_PER_MINUTE = 10;
export const UPCITEMDB_SEARCHES_PER_DAY = 90;
const DEFAULT_STORE_DAILY_CAP = 450;
const DEFAULT_STORE_TZ = "America/Regina";
const DAY_KEY_TTL_S = 48 * 60 * 60;
const UPSTASH_TIMEOUT_MS = 2000;

export interface Limits {
  readonly kind: "upstash" | "memory";
  isLockedOut(ipKey: string): Promise<boolean>;
  /** Count one wrong passcode. Returns true if this try locked the IP out. */
  recordWrongPasscode(ipKey: string): Promise<boolean>;
  clearPasscodeFailures(ipKey: string): Promise<void>;
  /** One scan for this device. False if it already had 10 in the last minute. */
  allowDeviceScan(deviceId: string): Promise<boolean>;
  /** Reserve one AI call against today's store cap. False if the cap is reached. */
  reserveStoreCall(): Promise<boolean>;
  /** One product database search. False if that database's limit is reached. */
  allowDatabaseSearch(db: "off" | "upcitemdb"): Promise<boolean>;
}

type Env = Record<string, string | undefined>;

/* ---------- Settings ---------- */

export function storeDailyCap(env: Env = process.env): number {
  const n = Number.parseInt(env.STORE_DAILY_CAP ?? "", 10);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_STORE_DAILY_CAP;
}

export function storeTimeZone(env: Env = process.env): string {
  const tz = env.STORE_TZ || DEFAULT_STORE_TZ;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return tz;
  } catch {
    console.error(`[limits] STORE_TZ "${tz}" is not a valid time zone; using ${DEFAULT_STORE_TZ}`);
    return DEFAULT_STORE_TZ;
  }
}

/** The store's calendar day, e.g. "2026-12-09". The daily cap resets when this changes. */
export function storeDayKey(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Keyed hash of an IP address, so the raw IP is never stored. */
export function hashIp(ip: string, secret: string): string {
  return createHmac("sha256", secret || "pcf-ip").update(ip).digest("base64url").slice(0, 32);
}

/* ---------- In-memory version ---------- */

export class MemoryLimits implements Limits {
  readonly kind = "memory" as const;
  private lockout = new Lockout();
  private deviceHits = new Map<string, number[]>();
  private storeCounts = new Map<string, number>();
  private offHits: number[] = [];
  private upcDbCounts = new Map<string, number>();

  constructor(
    private env: Env = process.env,
    private now: () => number = Date.now,
  ) {}

  async isLockedOut(ipKey: string) {
    return this.lockout.isLocked(ipKey, this.now());
  }
  async recordWrongPasscode(ipKey: string) {
    return this.lockout.recordFailure(ipKey, this.now());
  }
  async clearPasscodeFailures(ipKey: string) {
    this.lockout.reset(ipKey);
  }

  async allowDeviceScan(deviceId: string) {
    const now = this.now();
    const recent = (this.deviceHits.get(deviceId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= DEVICE_SCANS_PER_MINUTE) {
      this.deviceHits.set(deviceId, recent);
      return false;
    }
    recent.push(now);
    this.deviceHits.set(deviceId, recent);
    if (this.deviceHits.size > 10_000) this.deviceHits.clear(); // keep memory bounded
    return true;
  }

  async reserveStoreCall() {
    const day = storeDayKey(new Date(this.now()), storeTimeZone(this.env));
    const used = this.storeCounts.get(day) ?? 0;
    if (used >= storeDailyCap(this.env)) return false;
    this.storeCounts.clear(); // only today's count matters
    this.storeCounts.set(day, used + 1);
    return true;
  }

  async allowDatabaseSearch(db: "off" | "upcitemdb") {
    const now = this.now();
    if (db === "off") {
      this.offHits = this.offHits.filter((t) => now - t < 60_000);
      if (this.offHits.length >= OFF_SEARCHES_PER_MINUTE) return false;
      this.offHits.push(now);
      return true;
    }
    const day = storeDayKey(new Date(now), storeTimeZone(this.env));
    const used = this.upcDbCounts.get(day) ?? 0;
    if (used >= UPCITEMDB_SEARCHES_PER_DAY) return false;
    this.upcDbCounts.clear();
    this.upcDbCounts.set(day, used + 1);
    return true;
  }
}

/* ---------- Upstash version ---------- */

export class UpstashLimits implements Limits {
  readonly kind = "upstash" as const;
  private deviceLimiter: Ratelimit;
  private offLimiter: Ratelimit;

  constructor(
    private redis: Redis,
    private env: Env = process.env,
    private now: () => number = Date.now,
  ) {
    this.deviceLimiter = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(DEVICE_SCANS_PER_MINUTE, "1 m"),
      prefix: "pcf:device",
      analytics: false,
      enableTelemetry: false,
      timeout: UPSTASH_TIMEOUT_MS,
    });
    this.offLimiter = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(OFF_SEARCHES_PER_MINUTE, "1 m"),
      prefix: "pcf:off",
      analytics: false,
      enableTelemetry: false,
      timeout: UPSTASH_TIMEOUT_MS,
    });
  }

  async isLockedOut(ipKey: string) {
    return (await this.redis.exists(`pcf:lock:${ipKey}`)) === 1;
  }

  async recordWrongPasscode(ipKey: string) {
    const failsKey = `pcf:fails:${ipKey}`;
    const fails = await this.redis.incr(failsKey);
    // Wrong tries are forgotten 15 minutes after the first one in a run.
    if (fails === 1) await this.redis.expire(failsKey, LOCK_MS / 1000);
    if (fails >= MAX_TRIES) {
      await this.redis.set(`pcf:lock:${ipKey}`, 1, { ex: LOCK_MS / 1000 });
      await this.redis.del(failsKey);
      return true;
    }
    return false;
  }

  async clearPasscodeFailures(ipKey: string) {
    await this.redis.del(`pcf:fails:${ipKey}`);
  }

  async allowDeviceScan(deviceId: string) {
    const { success } = await this.deviceLimiter.limit(deviceId);
    return success;
  }

  async reserveStoreCall() {
    const key = `pcf:store:${storeDayKey(new Date(this.now()), storeTimeZone(this.env))}`;
    const used = await this.redis.incr(key);
    if (used === 1) await this.redis.expire(key, DAY_KEY_TTL_S);
    return used <= storeDailyCap(this.env);
  }

  async allowDatabaseSearch(db: "off" | "upcitemdb") {
    if (db === "off") return (await this.offLimiter.limit("store")).success;
    const key = `pcf:upcdb:${storeDayKey(new Date(this.now()), storeTimeZone(this.env))}`;
    const used = await this.redis.incr(key);
    if (used === 1) await this.redis.expire(key, DAY_KEY_TTL_S);
    return used <= UPCITEMDB_SEARCHES_PER_DAY;
  }
}

/* ---------- Upstash with in-memory backup ---------- */

/** Uses Upstash; if a call to it fails, that call uses the in-memory version. */
export class ResilientLimits implements Limits {
  readonly kind = "upstash" as const;
  constructor(
    private primary: Limits,
    private backup: Limits,
  ) {}

  private async run<T>(name: keyof Limits, fn: (l: Limits) => Promise<T>): Promise<T> {
    try {
      return await fn(this.primary);
    } catch (e) {
      console.error(`[limits] Upstash ${String(name)} failed, using memory: ${e instanceof Error ? e.message : "unknown"}`);
      return fn(this.backup);
    }
  }

  isLockedOut(k: string) {
    return this.run("isLockedOut", (l) => l.isLockedOut(k));
  }
  recordWrongPasscode(k: string) {
    return this.run("recordWrongPasscode", (l) => l.recordWrongPasscode(k));
  }
  clearPasscodeFailures(k: string) {
    return this.run("clearPasscodeFailures", (l) => l.clearPasscodeFailures(k));
  }
  allowDeviceScan(id: string) {
    return this.run("allowDeviceScan", (l) => l.allowDeviceScan(id));
  }
  reserveStoreCall() {
    return this.run("reserveStoreCall", (l) => l.reserveStoreCall());
  }
  allowDatabaseSearch(db: "off" | "upcitemdb") {
    return this.run("allowDatabaseSearch", (l) => l.allowDatabaseSearch(db));
  }
}

/* ---------- Choosing one ---------- */

export function limitsFromEnv(env: Env = process.env): Limits {
  const memory = new MemoryLimits(env);
  const redis = redisFromEnv(env);
  if (!redis) {
    console.warn("[limits] Upstash env vars not set: using in-memory limits (per server instance)");
    return memory;
  }
  return new ResilientLimits(new UpstashLimits(redis, env), memory);
}

let shared: Limits | null = null;

/** One Limits object per server instance. */
export function getLimits(): Limits {
  shared ??= limitsFromEnv();
  return shared;
}
