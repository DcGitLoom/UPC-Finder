import { describe, expect, it } from "vitest";
import { createSessionValue, verifySessionValue, SESSION_MAX_AGE_S } from "@/lib/session";

const SECRET = "s".repeat(40);
const PASS = "correct-horse";
const DEVICE = "abcdefghijklmnopqrstuv";

describe("session cookie", () => {
  it("accepts a fresh cookie and returns its device id", () => {
    const now = 1_000_000;
    expect(verifySessionValue(createSessionValue(SECRET, PASS, now, DEVICE), SECRET, PASS, now + 1000)).toBe(DEVICE);
  });

  it("gives each unlock a new device id", () => {
    const a = verifySessionValue(createSessionValue(SECRET, PASS, 0), SECRET, PASS, 1);
    const b = verifySessionValue(createSessionValue(SECRET, PASS, 0), SECRET, PASS, 1);
    expect(a).toBeTruthy();
    expect(a).not.toBe(b);
  });

  it("rejects a tampered cookie (expiry or device id changed)", () => {
    const [v, dev, exp, sig] = createSessionValue(SECRET, PASS, 1_000_000, DEVICE).split(".");
    expect(verifySessionValue(`${v}.${dev}.${Number(exp) + 99999}.${sig}`, SECRET, PASS, 1_000_000)).toBeNull();
    expect(verifySessionValue(`${v}.zzzzzzzzzzzzzzzzzzzzzz.${exp}.${sig}`, SECRET, PASS, 1_000_000)).toBeNull();
    expect(verifySessionValue(`${v}.${dev}.${exp}.${sig.slice(0, -2)}xx`, SECRET, PASS, 1_000_000)).toBeNull();
  });

  it("rejects an expired cookie", () => {
    const value = createSessionValue(SECRET, PASS, 0, DEVICE);
    expect(verifySessionValue(value, SECRET, PASS, SESSION_MAX_AGE_S * 1000 + 1)).toBeNull();
  });

  it("signs everyone out when the passcode or secret changes", () => {
    const value = createSessionValue(SECRET, PASS, 0, DEVICE);
    expect(verifySessionValue(value, SECRET, "new-passcode", 1)).toBeNull();
    expect(verifySessionValue(value, "t".repeat(40), PASS, 1)).toBeNull();
  });

  it("rejects junk and old v1 cookies", () => {
    for (const junk of [undefined, "", "v1", "v1.1.x", "v2.1.2", "v2.short.1.x", "v2.a.b.c.d"]) {
      expect(verifySessionValue(junk, SECRET, PASS, 0)).toBeNull();
    }
  });
});
