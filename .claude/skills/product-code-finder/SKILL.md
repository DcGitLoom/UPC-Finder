---
name: product-code-finder
description: Build, change or review the Product Code Finder app (photo of an unlabeled store product -> UPC or PLU). Use for any work on its scan flow, Gemini call, code lookup, sign-in, usage tracking, security or UI.
---

# Product Code Finder

A free, phone-first web app for retail associates. They take one photo of a product that has no barcode or PLU sticker, and the app shows the product's UPC or PLU so they can look the price up in the store's own system. The app NEVER shows or guesses a price.

Users are store associates, many not comfortable with technology. Every screen must work for someone who has never used the app before.

## Stack (all free tiers)

| Part | Choice | Notes |
| --- | --- | --- |
| Front end | Next.js (App Router) + TypeScript + Tailwind | Runs in the phone browser; installable as a PWA |
| Hosting + server functions | Vercel Hobby | Gemini key and Supabase service key live only in Vercel env vars |
| Access | Phases 1–3: shared store passcode. From Phase 4: Supabase Auth with Google sign-in | See "Access in two stages" |
| Database (from Phase 4) | Supabase Postgres with Row Level Security | Users, allowlist, scan log |
| AI | Gemini API, Flash-Lite model (`gemini-flash-lite-latest`), free tier, via `lib/ai.ts` | About 500 requests/day and 15/minute per project (check AI Studio for the real current numbers) |
| AI fallback (optional, paid) | Claude Haiku 5.5 via the Anthropic API | Used once per scan only when Gemini hits its limit or has a server error and `ANTHROPIC_API_KEY` is set; about $0.0001 per scan; keep a Console spend limit. `AI_PROVIDER=claude` swaps the order. Same prompt, same JSON |
| UPC lookup | Free product databases: Open Food Facts for food (search service, then classic search); UPCitemdb free trial for general merchandise (no key, 100/day; the app stops at 90) | The code must come from a database, never from the AI. Open Food Facts: custom User-Agent `ProductCodeFinder/0.1 (<OFF_CONTACT_EMAIL>)`, name searches max 10/min (the found-code cache keeps repeat items off it), and show "Product data: Open Food Facts" on results that used it |
| Shared limits | Upstash Redis free tier (`@upstash/redis`, `@upstash/ratelimit`) | Optional; without it the limits run in memory per server instance |
| Produce | Official IFPS PLU list in `data/plu.json` (refresh: `node scripts/update-plu.mjs`) | No AI or network needed for the code |

Do not add paid services, a billing account, or anything that can create a bill. The only exception is the optional Claude fallback above, which the owner approved.

## Scan flow

1. User taps **Scan product**; the rear camera opens (`<input type="file" accept="image/*" capture="environment">`).
2. Client resizes the photo to about 800 px wide, JPEG quality 0.7, and strips EXIF data.
3. Client POSTs it to `/api/scan` with its access credential (passcode session cookie in Phases 1–3; Supabase access token from Phase 4).
4. Server calls the access module (see "Access in two stages"); any failure returns a clear, friendly message.
5. Server sends the image + the fixed prompt (below) to Gemini Flash-Lite and asks for JSON only: `type` (produce or packaged), `name`, `brand`, `size`, `variant`, `organic`, `confidence`. The schema has no code field; if Gemini's reply contains any number that looks like a UPC or PLU, ignore it.
6. Produce: match the name to the PLU JSON (organic adds a leading 9). Packaged: search the product databases by brand + name + size, then keep only candidates whose UPC passes the check digit (an extra safety check on database results).
   Before the lookup, check the found-code cache (Upstash, 24 h, key: type + brand + name + size + variant + organic, normalized). Store only found codes from confident answers that passed the check digit; never cache "not found" or low confidence. The AI is still called every scan.
