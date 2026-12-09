import type { Product } from "./ai";

/* Shared by the server and the browser. */
export type ScanCode = { kind: "UPC" | "PLU"; value: string };

export type ScanResult =
  | { status: "found"; product: Product; code: ScanCode }
  | { status: "not_found"; product: Product }
  | { status: "limit" }
  | { status: "error" };

/* What /api/scan returns. */
export type ScanResponse = ScanResult | { status: "signed_out" } | { status: "bad_image" };
