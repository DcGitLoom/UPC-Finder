import type { ImageInput, ImageMime } from "./ai";

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB
const ALLOWED: ImageMime[] = ["image/jpeg", "image/png", "image/webp"];

/** Check the file's real bytes, not just the name or the type the browser claims. */
function sniff(bytes: Uint8Array): ImageMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return "image/png";
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  ) return "image/webp";
  return null;
}

export type UploadCheck = { ok: true; image: ImageInput } | { ok: false };

export async function readImageUpload(value: FormDataEntryValue | null): Promise<UploadCheck> {
  if (!value || typeof value === "string") return { ok: false };
  if (value.size === 0 || value.size > MAX_UPLOAD_BYTES) return { ok: false };
  if (!ALLOWED.includes(value.type as ImageMime)) return { ok: false };
  const bytes = new Uint8Array(await value.arrayBuffer());
  const mimeType = sniff(bytes);
  if (!mimeType) return { ok: false };
  return { ok: true, image: { base64: Buffer.from(bytes).toString("base64"), mimeType } };
}
