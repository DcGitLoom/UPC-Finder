import "server-only";
import { GoogleGenAI } from "@google/genai";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

/*
 * The AI only DESCRIBES the product. It never supplies a UPC or PLU:
 * codes come only from the PLU list or a product database (Phase 2).
 *
 * The retailer name appears only in PROMPT, which is sent to the AI from the
 * server and never shown to users.
 */
export const PROMPT = `Identify the retail product in this photo as sold at Walmart Canada (a store in Saskatoon, Saskatchewan).
If it is fresh produce, return its common English name and whether it is organic.
If the produce is in a bag or package with a printed weight, give that weight as the size; for loose produce leave the size empty.
Otherwise, read the brand, product name, size and variant from the package.
Canadian packages are often bilingual: use the English words only.
Give the size as printed, metric first (for example "284 mL" or "400 g").
For multipacks give the count and the size of one item, for example "12 x 355 mL".
"variant" is the flavour, scent, colour or type (for example "Grilled Cheese & Tomato"), never a seasonal or promotional package design.
Reply only with JSON:
{"type": "produce" | "packaged", "name": "", "brand": "",
 "size": "", "variant": "", "organic": true | false,
 "confidence": "high" | "medium" | "low"}
Do not include any UPC, PLU or barcode number. If you cannot tell what the product is, use "confidence": "low".`;

/*
 * The only fields we accept. zod drops any other field (for example a "upc"
 * the AI adds on its own), so a code from the AI can never reach the user.
 */
export const ProductSchema = z.object({
  type: z.enum(["produce", "packaged"]),
  name: z.string().max(200),
  brand: z.string().max(200),
  size: z.string().max(100),
  variant: z.string().max(200),
  organic: z.boolean(),
  confidence: z.enum(["high", "medium", "low"]),
});
export type Product = z.infer<typeof ProductSchema>;

/* Same shape as ProductSchema, written as plain JSON Schema for Gemini. */
const GEMINI_SCHEMA = {
  type: "object",
  properties: {
    type: { type: "string", enum: ["produce", "packaged"] },
    name: { type: "string" },
    brand: { type: "string" },
    size: { type: "string" },
    variant: { type: "string" },
    organic: { type: "boolean" },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
  },
  required: ["type", "name", "brand", "size", "variant", "organic", "confidence"],
};

export type ImageMime = "image/jpeg" | "image/png" | "image/webp";
export type ImageInput = { base64: string; mimeType: ImageMime };
/** One photo, or two of the same product from different sides (a retake keeps the first). */
export type Photos = ImageInput | ImageInput[];

export const TWO_PHOTOS_NOTE =
  "There are two photos of the same product from different sides. Combine what you can read on each.";

function photoList(photos: Photos): ImageInput[] {
  return Array.isArray(photos) ? photos : [photos];
}

/** The prompt, plus a note when there are two photos. */
export function promptFor(photos: Photos): string {
  return photoList(photos).length > 1 ? `${PROMPT}\n${TWO_PHOTOS_NOTE}` : PROMPT;
}

/** The provider's DAILY quota is used up. Falls back to the other provider. */
export class AiLimitError extends Error {}
/** A short-term (per-minute) limit is still hit after one wait and retry. No fallback. */
export class AiBusyError extends Error {}
/** The provider had a server, overload, timeout or network problem. */
export class AiServerError extends Error {}
/** Bad request, refusal, or a reply that doesn't match ProductSchema. */
export class AiBadReplyError extends Error {}

export type ProviderName = "gemini" | "claude";
export type Provider = {
  name: ProviderName;
  describe: (photos: Photos) => Promise<Product>;
};

export type DescribeResult =
  | { ok: true; product: Product; provider: ProviderName }
  | { ok: false; reason: "limit" | "busy" | "error" };

const TIMEOUT_MS = 20_000;

/** Parse a provider's reply. Anything that doesn't fit the schema is an error. */
export function parseProduct(raw: unknown): Product {
  const result = ProductSchema.safeParse(raw);
  if (!result.success) throw new AiBadReplyError("Reply did not match the product schema");
  return result.data;
}

function statusOf(e: unknown): number | undefined {
  if (e && typeof e === "object" && "status" in e && typeof e.status === "number") {
    return e.status;
  }
  return undefined;
}

/* ---------- Gemini 429 details ---------- */

export const MAX_RETRY_WAIT_MS = 10_000;
const DEFAULT_RETRY_WAIT_MS = 2_000;

export type QuotaKind = "per_day" | "per_minute" | "unknown";
export type QuotaInfo = { kind: QuotaKind; retryDelayMs: number };

