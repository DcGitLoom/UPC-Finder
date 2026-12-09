import { describe, expect, it, vi } from "vitest";
import {
  errorReason,
  AiBadReplyError,
  AiBusyError,
  MAX_RETRY_WAIT_MS,
  geminiProvider,
  readQuotaInfo,
  AiLimitError,
  AiServerError,
  PROMPT,
  TWO_PHOTOS_NOTE,
  promptFor,
  describeWith,
  parseProduct,
  providersFromEnv,
  type Product,
  type Provider,
  type ProviderName,
} from "@/lib/ai";

vi.spyOn(console, "warn").mockImplementation(() => {});
vi.spyOn(console, "error").mockImplementation(() => {});

const IMAGE = { base64: "AAAA", mimeType: "image/jpeg" as const };
const PRODUCT: Product = {
  type: "packaged",
  name: "Crackers",
  brand: "Brand",
  size: "200 g",
  variant: "Original",
  organic: false,
  confidence: "high",
};

function fake(name: ProviderName, outcome: Product | Error) {
  const describe = vi.fn(async () => {
    if (outcome instanceof Error) throw outcome;
    return outcome;
  });
  return { provider: { name, describe } satisfies Provider, describe };
}

describe("product schema", () => {
  it("drops any code the AI adds on its own", () => {
    const parsed = parseProduct({ ...PRODUCT, upc: "012345678905", plu: "4011", code: "123" });
    expect(parsed).toEqual(PRODUCT);
    expect(JSON.stringify(parsed)).not.toMatch(/upc|plu|012345678905/i);
  });

  it("rejects replies that don't fit", () => {
    expect(() => parseProduct({ ...PRODUCT, confidence: "very" })).toThrow(AiBadReplyError);
    expect(() => parseProduct({ name: "x" })).toThrow(AiBadReplyError);
    expect(() => parseProduct("not json")).toThrow(AiBadReplyError);
  });

  it("uses the identify-only prompt", () => {
    expect(PROMPT).toContain("Do not include any UPC, PLU or barcode number");
    expect(PROMPT).not.toMatch(/search/i);
  });
});

describe("two photos", () => {
  it("adds a note to the prompt only when there are two photos", () => {
    expect(promptFor(IMAGE)).toBe(PROMPT);
    expect(promptFor([IMAGE])).toBe(PROMPT);
    expect(promptFor([IMAGE, IMAGE])).toBe(`${PROMPT}\n${TWO_PHOTOS_NOTE}`);
  });
});

describe("fallback rule", () => {
  it("Gemini limit + Claude key: Claude answers", async () => {
    const g = fake("gemini", new AiLimitError("429"));
    const c = fake("claude", PRODUCT);
    expect(await describeWith([g.provider, c.provider], IMAGE)).toEqual({ ok: true, product: PRODUCT, provider: "claude" });
    expect(c.describe).toHaveBeenCalledTimes(1);
  });

  it("Gemini limit, no Claude key: limit", async () => {
    const g = fake("gemini", new AiLimitError("429"));
    expect(await describeWith([g.provider], IMAGE)).toEqual({ ok: false, reason: "limit" });
  });

  it("Gemini server error: Claude answers", async () => {
    const g = fake("gemini", new AiServerError("500"));
    const c = fake("claude", PRODUCT);
    expect(await describeWith([g.provider, c.provider], IMAGE)).toMatchObject({ ok: true, provider: "claude" });
  });

  it("Gemini bad request or bad reply: no fallback, plain error", async () => {
    const g = fake("gemini", new AiBadReplyError("400"));
    const c = fake("claude", PRODUCT);
    expect(await describeWith([g.provider, c.provider], IMAGE)).toEqual({ ok: false, reason: "error" });
    expect(c.describe).not.toHaveBeenCalled();
  });

  it("both at their limits: limit; only one retry", async () => {
    const g = fake("gemini", new AiLimitError("429"));
    const c = fake("claude", new AiLimitError("429"));
    expect(await describeWith([g.provider, c.provider], IMAGE)).toEqual({ ok: false, reason: "limit" });
    expect(g.describe).toHaveBeenCalledTimes(1);
    expect(c.describe).toHaveBeenCalledTimes(1);
  });

  it("fallback has a server error: plain error", async () => {
    const g = fake("gemini", new AiLimitError("429"));
    const c = fake("claude", new AiServerError("529"));
    expect(await describeWith([g.provider, c.provider], IMAGE)).toEqual({ ok: false, reason: "error" });
  });

  it("no provider configured: error", async () => {
    expect(await describeWith([], IMAGE)).toEqual({ ok: false, reason: "error" });
  });
});

describe("provider order from env", () => {
  const keys = { GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: "a" };
  it("defaults to Gemini first, Claude as fallback", () => {
    expect(providersFromEnv(keys).map((p) => p.name)).toEqual(["gemini", "claude"]);
  });
  it("AI_PROVIDER=claude puts Claude first", () => {
    expect(providersFromEnv({ ...keys, AI_PROVIDER: "claude" }).map((p) => p.name)).toEqual(["claude", "gemini"]);
  });
  it("no Anthropic key: Gemini only", () => {
    expect(providersFromEnv({ GEMINI_API_KEY: "g" }).map((p) => p.name)).toEqual(["gemini"]);
  });
});

/* ---------- Gemini 429: per-minute vs per-day ---------- */


