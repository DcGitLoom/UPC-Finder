# Product Code Finder: Build Plan

Dec 8, 2026 · dhruv (converted from Product_Code_Finder_Build_Plan.pdf)

## Goal

A free web page that turns a photo of an unlabeled product into its UPC or PLU in about 10 seconds, so the cashier can look up the price in Walmart's own system instead of calling the department.

- **Who uses it:** front-end associates, including coworkers who aren't comfortable with tech. One button, no typing, no prompts.
- **What it returns:** product name, size or variant, and the UPC or PLU in large text with a Copy button. It never shows a price: the price always comes from Walmart's system.
- **What success looks like:** an item with no code gets its code faster than a department call, and the code is right at least 9 times out of 10 in testing.
- **Cost:** $0 to run at the scale of one store.

## How it works

The associate takes one photo and gets back a code. The AI only identifies the product, a product database or the built-in PLU list supplies the code, and Walmart's system supplies the price. The AI never supplies a code.

```
Phone camera -> Your server (holds the API key, checks access) -> Gemini (names the item only)
   produce  -> PLU list (built-in codes)
   packaged -> product database search (Open Food Facts, UPC lookup API) -> UPC check digit (extra safety check)
-> Result screen (code + Copy button) -> Walmart lookup (gives the price)
```

The web page runs in the phone's browser, so nobody installs anything. A small server function sits between the page and Gemini to keep the API key secret. Produce gets its code from a built-in list. Packaged goods get a UPC only from a product database, and that UPC must also pass the check-digit test before it's shown. If no database has the item, the answer is "not found", never a guess.

## Keeping it free

Every piece has a free tier that covers one store. Nobody pays anything; the app runs on one Gemini API key that you own.

**Access:** the app is protected by a shared store passcode in every phase. There is no sign-in and no accounts, so associates never give an email or any personal detail. Usage is counted only as anonymous daily totals.

| Piece | Free option | Limit to watch |
| --- | --- | --- |
| AI that reads the photo | Gemini API free tier, key from Google AI Studio, no billing account | Daily request limits are low and change often. Check the rate limits page before building. |
| UPC lookup (packaged goods) | Open Food Facts (food) and a free UPC lookup API (general merchandise) | Free lookup APIs have small daily limits; check them before building. |
| Hosting | Vercel Hobby or Cloudflare Pages (free) | Free plans are for personal, non-commercial projects. |
| Web address | Free subdomain, e.g. `codefinder.vercel.app` | None |
| PLU codes for produce | Standard PLU list saved inside the app | None, works without AI |

Two rules that keep it free:

1. **Never call the paid tier.** Don't attach a billing account to the AI Studio project, so the worst case is "limit reached, try later", never a bill.
2. **Keep the key on the server.** The page sends the photo to your server function, and only the server knows the key. A key inside the web page can be copied and used up by strangers.

**Privacy note:** on the free tier, Google may use what you send to improve its products. Photograph only the product, never customers, receipts or screens.

## Accuracy safeguards

The biggest risk is the AI making up a UPC that looks real. Each item below catches a different kind of mistake.

1. **Produce uses the built-in PLU list.** Gemini only names the item ("Gala apple, conventional"), and the app looks the code up in its own list. The AI never types a PLU.
2. **Check-digit test on every UPC (extra safety check).** The last digit of a real UPC-A is calculated from the other 11. Even database results must pass it; if the math fails, the app hides the code and shows "Not sure, call the department."
3. **Database, never memory.** Gemini only describes the product (type, name, brand, size, variant). The app searches product databases for the UPC. A UPC from Gemini is never used, even if Gemini offers one. No match means "not found".
4. **Show size and variant next to the code.** "Tide Pods 42 ct, Spring Meadow" lets the associate confirm it matches the item in hand. Different sizes have different UPCs.
5. **Confidence label.** Gemini rates itself high, medium or low. Low shows a yellow "Double-check in your system" banner.
6. **Confirm in Walmart's system.** The associate pastes the code into the Walmart lookup. If the product name there doesn't match, they don't use it.

