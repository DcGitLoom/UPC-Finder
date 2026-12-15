import { describe, expect, it, vi } from "vitest";
import type { Product } from "@/lib/ai";
import { brandTag, isCanadianCode, lookupPackaged, offUserAgent, parseOff, parseUpcItemDb, pickPackaged, type Candidate } from "@/lib/lookup";

const product = (p: Partial<Product>): Product => ({
  type: "packaged",
  name: "",
  brand: "",
  size: "",
  variant: "",
  organic: false,
  confidence: "high",
  ...p,
});

const cand = (code: string, name: string, brand: string, size: string): Candidate => {
  const value = code.replace(/^0(?=\d{12}$)/, "");
  return { code: { kind: value.length === 12 ? "UPC" : "EAN", value }, name, brand, size, source: "off" };
};

// Shapes copied from real Open Food Facts replies (Dec 2026).
const CHEERIOS = [
  cand("0016000124790", "Honey Nut Cheerios", "General Mills", "10.8 oz"),
  cand("0016000169685", "Honey Nut Cheerios", "General Mills", "18.8 oz"),
  cand("0065633132948", "Honey Nut Cheerios", "General Mills", "430 g"),
];

describe("brandTag", () => {
  it("matches Open Food Facts brand tags", () => {
    expect(brandTag("Campbell's")).toBe("campbell-s");
    expect(brandTag("Great Value")).toBe("great-value");
    expect(brandTag("Nestlé")).toBe("nestle");
    expect(brandTag("  ")).toBe("");
  });
});