/** Shaped like the SDK's APIError: HTTP status plus the parsed Google error body. */
function gemini429(quotaId: string | null, retryDelay?: string) {
  const details: unknown[] = [];
  if (quotaId) {
    details.push({
      "@type": "type.googleapis.com/google.rpc.QuotaFailure",
      violations: [{ quotaMetric: "generativelanguage.googleapis.com/generate_requests", quotaId }],
    });
  }
  if (retryDelay) details.push({ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay });
  const err = new Error("429 RESOURCE_EXHAUSTED") as Error & { status: number; error: unknown };
  err.status = 429;
  err.error = { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded", details } };
  return err;
}

const OK_JSON = JSON.stringify(PRODUCT);
const PER_MINUTE = "GenerateRequestsPerMinutePerProjectPerModel-FreeTier";
const PER_DAY = "GenerateRequestsPerDayPerProjectPerModel-FreeTier";

describe("reading Gemini 429 details", () => {
  it("finds a per-minute quota and its retry delay", () => {
    expect(readQuotaInfo(gemini429(PER_MINUTE, "7s"))).toEqual({ kind: "per_minute", retryDelayMs: 7000 });
  });
  it("finds a per-day quota", () => {
    expect(readQuotaInfo(gemini429(PER_DAY, "30s")).kind).toBe("per_day");
  });
  it("caps the wait at 10 seconds", () => {
    expect(readQuotaInfo(gemini429(PER_MINUTE, "54.2s")).retryDelayMs).toBe(MAX_RETRY_WAIT_MS);
  });
  it("reads details that only appear as JSON text in the message", () => {
    const err = Object.assign(new Error(`got status: 429. {"error":{"details":[{"violations":[{"quotaId":"${PER_DAY}"}]}]}}`), { status: 429 });
    expect(readQuotaInfo(err).kind).toBe("per_day");
  });
  it("treats a 429 with no quotaId as short-term", () => {
    expect(readQuotaInfo(gemini429(null)).kind).toBe("unknown");
  });
});

describe("Gemini provider 429 handling", () => {
  const IMG = { base64: "AAAA", mimeType: "image/jpeg" as const };

  it("PerMinute: waits retryDelay, retries Gemini once, succeeds", async () => {
    const call = vi.fn().mockRejectedValueOnce(gemini429(PER_MINUTE, "3s")).mockResolvedValueOnce(OK_JSON);
    const sleep = vi.fn(async () => {});
    const gemini = geminiProvider("k", "m", { call, sleep });
    expect(await gemini.describe(IMG)).toEqual(PRODUCT);
    expect(sleep).toHaveBeenCalledWith(3000);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("PerMinute twice: busy, no Claude fallback, not 'daily limit'", async () => {
    const call = vi.fn().mockRejectedValue(gemini429(PER_MINUTE, "20s"));
    const sleep = vi.fn(async () => {});
    const gemini = geminiProvider("k", "m", { call, sleep });
    await expect(gemini.describe(IMG)).rejects.toBeInstanceOf(AiBusyError);
    expect(sleep).toHaveBeenCalledWith(10_000); // capped
    expect(call).toHaveBeenCalledTimes(2); // one retry only

    const claude = fake("claude", PRODUCT);
    expect(await describeWith([gemini, claude.provider], IMG)).toEqual({ ok: false, reason: "busy" });
    expect(claude.describe).not.toHaveBeenCalled();
  });

  it("PerDay: no wait, no retry, Claude fallback answers", async () => {
    const call = vi.fn().mockRejectedValue(gemini429(PER_DAY, "40s"));
    const sleep = vi.fn(async () => {});
    const gemini = geminiProvider("k", "m", { call, sleep });
    const claude = fake("claude", PRODUCT);
    expect(await describeWith([gemini, claude.provider], IMG)).toEqual({ ok: true, product: PRODUCT, provider: "claude" });
    expect(sleep).not.toHaveBeenCalled();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("PerDay without a Claude key: daily limit", async () => {
    const gemini = geminiProvider("k", "m", { call: vi.fn().mockRejectedValue(gemini429(PER_DAY)), sleep: vi.fn() });
    expect(await describeWith([gemini], IMG)).toEqual({ ok: false, reason: "limit" });
  });

  it("PerDay, but the store cap won't allow the Claude call: daily limit", async () => {
    const gemini = geminiProvider("k", "m", { call: vi.fn().mockRejectedValue(gemini429(PER_DAY)), sleep: vi.fn() });
    const claude = fake("claude", PRODUCT);
    const result = await describeWith([gemini, claude.provider], IMG, { reserveFallback: async () => false });
    expect(result).toEqual({ ok: false, reason: "limit" });
    expect(claude.describe).not.toHaveBeenCalled();
  });

  it("server error: no retry wait, Claude fallback (counted against the cap)", async () => {
    const err = Object.assign(new Error("503"), { status: 503 });
    const gemini = geminiProvider("k", "m", { call: vi.fn().mockRejectedValue(err), sleep: vi.fn() });
    const claude = fake("claude", PRODUCT);
    const reserve = vi.fn(async () => true);
    expect(await describeWith([gemini, claude.provider], IMG, { reserveFallback: reserve })).toMatchObject({ ok: true, provider: "claude" });
    expect(reserve).toHaveBeenCalledTimes(1);
  });
});

describe("errorReason (server log only)", () => {
  it("pulls Google's message out of the error body", () => {
    const body = JSON.stringify([{ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }]);
    expect(errorReason({ status: 400, body })).toBe(": API key not valid. Please pass a valid API key.");
    expect(errorReason({ status: 404, error: { error: { message: "Model 'x' not found." } } })).toBe(": Model 'x' not found.");
  });
  it("returns nothing when there is no message", () => {
    expect(errorReason(new Error("boom"))).toBe("");
    expect(errorReason(null)).toBe("");
  });
});
