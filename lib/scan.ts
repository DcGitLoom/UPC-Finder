import "server-only";
import { describeProduct, type DescribeOptions, type ImageInput, type Product } from "./ai";
import type { ScanResult } from "./scan-types";

/*
 * Photo -> product description -> code.
 * Phase 1: no code lookups yet, so every identified product is "not_found".
 * Phase 2 adds the PLU list and product database search here; the AI's
 * description is only ever used as search input, never as the code.
 */
export async function scanProduct(image: ImageInput, options: DescribeOptions = {}): Promise<ScanResult> {
  const fake = fakeResult();
  if (fake) return fake;

  const described = await describeProduct(image, options);
  if (!described.ok) return { status: described.reason };
  return { status: "not_found", product: described.product };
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

export function fakeResult(env: Record<string, string | undefined> = process.env): ScanResult | null {
  if (env.NODE_ENV === "production") return null;
  switch (env.SCAN_FAKE) {
    case "found":
      // 012345678905 is a made-up test UPC with a valid check digit.
      return { status: "found", product: FAKE_PRODUCT, code: { kind: "UPC", value: "012345678905" } };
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
