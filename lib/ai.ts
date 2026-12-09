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
export const PROMPT = `Identify the retail product in this photo as sold at Walmart.
If it is fresh produce, return its common name and whether it is organic.
Otherwise, read the brand, product name, size and variant from the package.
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

/** The provider is out of free requests (HTTP 429). */
export class AiLimitError extends Error {}
/** The provider had a server, overload, timeout or network problem. */
export class AiServerError extends Error {}
/** Bad request, refusal, or a reply that doesn't match ProductSchema. */
export class AiBadReplyError extends Error {}

export type ProviderName = "gemini" | "claude";
export type Provider = {
  name: ProviderName;
  describe: (image: ImageInput) => Promise<Product>;
};

export type DescribeResult =
  | { ok: true; product: Product; provider: ProviderName }
  | { ok: false; reason: "limit" | "error" };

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

/* ---------- Gemini ---------- */

export function geminiProvider(apiKey: string, model: string): Provider {
  const ai = new GoogleGenAI({ apiKey });
  return {
    name: "gemini",
    async describe(image) {
      let text: string | undefined;
      try {
        const interaction = await ai.interactions.create(
          {
            model,
            store: false, // don't keep the conversation on Google's side
            input: [
              { type: "text", text: PROMPT },
              { type: "image", data: image.base64, mime_type: image.mimeType },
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
        text = interaction.output_text ?? undefined;
      } catch (e) {
        const status = statusOf(e);
        if (status === 429) throw new AiLimitError("Gemini limit reached");
        if (status === undefined || status >= 500) {
          throw new AiServerError(`Gemini server or network error (${status ?? "network"})`);
        }
        throw new AiBadReplyError(`Gemini request failed (${status})`);
      }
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
                {
                  type: "image",
                  source: { type: "base64", media_type: image.mimeType, data: image.base64 },
                },
                { type: "text", text: PROMPT },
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

/**
 * Ask the main provider. If it hits its limit or has a server problem, ask the
 * other provider once (only if its key is set). Bad replies and refusals don't
 * fall back: they are plain errors.
 */
export async function describeWith(providers: Provider[], image: ImageInput): Promise<DescribeResult> {
  const [main, fallback] = providers;
  if (!main) {
    console.error("[ai] No AI provider configured: set GEMINI_API_KEY or ANTHROPIC_API_KEY");
    return { ok: false, reason: "error" };
  }
  try {
    return { ok: true, product: await main.describe(image), provider: main.name };
  } catch (e) {
    const retryable = e instanceof AiLimitError || e instanceof AiServerError;
    console.warn(`[ai] ${main.name} failed: ${e instanceof Error ? e.message : "unknown"}`);
    if (!retryable || !fallback) {
      return { ok: false, reason: e instanceof AiLimitError ? "limit" : "error" };
    }
    try {
      return { ok: true, product: await fallback.describe(image), provider: fallback.name };
    } catch (e2) {
      console.warn(`[ai] ${fallback.name} failed: ${e2 instanceof Error ? e2.message : "unknown"}`);
      const bothLimited = e instanceof AiLimitError && e2 instanceof AiLimitError;
      return { ok: false, reason: bothLimited ? "limit" : "error" };
    }
  }
}

/** The only function the rest of the app calls. */
export function describeProduct(image: ImageInput): Promise<DescribeResult> {
  return describeWith(providersFromEnv(), image);
}
