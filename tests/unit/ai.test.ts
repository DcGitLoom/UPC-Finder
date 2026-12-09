import { describe, expect, it, vi } from "vitest";
import {
  AiBadReplyError,
  AiLimitError,
  AiServerError,
  PROMPT,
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