describe("pickPackaged", () => {
  it("accepts a listing without the AI's category name when brand, flavour and size match", () => {
    const pringles = [cand("0064100124028", "Pringles BBQ", "pringles", "203 gr"), cand("0064100119352", "Pringles BBQ", "pringles", "68g")];
    const chips = product({ brand: "Pringles", name: "Potato Chips", variant: "BBQ", size: "203 g" });
    expect(pickPackaged(chips, pringles)).toMatchObject({ kind: "found", option: { code: { value: "064100124028" } } });
    // Without the size match, the name rule still applies.
    expect(pickPackaged({ ...chips, size: "150 g" }, pringles).kind).toBe("none");
    expect(pickPackaged({ ...chips, variant: "" }, pringles).kind).toBe("none");
  });

  it("finds the code when brand, name and size all match", () => {
    const r = pickPackaged(product({ brand: "General Mills", name: "Honey Nut Cheerios", size: "10.8 oz" }), CHEERIOS);
    expect(r).toMatchObject({ kind: "found", option: { code: { kind: "UPC", value: "016000124790" } }, source: "off" });
  });

  it("accepts the brand being part of the name, or a shorter database brand", () => {
    const r = pickPackaged(product({ brand: "Cheerios", name: "Honey Nut Cheerios", size: "18.8 oz" }), CHEERIOS);
    expect(r.kind === "found" && r.option.code.value).toBe("016000169685");
    const kd = [cand("0068100058611", "Kd original macaroni and cheese", "Kraft", "225 g")];
    expect(pickPackaged(product({ brand: "Kraft Dinner", name: "Macaroni & Cheese", size: "225 g" }), kd).kind).toBe("found");
  });

  it("says nothing when the size the AI read isn't in the database", () => {
    expect(pickPackaged(product({ brand: "General Mills", name: "Honey Nut Cheerios", size: "27.2 oz" }), CHEERIOS).kind).toBe("none");
  });

  it("offers a short list when the size wasn't read", () => {
    const r = pickPackaged(product({ brand: "General Mills", name: "Honey Nut Cheerios" }), CHEERIOS);
    expect(r.kind).toBe("choices");
    expect(r.kind === "choices" && r.options.map((o) => o.size)).toEqual(["10.8 oz", "18.8 oz", "430 g"]);
  });

  it("never uses a listing from another brand", () => {
    const fake = [cand("0012345678905", "Honey Nut Cheerios", "Store Brand", "10.8 oz")];
    expect(pickPackaged(product({ brand: "General Mills", name: "Honey Nut Cheerios", size: "10.8 oz" }), fake).kind).toBe("none");
  });

  it("does not match a different product from the same brand", () => {
    const r = pickPackaged(product({ brand: "General Mills", name: "Lucky Charms", size: "10.8 oz" }), CHEERIOS);
    expect(r.kind).toBe("none");
  });

  it("prefers the US/Canada UPC over an imported EAN of the same size", () => {
    const coke = [cand("5000112609684", "Coca-Cola original taste", "Coca-Cola", "2 L"), cand("0049000050103", "Coca Cola", "Coca-Cola", "2 liter")];
    const r = pickPackaged(product({ brand: "Coca-Cola", name: "Coca-Cola", size: "2 L" }), coke);
    expect(r.kind === "found" && r.option.code.value).toBe("049000050103");
  });

  it("prefers the listing without extra words the AI didn't read", () => {
    const pasta = [cand("0076808280081", "Barilla Spaghetti", "Barilla", "454g"), cand("0076808005844", "Barilla Whole Grain Spaghetti", "Barilla", "16 oz")];
    const r = pickPackaged(product({ brand: "Barilla", name: "Spaghetti", size: "16 oz" }), pasta);
    expect(r.kind === "found" && r.option.code.value).toBe("076808280081");
  });

  it("uses the variant (flavour) to choose", () => {
    const chips = [cand("0028400000001", "Lay's Classic Potato Chips", "Lay's", "8 oz"), cand("0028400000025", "Lay's Barbecue Potato Chips", "Lay's", "8 oz")].map((c) => ({
      ...c,
      code: { kind: "UPC" as const, value: c.code.value.slice(0, 11) + checkDigit(c.code.value.slice(0, 11)) },
    }));
    const r = pickPackaged(product({ brand: "Lay's", name: "Potato Chips", variant: "Barbecue", size: "8 oz" }), chips);
    expect(r.kind === "found" && r.option.label).toMatch(/Barbecue/);
  });

  // Real case (Dec 2026): a badly entered "Tomato Soup" listing was shown for a
  // "Grilled Cheese & Tomato" can. The right one has no size in the database.
  const SOUPS = [
    cand("9005281000115", "Campbell’s condensed Tomato Soup", "", "284 ml, 10 oz fl."),
    cand("0063211295597", "Grilled Cheese And Tomato Condensed Soup", "Campbell's", ""),
  ];
  const grilledCheese = product({ brand: "Campbell's", name: "Condensed Soup", variant: "Grilled Cheese & Tomato", size: "284 mL" });

  it("never shows a different flavour: every variant word must be in the listing", () => {
    const onlyTomato = pickPackaged(grilledCheese, [SOUPS[0]]);
    expect(onlyTomato.kind).toBe("none");
  });

  it("offers a listing with no size only as a code to check, never as found", () => {
    const r = pickPackaged(grilledCheese, SOUPS);
    expect(r.kind).toBe("choices");
    expect(r.kind === "choices" && r.options.map((o) => o.code.value)).toEqual(["063211295597"]);
  });

  it("drops a listing whose size is different", () => {
    const big = cand("0063211295603", "Grilled Cheese And Tomato Condensed Soup", "Campbell's", "540 ml");
    expect(pickPackaged(grilledCheese, [big]).kind).toBe("none");
  });

  it("prefers a listing sold in Canada", () => {
    const us = { ...CHEERIOS[0], size: "430 g" };
    const ca = { ...CHEERIOS[2], canada: true };
    const r = pickPackaged(product({ brand: "General Mills", name: "Honey Nut Cheerios", size: "430 g" }), [us, ca]);
    expect(r.kind === "found" && r.option.code.value).toBe("065633132948");
  });

  it("never gives a sure answer with a code from another country", () => {
    const austrian = cand("9005281000123", "Campbell's Tomato Soup", "Campbell's", "284 ml");
    const r = pickPackaged(product({ brand: "Campbell's", name: "Tomato Soup", size: "284 mL" }), [austrian]);
    expect(r.kind).toBe("choices");
    const canadianEan = cand("7541234567891", "Sample Crackers", "Sample", "200 g");
    expect(isCanadianCode(canadianEan.code)).toBe(true);
  });

  // Real case (Dec 2026): a Diet Coke 12-pack. Both Canadian listings have no
  // size, one has no brand: the app can't tell which is the 12-pack, so it lists both.
  const dietCoke = product({ brand: "Coca-Cola", name: "Diet Coke", variant: "Diet", size: "12 x 355 mL" });
  const COKES = [
    { ...cand("0067000104039", "Diet coke", "Coca-Cola", ""), canada: true },
    { ...cand("0067000104848", "Diet Coke", "", ""), canada: true },
    { ...cand("0067000010132", "Coke diet 24 x355ml", "Coca-Cola", "24 x 355ml"), canada: true },
  ];

  it("lists every possible code when no listing confirms the pack size", () => {
    const r = pickPackaged(dietCoke, COKES);
    expect(r.kind).toBe("choices");
    expect(r.kind === "choices" && r.options.map((o) => o.code.value).sort()).toEqual(["067000104039", "067000104848"]);
  });

  it("finds the 12-pack when a listing gives its size, and never the 24-pack", () => {
    const listed = { ...cand("0067000104848", "Diet Coke", "Coca-Cola", "12 x 355 mL"), canada: true };
    const r = pickPackaged(dietCoke, [listed, COKES[2]]);
    expect(r.kind === "found" && r.option.code.value).toBe("067000104848");
    expect(pickPackaged(product({ ...dietCoke, size: "4.26 L" }), [listed]).kind).toBe("found");
  });

  it("only gives a list (never 'found') when no brand was read", () => {
    const r = pickPackaged(product({ name: "Honey Nut Cheerios", size: "10.8 oz" }), CHEERIOS);
    expect(r.kind).toBe("choices");
  });
});

