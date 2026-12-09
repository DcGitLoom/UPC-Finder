import { describe, expect, it, vi } from "vitest";
import { checkAccessCookie, unlock } from "@/lib/access";
import { Lockout, LOCK_MS, clientIp } from "@/lib/lockout";

const ENV = { STORE_PASSCODE: "store-1234", SESSION_SECRET: "x".repeat(40) };
vi.spyOn(console, "error").mockImplementation(() => {});

describe("unlock and checkAccess", () => {
  it("lets the right passcode in and the cookie then passes checkAccess", () => {
    const result = unlock("store-1234", "1.1.1.1", ENV, 1000, new Lockout());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(checkAccessCookie(result.cookie.value, ENV, 2000)).toEqual({
      ok: true,
      caller: { userId: null, role: "associate" },
    });
  });

  it("is locked without a cookie", () => {
    expect(checkAccessCookie(undefined, ENV).ok).toBe(false);
  });

  it("rejects a wrong passcode and non-string input", () => {
    const locks = new Lockout();
    expect(unlock("wrong-pass", "1.1.1.1", ENV, 0, locks)).toEqual({ ok: false, reason: "wrong" });
    expect(unlock(12345678, "1.1.1.1", ENV, 0, locks)).toEqual({ ok: false, reason: "wrong" });
  });

  it("refuses everything when STORE_PASSCODE is shorter than 8 characters", () => {
    const short = { ...ENV, STORE_PASSCODE: "1234567" };
    expect(unlock("1234567", "1.1.1.1", short, 0, new Lockout())).toEqual({ ok: false, reason: "setup" });
    expect(unlock("x", "1.1.1.1", {}, 0, new Lockout())).toEqual({ ok: false, reason: "setup" });
    expect(checkAccessCookie("anything", short).ok).toBe(false);
  });

  it("refuses everything when SESSION_SECRET is too short", () => {
    const weak = { ...ENV, SESSION_SECRET: "short" };
    expect(unlock("store-1234", "1.1.1.1", weak, 0, new Lockout())).toEqual({ ok: false, reason: "setup" });
  });
});

describe("lockout", () => {
  it("locks an IP on the 10th wrong try, for 15 minutes", () => {
    const locks = new Lockout();
    for (let i = 1; i <= 9; i++) {
      expect(unlock("nope-nope", "2.2.2.2", ENV, i, locks)).toEqual({ ok: false, reason: "wrong" });
    }
    expect(unlock("nope-nope", "2.2.2.2", ENV, 10, locks)).toEqual({ ok: false, reason: "locked_out" });
    // Even the right passcode is refused while locked.
    expect(unlock("store-1234", "2.2.2.2", ENV, 11, locks)).toEqual({ ok: false, reason: "locked_out" });
    // Other IPs are unaffected.
    expect(unlock("store-1234", "3.3.3.3", ENV, 11, locks).ok).toBe(true);
    // After 15 minutes the lock ends.
    expect(unlock("store-1234", "2.2.2.2", ENV, 10 + LOCK_MS + 1, locks).ok).toBe(true);
  });

  it("resets the count after a successful unlock", () => {
    const locks = new Lockout();
    for (let i = 0; i < 9; i++) unlock("nope-nope", "4.4.4.4", ENV, i, locks);
    expect(unlock("store-1234", "4.4.4.4", ENV, 20, locks).ok).toBe(true);
    for (let i = 0; i < 9; i++) {
      expect(unlock("nope-nope", "4.4.4.4", ENV, 30 + i, locks).ok).toBe(false);
    }
    expect(locks.isLocked("4.4.4.4", 40)).toBe(false);
  });

  it("forgets old wrong tries after 15 minutes", () => {
    const locks = new Lockout();
    for (let i = 0; i < 9; i++) locks.recordFailure("5.5.5.5", i);
    expect(locks.recordFailure("5.5.5.5", 9 + LOCK_MS + 1)).toBe(false);
  });

  it("reads the client IP from proxy headers", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "9.9.9.9, 10.0.0.1" }))).toBe("9.9.9.9");
    expect(clientIp(new Headers({ "x-real-ip": "8.8.8.8" }))).toBe("8.8.8.8");
    expect(clientIp(new Headers())).toBe("unknown");
  });
});
