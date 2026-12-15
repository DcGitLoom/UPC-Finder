import "server-only";
import type { Product } from "./ai";
import { toShelfCode, type ShelfCode } from "./gtin";
import { tokens } from "./plu";
import { searchLocal } from "./local-db";
import { parseSize, sizesMatch } from "./sizes";

/*
 * Packaged goods: AI description -> UPC from a product database.
 * 1. Open Food Facts (food; free; custom User-Agent; 10 name searches/minute).
 * 2. UPCitemdb free trial (general merchandise; no key; 100 searches/day).
 * A database result is only used if its code passes the check digit and its
 * brand, name and size match what the AI read. Several equally good results
 * become a short list to pick from; anything else is "none", never a guess.
 */

export type Source = "off" | "upcitemdb";
export type Candidate = {
  code: ShelfCode;
  name: string;
  brand: string;
  size: string;
  source: Source;
  /** The database lists it as sold in Canada. */
  canada?: boolean;
};
export type PackagedOption = { code: ShelfCode; label: string; size: string };
export type PackagedMatch =
  | { kind: "found"; option: PackagedOption; source: Source }
  | { kind: "choices"; options: PackagedOption[]; source: Source }
  | { kind: "none" };

export type LookupDeps = {
  fetch?: typeof fetch;
  /** Database rate limit check (see lib/limits.ts). */
  allowSearch?: (db: Source) => Promise<boolean>;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  /** Our own copy of the Canadian products (lib/local-db.ts); searched first. */
  local?: (product: Product) => Promise<Candidate[]>;
};

const MAX_CHOICES = 4;
const TIMEOUT_MS = 6000;
const BRAND_PAGE_SIZE = 200;
const SERVICE_PAGE_SIZE = 100;
const RETRY_WAIT_MS = 1500;
const NAME_COVERAGE = 0.75;
const NOISE = new Set(["the", "a", "an", "of", "and", "with", "in", "for", "brand", "new", "original"]);

/* ---------- Matching (pure; unit-tested) ---------- */

function words(text: string): string[] {
  return tokens(text).filter((w) => !NOISE.has(w));
}

function coverage(need: string[], have: Set<string>): number {
  if (need.length === 0) return 1;
  return need.filter((w) => have.has(w)).length / need.length;
}

/**
 * A code used on products made for the Canadian market: a 12-digit UPC
 * (shared by Canada and the US) or an EAN with a GS1 Canada prefix (754, 755).
 * Other EANs belong to imports or to listings from other countries.
 */
export function isCanadianCode(code: ShelfCode): boolean {
  return code.kind === "UPC" || /^75[45]/.test(code.value);
}

function labelOf(c: Candidate): string {
  const brand = c.brand.split(",")[0].trim();
  return brand && !c.name.toLowerCase().includes(brand.toLowerCase()) ? `${brand} ${c.name}` : c.name;
}

/** Pick the database result(s) that match the AI description. */
export function pickPackaged(product: Product, candidates: Candidate[]): PackagedMatch {
  const brand = words(product.brand);
  const name = words(product.name).filter((w) => !brand.includes(w));
  const variant = words(product.variant);
  if (name.length === 0 && brand.length === 0) return { kind: "none" };

  const said = new Set([...brand, ...name, ...variant, ...words(product.size)]);
  const scored = candidates
    .map((c) => {
      const have = new Set(words(`${c.brand} ${c.name}`));
      return {
        c,
        // Words in the database name the AI didn't read ("Whole Grain", "Diet").
        extra: words(c.name).filter((w) => !said.has(w) && !/^\d/.test(w)).length,
        // The AI's brand is in the listing, or one of the listing's brands is in what the AI read
        // ("Kraft Dinner" on the box, "Kraft" in the database).
        // A listing with no brand at all can only be offered to check, never "found".
        noBrand: c.brand.trim() === "",
        brandOk:
          brand.length > 0 &&
          (coverage(brand, have) === 1 ||
            c.brand.split(",").some((b) => words(b).length > 0 && coverage(words(b), said) === 1)),
        nameScore: coverage(name, have),
        variantScore: coverage(variant, have),
        sizeOk: product.size !== "" && sizesMatch(product.size, `${c.size} ${c.name}`),
        sizeListed: parseSize(`${c.size} ${c.name}`).length > 0,
      };
    })
    .filter(
      (s) =>
        // The name the AI gave ("Potato Chips") is often a category the listing leaves out
        // ("Pringles BBQ"): brand, flavour and size all matching is as strong as the name.
        (s.nameScore >= NAME_COVERAGE || (s.brandOk && variant.length > 0 && s.variantScore === 1 && s.sizeOk)) &&
        (brand.length === 0 || s.brandOk || s.noBrand) &&
        // Every word of the flavour or type the AI read must be in the listing:
        // "Grilled Cheese & Tomato" soup is not "Tomato" soup.
        s.variantScore === 1 &&
        // A listing in a different size is a different product (and a different code).
        (product.size === "" || s.sizeOk || !s.sizeListed),
    );
  if (scored.length === 0) return { kind: "none" };

  const source = scored[0].c.source;
  const exact = scored.filter((s) => s.sizeOk && (s.brandOk || brand.length === 0));
  // A matching size wins; listings with no size can only be offered to check.
  let pool = exact.length > 0 ? exact : scored;
  // The store is in Canada: prefer listings sold in Canada, then Canadian codes
  // (12-digit UPC or 754/755 EAN) over imported EAN-only listings.
  if (pool.some((s) => s.c.canada)) pool = pool.filter((s) => s.c.canada);
  if (pool.some((s) => isCanadianCode(s.c.code))) pool = pool.filter((s) => isCanadianCode(s.c.code));

  // Best variant (flavour, scent) match first; then one option per code.
  const bestVariant = Math.max(...pool.map((s) => s.variantScore));
  const sameVariant = pool.filter((s) => s.variantScore === bestVariant);
  const fewestExtra = Math.min(...sameVariant.map((s) => s.extra));
  const best = sameVariant.filter((s) => s.extra === fewestExtra);
  const byCode = new Map<string, PackagedOption>();
  for (const { c } of best) {
    if (!byCode.has(c.code.value)) byCode.set(c.code.value, { code: c.code, label: labelOf(c), size: c.size });
  }
  const options = [...byCode.values()];

  // "found" needs brand + size confirmed; otherwise the associate checks the list.
  // A code from another country is never a sure answer for a Canadian store.
  const confirmed = exact.length > 0 && brand.length > 0 && isCanadianCode(options[0]?.code ?? { kind: "EAN", value: "" });
  if (options.length === 1 && confirmed) return { kind: "found", option: options[0], source };
  if (options.length <= MAX_CHOICES) return { kind: "choices", options, source };
  return { kind: "none" };
}

