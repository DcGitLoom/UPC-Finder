/** Group digits so the code is easy to read and type: UPC-A "0 12345 67890 5", EAN-13 "4 006381 333931". */
export function formatCode(kind: "UPC" | "EAN" | "PLU", value: string): string {
  if (kind === "UPC" && /^\d{12}$/.test(value)) {
    return `${value[0]} ${value.slice(1, 6)} ${value.slice(6, 11)} ${value[11]}`;
  }
  if (kind === "EAN" && /^\d{13}$/.test(value)) {
    return `${value[0]} ${value.slice(1, 7)} ${value.slice(7)}`;
  }
  return value;
}
