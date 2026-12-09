import { describe, expect, it } from "vitest";
import { formatCode } from "@/lib/format";
import { fakeResult } from "@/lib/scan";

describe("formatCode", () => {
  it("groups UPC-A digits", () => {
    expect(formatCode("UPC", "012345678905")).toBe("0 12345 67890 5");
  });
  it("groups EAN-13 digits", () => {
    expect(formatCode("EAN", "4006381333931")).toBe("4 006381 333931");
  });
  it("leaves PLUs as they are", () => {
    expect(formatCode("PLU", "94011")).toBe("94011");
  });
});

describe("test-only fake AI", () => {
  it("is never active in production", () => {
    expect(fakeResult({ NODE_ENV: "production", SCAN_FAKE: "found" })).toBeNull();
  });
  it("is off unless SCAN_FAKE is set", () => {
    expect(fakeResult({ NODE_ENV: "development" })).toBeNull();
  });
});