7. Server logs the scan (see Tracking) and returns the result.
8. Result screen: product name, size, variant, the code in very large digits, a **Copy** button, what the code matched (listing name and size), and **Scan another**. When 2–4 codes fit equally well (sizes, colours, or a package size the AI couldn't read), show "Pick the one that matches" with each code, what tells it apart and its own Copy button; never pick one silently. Low confidence or no match shows a yellow banner: "Not sure. Please call the department." Low confidence skips the lookup.

The app never reads barcodes: items with a barcode go through the store's own scanners.

Never let the AI supply a code. Codes come only from the PLU JSON or a product database. If there is no match, the answer is "not found", never a guess.

### Fixed Gemini prompt

```
Identify the retail product in this photo as sold at Walmart.
If it is fresh produce, return its common name and whether it is organic.
Otherwise, read the brand, product name, size and variant from the package.
Reply only with JSON:
{"type": "produce" | "packaged", "name": "", "brand": "",
 "size": "", "variant": "", "organic": true | false,
 "confidence": "high" | "medium" | "low"}
Do not include any UPC, PLU or barcode number. If you cannot tell what the product is, use "confidence": "low".
```

"Walmart" may appear only in this server-side prompt, never in anything users can see (app name, icons, manifest, page titles, screens, messages).

## Access in two stages

All access checks live in one server module, e.g. `lib/access.ts`, exposing one function such as `checkAccess(request) -> { ok: true, caller: { userId: string | null, role } } | { ok: false, reason }`. `/api/scan` and every other route call only this function, so moving from the passcode to sign-in replaces the module's internals, not the scan logic. Usage logging goes through a similar interface (`recordScan(caller, result)`) that is a no-op in Phases 1–3.

### Phases 1–3: shared store passcode (testing alone)

- `STORE_PASSCODE` is a server-only env var. The passcode screen POSTs it to `/api/unlock`; the server compares in constant time and sets an `HttpOnly`, `Secure`, `SameSite=Strict` signed cookie (signed with `SESSION_SECRET`).
- Slow down repeated wrong passcodes (short delay; friendly "Wrong passcode, try again").
- No database. Limits live in `lib/limits.ts`: Upstash Redis (free tier) when `UPSTASH_REDIS_REST_URL`/`_TOKEN` are set, otherwise the same rules in memory (and if Upstash fails, per call). See "Limits" below.

### Before Phase 4: Google sign-in and usage tracking

Build everything below and switch `checkAccess` to it before any coworker uses the app.

## Sign-in and usage tracking (from Phase 4)

Goal: know who uses the app, how often, and how accurate it is, while storing as little personal data as possible.

### Tables

```sql
-- Who is allowed in. Only a manager/admin adds rows.
create table allowed_emails (
  email text primary key,
  role text not null default 'associate' check (role in ('associate','admin')),
  added_at timestamptz not null default now()
);

-- One row per scan. No photos are ever stored.
create table scans (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  item_type text check (item_type in ('produce','packaged','unknown')),
  product_name text,
  code text,
  confidence text check (confidence in ('high','medium','low')),
  outcome text check (outcome in ('found','not_found','error','limit')),
  feedback text check (feedback in ('correct','wrong'))   -- user taps after checking in the store system
);
create index scans_user_day on scans (user_id, created_at);
```

### Row Level Security (turn it on for every table)

- `allowed_emails`: no access from the browser at all. Only the server (service role) reads it.
- `scans`: a signed-in user may `select` only rows where `user_id = auth.uid()`, and may `update` only the `feedback` column of their own rows. Inserts happen only on the server.
- Admins see everyone's scans through a server route that checks `role = 'admin'`, never through a browser query with broad access.

### Access checks (Phase 4 version of `checkAccess`)

In this order: valid Supabase token -> email is on the allowlist -> user is under their daily scan cap -> store is under its daily total. Any failure returns a clear, friendly message.

### Limits

All enforced on the server in `lib/limits.ts` (Upstash Redis, in-memory backup):

- Passcode lockout (Phases 1–3): 10 wrong tries from one IP locks it out for 15 minutes. Only a keyed hash of the IP is stored, and it expires.
- Per-device: 10 scans per minute (`@upstash/ratelimit`), keyed by the device id inside the signed session cookie (by user id from Phase 4). Shows "Too many scans right now".
- Store-wide cap: 450 AI calls/day (`STORE_DAILY_CAP`), kept under the Gemini free limit so the app degrades with a friendly message instead of errors. Resets at midnight in `STORE_TZ` (default `America/Regina`). A Claude fallback call reserves one more slot in the same cap.
- From Phase 4, per-user cap: 50 scans/day (`USER_DAILY_CAP`), counted from the `scans` table for the current day in `STORE_TZ`.

### Gemini 429 rules (`lib/ai.ts`)

- Read `quotaId` and `retryDelay` from the error details.
- `quotaId` contains `PerMinute` (or there is no `quotaId`): wait `retryDelay` (max 10 s) and retry Gemini once. If it is still limited, show "Too many scans right now". Never fall back to Claude and never show "Daily limit" for this.
- `quotaId` contains `PerDay`: that is the daily limit. Fall back to Claude if configured and the store cap allows it, otherwise show "Daily limit reached".

### Admin page (`/admin`, admins only)

- Scans per day and per user (last 14 days)
- Accuracy: share of scans marked `correct` vs `wrong`
- Most common items not found, so the prompt or PLU list can be improved
- Add or remove allowed emails

### Privacy rules

- Store only: email (via Supabase Auth), scan time, product name, code, confidence, outcome, feedback.
- Never store photos, location, device details or IP addresses in the app database.
- Delete scan rows older than 90 days (scheduled SQL or a cron route).
- Show a one-screen notice at first sign-in: what is logged, why, and who can see it.

## Security checklist (check before every deploy)

- [ ] `GEMINI_API_KEY` and `SUPABASE_SERVICE_ROLE_KEY` exist only in server env vars; nothing secret uses the `NEXT_PUBLIC_` prefix
- [ ] `.env*` files are in `.gitignore`; no keys in commits (run a secret scan before pushing)
- [ ] `/api/scan` checks access on the server on every request (passcode cookie in Phases 1–3, Supabase token from Phase 4)
- [ ] `STORE_PASSCODE` and `SESSION_SECRET` are server-only; the passcode is compared in constant time and wrong guesses are slowed down
- [ ] (Phase 4) RLS is enabled on every table; test as a normal user that other users' rows are invisible
- [ ] Uploads: reject anything that isn't an image or is over 2 MB
- [ ] Rate limits enforced on the server, not only in the UI
- [ ] Error messages never include stack traces, keys or raw Gemini responses
- [ ] Security headers set (Content-Security-Policy, `X-Content-Type-Options: nosniff`, `Referrer-Policy`)
- [ ] Dependencies up to date; `npm audit` has no high or critical issues
- [ ] No retailer name, logos or trademarks anywhere users can see (the retailer name may appear only in the server-side Gemini prompt)
- [ ] No code shown to users comes from Gemini; every code traces to the PLU JSON or a product database
- [ ] Every UPC/EAN shown (including from the cache) passes the check digit; `OFF_CONTACT_EMAIL` is set so Open Food Facts gets a contact

## Design rules

- One main action per screen. The Scan button is at least 64 px tall and full width.
- Body text at least 18 px; the code itself at least 40 px, monospace, with spaces between digit groups.
- High contrast; works in bright store lighting. Respect `prefers-reduced-motion`.
- Plain words only: "Scan product", "Copy code", "Not sure, call the department". No jargon like "API", "token", "error 429".
- Every state has a screen: loading (with a short message), success, not found, daily limit reached, offline, signed out.
- Test on a small Android phone screen (360 px wide) first.

## Testing

- Unit tests: UPC-A check digit, PLU lookup (including organic prefix and pick-from-a-list), package size matching, database matching and fallbacks (with saved replies, no network), the found-code cache, ignoring any code in Gemini's reply, passcode check. From Phase 4: daily-cap counting across midnight in `STORE_TZ`.
- A fixture set of at least 30 real product photos with known correct codes; a script reports how many come back correct, wrong or not found. Wrong codes with high confidence are the worst failure: treat any as a release blocker.
- Browser test of the full flow on a mobile viewport (Phases 1–3: passcode, scan, copy; from Phase 4: sign in, scan, copy, feedback).