The fixed prompt the server sends with each photo:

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

"Walmart" appears only in this server-side prompt. The app's name, icons and every screen users see stay neutral.

## Build plan

Five phases, each ending with something that works. Phases 1 to 3 fit in a weekend; the pilot takes about two weeks of normal shifts.

### Phase 0: Set up accounts (1 evening)

- [ ] Create a Google AI Studio account and an API key, with no billing attached
- [ ] Check the Gemini Flash-Lite free-tier daily and per-minute limits
- [x] Pick a free UPC lookup API for general merchandise and note its daily limit (UPCitemdb free trial: no key, 100 searches/day)
- [ ] Create free GitHub and Vercel accounts
- [ ] Choose the store passcode (stored only as a Vercel env var)

### Phase 1: Working prototype (1 day)

- [ ] Passcode screen; access checks live in one server module
- [ ] One page with a big "Scan product" button that opens the phone's rear camera
- [ ] Shrink the photo on the phone (about 800 px wide) so it uploads fast and uses fewer tokens
- [ ] Server function that holds the key, checks access, sends the photo plus the fixed prompt to Gemini, and returns the product description
- [ ] Result screen: name, size, code in large text, Copy button, "Scan another" button (shows "not found" until Phase 2 adds the code lookups)

### Phase 2: Accuracy layer (half a day)

- [x] Add the standard PLU list and match produce names to it
- [x] Search product databases for packaged UPCs (Open Food Facts for food, a free UPC lookup API for general merchandise)
- [x] Add the UPC check-digit test as an extra check on every database result
- [x] Add the confidence banner and the "Not sure, call the department" fallback
- [x] Add the found-code cache (see "Found-code cache" below)

#### Phase 2 notes

- **No barcode reading in the app.** Items that still have a barcode go through the store's own scanners. This app is only for items with no code.
- **Open Food Facts User-Agent.** Every request must send a custom User-Agent: `ProductCodeFinder/0.1 (contact email)`. The email comes from a server env var (`OFF_CONTACT_EMAIL`), so it never sits in the code or on GitHub.
- **Open Food Facts rate limits.** Name searches are limited to 10 per minute. The found-code cache below keeps repeat items from spending a search. When the limit is hit, show "not found", never a guess.
- **Found-code cache.** The AI is still called on every scan: the cache key comes from its answer, so the AI can't be skipped. The cache skips the code lookup after it.
  - **Key:** `type`, `brand`, `name`, `size`, `variant` and `organic` from the AI answer, lower-cased with extra spaces removed. Brand, name and size alone aren't enough: two flavours in the same size, or organic and regular produce (organic PLUs start with 9), have different codes.
  - **Value:** only the code and where it came from (PLU list, Open Food Facts, UPC API), so the credit line still shows on a cached result. No photo, user or device.
  - **Store:** Upstash, key `pcf:code:<sha256 of the key>`, 24-hour expiry (`lib/code-cache.ts`). In memory when the Upstash env vars are missing or Upstash fails.
  - **Never cached:** "not found" results, low-confidence answers, and codes that fail the check digit. Low-confidence answers never read the cache either.
  - **Tests:** a hit skips the lookup; a miss and a low-confidence answer don't write; a different variant or organic value doesn't match; entries expire after 24 hours (fake clock).