/**
 * Read quotaId and retryDelay from a Gemini 429 error. Google puts them in
 * the error body's "details" (QuotaFailure.violations[].quotaId and
 * RetryInfo.retryDelay, e.g. "7s"). The exact nesting can vary, so this walks
 * the whole error object and also checks any JSON text in its message.
 */
export function readQuotaInfo(error: unknown): QuotaInfo {
  const quotaIds: string[] = [];
  let retryDelay: string | undefined;
  const seen = new Set<unknown>();

  function scanText(text: string) {
    for (const m of text.matchAll(/"quotaId"\s*:\s*"([^"]+)"/g)) quotaIds.push(m[1]);
    const delay = text.match(/"retryDelay"\s*:\s*"([^"]+)"/);
    if (delay && !retryDelay) retryDelay = delay[1];
  }

  function walk(value: unknown, depth: number) {
    if (depth > 8 || value === null || value === undefined) return;
    if (typeof value === "string") {
      if (value.includes("quotaId") || value.includes("retryDelay")) scanText(value);
      return;
    }
    if (typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    for (const key of Object.getOwnPropertyNames(value)) {
      if (key === "rawResponse" || key === "headers") continue;
      const child = (value as Record<string, unknown>)[key];
      if (key === "quotaId" && typeof child === "string") quotaIds.push(child);
      else if (key === "retryDelay" && typeof child === "string" && !retryDelay) retryDelay = child;
      else walk(child, depth + 1);
    }
  }
  walk(error, 0);

  // A daily quota wins: waiting a few seconds won't help.
  const kind: QuotaKind = quotaIds.some((id) => id.includes("PerDay"))
    ? "per_day"
    : quotaIds.some((id) => id.includes("PerMinute"))
      ? "per_minute"
      : "unknown";

  const seconds = retryDelay ? Number.parseFloat(retryDelay) : NaN;
  const retryDelayMs = Number.isFinite(seconds) && seconds >= 0
    ? Math.min(Math.round(seconds * 1000), MAX_RETRY_WAIT_MS)
    : DEFAULT_RETRY_WAIT_MS;
  return { kind, retryDelayMs };
}

/* ---------- Gemini ---------- */

/** Google's short error message, for the server log only (never sent to the phone). */
export function errorReason(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const e = error as { body?: unknown; error?: unknown };
  const raw = [e.body, e.error].map((v) => (typeof v === "string" ? v : JSON.stringify(v ?? ""))).join(" ");
  const match = raw.match(/\\?"message\\?"\s*:\s*\\?"([^"\\]{1,200})/);
  return match ? `: ${match[1]}` : "";
}

type GeminiCall = (photos: Photos) => Promise<string | undefined>;
export type GeminiDeps = { call?: GeminiCall; sleep?: (ms: number) => Promise<void> };

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Gemini 429 rules:
 * - quotaId with "PerDay": daily quota used up -> AiLimitError (Claude fallback / daily limit).
 * - quotaId with "PerMinute" (or no quotaId): wait retryDelay (max 10 s), retry Gemini once.
 *   Still 429 -> AiBusyError ("busy, try again in a minute"), no Claude fallback.
 */
export function geminiProvider(apiKey: string, model: string, deps: GeminiDeps = {}): Provider {
  const call = deps.call ?? geminiCall(apiKey, model);
  const sleep = deps.sleep ?? realSleep;

  async function attempt(image: Photos, retried: boolean): Promise<string | undefined> {
    try {
      return await call(image);
    } catch (e) {
      const status = statusOf(e);
      if (status === 429) {
        const quota = readQuotaInfo(e);
        if (quota.kind === "per_day") throw new AiLimitError("Gemini daily quota reached");
        if (retried) throw new AiBusyError("Gemini per-minute limit still reached after retry");
        await sleep(quota.retryDelayMs);
        return attempt(image, true);
      }
      if (status === undefined || status >= 500) {
        throw new AiServerError(`Gemini server or network error (${status ?? "network"})${errorReason(e)}`);
      }
      throw new AiBadReplyError(`Gemini request failed (${status})${errorReason(e)}`);
    }
  }

  return {
    name: "gemini",
    async describe(image) {
      const text = await attempt(image, false);
      if (!text) throw new AiBadReplyError("Gemini returned no text");
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new AiBadReplyError("Gemini returned invalid JSON");
      }
      return parseProduct(json);
    },
  };
}

function geminiCall(apiKey: string, model: string): GeminiCall {
  // v1beta: the Interactions API only takes image input (and the "-latest" model alias) there.
  const ai = new GoogleGenAI({ apiKey, apiVersion: "v1beta" });
  return async (photos) => {
    const interaction = await ai.interactions.create(
      {
        model,
        store: false, // don't keep the conversation on Google's side
        input: [
          { type: "text", text: promptFor(photos) },
          ...photoList(photos).map((p) => ({ type: "image" as const, data: p.base64, mime_type: p.mimeType })),
        ],
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: GEMINI_SCHEMA,
        },
        generation_config: { max_output_tokens: 1024 },
      },
      { maxRetries: 0, timeout: TIMEOUT_MS },
    );
    return interaction.output_text ?? undefined;
  };
}

