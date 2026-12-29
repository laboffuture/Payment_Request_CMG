/**
 * The delivery address a PO starts with. Delivered to site: that project's site address
 * (Projects); to the main store: the store address on the billing company's profile, or the
 * default company's when it has none. '' when none is given. Procurement can still change it
 * on the PO; a PO saved with no address prints this one.
 *
 * Used by the PO wizard and the PO screen and print (modules/material), and by the vendor's
 * PDF (worker).
 */
export function deliveryAddressFor(
  deliverTo: string,
  projects: { code: string; address?: string | null }[],
  billing: { storeAddress?: string | null } | null | undefined,
  defaultCompany: { storeAddress?: string | null } | null | undefined,
): string {
  if (deliverTo === 'SITE') {
    const known = projects.filter((p) => (p.address ?? '').trim());
    // A site delivery is for one project; should there be more, each is named.
    if (known.length <= 1) return (known[0]?.address ?? '').trim();
    return known.map((p) => `${p.code}: ${(p.address ?? '').trim()}`).join('\n');
  }
  return ((billing?.storeAddress ?? '').trim() || (defaultCompany?.storeAddress ?? '').trim());
}
