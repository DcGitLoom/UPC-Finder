#!/usr/bin/env node
/*
 * Refresh data/off-canada.tsv.gz: every product sold in Canada from the Open Food
 * Facts daily export (open data, ODbL; credit shown in the app).
 *
 *   node scripts/update-off-canada.mjs              # stream the export (about 1.5 GB) and rebuild
 *   node scripts/update-off-canada.mjs file.csv.gz  # rebuild from an export you downloaded
 *
 * The export is read as a stream, so it is never stored. Kept: products tagged
 * en:canada with an 8, 12 or 13-digit code and a name. Stored per product: code,
 * name, brand, size. Lines are sorted by code so a weekly run only changes what
 * changed. Run by .github/workflows/update-products.yml every week.
 */
import { createReadStream, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { createGunzip, gzipSync } from "node:zlib";

const EXPORT = "https://static.openfoodfacts.org/data/en.openfoodfacts.org.products.csv.gz";
const OUT = new URL("../data/off-canada.tsv.gz", import.meta.url);
const USER_AGENT = "ProductCodeFinder/0.1 (weekly data refresh)";

/** Tabs and line breaks would break the stored lines. */
const clean = (s) => (s ?? "").replace(/[\t\r\n]+/g, " ").replace(/\s+/g, " ").trim();

async function openExport(file) {
  if (file) return createReadStream(file).pipe(createGunzip());
  const res = await fetch(EXPORT, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok || !res.body) throw new Error(`Export download: HTTP ${res.status}`);
  return Readable.fromWeb(res.body).pipe(createGunzip());
}

async function main() {
  const started = Date.now();
  const lines = createInterface({ input: await openExport(process.argv[2]), crlfDelay: Infinity });
  let col = null;
  let read = 0;
  const kept = new Map();
  for await (const line of lines) {
    const f = line.split("\t");
    if (!col) {
      col = Object.fromEntries(f.map((name, i) => [name, i]));
      for (const need of ["code", "product_name", "brands", "quantity", "countries_tags"]) {
        if (!(need in col)) throw new Error(`Export has no "${need}" column`);
      }
      continue;
    }
    read++;
    if (read % 500000 === 0) console.log(`  ${read.toLocaleString()} products read, ${kept.size.toLocaleString()} Canadian`);
    if (!(f[col.countries_tags] ?? "").split(",").includes("en:canada")) continue;
    const code = (f[col.code] ?? "").trim();
    if (!/^(\d{8}|\d{12,13})$/.test(code)) continue;
    const name = clean(f[col.product_name]) || clean(f[col.abbreviated_product_name]) || clean(f[col.generic_name]);
    if (!name) continue;
    kept.set(code, [code, name, clean(f[col.brands]), clean(f[col.quantity])].join("\t"));
  }
  if (!col || read < 1_000_000) throw new Error(`Export looks incomplete (${read} products read)`);
  if (kept.size < 50_000) throw new Error(`Only ${kept.size} Canadian products found; keeping the old file`);

  const body = [...kept.keys()].sort().map((k) => kept.get(k)).join("\n") + "\n";
  writeFileSync(OUT, gzipSync(body, { level: 9 }));
  console.log(`Wrote ${kept.size.toLocaleString()} Canadian products from ${read.toLocaleString()} in ${Math.round((Date.now() - started) / 1000)} s`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
