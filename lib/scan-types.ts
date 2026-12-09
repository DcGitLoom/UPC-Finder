import type { Product } from "./ai";

/* Shared by the server and the browser. */
export type ScanCode = { kind: "UPC" | "PLU"; value: string };

export type ScanResult =
  | { status: "found"; product: Product; code: ScanCode }
  | { status: "not_found"; product: Product }
  | { status: "limit" } // store or AI daily limit
  | { status: "busy" } // too many scans this minute
  | { status: "error" };

/* What /api/scan returns. */
export type ScanResponse = ScanResult | { status: "signed_out" } | { status: "bad_image" };
