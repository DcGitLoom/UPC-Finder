import { describe, expect, it } from "vitest";
import { DEFAULT_VARIETY, MAX_CHOICES, PLU_ITEMS, matchPlu, tokens } from "@/lib/plu";

const codes = (r: ReturnType<typeof matchPlu>) =>
  r.kind === "found" ? [r.option.code] : r.kind === "choices" ? r.options.map((o) => o.code).sort() : [];

describe("PLU data (data/plu.json)", () => {
  it("has unique, approved 4-digit codes and no retailer-assigned ones", () => {
    expect(PLU_ITEMS.length).toBeGreaterThan(1000);
    const seen = new Set<string>();
    for (const item of PLU_ITEMS) {
      expect(item.plu).toMatch(/^[34]\d{3}$/);
      expect(seen.has(item.plu)).toBe(false);
      seen.add(item.plu);
      expect(item.variety).not.toMatch(/retailer assigned/i);
    }
  });

  it("every default variety exists in the list", () => {
    for (const [commodity, variety] of Object.entries(DEFAULT_VARIETY)) {
      expect(PLU_ITEMS.some((i) => i.commodity === commodity && i.variety === variety), commodity).toBe(true);
    }
  });
});

describe("matchPlu", () => {
  it("finds one code when only one fits", () => {
    expect(codes(matchPlu("lime", "", false))).toEqual(["4048"]);
    expect(codes(matchPlu("red onion", "", false))).toEqual(["4082"]);
    expect(codes(matchPlu("Russet potato", "", false))).toEqual(["4072"]);
    expect(codes(matchPlu("cilantro", "", false))).toEqual(["4889"]);
    expect(codes(matchPlu("red bell pepper", "", false))).toEqual(["4088"]);
    expect(codes(matchPlu("scallions", "", false))).toEqual(["4068"]);
  });

  it("reads the variety from the variant field too", () => {
    expect(codes(matchPlu("apple", "Gala", false))).toEqual(["4133", "4135"]);
  });

  it("adds a leading 9 for organic", () => {
    expect(codes(matchPlu("lime", "", true))).toEqual(["94048"]);
    const r = matchPlu("lime", "", true);
    expect(r.kind === "found" && r.option.label).toMatch(/organic/);
  });

  it("offers sizes to pick from instead of guessing", () => {
    expect(codes(matchPlu("Hass avocado", "", false))).toEqual(["4046", "4225", "4770"]);
    expect(codes(matchPlu("Gala apple", "", false))).toEqual(["4133", "4135"]);
  });

  it("uses a size word when the AI gives one", () => {
    expect(codes(matchPlu("large Hass avocado", "", false))).toEqual(["4225"]);
  });

  it("uses the usual variety when only the kind is named", () => {
    expect(codes(matchPlu("banana", "", false))).toEqual(["4011", "4186"]);
    expect(codes(matchPlu("avocado", "", false))).toEqual(["4046", "4225", "4770"]);
  });

  it("prefers the plain variety over special growing methods", () => {
    // Field grown, not greenhouse.
    expect(codes(matchPlu("green bell pepper", "", false))).toEqual(["4065", "4681"]);
  });

  it("knows other names (Pink Lady = Cripps Pink, Cosmic Crisp = WA 38, kiwi = kiwifruit)", () => {
    expect(codes(matchPlu("Pink Lady apple", "", false))).toEqual(["4128", "4130"]);
    expect(codes(matchPlu("Cosmic Crisp apple", "", false))).toEqual(["3507"]);
    expect(codes(matchPlu("kiwi", "", false))).toContain("4030");
  });

  it("does not let a colour in brackets win by being ignored", () => {
    const roma = codes(matchPlu("Roma tomato", "", false));
    expect(roma).toContain("4087"); // red
    expect(roma).toContain("3145"); // yellow
  });

  it("returns nothing rather than a guess", () => {
    expect(matchPlu("apple", "", false).kind).toBe("none"); // which apple?
    expect(matchPlu("corn", "", false).kind).toBe("none"); // which corn?
    expect(matchPlu("dragon unicorn fruit", "", false).kind).toBe("none");
    expect(matchPlu("", "", false).kind).toBe("none");
  });

  it("never offers more than the maximum choices", () => {
    for (const name of ["apple", "melon", "pepper", "tomato", "squash", "orange"]) {
      const r = matchPlu(name, "", false);
      if (r.kind === "choices") expect(r.options.length).toBeLessThanOrEqual(MAX_CHOICES);
    }
  });

  it("does not match an item that only mentions the word in another commodity", () => {
    // "Apple/Manzano" is a banana; "apple" alone must not return it.
    expect(codes(matchPlu("apple", "", false))).not.toContain("4233");
  });
});

describe("tokens", () => {
  it("lower-cases, strips accents and plurals", () => {
    expect(tokens("Jalapeño Peppers")).toEqual(["jalapeno", "pepper"]);
    expect(tokens("Tomatoes, Cherries & Peaches")).toEqual(["tomato", "cherry", "peach"]);
  });
});
