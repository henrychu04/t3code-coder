// Coder: only upstream's count formatter; the Usage page and its formats are not carried.
const numberFormatters = new Map<string, Intl.NumberFormat>();

/** Clients pass their UI locale; English keeps en-US. */
export function formatCount(value: number, locale?: string): string {
  const resolved = locale === undefined || locale === "en" ? "en-US" : locale;
  let formatter = numberFormatters.get(resolved);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat(resolved);
    numberFormatters.set(resolved, formatter);
  }
  return formatter.format(Math.round(value));
}
