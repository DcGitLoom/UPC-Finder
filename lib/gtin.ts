/*
 * UPC / EAN check digits. Every code from a product database must pass this
 * before it is shown (an extra check on the database, never a source of codes).
 */

/** True if the last digit is the correct GS1 check digit (UPC-A, EAN-13, GTIN-14, EAN-8). */
export function hasValidCheckDigit(code: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  const digits = code.split("").map(Number);
  const check = digits.pop()!;
  // From the right, weights alternate 3, 1, 3, 1, ...
  const sum = digits.reverse().reduce((total, d, i) => total + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

export type ShelfCode = { kind: "UPC" | "EAN"; value: string };

/**
 * Turn a database code into the code the associate types:
 * 12-digit UPC-A when it is one (EAN-13/GTIN-14 with leading zeros), otherwise EAN-13.
 * Returns null for anything that fails the check digit or isn't 12-14 digits.
 * 8-digit codes are refused: they can be EAN-8 or UPC-E, which check differently.
 */
export function toShelfCode(raw: string): ShelfCode | null {
  let code = raw.replace(/\D/g, "");
  if (!/^\d{12,14}$/.test(code) || !hasValidCheckDigit(code)) return null;
  while (code.length > 12 && code.startsWith("0")) code = code.slice(1);
  if (code.length === 14) return null; // a case/pallet code, not an item on the shelf
  return code.length === 12 ? { kind: "UPC", value: code } : { kind: "EAN", value: code };
}
