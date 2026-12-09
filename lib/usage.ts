import "server-only";
import type { Caller } from "./access";
import type { ScanResult } from "./scan-types";

/*
 * Usage logging. Does nothing in Phases 1-3 (no database while testing alone).
 * In Phase 4 this writes one row to the `scans` table (see the skill) for
 * signed-in callers. Never store photos, IP addresses or device details.
 */
export async function recordScan(caller: Caller, result: ScanResult): Promise<void> {
  void caller;
  void result;
}
