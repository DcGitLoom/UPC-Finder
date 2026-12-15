import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Product } from "./ai";
import { toShelfCode } from "./gtin";
import type { Candidate } from "./lookup";
import { tokens } from "./plu";

/*
 * Our own copy of every product sold in Canada from Open Food Facts
 * (data/off-canada.tsv.gz, rebuilt weekly by scripts/update-off-canada.mjs).
 * Searched before the online database: no waiting, no "busy" answers, and it
 * finds listings the online search misses (not indexed yet, or named with other words).
 *
 * The search is forgiving: a listing only needs to share some words with what the
 * AI read, rare words (brands, flavours) count more than common ones ("chips").
 * It only gathers candidates; pickPackaged decides, with the usual strict rules.
 */

const FILE = join(process.cwd(), "data", "off-canada.tsv.gz");
const MAX_CANDIDATES = 60;
const STOP = new Set(["the", "a", "an", "of", "and", "with", "in", "for", "de", "et", "la", "le", "du", "brand", "new", "original"]);

export type LocalIndex = {
  products: Candidate[];
  /** word -> positions in `products` */
  postings: Map<string, number[]>;
};

const words = (text: string) => [...new Set(tokens(text).filter((w) => w.length > 1 && !STOP.has(w)))];

/** Lines of "code \t name \t brand \t size". Codes that fail the check digit are dropped. */
export function buildIndex(tsv: string): LocalIndex {
  const products: Candidate[] = [];
  const postings = new Map<string, number[]>();
  for (const line of tsv.split("\n")) {
    const [raw, name, brand = "", size = ""] = line.split("\t");
    const code = raw ? toShelfCode(raw) : null;
    if (!code || !name) continue;
    const at = products.length;
    products.push({ code, name, brand, size, source: "off", canada: true });
    for (const w of words(`${brand} ${name}`)) {
      const list = postings.get(w);
      if (list) list.push(at);
      else postings.set(w, [at]);
    }
  }
  return { products, postings };
}

/** The listings that share the most (and the rarest) words with the AI's description. */
export function searchIndex(index: LocalIndex, product: Product, limit = MAX_CANDIDATES): Candidate[] {
  const total = index.products.length;
  if (total === 0) return [];
  const brand = new Set(words(product.brand));
  const query = words(`${product.brand} ${product.name} ${product.variant}`);
  const scores = new Map<number, number>();
  for (const w of query) {
    const list = index.postings.get(w);
    if (!list) continue;
    // Rare words count more; the brand counts double (it narrows the most).
    const weight = Math.log(1 + total / list.length) * (brand.has(w) ? 2 : 1);
    for (const at of list) scores.set(at, (scores.get(at) ?? 0) + weight);
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, limit)
    .map(([at]) => index.products[at]);
}

let loading: Promise<LocalIndex> | null = null;

/** Loaded once per server instance. A missing or broken file means an empty list, never a failed scan. */
export function getLocalIndex(): Promise<LocalIndex> {
  loading ??= readFile(FILE)
    .then((gz) => buildIndex(gunzipSync(gz).toString("utf8")))
    .catch((e) => {
      console.error(`[local-db] product list not loaded: ${e instanceof Error ? e.message : "unknown"}`);
      return { products: [], postings: new Map() };
    });
  return loading;
}

export async function searchLocal(product: Product): Promise<Candidate[]> {
  return searchIndex(await getLocalIndex(), product);
}
