#!/usr/bin/env node
/*
 * Refresh data/plu.json from the official IFPS PLU database
 * (https://www.ifpsglobal.com/plu-codes-search, served by server-ifps.accurateig.com).
 *
 *   node scripts/update-plu.mjs            # download the CSV export and rebuild
 *   node scripts/update-plu.mjs file.csv   # rebuild from a CSV you downloaded yourself
 *
 * Kept: approved 4-digit global codes. Dropped: retailer-assigned codes (each
 * store chooses their meaning), the "for use with all commodities" block, and
 * region-restricted codes (only valid for some growing regions; the unrestricted
 * code for the same item is kept). Organic codes are not stored: they are the
 * 4-digit code with a leading 9.
 */
import { readFileSync, writeFileSync } from "node:fs";

const BASE = "https://server-ifps.accurateig.com/plucodes";
const OUT = new URL("../data/plu.json", import.meta.url);

async function download() {
  const page = await fetch(BASE);
  if (!page.ok) throw new Error(`PLU page: HTTP ${page.status}`);
  const cookie = (page.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const token = (await page.text()).match(/name="_token" value="([^"]+)"/)?.[1];
  if (!token) throw new Error("PLU page: export token not found");
  const url = `${BASE}/export?${new URLSearchParams({ _token: token, language: "EN", action: "export_csv" })}`;
  const csv = await fetch(url, { headers: { cookie } });
  if (!csv.ok || !String(csv.headers.get("content-type")).includes("csv")) {
    throw new Error(`PLU export: HTTP ${csv.status} ${csv.headers.get("content-type")}`);
  }
  return csv.text();
}

/** Minimal RFC 4180 CSV parser (quoted fields, doubled quotes, newlines in quotes). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") endField();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else field += ch;
  }
  if (field || row.length) endRow();
  const [header, ...body] = rows.filter((r) => r.length > 1);
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()])));
}

const clean = (s) => s.replace(/\s+/g, " ").trim();

const text = process.argv[2] ? readFileSync(process.argv[2], "utf8") : await download();
const rows = parseCsv(text.replace(/^﻿/, ""));

const items = rows
  .filter(
    (r) =>
      /^\d{4}$/.test(r.Plu) &&
      r.Status === "Approved" &&
      !r.Deleted_at &&
      (r.Language || "EN") === "EN" &&
      r.Category !== "Retailer Assigned Numbers" &&
      !/for use with all commodities/i.test(r.Commodity) &&
      !/retailer assigned/i.test(r.Variety) &&
      !/^restricted for items grown/i.test(r.Restrictions),
  )
  .map((r) => ({
    plu: r.Plu,
    commodity: clean(r.Commodity),
    variety: clean(r.Variety),
    size: clean(r.Size).replace(/^all sizes$/i, "All sizes") || "All sizes",
    aka: clean(r.Aka),
    // How IFPS tells sizes apart, e.g. "Average Fruit Weight = less than 205g".
    measure: /^all sizes$/i.test(clean(r.Size)) ? "" : clean([r.Measures_na, r.Measures_row].filter(Boolean).join("; ")),
    category: clean(r.Category),
  }))
  .sort((a, b) => a.plu.localeCompare(b.plu));

const seen = new Set();
for (const item of items) {
  if (seen.has(item.plu)) throw new Error(`Duplicate PLU ${item.plu}`);
  seen.add(item.plu);
}
if (items.length < 1000) throw new Error(`Only ${items.length} codes: the export looks incomplete`);

const data = {
  source: "IFPS PLU database (https://www.ifpsglobal.com/plu-codes-search)",
  downloaded: new Date().toISOString().slice(0, 10),
  note: "Approved global 4-digit codes. Organic = leading 9. Retailer-assigned and region-restricted codes removed.",
  items,
};
writeFileSync(OUT, JSON.stringify(data, null, 0).replace(/\},\{/g, "},\n{") + "\n");
console.log(`Wrote ${items.length} PLU codes to data/plu.json (from ${rows.length} rows)`);
