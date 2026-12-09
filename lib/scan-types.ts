import type { Product } from "./ai";

/* Shared by the server and the browser. */
export type ScanCode = { kind: "UPC" | "EAN" | "PLU"; value: string };

/** Where a code came from. Open Food Facts and UPCitemdb results show a credit line. */
export type CodeSource = "plu" | "off" | "upcitemdb";

/**
 * Why a retake helps: the AI wasn't sure what it is, couldn't read the size,
 * couldn't read the brand, or no database listing confirmed it.
 */
export type RetakeReason = "unclear" | "size" | "label" | "no_match";

/** One code to pick from, with what tells it apart (size, variety). */
export type ScanOption = { code: ScanCode; label: string; size: string; measure?: string };

export type ScanResult =
  | {
      status: "found";
      product: Product;
      code: ScanCode;
      source: CodeSource;
      /** The listing the code belongs to, so the associate can compare it with the item. */
      match: { label: string; size: string };
    }
  | { status: "choices"; product: Product; options: ScanOption[]; source: CodeSource }
  /** Not sure yet: ask for another photo (first try only). Never carries a code. */
  | { status: "retake"; product: Product; reason: RetakeReason }
  | { status: "not_found"; product: Product }
  | { status: "limit" } // store or AI daily limit
  | { status: "busy" } // too many scans this minute
  | { status: "error" };

/* What /api/scan returns. */
export type ScanResponse = ScanResult | { status: "signed_out" } | { status: "bad_image" };

export const CREDIT: Partial<Record<CodeSource, string>> = {
  off: "Product data: Open Food Facts",
  upcitemdb: "Product data: UPCitemdb",
};
