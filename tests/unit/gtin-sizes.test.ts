import { describe, expect, it } from "vitest";
import { hasValidCheckDigit, toShelfCode } from "@/lib/gtin";
import { parseSize, sizesMatch } from "@/lib/sizes";

describe("check digit", () => {
  it("accepts real-format codes", () => {
    expect(hasValidCheckDigit("012345678905")).toBe(true); // UPC-A
    expect(hasValidCheckDigit("0016000124790")).toBe(true); // EAN-13 with leading 0
    expect(hasValidCheckDigit("4006381333931")).toBe(true); // EAN-13
    expect(hasValidCheckDigit("96385074")).toBe(true); // EAN-8
  });
  it("rejects a wrong last digit or bad length", () => {
    expect(hasValidCheckDigit("012345678904")).toBe(false);
    expect(hasValidCheckDigit("0016000124791")).toBe(false);
    expect(hasValidCheckDigit("12345")).toBe(false);
    expect(hasValidCheckDigit("01234567890a")).toBe(false);
  });
});

describe("toShelfCode", () => {
  it("shows a 12-digit UPC when the code has leading zeros", () => {
    expect(toShelfCode("0016000124790")).toEqual({ kind: "UPC", value: "016000124790" });
    expect(toShelfCode("00016000124790")).toEqual({ kind: "UPC", value: "016000124790" });
    expect(toShelfCode("016000124790")).toEqual({ kind: "UPC", value: "016000124790" });
  });
  it("keeps other EAN-13 codes as EAN", () => {
    expect(toShelfCode("4006381333931")).toEqual({ kind: "EAN", value: "4006381333931" });
  });
  it("refuses codes that fail the check digit, 8-digit codes and case codes", () => {
    expect(toShelfCode("0016000124791")).toBeNull();
    expect(toShelfCode("96385074")).toBeNull();
    expect(toShelfCode("10016000124797")).toBeNull();
    expect(toShelfCode("")).toBeNull();
  });
});

describe("sizes", () => {
  it("parses common label formats", () => {
    expect(parseSize("436 g")).toEqual([{ dim: "mass", value: 436 }]);
    expect(parseSize("1.51 kg")[0].value).toBeCloseTo(1510);
    expect(parseSize("2 L")).toEqual([{ dim: "volume", value: 2000 }]);
    expect(parseSize("42 ct")).toEqual([{ dim: "count", value: 42 }]);
    expect(parseSize("12 fl oz")[0]).toEqual({ dim: "volume", value: expect.closeTo(354.88, 1) });
    expect(parseSize("1 lb 11.5 oz")).toHaveLength(1);
  });
  it("matches the same size in different units", () => {
    expect(sizesMatch("10.8 oz", "306 g")).toBe(true);
    expect(sizesMatch("1 lb 11.5 oz", "1 lb 11.5 oz (779g)")).toBe(true);
    expect(sizesMatch("64 oz", "64 fl oz")).toBe(true);
    expect(sizesMatch("1 kg", "1000 g")).toBe(true);
    expect(sizesMatch("42 pods", "42 ct")).toBe(true);
  });
  it("reads multipacks as a pack, not as one item", () => {
    expect(sizesMatch("12 x 355 mL", "12 x 355ml")).toBe(true);
    expect(sizesMatch("12 x 355 mL", "4.26 L")).toBe(true);
    expect(sizesMatch("12 x 355 mL", "24 x 355ml")).toBe(false);
    expect(sizesMatch("12 x 355 mL", "355 mL")).toBe(false);
    expect(sizesMatch("6 × 710 mL", "6 x 710ml")).toBe(true);
  });

  it("does not match different sizes", () => {
    expect(sizesMatch("10.8 oz", "18.8 oz")).toBe(false);
    expect(sizesMatch("436 g", "430 g")).toBe(false); // US vs Canadian box
    expect(sizesMatch("1 lb", "1 lb 11.5 oz")).toBe(false);
    expect(sizesMatch("500 ml", "500 g")).toBe(false);
    expect(sizesMatch("", "500 g")).toBe(false);
  });
  it("reads fractions and refuses listings with two sizes", () => {
    expect(sizesMatch("1/2 gallon", "64 fl oz")).toBe(true);
    expect(sizesMatch("2 gallon", "1/2 gallon")).toBe(false);
    expect(sizesMatch("8 oz", "2.5/8 oz")).toBe(false);
  });
});
