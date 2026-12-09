import { describe, expect, it, vi } from "vitest";
import type { Redis } from "@upstash/redis";
import type { Product } from "@/lib/ai";
import {
  CODE_CACHE_TTL_S,
  MemoryCodeCache,
  ResilientCodeCache,
  UpstashCodeCache,
  cacheKey,
  isValidCode,
  type CachedCode,
  type CodeCache,
} from "@/lib/code-cache";
import { findCode } from "@/lib/scan";
import type { PackagedMatch } from "@/lib/lookup";

const cheerios: Product = {
  type: "packaged",
  brand: "General Mills",
  name: "Honey Nut Cheerios",
  size: "10.8 oz",
  variant: "",
  organic: false,
  confidence: "high",
};
const FOUND: PackagedMatch = {
  kind: "found",
  option: { code: { kind: "UPC", value: "016000124790" }, label: "General Mills Honey Nut Cheerios", size: "10.8 oz" },
  source: "off",
};

function setup(match: PackagedMatch = FOUND) {
  const clock = { t: 0 };
  const cache = new MemoryCodeCache(() => clock.t);
  const lookup = vi.fn(async () => match);
  return { clock, cache, lookup };
}

describe("found-code cache", () => {
  it("a hit skips the database lookup", async () => {
    const { cache, lookup } = setup();
    const first = await findCode(cheerios, { cache, lookup });
    expect(first).toMatchObject({ status: "found", code: { value: "016000124790" }, source: "off" });
    const second = await findCode({ ...cheerios, brand: "  general   MILLS " }, { cache, lookup });
    // Same product (spacing and case ignored): same code, no second lookup.
    expect(second).toMatchObject({ status: "found", code: { value: "016000124790" }, source: "off" });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("never stores 'not found' or a list to pick from", async () => {
    for (const match of [{ kind: "none" }, { kind: "choices", options: [], source: "off" }] as PackagedMatch[]) {
      const { cache, lookup } = setup(match);
      await findCode(cheerios, { cache, lookup });
      await findCode(cheerios, { cache, lookup });
      expect(lookup).toHaveBeenCalledTimes(2);
    }
  });

  it("low-confidence answers don't look up, read or write", async () => {
    const { cache, lookup } = setup();
    await findCode(cheerios, { cache, lookup }); // cached now
    const low = { ...cheerios, confidence: "low" as const };
    expect(await findCode(low, { cache, lookup })).toEqual({ status: "retake", product: low, reason: "unclear" });
    expect(await findCode(low, { cache, lookup, lastTry: true })).toEqual({ status: "not_found", product: low });
    expect(await cache.get(low)).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("a different variant, size or organic value is a different entry", async () => {
    const { cache, lookup } = setup();
    await findCode(cheerios, { cache, lookup });
    await findCode({ ...cheerios, variant: "Chocolate" }, { cache, lookup });
    await findCode({ ...cheerios, size: "18.8 oz" }, { cache, lookup });
    await findCode({ ...cheerios, organic: true }, { cache, lookup });
    expect(lookup).toHaveBeenCalledTimes(4);
    expect(cacheKey(cheerios)).not.toBe(cacheKey({ ...cheerios, organic: true }));
  });

  it("entries expire after 24 hours", async () => {
    const { clock, cache, lookup } = setup();
    await findCode(cheerios, { cache, lookup });
    clock.t = CODE_CACHE_TTL_S * 1000 - 1;
    await findCode(cheerios, { cache, lookup });
    expect(lookup).toHaveBeenCalledTimes(1);
    clock.t = CODE_CACHE_TTL_S * 1000;
    await findCode(cheerios, { cache, lookup });
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("never stores a code that fails the check digit", async () => {
    const bad: PackagedMatch = { ...FOUND, option: { ...FOUND.option, code: { kind: "UPC", value: "016000124791" } } } as PackagedMatch;
    const { cache, lookup } = setup(bad);
    await findCode(cheerios, { cache, lookup });
    expect(await cache.get(cheerios)).toBeNull();
    expect(isValidCode({ kind: "PLU", value: "94011" })).toBe(true);
    expect(isValidCode({ kind: "PLU", value: "12345" })).toBe(false);
  });

  it("caches produce codes from the PLU list too", async () => {
    const { cache } = setup();
    const lime: Product = { ...cheerios, type: "produce", brand: "", name: "lime", size: "" };
    const plu = vi.fn(() => ({ kind: "found" as const, option: { code: "4048", label: "Regular (limes)", size: "All sizes", measure: "" } }));
    expect(await findCode(lime, { cache, plu })).toMatchObject({ status: "found", code: { kind: "PLU", value: "4048" }, source: "plu" });
    await findCode(lime, { cache, plu });
    expect(plu).toHaveBeenCalledTimes(1);
  });

  it("produce uses the real PLU list end to end", async () => {
    const { cache } = setup();
    const r = await findCode({ ...cheerios, type: "produce", brand: "", name: "Hass avocado", size: "" }, { cache });
    expect(r.status).toBe("choices");
    expect(r.status === "choices" && r.options.map((o) => o.code.value).sort()).toEqual(["4046", "4225", "4770"]);
  });
});

describe("Upstash code cache", () => {
  function fakeRedis() {
    const data = new Map<string, unknown>();
    const ttl = new Map<string, number>();
    const redis = {
      get: vi.fn(async (k: string) => data.get(k) ?? null),
      set: vi.fn(async (k: string, v: unknown, opts?: { ex?: number }) => {
        data.set(k, v);
        if (opts?.ex) ttl.set(k, opts.ex);
        return "OK";
      }),
    };
    return { redis: redis as unknown as Redis, data, ttl };
  }
  const value: CachedCode = { code: { kind: "UPC", value: "016000124790" }, source: "off", match: { label: "x", size: "10.8 oz" } };

  it("stores under pcf:code:<sha256> with a 24-hour expiry and only the code details", async () => {
    const { redis, data, ttl } = fakeRedis();
    const cache = new UpstashCodeCache(redis);
    await cache.set(cheerios, value);
    const key = cacheKey(cheerios);
    expect(key).toMatch(/^pcf:code:[0-9a-f]{64}$/);
    expect(ttl.get(key)).toBe(86400);
    expect(data.get(key)).toEqual(value);
    expect(await cache.get(cheerios)).toEqual(value);
  });

  it("ignores a stored value that doesn't pass the checks", async () => {
    const { redis, data } = fakeRedis();
    data.set(cacheKey(cheerios), { code: { kind: "UPC", value: "123" }, source: "off", match: { label: "", size: "" } });
    expect(await new UpstashCodeCache(redis).get(cheerios)).toBeNull();
  });

  it("falls back to memory when Upstash fails", async () => {
    const broken: CodeCache = {
      get: vi.fn(async () => {
        throw new Error("down");
      }),
      set: vi.fn(async () => {
        throw new Error("down");
      }),
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const cache = new ResilientCodeCache(broken, new MemoryCodeCache());
    await cache.set(cheerios, value);
    expect(await cache.get(cheerios)).toEqual(value);
    errors.mockRestore();
  });
});

describe("asking for another photo instead of guessing", () => {
  const CHOICES: PackagedMatch = {
    kind: "choices",
    options: [
      { code: { kind: "UPC", value: "067000104039" }, label: "Diet coke", size: "" },
      { code: { kind: "UPC", value: "067000104848" }, label: "Diet Coke", size: "" },
    ],
    source: "off",
  };

  it("asks for the size or the brand before searching", async () => {
    const { cache, lookup } = setup();
    expect(await findCode({ ...cheerios, size: "" }, { cache, lookup })).toMatchObject({ status: "retake", reason: "size" });
    expect(await findCode({ ...cheerios, brand: "" }, { cache, lookup })).toMatchObject({ status: "retake", reason: "label" });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("never shows unconfirmed packaged codes: first a retake, then 'not found'", async () => {
    const { cache, lookup } = setup(CHOICES);
    const first = await findCode(cheerios, { cache, lookup });
    expect(first).toEqual({ status: "retake", product: cheerios, reason: "no_match" });
    const last = await findCode(cheerios, { cache, lookup, lastTry: true });
    expect(last).toEqual({ status: "not_found", product: cheerios });
    expect(JSON.stringify([first, last])).not.toMatch(/0670001/);
  });

  it("looks up bagged produce like a package, never the loose PLU", async () => {
    const { cache, lookup } = setup();
    const plu = vi.fn();
    const carrots: Product = { ...cheerios, type: "produce", brand: "", name: "Carrots", size: "1.36 kg" };
    expect(await findCode(carrots, { cache, lookup, plu })).toMatchObject({ status: "found", source: "off" });
    expect(plu).not.toHaveBeenCalled();
    // Loose produce (no printed weight) still uses the PLU list.
    const loose = vi.fn(() => ({ kind: "none" as const }));
    await findCode({ ...carrots, size: "Large" }, { cache, lookup: vi.fn(), plu: loose });
    expect(loose).toHaveBeenCalled();
  });

  it("still finds a confirmed code on the first photo", async () => {
    const { cache, lookup } = setup();
    expect(await findCode(cheerios, { cache, lookup })).toMatchObject({ status: "found" });
  });

  it("keeps produce lists: each PLU size is a real choice, not a guess", async () => {
    const { cache } = setup();
    const avocado: Product = { ...cheerios, type: "produce", brand: "", size: "", name: "Hass avocado" };
    const plu = () => ({
      kind: "choices" as const,
      options: [
        { code: "4046", label: "Hass (avocados)", size: "Small", measure: "" },
        { code: "4225", label: "Hass (avocados)", size: "Large", measure: "" },
      ],
    });
    expect(await findCode(avocado, { cache, plu })).toMatchObject({ status: "choices" });
  });
});
