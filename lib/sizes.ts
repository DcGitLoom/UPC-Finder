/*
 * Package sizes: "10.8 oz", "436 g", "1 lb 11.5 oz (779g)", "12 fl oz", "2 L", "42 ct".
 * Different sizes have different UPCs, so a database result is only "found"
 * when its size matches what the AI read on the package.
 */

export type Measure = { dim: "mass" | "volume" | "count"; value: number };

const MASS: Record<string, number> = { mg: 0.001, g: 1, gr: 1, gram: 1, grams: 1, kg: 1000, lb: 453.592, lbs: 453.592, pound: 453.592, pounds: 453.592 };
const VOLUME: Record<string, number> = { ml: 1, cl: 10, dl: 100, l: 1000, litre: 1000, liter: 1000, litres: 1000, liters: 1000, gal: 3785.41, gallon: 3785.41, gallons: 3785.41, qt: 946.353, quart: 946.353, pt: 473.176, pint: 473.176 };
const COUNT = new Set(["ct", "count", "pk", "pack", "pcs", "pc", "pieces", "pods", "rolls", "sheets", "bags", "tablets", "capsules", "caplets", "wipes", "bars", "cans", "bottles", "eggs", "each"]);
const OZ_G = 28.3495;
const FL_OZ_ML = 29.5735;

/** Every amount found in the text. "oz" alone counts as both weight and fluid ounces. */
export function parseSize(text: string): Measure[] {
  const out: Measure[] = [];
  const compound = /(\d+(?:\.\d+)?)\s*(?:lb|lbs|pounds?)\s+(\d+(?:\.\d+)?)\s*oz\b/g;
  let s = text.toLowerCase().replace(/,(?=\d)/g, ".");
  // "1/2 gallon" is a fraction; "2.5/8 oz" lists two sizes under one code, so the size is unknown.
  s = s.replace(/\b(\d+)\s*\/\s*(\d+)\b/g, (whole, a: string, b: string) =>
    Number(a) < Number(b) ? String(Number(a) / Number(b)) : whole,
  );
  if (/\d\s*\/\s*\d/.test(s)) return [];
  // "1 lb 11.5 oz" is one mass, not "1 lb" plus "11.5 oz".
  for (const m of s.matchAll(compound)) {
    out.push({ dim: "mass", value: Number(m[1]) * MASS.lb + Number(m[2]) * OZ_G });
  }
  s = s.replace(compound, " ");
  // Multipacks: "12 x 355 mL" is a pack of 12 holding 4.26 L, never a single 355 mL can
  // (and never a 24-pack of the same cans: each pack size has its own UPC).
  const multipack = /(\d+)\s*[x×]\s*(\d+(?:\.\d+)?)\s*(fl\.?\s*oz|oz|[a-z]+)\b/g;
  for (const m of s.matchAll(multipack)) {
    const count = Number(m[1]);
    const each = parseSize(`${m[2]} ${m[3]}`);
    if (count < 2 || each.length === 0) continue;
    out.push({ dim: "count", value: count }, ...each.map((e) => ({ dim: e.dim, value: e.value * count })));
  }
  s = s.replace(multipack, " ");
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*(fl\.?\s*oz|fluid\s+ounces?|oz|ounces?|[a-z]+)\b/g)) {
    const n = Number(m[1]);
    const unit = m[2].replace(/\s+/g, " ");
    if (!Number.isFinite(n) || n <= 0) continue;
    if (/^fl\.? ?oz$|^fluid ounces?$/.test(unit)) out.push({ dim: "volume", value: n * FL_OZ_ML });
    else if (unit === "oz" || /^ounces?$/.test(unit)) {
      out.push({ dim: "mass", value: n * OZ_G }, { dim: "volume", value: n * FL_OZ_ML });
    } else if (unit in MASS) out.push({ dim: "mass", value: n * MASS[unit] });
    else if (unit in VOLUME) out.push({ dim: "volume", value: n * VOLUME[unit] });
    else if (COUNT.has(unit)) out.push({ dim: "count", value: n });
  }
  return out;
}

/** Same size if any amount matches within 1% (rounding on labels), in the same kind of unit. */
export function sizesMatch(a: string, b: string): boolean {
  const left = parseSize(a);
  const right = parseSize(b);
  return left.some((x) =>
    right.some((y) => x.dim === y.dim && Math.abs(x.value - y.value) <= 0.01 * Math.max(x.value, y.value)),
  );
}
