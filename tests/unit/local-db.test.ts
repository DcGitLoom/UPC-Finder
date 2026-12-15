import { describe, expect, it, vi } from "vitest";
import type { Product } from "@/lib/ai";
import { buildIndex, searchIndex } from "@/lib/local-db";
import { lookupPackaged } from "@/lib/lookup";

const product = (p: Partial<Product>): Product => ({
  type: "packaged", name: "", brand: "", size: "", variant: "", organic: false, confidence: "high", ...p,
});

// Lines in the format scripts/update-off-canada.mjs writes.
const TSV = [
  "0064100124028\tPringles BBQ\tPringles\t203 g",
  "0064100119352\tPringles BBQ\tPringles\t68g",
  "0064100123984\tOriginal\tPringles\t194 g",
  "0063211295597\tGrilled Cheese & Tomato Soup\tCampbell's\t284 mL",
  "0063211000016\tTomato Soup\tCampbell's\t284 mL",
  "0068100058611\tKd original macaroni and cheese\tKraft\t225 g",
  "0064100124029\tBad check digit\tPringles\t203 g",
  "",
].join("\n");

describe("local Canadian product list", () => {
  const index = buildIndex(TSV);

  it("keeps only codes that pass the check digit, all marked as sold in Canada", () => {
    expect(index.products.map((p) => p.code.value)).not.toContain("064100124029");
    expect(index.products).toHaveLength(6);
    expect(index.products.every((p) => p.canada && p.source === "off")).toBe(true);
  });

  it("gathers listings that share words, rarest and brand words first", () => {
    const found = searchIndex(index, product({ brand: "Pringles", name: "Potato Chips", variant: "BBQ", size: "203 g" }));
    expect(found.slice(0, 2).map((c) => c.code.value)).toEqual(["064100124028", "064100119352"]);
    expect(found.map((c) => c.code.value)).not.toContain("068100058611");
  });

  it("is searched first, and a confirmed match needs no online search", async () => {
    const fetch = vi.fn();
    const soup = product({ brand: "Campbell's", name: "Condensed Soup", variant: "Grilled Cheese & Tomato", size: "284 mL" });
    const r = await lookupPackaged(soup, {
      fetch: fetch as unknown as typeof globalThis.fetch,
      env: { OFF_CONTACT_EMAIL: "owner@example.com" },
      local: async (p) => searchIndex(index, p),
    });
    expect(r).toMatchObject({ kind: "found", option: { code: { value: "063211295597" } } });
    expect(fetch).not.toHaveBeenCalled();
  });
});