function checkDigit(eleven: string): string {
  const sum = eleven.split("").reduce((t, d, i) => t + Number(d) * (i % 2 === 0 ? 3 : 1), 0);
  return String((10 - (sum % 10)) % 10);
}

describe("parsing database replies", () => {
  it("reads both Open Food Facts formats and drops bad codes", () => {
    const classic = { products: [{ code: "0016000124790", product_name: "Honey Nut Cheerios", brands: "General Mills", quantity: "10.8 oz" }, { code: "0016000124791", product_name: "Bad check digit" }] };
    const service = { hits: [{ code: "0013000004664", product_name: "Heinz tomato ketchup", brands: ["xx:heinz"], quantity: "38 oz" }, { code: "0711844530119", product_name: "No size", brands: ["xx:heinz"], quantity: "None" }] };
    expect(parseOff(classic)).toEqual([{ code: { kind: "UPC", value: "016000124790" }, name: "Honey Nut Cheerios", brand: "General Mills", size: "10.8 oz", source: "off", canada: false }]);
    expect(parseOff(service).map((c) => [c.brand, c.size])).toEqual([["heinz", "38 oz"], ["heinz", ""]]);
    expect(parseOff({ nonsense: true })).toEqual([]);
  });

  it("reads UPCitemdb items", () => {
    const body = { code: "OK", items: [{ ean: "0012345678905", upc: "012345678905", title: "Sample Item", brand: "Sample", size: "42 ct" }, { ean: "123", title: "Bad" }] };
    expect(parseUpcItemDb(body)).toEqual([{ code: { kind: "UPC", value: "012345678905" }, name: "Sample Item", brand: "Sample", size: "42 ct", source: "upcitemdb" }]);
  });
});

