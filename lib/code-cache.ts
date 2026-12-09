import "server-only";
import { createHash } from "node:crypto";
import type { Redis } from "@upstash/redis";
import type { Product } from "./ai";
import { toShelfCode } from "./gtin";
import { redisFromEnv } from "./redis";
import type { CodeSource, ScanCode } from "./scan-types";

/*
 * Found-code cache. The AI is still called on every scan (the key comes from its
 * answer); a hit skips the PLU match / product database search after it.
 *
 * - Key: type, brand, name, size, variant, organic from the AI answer, lower-cased with
 *   extra spaces removed, hashed: pcf:code:<sha256>.
 * - Value: only the code, where it came from and the matched listing's label and size.
 *   No photo, user or device.
 * - 24-hour expiry. Upstash when set up, memory otherwise (or when Upstash fails).
 * - Only "found" codes from confident answers that pass the code checks are stored.
 */

export const CODE_CACHE_TTL_S = 24 * 60 * 60;

export type CachedCode = {
  code: ScanCode;
  source: CodeSource;
  match: { label: string; size: string };
};

export interface CodeCache {
  get(product: Product): Promise<CachedCode | null>;
  set(product: Product, value: CachedCode): Promise<void>;
}

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

export function cacheKey(product: Product): string {
  const parts = [product.type, product.brand, product.name, product.size, product.variant, product.organic ? "organic" : ""];
  const hash = createHash("sha256").update(JSON.stringify(parts.map(norm))).digest("hex");
  return `pcf:code:${hash}`;
}

/** The same checks a fresh lookup passes: PLU is 4 digits (5 with organic 9); UPC/EAN pass the check digit. */
export function isValidCode(code: ScanCode | undefined): boolean {
  if (!code || typeof code.value !== "string") return false;
  if (code.kind === "PLU") return /^9?[34]\d{3}$/.test(code.value);
  const shelf = toShelfCode(code.value);
  return shelf !== null && shelf.kind === code.kind && shelf.value === code.value;
}

function isCachedCode(v: unknown): v is CachedCode {
  const c = v as CachedCode;
  return (
    !!c &&
    isValidCode(c.code) &&
    ["plu", "off", "upcitemdb"].includes(c.source) &&
    typeof c.match?.label === "string" &&
    typeof c.match?.size === "string"
  );
}

/** Low-confidence answers never read or write the cache. */
const usable = (product: Product) => product.confidence !== "low";

export class MemoryCodeCache implements CodeCache {
  private entries = new Map<string, { value: CachedCode; expires: number }>();
  constructor(private now: () => number = Date.now) {}

  async get(product: Product) {
    if (!usable(product)) return null;
    const key = cacheKey(product);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expires <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(product: Product, value: CachedCode) {
    if (!usable(product) || !isCachedCode(value)) return;
    if (this.entries.size >= 5000) this.entries.clear(); // keep memory bounded
    this.entries.set(cacheKey(product), { value, expires: this.now() + CODE_CACHE_TTL_S * 1000 });
  }
}

export class UpstashCodeCache implements CodeCache {
  constructor(private redis: Redis) {}

  async get(product: Product) {
    if (!usable(product)) return null;
    const value = await this.redis.get<unknown>(cacheKey(product));
    return isCachedCode(value) ? value : null;
  }

  async set(product: Product, value: CachedCode) {
    if (!usable(product) || !isCachedCode(value)) return;
    await this.redis.set(cacheKey(product), value, { ex: CODE_CACHE_TTL_S });
  }
}

/** Upstash first; if it fails, that call uses memory. A cache problem never fails a scan. */
export class ResilientCodeCache implements CodeCache {
  constructor(
    private primary: CodeCache,
    private backup: CodeCache,
  ) {}

  async get(product: Product) {
    try {
      return await this.primary.get(product);
    } catch (e) {
      console.error(`[cache] Upstash get failed, using memory: ${e instanceof Error ? e.message : "unknown"}`);
      return this.backup.get(product);
    }
  }

  async set(product: Product, value: CachedCode) {
    try {
      await this.primary.set(product, value);
    } catch (e) {
      console.error(`[cache] Upstash set failed, using memory: ${e instanceof Error ? e.message : "unknown"}`);
      await this.backup.set(product, value);
    }
  }
}

export function codeCacheFromEnv(env: Record<string, string | undefined> = process.env): CodeCache {
  const memory = new MemoryCodeCache();
  const redis = redisFromEnv(env);
  return redis ? new ResilientCodeCache(new UpstashCodeCache(redis), memory) : memory;
}

let shared: CodeCache | null = null;

export function getCodeCache(): CodeCache {
  shared ??= codeCacheFromEnv();
  return shared;
}