/* ---------- Claude (optional, paid fallback) ---------- */

export function claudeProvider(apiKey: string, model: string): Provider {
  const client = new Anthropic({ apiKey, maxRetries: 0, timeout: TIMEOUT_MS });
  return {
    name: "claude",
    async describe(image) {
      let message;
      try {
        message = await client.messages.parse({
          model,
          max_tokens: 1024,
          output_config: { effort: "low", format: zodOutputFormat(ProductSchema) },
          messages: [
            {
              role: "user",
              content: [
                ...photoList(image).map((p) => ({
                  type: "image" as const,
                  source: { type: "base64" as const, media_type: p.mimeType, data: p.base64 },
                })),
                { type: "text", text: promptFor(image) },
              ],
            },
          ],
        });
      } catch (e) {
        if (e instanceof Anthropic.RateLimitError) throw new AiLimitError("Claude limit reached");
        if (e instanceof Anthropic.InternalServerError || e instanceof Anthropic.APIConnectionError) {
          throw new AiServerError("Claude server or network error");
        }
        if (e instanceof Anthropic.APIError) {
          throw new AiBadReplyError(`Claude request failed (${e.status})`);
        }
        // zodOutputFormat parse failures and anything unexpected
        throw new AiBadReplyError("Claude reply could not be read");
      }
      if (message.stop_reason === "refusal") throw new AiBadReplyError("Claude declined");
      return parseProduct(message.parsed_output);
    },
  };
}

/* ---------- Choosing providers and the single fallback ---------- */

type Env = Record<string, string | undefined>;

/** Main provider from AI_PROVIDER (default gemini); the other one is the fallback, if its key is set. */
export function providersFromEnv(env: Env = process.env): Provider[] {
  const gemini = env.GEMINI_API_KEY
    ? geminiProvider(env.GEMINI_API_KEY, env.GEMINI_MODEL || "gemini-flash-lite-latest")
    : null;
  const claude = env.ANTHROPIC_API_KEY
    ? claudeProvider(env.ANTHROPIC_API_KEY, env.CLAUDE_MODEL || "claude-haiku-5-5")
    : null;
  const ordered = env.AI_PROVIDER === "claude" ? [claude, gemini] : [gemini, claude];
  return ordered.filter((p): p is Provider => p !== null);
}

export type DescribeOptions = {
  /**
   * Called before the fallback provider is asked. Return false to skip it
   * (for example, the store's daily cap is reached: fallback calls count too).
   */
  reserveFallback?: () => Promise<boolean>;
};

/**
 * Ask the main provider. If its DAILY quota is used up or it has a server
 * problem, ask the other provider once (only if its key is set and the
 * store cap allows it). Per-minute limits, bad replies and refusals never
 * fall back.
 */
export async function describeWith(
  providers: Provider[],
  image: Photos,
  options: DescribeOptions = {},
): Promise<DescribeResult> {
  const [main, fallback] = providers;
  if (!main) {
    console.error("[ai] No AI provider configured: set GEMINI_API_KEY or ANTHROPIC_API_KEY");
    return { ok: false, reason: "error" };
  }
  try {
    return { ok: true, product: await main.describe(image), provider: main.name };
  } catch (e) {
    console.warn(`[ai] ${main.name} failed: ${e instanceof Error ? e.message : "unknown"}`);
    if (e instanceof AiBusyError) return { ok: false, reason: "busy" };
    const firstReason = e instanceof AiLimitError ? "limit" : "error";
    const retryable = e instanceof AiLimitError || e instanceof AiServerError;
    if (!retryable || !fallback) return { ok: false, reason: firstReason };
    if (options.reserveFallback && !(await options.reserveFallback())) {
      return { ok: false, reason: "limit" };
    }
    try {
      return { ok: true, product: await fallback.describe(image), provider: fallback.name };
    } catch (e2) {
      console.warn(`[ai] ${fallback.name} failed: ${e2 instanceof Error ? e2.message : "unknown"}`);
      if (e2 instanceof AiLimitError && e instanceof AiLimitError) return { ok: false, reason: "limit" };
      if (e2 instanceof AiBusyError) return { ok: false, reason: "busy" };
      return { ok: false, reason: "error" };
    }
  }
}

/** The only function the rest of the app calls. */
export function describeProduct(image: Photos, options: DescribeOptions = {}): Promise<DescribeResult> {
  return describeWith(providersFromEnv(), image, options);
}
