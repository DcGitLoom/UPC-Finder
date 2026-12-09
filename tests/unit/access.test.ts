import { describe, expect, it, vi } from "vitest";
import { checkAccessCookie, unlock } from "@/lib/access";
import { MemoryLimits } from "@/lib/limits";
import { LOCK_MS, clientIp } from "@/lib/lockout";

const ENV = { STORE_PASSCODE: "store-1234", SESSION_SECRET: "x".repeat(40) };
vi.spyOn(console, "error").mockImplementation(() => {});

describe("unlock and checkAccess", () => {
  it("lets the right passcode in; the cookie then passes checkAccess with a device id", async () => {
    const result = await unlock("store-1234", "1.1.1.1", ENV, 1000, new MemoryLimits(ENV));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const access = checkAccessCookie(result.cookie.value, ENV, 2000);
    expect(access.ok).toBe(true);
    if (access.ok) {
      expect(access.caller).not.toHaveProperty("userId");
      expect(access.caller.deviceId).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    }
  });

  it("is locked without a cookie", () => {
    expect(checkAccessCookie(undefined, ENV).ok).toBe(false);
  });

  it("rejects a wrong passcode and non-string input", async () => {
    const limits = new MemoryLimits(ENV);
    expect(await unlock("wrong-pass", "1.1.1.1", ENV, 0, limits)).toEqual({ ok: false, reason: "wrong" });
    expect(await unlock(12345678, "1.1.1.1", ENV, 0, limits)).toEqual({ ok: false, reason: "wrong" });
  });

  it("refuses everything when STORE_PASSCODE is shorter than 8 characters", async () => {
    const short = { ...ENV, STORE_PASSCODE: "1234567" };
    expect(await unlock("1234567", "1.1.1.1", short, 0, new MemoryLimits())).toEqual({ ok: false, reason: "setup" });
    expect(await unlock("x", "1.1.1.1", {}, 0, new MemoryLimits())).toEqual({ ok: false, reason: "setup" });
    expect(checkAccessCookie("anything", short).ok).toBe(false);
  });

  it("refuses everything when SESSION_SECRET is too short", async () => {
    const weak = { ...ENV, SESSION_SECRET: "short" };
    expect(await unlock("store-1234", "1.1.1.1", weak, 0, new MemoryLimits())).toEqual({ ok: false, reason: "setup" });
  });
});

describe("lockout", () => {
  function limitsAt(clock: { t: number }) {
    return new MemoryLimits(ENV, () => clock.t);
  }

  it("locks an IP on the 10th wrong try, for 15 minutes", async () => {
    const clock = { t: 0 };
    const limits = limitsAt(clock);
    for (let i = 1; i <= 9; i++) {
      clock.t = i;
      expect(await unlock("nope-nope", "2.2.2.2", ENV, i, limits)).toEqual({ ok: false, reason: "wrong" });
    }
    clock.t = 10;
    expect(await unlock("nope-nope", "2.2.2.2", ENV, 10, limits)).toEqual({ ok: false, reason: "locked_out" });
    clock.t = 11;
    expect(await unlock("store-1234", "2.2.2.2", ENV, 11, limits)).toEqual({ ok: false, reason: "locked_out" });
    expect((await unlock("store-1234", "3.3.3.3", ENV, 11, limits)).ok).toBe(true);
    clock.t = 10 + LOCK_MS + 1;
    expect((await unlock("store-1234", "2.2.2.2", ENV, clock.t, limits)).ok).toBe(true);
  });

  it("resets the count after a successful unlock", async () => {
    const clock = { t: 0 };
    const limits = limitsAt(clock);
    for (let i = 0; i < 9; i++) await unlock("nope-nope", "4.4.4.4", ENV, 0, limits);
    expect((await unlock("store-1234", "4.4.4.4", ENV, 0, limits)).ok).toBe(true);
    for (let i = 0; i < 9; i++) {
      expect((await unlock("nope-nope", "4.4.4.4", ENV, 0, limits)).ok).toBe(false);
    }
    expect(await unlock("store-1234", "4.4.4.4", ENV, 0, limits)).toMatchObject({ ok: true });
  });

  it("reads the client IP from proxy headers", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "9.9.9.9, 10.0.0.1" }))).toBe("9.9.9.9");
    expect(clientIp(new Headers({ "x-real-ip": "8.8.8.8" }))).toBe("8.8.8.8");
    expect(clientIp(new Headers())).toBe("unknown");
  });
});
