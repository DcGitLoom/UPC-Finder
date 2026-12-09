import "server-only";
import { describeProduct, type DescribeOptions, type Photos, type Product } from "./ai";
import { getCodeCache, isValidCode, type CodeCache } from "./code-cache";
import { lookupPackaged, type LookupDeps, type PackagedMatch } from "./lookup";
import { matchPlu, type PluMatch } from "./plu";
import { parseSize } from "./sizes";
import type { RetakeReason, ScanResult } from "./scan-types";

/*
 * Photo -> product description (AI) -> code (PLU list or product database).
 * The AI's description is only ever used as search input, never as the code.
 */

export type ScanOptions = DescribeOptions & {
  /** Product database rate limit check (lib/limits.ts). */
  allowSearch?: LookupDeps["allowSearch"];
};

/**
 * One photo is the first try; two photos (the retake plus the first photo)
 * is the last try. When the app isn't sure, the first try asks for another
 * photo and the last try says "not found": it never offers a code it can't confirm.
 */
export async function scanProduct(photos: Photos, options: ScanOptions = {}): Promise<ScanResult> {
  const lastTry = Array.isArray(photos) && photos.length > 1;
  const fake = fakeResult(process.env, lastTry);
  if (fake) return fake;

  const described = await describeProduct(photos, options);
  if (!described.ok) return { status: described.reason };
  return findCode(described.product, {
    lookup: (p) => lookupPackaged(p, { allowSearch: options.allowSearch }),
    lastTry,
  });
}

export type FindCodeDeps = {
  cache?: CodeCache;
  lookup?: (product: Product) => Promise<PackagedMatch>;
  plu?: (name: string, variant: string, organic: boolean) => PluMatch;
  /** The retake: if still unsure, say "not found" instead of asking again. */
  lastTry?: boolean;
};

/** AI description -> code. Exported for tests. */
export async function findCode(product: Product, deps: FindCodeDeps = {}): Promise<ScanResult> {
  const unsure = (reason: RetakeReason): ScanResult =>
    deps.lastTry ? { status: "not_found", product } : { status: "retake", product, reason };

  // Not sure what it is: no lookup, no cache.
  if (product.confidence === "low") return unsure("unclear");
  // A packaged item can only be confirmed with its brand and size (each size has its own code).
  if (product.type === "packaged" && !product.brand.trim()) return unsure("label");
  if (product.type === "packaged" && !product.size.trim()) return unsure("size");

  const cache = deps.cache ?? getCodeCache();
  const cached = await cache.get(product).catch(() => null);
  if (cached) return { status: "found", product, ...cached };

  // Produce in a bag or clamshell with a printed weight has its own barcode: the PLU is
  // only for loose produce, so a bag is looked up like any packaged item.
  const bagged = product.type === "produce" && parseSize(product.size).length > 0;
  const result = product.type === "produce" && !bagged ? fromPlu(product, deps) : await fromDatabase(product, deps);
  // No confirmed code: a better photo may help; a list of unconfirmed codes would be a guess.
  if (result.status === "not_found") return unsure(product.type === "produce" && !bagged ? "unclear" : "no_match");

  if (result.status === "found" && isValidCode(result.code)) {
    const { code, source, match } = result;
    await cache.set(product, { code, source, match }).catch(() => {});
  }
  return result;
}

function fromPlu(product: Product, deps: FindCodeDeps): ScanResult {
  const match = (deps.plu ?? matchPlu)(product.name, product.variant, product.organic);
  if (match.kind === "found") {
    const { code, label, size } = match.option;
    return { status: "found", product, code: { kind: "PLU", value: code }, source: "plu", match: { label, size } };
  }
  if (match.kind === "choices") {
    const options = match.options.map((o) => ({ code: { kind: "PLU" as const, value: o.code }, label: o.label, size: o.size, measure: o.measure }));
    return { status: "choices", product, options, source: "plu" };
  }
  return { status: "not_found", product };
}

async function fromDatabase(product: Product, deps: FindCodeDeps): Promise<ScanResult> {
  const match = await (deps.lookup ?? ((p) => lookupPackaged(p)))(product);
  if (match.kind === "found") {
    const { code, label, size } = match.option;
    return { status: "found", product, code, source: match.source, match: { label, size } };
  }
  // Several possible codes, or one the database can't confirm (no size or brand listed):
  // not shown, because it would be a guess.
  return { status: "not_found", product };
}

/* ---------- Test-only fake AI (never active in production) ---------- */

const FAKE_PRODUCT: Product = {
  type: "packaged",
  name: "Test Crackers",
  brand: "Sample Brand",
  size: "200 g",
  variant: "Original",
  organic: false,
  confidence: "high",
};

export function fakeResult(env: Record<string, string | undefined> = process.env, lastTry = false): ScanResult | null {
  if (env.NODE_ENV === "production") return null;
  switch (env.SCAN_FAKE) {
    case "retake":
      // First photo: ask for another one. Second photo: found.
      if (!lastTry) return { status: "retake", product: { ...FAKE_PRODUCT, size: "" }, reason: "size" };
      return fakeResult({ ...env, SCAN_FAKE: "found" });
    case "found":
      // 012345678905 is a made-up test UPC with a valid check digit.
      return {
        status: "found",
        product: FAKE_PRODUCT,
        code: { kind: "UPC", value: "012345678905" },
        source: "off",
        match: { label: "Sample Brand Test Crackers Original", size: "200 g" },
      };
    case "produce":
      return {
        status: "found",
        product: { ...FAKE_PRODUCT, type: "produce", name: "Lime", brand: "", size: "", variant: "" },
        code: { kind: "PLU", value: "4048" },
        source: "plu",
        match: { label: "Regular (limes)", size: "All sizes" },
      };
    case "choices":
      return {
        status: "choices",
        product: { ...FAKE_PRODUCT, type: "produce", name: "Hass avocado", brand: "", size: "", variant: "" },
        options: [
          { code: { kind: "PLU", value: "4046" }, label: "Hass (avocados)", size: "Small", measure: "60 size and smaller; Average Fruit Weight = less than 190g" },
          { code: { kind: "PLU", value: "4225" }, label: "Hass (avocados)", size: "Large", measure: "48 and 40 size; Average Fruit Weight = 190g - under 315g" },
        ],
        source: "plu",
      };
    case "not_found":
      return { status: "not_found", product: { ...FAKE_PRODUCT, confidence: "low" } };
    case "limit":
      return { status: "limit" };
    case "busy":
      return { status: "busy" };
    case "error":
      return { status: "error" };
    default:
      return null;
  }
}
