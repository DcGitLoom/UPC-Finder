import { describe, expect, it } from "vitest";
import { readImageUpload, MAX_UPLOAD_BYTES } from "@/lib/upload";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const WEBP = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");

describe("image upload checks", () => {
  it("accepts real JPEG, PNG and WebP files", async () => {
    for (const [bytes, type] of [[JPEG, "image/jpeg"], [PNG, "image/png"], [WEBP, "image/webp"]] as const) {
      const result = await readImageUpload(new File([bytes], "p", { type }));
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.image.mimeType).toBe(type);
    }
  });

  it("rejects non-images, even when they claim to be images", async () => {
    expect((await readImageUpload(new File(["hello"], "a.txt", { type: "text/plain" }))).ok).toBe(false);
    expect((await readImageUpload(new File(["<svg/>"], "a.svg", { type: "image/svg+xml" }))).ok).toBe(false);
    expect((await readImageUpload(new File(["not a jpeg"], "a.jpg", { type: "image/jpeg" }))).ok).toBe(false);
  });

  it("rejects files over 2 MB, empty files and missing fields", async () => {
    const big = new Uint8Array(MAX_UPLOAD_BYTES + 1);
    big.set(JPEG);
    expect((await readImageUpload(new File([big], "big.jpg", { type: "image/jpeg" }))).ok).toBe(false);
    expect((await readImageUpload(new File([], "e.jpg", { type: "image/jpeg" }))).ok).toBe(false);
    expect((await readImageUpload(null)).ok).toBe(false);
    expect((await readImageUpload("text")).ok).toBe(false);
  });
});
