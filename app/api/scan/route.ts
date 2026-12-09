import { NextResponse, type NextRequest } from "next/server";
import { checkAccess } from "@/lib/access";
import { scanProduct } from "@/lib/scan";
import { readImageUpload, MAX_UPLOAD_BYTES } from "@/lib/upload";
import { recordScan } from "@/lib/usage";
import { getLimits } from "@/lib/limits";
import type { ScanResponse } from "@/lib/scan-types";

function reply(body: ScanResponse, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const access = checkAccess(request);
  if (!access.ok) return reply({ status: "signed_out" }, 401);

  // Reject oversized uploads before reading the body.
  const declared = Number(request.headers.get("content-length") ?? "0");
  // Up to two photos: the new one, plus the first photo when this is a retake.
  if (declared > 2 * MAX_UPLOAD_BYTES + 64 * 1024) return reply({ status: "bad_image" }, 413);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return reply({ status: "bad_image" }, 400);
  }
  const upload = await readImageUpload(form.get("photo"));
  if (!upload.ok) return reply({ status: "bad_image" }, 400);
  const first = form.get("first_photo");
  const earlier = first === null ? null : await readImageUpload(first);
  if (earlier && !earlier.ok) return reply({ status: "bad_image" }, 400);

  // Server-side limits (never only in the UI).
  const limits = getLimits();
  const who = access.caller.deviceId;
  if (!(await limits.allowDeviceScan(who))) return reply({ status: "busy" }, 429);
  if (!(await limits.reserveStoreCall())) return reply({ status: "limit" });

  try {
    // A Claude fallback call reserves one more slot in the same daily cap.
    const photos = earlier?.ok ? [upload.image, earlier.image] : upload.image;
    const result = await scanProduct(photos, {
      reserveFallback: () => limits.reserveStoreCall(),
      allowSearch: (db) => limits.allowDatabaseSearch(db),
    });
    await recordScan(access.caller, result);
    return reply(result);
  } catch (e) {
    console.error("[scan] unexpected error:", e instanceof Error ? e.message : "unknown");
    return reply({ status: "error" });
  }
}
