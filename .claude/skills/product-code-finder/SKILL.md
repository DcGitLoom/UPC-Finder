---
name: product-code-finder
description: Build, change or review the Product Code Finder app (photo of an unlabeled store product -> UPC or PLU). Use for any work on its scan flow, Gemini call, code lookup, passcode access, usage numbers, security or UI.
---

# Product Code Finder

A free, phone-first web app for retail associates. They take one photo of a product that has no barcode or PLU sticker, and the app shows the product's UPC or PLU so they can look the price up in the store's own system. The app NEVER shows or guesses a price.

Users are store associates, many not comfortable with technology. Every screen must work for someone who has never used the app before.

## Stack (all free tiers)

| Part | Choice | Notes |
| --- | --- | --- |
| Front end | Next.js (App Router) + TypeScript + Tailwind | Runs in the phone browser; installable as a PWA |
| Hosting + server functions | Vercel Hobby | API keys live only in Vercel env vars |
| Access | Shared store passcode; no sign-in or accounts, ever | See "Access" |
| AI | Gemini API, Flash-Lite model (`gemini-flash-lite-latest`), free tier, via `lib/ai.ts` | About 500 requests/day and 15/minute per project (check AI Studio for the real current numbers) |
| AI fallback (optional, paid) | Claude Haiku 5.5 via the Anthropic API | Used once per scan only when Gemini hits its limit or has a server error and `ANTHROPIC_API_KEY` is set; about $0.0001 per scan; keep a Console spend limit. `AI_PROVIDER=claude` swaps the order. Same prompt, same JSON |
| UPC lookup | Free product databases: first our own copy of every product sold in Canada (`data/off-canada.tsv.gz` from the Open Food Facts export, rebuilt every Monday by `.github/workflows/update-products.yml` running `node scripts/update-off-canada.mjs`), then Open Food Facts online (search service, then the brand's Canadian listings); UPCitemdb free trial for general merchandise (no key, 100/day; the app stops at 90) | The code must come from a database, never from the AI. Open Food Facts: custom User-Agent `ProductCodeFinder/0.1 (<OFF_CONTACT_EMAIL>)`, name searches max 10/min (the found-code cache keeps repeat items off it), and show "Product data: Open Food Facts" on results that used it |
| Shared limits | Upstash Redis free tier (`@upstash/redis`, `@upstash/ratelimit`) | Optional; without it the limits run in memory per server instance |
| Produce | Official IFPS PLU list in `data/plu.json` (refresh: `node scripts/update-plu.mjs`) | No AI or network needed for the code |

Do not add paid services, a billing account, or anything that can create a bill. The only exception is the optional Claude fallback above, which the owner approved.

## Scan flow

1. User taps **Scan product**; the rear camera opens (`<input type="file" accept="image/*" capture="environment">`).
2. Client resizes the photo to about 800 px wide, JPEG quality 0.7, and strips EXIF data.
3. Client POSTs it to `/api/scan` with the passcode session cookie.
4. Server calls the access module (see "Access in two stages"); any failure returns a clear, friendly message.
5. Server sends the image + the fixed prompt (below) to Gemini Flash-Lite and asks for JSON only: `type` (produce or packaged), `name`, `brand`, `size`, `variant`, `organic`, `confidence`. The schema has no code field; if Gemini's reply contains any number that looks like a UPC or PLU, ignore it.
6. Produce: match the name to the PLU JSON (organic adds a leading 9). Packaged: search the product databases by brand + name + size, then keep only candidates whose UPC passes the check digit (an extra safety check on database results).
   Before the lookup, check the found-code cache (Upstash, 24 h, key: type + brand + name + size + variant + organic, normalized). Store only found codes from confident answers that passed the check digit; never cache "not found" or low confidence. The AI is still called every scan.
7. Server logs the scan (see Tracking) and returns the result.
8. Result screen: product name, size, variant, the code in very large digits, a **Copy** button, what the code matched (listing name and size), and **Scan another**. When 2–4 codes fit equally well (sizes, colours, or a package size the AI couldn't read), show "Pick the one that matches" with each code, what tells it apart and its own Copy button; never pick one silently. The store is Walmart Canada in Saskatoon: Open Food Facts is searched for products sold in Canada first (`countries:"en:canada"`), then all countries, then the brand's Canadian listings (`api/v2/search?brands_tags=`; the old `cgi/search.pl` now needs an account); Canadian listings win, and only a 12-digit UPC or a GS1 Canada EAN (754/755) can be a sure answer (other EANs show only as "Check this code"). Packaged matching rules: every word of the variant (flavour, scent, type) must be in the listing, and a listing in a different size is dropped. Multipacks: "12 x 355 mL" is a pack of 12 (4.26 L total) and never matches a single item or another pack size. A listing with no size or no brand can never be "found". The search needs every word, so it also tries brand plus variant ("Pringles BBQ"); a listing that lacks the AI's category name ("Potato Chips") still matches when brand, variant and size all match. Produce in a bag or clamshell with a printed weight has its own barcode: it is looked up like a package and never gets the loose PLU. Packaged codes the app can't confirm are never shown: on the first photo the app asks for one more photo with a tip (can't tell what it is, can't read the size, can't read the brand, or no confirmed listing); the retake sends both photos together; if still unsure, "Not sure. Please call the department" with no code. Produce lists (PLU sizes) stay, since each is a real choice. The first photo stays only in the phone's memory for that one retake. Low confidence or no match shows a yellow banner: "Not sure. Please call the department." Low confidence skips the lookup.

The app never reads barcodes: items with a barcode go through the store's own scanners.

Never let the AI supply a code. Codes come only from the PLU JSON or a product database. If there is no match, the answer is "not found", never a guess.

### Fixed Gemini prompt

```
Identify the retail product in this photo as sold at Walmart Canada (a store in Saskatoon, Saskatchewan).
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
Do not include any UPC, PLU or barcode number. If you cannot tell what the product is, use "confidence": "low".
```

"Walmart" may appear only in this server-side prompt, never in anything users can see (app name, icons, manifest, page titles, screens, messages).

## Access: a shared store passcode, no sign-in

Decision: the app has no accounts and no sign-in, so associates never hand over an email or any personal detail. A shared store passcode is the only access control, in every phase. Don't add Google sign-in, Supabase, an email allowlist or a per-person scan log.

All access checks live in one server module, `lib/access.ts`, exposing `checkAccess(request) -> { ok: true, caller } | { ok: false, reason }`. `/api/scan` and every other route call only this function. Usage counting goes through `recordScan(caller, result)`, which may only update anonymous totals (see "Usage numbers").

- `STORE_PASSCODE` is a server-only env var (at least 8 characters). The passcode screen POSTs it to `/api/unlock`; the server compares in constant time and sets an `HttpOnly`, `Secure`, `SameSite=Strict` signed cookie (signed with `SESSION_SECRET`).
- Slow down repeated wrong passcodes (short delay; friendly "Wrong passcode, try again").
- If the passcode leaks, change `STORE_PASSCODE` and `SESSION_SECRET` in Vercel and redeploy: everyone signs out and needs the new passcode.
- No database of people. Limits live in `lib/limits.ts`: Upstash Redis (free tier) when `UPSTASH_REDIS_REST_URL`/`_TOKEN` are set, otherwise the same rules in memory (and if Upstash fails, per call). See "Limits" below.

### Usage numbers (anonymous)

Goal: know how much the app is used and how accurate it is, without knowing who used it.

- Allowed: daily totals in Upstash, such as scans, found, choices, not found, and optional "right"/"wrong" taps. Totals have no per-person key and expire after 400 days.
- Allowed: Vercel Web Analytics (cookieless, no IPs kept) for visitor and page-view counts.
- Never: emails, names, device ids, IPs, photos or per-person histories.

### Limits

All enforced on the server in `lib/limits.ts` (Upstash Redis, in-memory backup):

- Passcode lockout: 10 wrong tries from one IP locks it out for 15 minutes. Only a keyed hash of the IP is stored, and it expires.
- Per-device: 10 scans per minute (`@upstash/ratelimit`), keyed by the random device id inside the signed session cookie. Shows "Too many scans right now".
- Store-wide cap: 450 AI calls/day (`STORE_DAILY_CAP`), kept under the Gemini free limit so the app degrades with a friendly message instead of errors. Resets at midnight in `STORE_TZ` (default `America/Regina`). A Claude fallback call reserves one more slot in the same cap.

### Gemini 429 rules (`lib/ai.ts`)

- Read `quotaId` and `retryDelay` from the error details.
- `quotaId` contains `PerMinute` (or there is no `quotaId`): wait `retryDelay` (max 10 s) and retry Gemini once. If it is still limited, show "Too many scans right now". Never fall back to Claude and never show "Daily limit" for this.
- `quotaId` contains `PerDay`: that is the daily limit. Fall back to Claude if configured and the store cap allows it, otherwise show "Daily limit reached".

### Privacy rules

- Store nothing that identifies a person: no photos, emails, location, device details or IP addresses. Only the passcode lockout keeps a keyed hash of an IP, and it expires after 15 minutes.
- Usage numbers are anonymous daily totals only.

## Security checklist (check before every deploy)

- [ ] `GEMINI_API_KEY` and `ANTHROPIC_API_KEY` exist only in server env vars; nothing secret uses the `NEXT_PUBLIC_` prefix
- [ ] `.env*` files are in `.gitignore`; no keys in commits (run a secret scan before pushing)
- [ ] `/api/scan` checks the passcode cookie on the server on every request
- [ ] `STORE_PASSCODE` and `SESSION_SECRET` are server-only; the passcode is compared in constant time and wrong guesses are slowed down
- [ ] Nothing stored identifies a person (no emails, device details, IPs or photos)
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
- Body text at least 18 px. The code is monospace with spaces between digit groups, always on one line: its size follows the screen width (about 25 px on a 320 px phone, at most 32 px), the same for single results and pick-from-list options.
- High contrast; works in bright store lighting. Respect `prefers-reduced-motion`.
- Plain words only: "Scan product", "Copy code", "Not sure, call the department". No jargon like "API", "token", "error 429".
- Every state has a screen: loading (with a short message), success, not found, daily limit reached, offline, signed out.
- Test on a small Android phone screen (360 px wide) first.

## Testing

- Unit tests: UPC-A check digit, PLU lookup (including organic prefix and pick-from-a-list), package size matching, database matching and fallbacks (with saved replies, no network), the found-code cache, ignoring any code in Gemini's reply, passcode check, daily-cap counting across midnight in `STORE_TZ`.
- A fixture set of at least 30 real product photos with known correct codes; a script reports how many come back correct, wrong or not found. Wrong codes with high confidence are the worst failure: treat any as a release blocker.
- Browser test of the full flow on a mobile viewport (passcode, scan, copy, camera help).
