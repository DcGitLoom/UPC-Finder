import "server-only";
import type { Caller } from "./access";
import type { ScanResult } from "./scan-types";

/*
 * Usage numbers. Does nothing yet. When added, it may only bump anonymous
 * daily totals (scans, found, not found): never anything that identifies a
 * person, such as photos, IP addresses, device ids or emails.
 */
export async function recordScan(caller: Caller, result: ScanResult): Promise<void> {
  void caller;
  void result;
}