/* ---------- Databases ---------- */

export function offUserAgent(env: Record<string, string | undefined>): string | null {
  const email = env.OFF_CONTACT_EMAIL?.trim();
  return email ? `ProductCodeFinder/0.1 (${email})` : null;
}

function searchText(product: Product): string {
  return [product.brand, product.name, product.variant].filter(Boolean).join(" ").slice(0, 200);
}

async function getJson(fetcher: typeof fetch, url: string, headers: Record<string, string>, timeoutMs: number) {
  const get = () => fetcher(url, { headers, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  let res = await get();
  // Open Food Facts' search is often briefly overloaded: one retry after a short wait.
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    await new Promise((r) => setTimeout(r, RETRY_WAIT_MS));
    res = await get();
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as unknown;
}

type OffProduct = {
  code?: unknown;
  product_name?: unknown;
  brands?: unknown;
  quantity?: unknown;
  countries?: unknown;
  countries_tags?: unknown;
};

/** Brands come as "A, B" (classic search) or ["xx:a", "xx:b"] (search service). */
function offBrands(brands: unknown): string {
  const list = Array.isArray(brands) ? brands : String(brands ?? "").split(",");
  return list.map((b) => String(b).replace(/^[a-z]{2}:/, "").trim()).filter(Boolean).join(", ");
}

/** Open Food Facts results: `products` (classic search) or `hits` (search service). */
export function parseOff(body: unknown): Candidate[] {
  const b = body as { products?: OffProduct[]; hits?: OffProduct[] };
  const products = b?.hits ?? b?.products;
  if (!Array.isArray(products)) return [];
  return products.flatMap((p) => {
    const code = toShelfCode(String(p.code ?? ""));
    const name = String(p.product_name ?? "").trim();
    if (!code || !name) return [];
    const size = p.quantity == null || p.quantity === "None" ? "" : String(p.quantity);
    const countries = [p.countries, p.countries_tags].flat().map(String);
    return [{ code, name, brand: offBrands(p.brands), size, source: "off" as const, canada: countries.includes("en:canada") }];
  });
}

type UpcItem = { ean?: unknown; upc?: unknown; title?: unknown; brand?: unknown; size?: unknown };

export function parseUpcItemDb(body: unknown): Candidate[] {
  const items = (body as { items?: UpcItem[] })?.items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((i) => {
    const code = toShelfCode(String(i.upc || i.ean || ""));
    const name = String(i.title ?? "").trim();
    if (!code || !name) return [];
    return [{ code, name, brand: String(i.brand ?? ""), size: String(i.size ?? ""), source: "upcitemdb" as const }];
  });
}

function offHeaders(deps: Required<LookupDeps>): Record<string, string> | null {
  const ua = offUserAgent(deps.env);
  if (!ua) {
    console.error("[lookup] OFF_CONTACT_EMAIL is not set: skipping Open Food Facts (it requires a contact in the User-Agent)");
    return null;
  }
  return { "User-Agent": ua, Accept: "application/json" };
}

async function allowOff(deps: Required<LookupDeps>): Promise<boolean> {
  if (await deps.allowSearch("off")) return true;
  console.warn("[lookup] Open Food Facts search limit reached this minute");
  return false;
}

const OFF_FIELDS = "code,product_name,brands,quantity,countries,countries_tags";
/** Search-service filter for products sold in Canada. */
const CANADA_FILTER = ' countries:"en:canada"';

/**
 * Open Food Facts search service (search.openfoodfacts.org): fast, but every word must match,
 * so "General Mills Honey Nut Cheerios" finds nothing while "Honey Nut Cheerios" works.
 */
async function searchOffService(text: string, deps: Required<LookupDeps>, canadaOnly = false): Promise<Candidate[]> {
  const words = text.replace(/[^\p{L}\p{N}\s'.]/gu, " ").replace(/\s+/g, " ").trim();
  const headers = offHeaders(deps);
  if (!words || !headers || !(await allowOff(deps))) return [];
  const q = canadaOnly ? words + CANADA_FILTER : words;
  const params = new URLSearchParams({ q, page_size: String(SERVICE_PAGE_SIZE), fields: OFF_FIELDS });
  return parseOff(await getJson(deps.fetch, `https://search.openfoodfacts.org/search?${params}`, headers, deps.timeoutMs));
}

/** Open Food Facts brand tag: "Campbell's" -> "campbell-s", "Great Value" -> "great-value". */
export function brandTag(brand: string): string {
  return brand
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Every Canadian listing of the brand. Finds listings the word search misses (not yet
 * indexed, or named with other words). The classic word search now needs an account.
 */
async function searchOffBrand(product: Product, deps: Required<LookupDeps>): Promise<Candidate[]> {
  const tag = brandTag(product.brand);
  const headers = offHeaders(deps);
  if (!tag || !headers || !(await allowOff(deps))) return [];
  const params = new URLSearchParams({ brands_tags: tag, countries_tags: "en:canada", page_size: String(BRAND_PAGE_SIZE), fields: OFF_FIELDS });
  return parseOff(await getJson(deps.fetch, `https://world.openfoodfacts.org/api/v2/search?${params}`, headers, deps.timeoutMs));
}

async function searchUpcItemDb(product: Product, deps: Required<LookupDeps>): Promise<Candidate[]> {
  if (!(await deps.allowSearch("upcitemdb"))) {
    console.warn("[lookup] UPCitemdb daily search limit reached");
    return [];
  }
  const params = new URLSearchParams({ s: searchText(product), match_mode: "0", type: "product" });
  const body = await getJson(deps.fetch, `https://api.upcitemdb.com/prod/trial/search?${params}`, { Accept: "application/json" }, deps.timeoutMs);
  return parseUpcItemDb(body);
}

/** Search the databases in order; the first one with a usable match wins. */
export async function lookupPackaged(product: Product, deps: LookupDeps = {}): Promise<PackagedMatch> {
  const full: Required<LookupDeps> = {
    fetch: deps.fetch ?? fetch,
    allowSearch: deps.allowSearch ?? (async () => true),
    env: deps.env ?? process.env,
    timeoutMs: deps.timeoutMs ?? TIMEOUT_MS,
    local: deps.local ?? searchLocal,
  };
  let fallback: PackagedMatch = { kind: "none" };
  // 1. Our own copy of every Canadian product: instant, never busy.
  try {
    const match = pickPackaged(product, await full.local(product));
    if (match.kind === "found") return match;
    if (match.kind === "choices") fallback = match;
  } catch (e) {
    console.warn(`[lookup] local product list failed: ${e instanceof Error ? e.message : "unknown"}`);
  }
  // 2. The online databases, for products added since the last weekly update.
  const withBrand = [product.brand, product.name].filter(Boolean).join(" ");
  const withoutBrand = [product.name, product.variant].filter(Boolean).join(" ");
  // Products sold in Canada first, then any country (many listings have no country).
  // The search needs every word, so also try the words most packages and listings share:
  // "Pringles BBQ" finds "Pringles BBQ 203 g" where "Pringles Potato Chips" finds nothing.
  const brandVariant = product.brand && product.variant ? `${product.brand} ${product.variant}` : "";
  const texts = [...new Set([withBrand, withoutBrand, brandVariant].filter(Boolean))];
  const service = (canadaOnly: boolean): [string, (p: Product, d: Required<LookupDeps>) => Promise<Candidate[]>][] =>
    texts.map((text) => [
      `Open Food Facts search service (${canadaOnly ? "Canada" : "all countries"}: ${text === withBrand ? "brand" : text === brandVariant ? "brand and variant" : "no brand"})`,
      (_, d) => searchOffService(text, d, canadaOnly),
    ]);
  const searches: [string, (p: Product, d: Required<LookupDeps>) => Promise<Candidate[]>][] = [
    ...service(true),
    ...service(false),
    ["Open Food Facts brand list (Canada)", searchOffBrand],
    ["UPCitemdb", searchUpcItemDb],
  ];
  for (const [db, search] of searches) {
    try {
      const match = pickPackaged(product, await search(product, full));
      if (match.kind === "found") return match;
      if (match.kind === "choices" && fallback.kind === "none") fallback = match;
    } catch (e) {
      console.warn(`[lookup] ${db} search failed: ${e instanceof Error ? e.message : "unknown"}`);
    }
  }
  return fallback;
}
