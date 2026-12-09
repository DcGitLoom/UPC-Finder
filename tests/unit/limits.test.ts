import { describe, expect, it, vi } from "vitest";
import type { Redis } from "@upstash/redis";
import {
  MemoryLimits,
  ResilientLimits,
  UpstashLimits,
  hashIp,
  limitsFromEnv,
  storeDailyCap,
  storeDayKey,
  storeTimeZone,
  type Limits,
} from "@/lib/limits";

vi.spyOn(console, "error").mockImplementation(() => {});
vi.spyOn(console, "warn").mockImplementation(() => {});

describe("store day in STORE_TZ", () => {
  it("rolls over at local midnight, not UTC midnight", () => {
    // Regina is UTC-6 all year (no daylight saving).
    expect(storeDayKey(new Date("2026-12-10T05:59:00Z"), "America/Regina")).toBe("2026-12-09");
    expect(storeDayKey(new Date("2026-12-10T06:00:00Z"), "America/Regina")).toBe("2026-12-10");
  });
  it("handles daylight saving time zones", () => {
    // Toronto in July is UTC-4.
    expect(storeDayKey(new Date("2026-07-02T03:59:00Z"), "America/Toronto")).toBe("2026-07-01");
    expect(storeDayKey(new Date("2026-07-02T04:00:00Z"), "America/Toronto")).toBe("2026-07-02");
  });
  it("falls back to America/Regina for a bad or missing STORE_TZ", () => {
    expect(storeTimeZone({ STORE_TZ: "Mars/Olympus" })).toBe("America/Regina");
    expect(storeTimeZone({})).toBe("America/Regina");
    expect(storeTimeZone({ STORE_TZ: "America/Toronto" })).toBe("America/Toronto");
  });
  it("reads STORE_DAILY_CAP, default 450", () => {
    expect(storeDailyCap({})).toBe(450);
    expect(storeDailyCap({ STORE_DAILY_CAP: "100" })).toBe(100);
    expect(storeDailyCap({ STORE_DAILY_CAP: "-3" })).toBe(450);
    expect(storeDailyCap({ STORE_DAILY_CAP: "lots" })).toBe(450);
  });
});

describe("in-memory limits", () => {
  it("allows 10 scans per minute per device", async () => {
    const clock = { t: 0 };
    const limits = new MemoryLimits({}, () => clock.t);
    for (let i = 0; i < 10; i++) expect(await limits.allowDeviceScan("phone-a")).toBe(true);
    expect(await limits.allowDeviceScan("phone-a")).toBe(false);
    expect(await limits.allowDeviceScan("phone-b")).toBe(true); // other devices unaffected
    clock.t = 60_001;
    expect(await limits.allowDeviceScan("phone-a")).toBe(true);
  });

  it("enforces the store cap and resets at midnight in STORE_TZ", async () => {
    const clock = { t: Date.parse("2026-12-10T05:00:00Z") }; // 11 pm in Regina
    const limits = new MemoryLimits({ STORE_DAILY_CAP: "3", STORE_TZ: "America/Regina" }, () => clock.t);
    expect(await limits.reserveStoreCall()).toBe(true);
    expect(await limits.reserveStoreCall()).toBe(true);
    expect(await limits.reserveStoreCall()).toBe(true);
    expect(await limits.reserveStoreCall()).toBe(false);
    clock.t = Date.parse("2026-12-10T05:59:00Z"); // 11:59 pm, same store day
    expect(await limits.reserveStoreCall()).toBe(false);
    clock.t = Date.parse("2026-12-10T06:00:00Z"); // midnight in Regina
    expect(await limits.reserveStoreCall()).toBe(true);
  });
});

/** Just enough of the Upstash Redis client for the lockout and store cap. */
function fakeRedis() {
  const data = new Map<string, number>();
  const ttl = new Map<string, number>();
  const redis = {
    incr: vi.fn(async (k: string) => {
      const v = (data.get(k) ?? 0) + 1;
      data.set(k, v);
      return v;
    }),
    expire: vi.fn(async (k: string, s: number) => {
      ttl.set(k, s);
      return 1;
    }),
    set: vi.fn(async (k: string, v: number, opts?: { ex?: number }) => {
      data.set(k, v);
      if (opts?.ex) ttl.set(k, opts.ex);
      return "OK";
    }),
    del: vi.fn(async (k: string) => (data.delete(k) ? 1 : 0)),
    exists: vi.fn(async (k: string) => (data.has(k) ? 1 : 0)),
  };
  return { redis: redis as unknown as Redis, data, ttl };
}

