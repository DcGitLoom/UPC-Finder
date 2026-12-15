# Product Code Finder

Phone web app: photo of an unlabeled store product -> its UPC or PLU. Never a price.
Full spec, data model, security checklist and design rules: `.claude/skills/product-code-finder/SKILL.md`. Read it before any change.
Phased build plan, accuracy safeguards and rollout checklist: `docs/BUILD_PLAN.md`. Where the two disagree, SKILL.md wins.

## How to work in this repo

- Plan first, then build in small steps; run tests after each step.
- Use the `frontend-design` and `web-design-guidelines` skills (in `.claude/skills/`) for any UI work. The project's own design rules (sentence case, plain words) win where they differ.
- Use the security skills to review anything touching the passcode, stored data, the API route or secrets.
- No sign-in or accounts, ever: the shared store passcode is the only access control, and usage numbers are anonymous totals.
- Keep everything on free tiers. Never add a billing account or paid service. One approved exception: the optional Claude Haiku fallback in `lib/ai.ts` (paid, about $0.0001 per scan), which runs only when `ANTHROPIC_API_KEY` is set; keep a monthly spend limit on it.
- This project uses Next.js 16 with Cache Components. Read the guide in `node_modules/next/dist/docs/` before changing Next.js code (see `AGENTS.md`).
- Never commit `.env*` files or keys.
- Always use Context7 when I need library/API documentation, code generation, setup or configuration steps without me having to explicitly ask.
- After big UI changes, test with Playwright on a 360 px phone screen and fix anything broken.

## Commands

- `npm run dev`: local dev server
- `npm test`: unit tests (Vitest)
- `npm run test:e2e`: browser tests on a 360 px phone screen (Playwright; uses a fake AI)
- `npm run build`
- `npm run eval`: run the 30-photo accuracy check (added in Phase 3)
- `npm run lint`
- `node scripts/update-plu.mjs`: refresh `data/plu.json` from the official IFPS PLU list
- `node scripts/update-off-canada.mjs`: rebuild `data/off-canada.tsv.gz` (every product sold in Canada, from the free Open Food Facts export). GitHub Actions runs it every Monday (`.github/workflows/update-products.yml`) and commits the result, which redeploys the app

## Env vars (server only unless marked public)

See `.env.example`.

- `AI_PROVIDER` (`gemini` default, or `claude`)
- `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-flash-lite-latest`)
- `ANTHROPIC_API_KEY` (optional, paid fallback), `CLAUDE_MODEL` (default `claude-haiku-5-5`)
- `STORE_PASSCODE` (Phases 1–3, at least 8 characters)
- `SESSION_SECRET` (signs the passcode cookie, at least 32 characters)
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (optional; shared limits. Without them, limits run in memory)
- `STORE_DAILY_CAP` (default 450 AI calls/day, Claude fallback calls included)
- `STORE_TZ` (default `America/Regina`; the daily cap resets at midnight here)
- `OFF_CONTACT_EMAIL` (Phase 2; goes in the Open Food Facts User-Agent)