- **PLU list.** `data/plu.json` holds the 1,063 approved global codes from the official IFPS PLU database (ifpsglobal.com), with retailer-assigned and region-restricted codes removed. Refresh it with `node scripts/update-plu.mjs`. Organic = the 4-digit code with a leading 9.
- **Produce matching.** Every word of the AI's name (and variant) must describe the PLU item. If only the kind is named ("banana", "avocado"), the usual variety is used (`DEFAULT_VARIETY` in `lib/plu.ts`). Size words ("large") pick the size.
- **Pick from a list instead of guessing.** When 2–4 codes fit equally well (small vs large avocado, red vs yellow Roma, two sizes of a cereal when the AI couldn't read the size), the screen shows each code with what tells it apart and its own Copy button. More than 4, or none, is "not found". Lists are never cached.
- **Packaged matching.** A database result is "found" only when its brand, name and size match what the AI read and its code passes the check digit. A size the AI read that matches nothing means "not found". 12-digit UPCs win over imported EAN-13 listings; listings with extra words the AI didn't read ("Whole Grain") rank lower; a size like "2.5/8 oz" (two sizes, one code) counts as unknown.
- **Search order.** First our own copy of every product sold in Canada (`data/off-canada.tsv.gz`, about 130,000 products from the free Open Food Facts export, rebuilt every Monday by a GitHub Actions job): a forgiving word search gathers up to 60 listings, then the usual strict matching decides. Then, for products added since the last update: the Open Food Facts search service (brand + name, name + variant, brand + variant; Canada first, then all countries), the brand's Canadian listings (`api/v2/search?brands_tags=`; the old classic search now needs an account), then UPCitemdb's free trial (no key, 100 searches/day per IP; the app stops at 90 per store day). The first confirmed match wins. Each online Open Food Facts request counts toward the store-wide 10 per minute.
- **Low confidence.** If the AI isn't sure what the item is, the app does no lookup and shows "Not sure. Please call the department."
- **Credit.** Any result that used Open Food Facts shows a small "Product data: Open Food Facts" line under the code (their data license requires attribution).

### Phase 3: Test it yourself (a few shifts)

- [ ] Try 30 real items without codes: produce, bakery, grocery, general merchandise
- [ ] For each one, record whether the code was right, wrong or unknown
- [ ] Fix the prompt for the kinds of items that fail most
- [ ] Go on only if at least 27 of 30 are right or honestly "unknown", with no confident wrong codes

### Phase 4: Pilot with coworkers (2 weeks)

- [ ] Get your manager's OK first (see the next section)
- [ ] Keep the shared passcode (no sign-in); give it to pilot coworkers in person
- [ ] Anonymous usage numbers: daily scan totals with optional right/wrong taps, plus Vercel Web Analytics
- [ ] Show a short privacy note on the passcode screen: no account, no photos kept, nothing that identifies you
- [ ] Show 3 or 4 coworkers how to add the page to their home screen like an app
- [ ] Ask after one week: was it faster, and did it ever give a wrong code?

### Phase 5: Polish (optional)

- [ ] Remember recent scans so repeat items (store bakery, seasonal items) come back instantly
- [ ] Extra-large text mode and a short how-to screen with pictures
- [ ] A small counter of scans per day, to see how close you are to the free limit

## Before rollout

Show it to your front-end manager before coworkers use it. An approved tool is a win for you; one found later can be a problem.

- [ ] Ask whether associates may use personal phones and outside web tools at the register
- [ ] Confirm the app sends only product photos, no customer, store or company data
- [ ] Check whether Me@Walmart or the store handhelds can already search items by name; if they can, explain why this is faster
- [ ] Don't use Walmart's logo or name in the app's title. Call it something neutral, like "Product Code Finder"
- [ ] Bring your Phase 3 test results: how many items, how many right, average time per scan

## Risks and fallbacks

| Risk | What happens | Fallback |
| --- | --- | --- |
| AI returns a wrong UPC | Wrong item rings up | Check digit, size shown, name confirmed in Walmart's system |
| Daily free limit reached | App says "limit reached" | Call the department as before; the limit resets daily |
| Google changes the free tier | A model or its free limit disappears | Switch to another free model; produce still works from the PLU list |
| Item not in any product database | No UPC to show | App says "not found" and names the item, so the department call is quicker |
| Store bakery or deli item | No public UPC exists | App names the item and department, so the call is quicker |
| Weak Wi-Fi or data at the register | Slow or no result | Big error message and "Try again" button |
| Management says no | Tool can't be used at work | Ask what would make it acceptable, or keep it as a personal tool |

## Sources

- Gemini API pricing
- Gemini API rate limits
- Open Food Facts