describe("Upstash limits", () => {
  it("locks an IP for 15 minutes on the 10th wrong try", async () => {
    const { redis, ttl } = fakeRedis();
    const limits = new UpstashLimits(redis, {});
    for (let i = 1; i <= 9; i++) expect(await limits.recordWrongPasscode("ipkey")).toBe(false);
    expect(await limits.isLockedOut("ipkey")).toBe(false);
    expect(await limits.recordWrongPasscode("ipkey")).toBe(true);
    expect(await limits.isLockedOut("ipkey")).toBe(true);
    expect(ttl.get("pcf:lock:ipkey")).toBe(900);
  });

  it("counts the store cap per store day with a 48 h expiry", async () => {
    const { redis, data, ttl } = fakeRedis();
    const clock = { t: Date.parse("2026-12-10T05:30:00Z") };
    const limits = new UpstashLimits(redis, { STORE_DAILY_CAP: "2", STORE_TZ: "America/Regina" }, () => clock.t);
    expect(await limits.reserveStoreCall()).toBe(true);
    expect(await limits.reserveStoreCall()).toBe(true);
    expect(await limits.reserveStoreCall()).toBe(false);
    expect(data.get("pcf:store:2026-12-09")).toBe(3);
    expect(ttl.get("pcf:store:2026-12-09")).toBe(172800);
    clock.t = Date.parse("2026-12-10T06:00:00Z");
    expect(await limits.reserveStoreCall()).toBe(true);
  });
});

describe("product database limits", () => {
  it("allows 10 Open Food Facts searches per minute, store-wide", async () => {
    const clock = { t: 0 };
    const limits = new MemoryLimits({}, () => clock.t);
    for (let i = 0; i < 10; i++) expect(await limits.allowDatabaseSearch("off")).toBe(true);
    expect(await limits.allowDatabaseSearch("off")).toBe(false);
    clock.t = 60_001;
    expect(await limits.allowDatabaseSearch("off")).toBe(true);
  });

  it("allows 90 UPCitemdb searches per store day (memory and Upstash)", async () => {
    const clock = { t: Date.parse("2026-12-10T05:30:00Z") };
    const env = { STORE_TZ: "America/Regina" };
    const { redis, data } = fakeRedis();
    for (const limits of [new MemoryLimits(env, () => clock.t), new UpstashLimits(redis, env, () => clock.t)]) {
      clock.t = Date.parse("2026-12-10T05:30:00Z");
      for (let i = 0; i < 90; i++) expect(await limits.allowDatabaseSearch("upcitemdb")).toBe(true);
      expect(await limits.allowDatabaseSearch("upcitemdb")).toBe(false);
      clock.t = Date.parse("2026-12-10T06:00:00Z"); // next store day
      expect(await limits.allowDatabaseSearch("upcitemdb")).toBe(true);
    }
    expect(data.get("pcf:upcdb:2026-12-09")).toBe(91);
  });
});

describe("choosing limits", () => {
  it("uses memory when Upstash env vars are missing", () => {
    expect(limitsFromEnv({}).kind).toBe("memory");
  });
  it("uses Upstash when both env vars are set (either naming style)", () => {
    expect(limitsFromEnv({ UPSTASH_REDIS_REST_URL: "https://x.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" }).kind).toBe("upstash");
    expect(limitsFromEnv({ KV_REST_API_URL: "https://x.upstash.io", KV_REST_API_TOKEN: "t" }).kind).toBe("upstash");
  });
  it("falls back to memory for a call when Upstash fails", async () => {
    const broken = {
      kind: "upstash",
      reserveStoreCall: vi.fn(async () => {
        throw new Error("network down");
      }),
    } as unknown as Limits;
    const backup = new MemoryLimits({ STORE_DAILY_CAP: "1" });
    const limits = new ResilientLimits(broken, backup);
    expect(await limits.reserveStoreCall()).toBe(true);
    expect(await limits.reserveStoreCall()).toBe(false);
  });
  it("never stores a raw IP", () => {
    const key = hashIp("203.0.113.7", "secret".repeat(6));
    expect(key).not.toContain("203");
    expect(key).toBe(hashIp("203.0.113.7", "secret".repeat(6)));
  });
});
