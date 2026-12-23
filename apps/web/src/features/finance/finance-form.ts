export function eurosToCents(value: string): number | null {
  const normalized = value.trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [whole = "0", decimal = ""] = normalized.split(".");
  const cents = Number(whole) * 100 + Number(decimal.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function decimalToMilli(value: string): number | null {
  const normalized = value.trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,3})?$/.test(normalized)) return null;
  const [whole = "0", decimal = ""] = normalized.split(".");
  const milli = Number(whole) * 1000 + Number(decimal.padEnd(3, "0"));
  return Number.isSafeInteger(milli) ? milli : null;
}

export function taxCentsFor(baseCents: number, rate: number): number | null {
  if (!Number.isSafeInteger(baseCents) || baseCents < 0 || !Number.isFinite(rate) || rate < 0) return null;
  const result = Math.round(baseCents * rate / 100);
  return Number.isSafeInteger(result) ? result : null;
}
