import { describe, expect, it } from 'vitest';
import { poTaxLayout } from '../poTax.js';

describe('poTaxLayout', () => {
  const lines = [
    { qty: 10, rate: 100, gstPct: 18 },
    { qty: 1, rate: 500, gstPct: 5 },
  ];

  it('puts the tax on a charge into the tax rows, and lists the charge by its amount', () => {
    const layout = poTaxLayout(lines, [{ type: 'Transport Charge', amount: 1000, tax: 180 }], 'CGST_SGST');
    expect(layout.taxedCharges).toEqual([{ type: 'Transport Charge', amount: 1000 }]);
    expect(layout.taxRows).toEqual([
      { rate: 5, tax: 25 },
      { rate: 18, tax: 360 },
    ]);
    expect(layout.untaxedCharges).toEqual([]);
  });

  it('takes a tax rounded to the paisa as its whole rate', () => {
    const layout = poTaxLayout([], [{ type: 'Transport Charge', amount: 1234.57, tax: 222.22 }], 'IGST');
    expect(layout.taxRows).toEqual([{ rate: 18, tax: 222.22 }]);
  });

  it('gives a charge taxed at another rate its own row, so the total still adds up', () => {
    const layout = poTaxLayout(lines, [{ type: 'Loading Charge', amount: 200, tax: 24 }], 'CGST_SGST');
    expect(layout.taxRows).toEqual([
      { rate: 5, tax: 25 },
      { rate: 12, tax: 24 },
      { rate: 18, tax: 180 },
    ]);
  });

  it('keeps Discount and Round-off after the tax, and skips empty charges', () => {
    const layout = poTaxLayout(
      lines,
      [
        { type: 'Discount', amount: -50 },
        { type: 'Round-off', amount: 0.4 },
        { type: 'Cutting Charge', amount: 0, tax: 0 },
        { type: 'Handling Charge', amount: 100, tax: 0 },
      ],
      'CGST_SGST',
    );
    expect(layout.taxedCharges).toEqual([{ type: 'Handling Charge', amount: 100 }]);
    expect(layout.untaxedCharges).toEqual([
      { type: 'Discount', amount: -50 },
      { type: 'Round-off', amount: 0.4 },
    ]);
    expect(layout.taxRows).toEqual([
      { rate: 5, tax: 25 },
      { rate: 18, tax: 180 },
    ]);
  });
});
