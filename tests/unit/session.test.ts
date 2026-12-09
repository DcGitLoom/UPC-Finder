import { describe, expect, it } from "vitest";
import { createSessionValue, verifySessionValue, SESSION_MAX_AGE_S } from "@/lib/session";

const SECRET = "s".repeat(40);
const PASS = "correct-horse";

describe("session cookie", () => {
  it("accepts a fresh cookie", () => {
    const now = 1_000_000;
    expect(verifySessionValue(createSessionValue(SECRET, PASS, now), SECRET, PASS, now + 1000)).toBe(true);
  });

  it("rejects a tampered cookie", () => {
    const value = createSessionValue(SECRET, PASS, 1_000_000);
    const [v, exp, sig] = value.split(".");
    expect(verifySessionValue(`${v}.${Number(exp) + 99999}.${sig}`, SECRET, PASS, 1_000_000)).toBe(false);
    expect(verifySessionValue(`${v}.${exp}.${sig.slice(0, -2)}xx`, SECRET, PASS, 1_000_000)).toBe(false);
  });

  it("rejects an expired cookie", () => {
    const value = createSessionValue(SECRET, PASS, 0);
    expect(verifySessionValue(value, SECRET, PASS, SESSION_MAX_AGE_S * 1000 + 1)).toBe(false);
  });

  it("signs everyone out when the passcode or secret changes", () => {
    const value = createSessionValue(SECRET, PASS, 0);
    expect(verifySessionValue(value, SECRET, "new-passcode", 1)).toBe(false);
    expect(verifySessionValue(value, "t".repeat(40), PASS, 1)).toBe(false);
  });

  it("rejects junk", () => {
    for (const junk of [undefined, "", "v1", "v2.1.x", "v1.abc.x", "v1.1.2.3"]) {
      expect(verifySessionValue(junk, SECRET, PASS, 0)).toBe(false);
    }
  });
});