describe("lookupPackaged", () => {
  const cheerios = product({ brand: "General Mills", name: "Honey Nut Cheerios", size: "10.8 oz" });
  const env = { OFF_CONTACT_EMAIL: "owner@example.com" };
  // These tests are about the online databases: no local product list.
  const noLocal = async () => [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const offHit = { hits: [{ code: "0016000124790", product_name: "Honey Nut Cheerios", brands: ["xx:general-mills"], quantity: "10.8 oz" }] };

  it("sends the custom User-Agent with the contact email", async () => {
    const fetch = vi.fn(async () => json(offHit));
    const r = await lookupPackaged(cheerios, { fetch, env, timeoutMs: 1000, local: noLocal });
    expect(r.kind).toBe("found");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/^https:\/\/search\.openfoodfacts\.org\/search\?/);
    expect((init.headers as Record<string, string>)["User-Agent"]).toBe("ProductCodeFinder/0.1 (owner@example.com)");
    expect(offUserAgent({})).toBeNull();
  });

  it("falls back to the brand list, then UPCitemdb", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.includes("search.openfoodfacts.org")) return json({}, 500);
      if (url.includes("world.openfoodfacts.org")) return json({ products: [] });
      return json({ items: [{ upc: "016000124790", title: "General Mills Honey Nut Cheerios Cereal", brand: "General Mills", size: "10.8 oz" }] });
    });
    const r = await lookupPackaged(cheerios, { fetch: fetch as unknown as typeof globalThis.fetch, env, timeoutMs: 1000, local: noLocal });
    expect(r).toMatchObject({ kind: "found", source: "upcitemdb" });
    const urls = fetch.mock.calls.map(([u]) => new URL(u));
    expect(urls.map((u) => u.hostname)).toEqual([
      "search.openfoodfacts.org",
      "search.openfoodfacts.org",
      "search.openfoodfacts.org",
      "search.openfoodfacts.org",
      "world.openfoodfacts.org",
      "api.upcitemdb.com",
    ]);
    // Products sold in Canada first, then any country. The search service needs
    // every word to match, so each round also tries without the brand.
    expect(urls.slice(0, 4).map((u) => u.searchParams.get("q"))).toEqual([
      'General Mills Honey Nut Cheerios countries:"en:canada"',
      'Honey Nut Cheerios countries:"en:canada"',
      "General Mills Honey Nut Cheerios",
      "Honey Nut Cheerios",
    ]);
  });

  it("also searches brand and flavour alone, where the AI's name is a category", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.includes("Pringles%20BBQ") || url.includes("Pringles+BBQ")
        ? json({ hits: [{ code: "0064100124028", product_name: "Pringles BBQ", brands: ["xx:pringles"], quantity: "203 gr", countries: ["en:canada"] }] })
        : json({ hits: [] }),
    );
    const chips = product({ brand: "Pringles", name: "Potato Chips", variant: "BBQ", size: "203 g" });
    const r = await lookupPackaged(chips, { fetch: fetch as unknown as typeof globalThis.fetch, env, timeoutMs: 1000, local: noLocal });
    expect(r).toMatchObject({ kind: "found", option: { code: { value: "064100124028" } } });
    expect(new URL(fetch.mock.calls.at(-1)![0]).searchParams.get("q")).toBe('Pringles BBQ countries:"en:canada"');
  });

  it("retries a 503 once", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({}, 503)).mockResolvedValueOnce(json(offHit));
    const r = await lookupPackaged(cheerios, { fetch, env, timeoutMs: 1000, local: noLocal });
    expect(r.kind).toBe("found");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("skips Open Food Facts without a contact email, and respects the search limits", async () => {
    const fetch = vi.fn(async () => json({ items: [] }));
    const allowSearch = vi.fn(async (db: string) => db !== "upcitemdb");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await lookupPackaged(cheerios, { fetch, env: {}, allowSearch, timeoutMs: 1000, local: noLocal });
    expect(r.kind).toBe("none");
    expect(fetch).not.toHaveBeenCalled(); // no OFF without email; UPCitemdb over its limit
    errors.mockRestore();
  });

  it("returns none when every database fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = vi.fn(async () => {
      throw new Error("network down");
    });
    expect((await lookupPackaged(cheerios, { fetch, env, timeoutMs: 1000, local: noLocal })).kind).toBe("none");
    warn.mockRestore();
  });
});
