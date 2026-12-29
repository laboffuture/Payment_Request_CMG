import { isUntaxedCharge } from './enums.js';

/**
 * How a printed PO lays out its charges and tax. A charge such as transport is listed by
 * its amount alone, right under the subtotal; the tax on it goes into the order's tax rows
 * (CGST/SGST, IGST or VAT) at its rate, beside the tax on the lines, instead of a separate
 * "Tax on ..." row. Discount and Round-off carry no tax and stay last, above the total.
 * Only the layout changes: the figures are the stored ones, so the total is the same.
 *
 * Used by the PO screen and print (modules/material) and by the vendor's PDF (worker).
 */
export interface PoTaxLayout {
  /** charges listed right after the subtotal, by their amount */
  taxedCharges: { type: string; amount: number }[];
  /** one row per tax rate, the lines' and the charges' tax together, lowest rate first */
  taxRows: { rate: number; tax: number }[];
  /** Discount and Round-off, listed after the tax */
  untaxedCharges: { type: string; amount: number }[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * The rate a charge's tax works out to, as a percentage of its amount. The tax is typed as an
 * amount (filled in at 18%), so rounding to the paisa leaves it a hair off: a whole rate within
 * 0.1 is taken as that rate.
 */
function rateOf(amount: number, tax: number): number {
  const rate = (tax / amount) * 100;
  const whole = Math.round(rate);
  return Math.abs(rate - whole) < 0.1 ? whole : r2(rate);
}

export function poTaxLayout(
  lines: { qty: number; rate: number; gstPct?: number | null }[],
  charges: { type: string; amount: number; tax?: number | null }[] | null | undefined,
  taxMode: string,
): PoTaxLayout {
  const byRate = new Map<number, number>();
  const add = (rate: number, tax: number) => byRate.set(rate, r2((byRate.get(rate) ?? 0) + tax));

  if (taxMode !== 'NONE') {
    for (const line of lines) {
      const pct = num(line.gstPct);
      if (pct > 0) add(pct, (num(line.qty) * num(line.rate) * pct) / 100);
    }
  }

  const taxedCharges: PoTaxLayout['taxedCharges'] = [];
  const untaxedCharges: PoTaxLayout['untaxedCharges'] = [];
  for (const charge of charges ?? []) {
    const amount = num(charge.amount);
    if (!amount) continue;
    const tax = num(charge.tax);
    if (isUntaxedCharge(charge.type)) {
      untaxedCharges.push({ type: charge.type, amount });
      continue;
    }
    taxedCharges.push({ type: charge.type, amount });
    // The stored tax is always shown, so the rows add up to the stored total.
    if (tax) add(amount > 0 ? rateOf(amount, tax) : 0, tax);
  }

  return {
    taxedCharges,
    taxRows: [...byRate.entries()].sort((a, b) => a[0] - b[0]).map(([rate, tax]) => ({ rate, tax })),
    untaxedCharges,
  };
}
