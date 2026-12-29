import { describe, expect, it } from 'vitest';
import { deliveryAddressFor } from '../deliveryAddress.js';

describe('deliveryAddressFor', () => {
  const site = { code: 'J-005', address: 'Plot A, ECR\nChennai 600115' };
  const store = { storeAddress: 'Factory, Guindy' };

  it("gives a site delivery the project's site address", () => {
    expect(deliveryAddressFor('SITE', [site], store, store)).toBe('Plot A, ECR\nChennai 600115');
  });

  it("gives a store delivery the billing company's store address, else the default company's", () => {
    expect(deliveryAddressFor('STORE', [site], store, null)).toBe('Factory, Guindy');
    expect(deliveryAddressFor('STORE', [site], { storeAddress: '' }, store)).toBe('Factory, Guindy');
  });

  it('is empty when no address is given', () => {
    expect(deliveryAddressFor('SITE', [{ code: 'J-1', address: '' }], store, store)).toBe('');
    expect(deliveryAddressFor('STORE', [], null, null)).toBe('');
  });

  it('names each project when a site delivery somehow has several', () => {
    expect(deliveryAddressFor('SITE', [site, { code: 'J-006', address: 'Kadara' }], null, null)).toBe(
      'J-005: Plot A, ECR\nChennai 600115\nJ-006: Kadara',
    );
  });
});
