import "server-only";
import { Redis } from "@upstash/redis";

type Env = Record<string, string | undefined>;

/** Upstash Redis from the env (Upstash or Vercel KV names), or null when it isn't set up. */
export function redisFromEnv(env: Env = process.env): Redis | null {
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  return new Redis({ url, token, enableTelemetry: false });
}
