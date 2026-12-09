import type { PurchaseHistoryRowDto } from '@cm/shared';
import { buildLookups } from '../lib/lookups.js';
import { Po, PoAlloc, PoLine } from '../models/po.js';

/* The POs that count as bought: approved, part received or received. One waiting for
   approval, rejected or cancelled is not a purchase. */
const BOUGHT = ['APPROVED', 'PARTIAL', 'RECEIVED'] as const;

const r2 = (n: number): number => Math.round(n * 100) / 100;
/* The day in India time, as the PO prints its date. */
const istDay = (d: Date): string => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);

/**
 * Every line of every PO that went through, newest PO first within each item. PO-level
 * charges (freight and the like) are not spread over the lines; each line shows its own
 * quantity, rate and tax.
 */
export async function listPurchaseHistory(): Promise<PurchaseHistoryRowDto[]> {
  const [pos, lookups] = await Promise.all([
    Po.find({ status: { $in: BOUGHT } })
      .select('no rev status vendorId currency createdAt')
      .lean(),
    buildLookups(),
  ]);
  const poIds = pos.map((p) => p._id);
  const [lines, allocs] = await Promise.all([
    PoLine.find({ poId: { $in: poIds } }).lean(),
    PoAlloc.find({ poId: { $in: poIds } }).select('poLineId projectId').lean(),
  ]);
  const poOf = new Map(pos.map((p) => [String(p._id), p]));
  const projectsOf = new Map<string, Set<string>>();
  for (const a of allocs) {
    const key = String(a.poLineId);
    if (!projectsOf.has(key)) projectsOf.set(key, new Set());
    projectsOf.get(key)!.add(lookups.projectCode(a.projectId));
  }
  // A line with no MR behind it (a sub-contractor PO's added line item) is for the PO's own projects.
  const poProjects = new Map<string, Set<string>>();
  for (const l of lines) {
    const own = projectsOf.get(String(l._id));
    if (!own) continue;
    const key = String(l.poId);
    poProjects.set(key, new Set([...(poProjects.get(key) ?? []), ...own]));
  }

  const rows: PurchaseHistoryRowDto[] = [];
  for (const l of lines) {
    const po = poOf.get(String(l.poId));
    if (!po) continue;
    const item = l.itemId ? lookups.item(l.itemId) : null;
    const qty = Number(l.qty) || 0;
    const rate = Number(l.rate) || 0;
    const taxPct = Number(l.gstPct) || 0;
    const amount = r2(qty * rate);
    const taxAmount = r2((amount * taxPct) / 100);
    rows.push({
      poLineId: String(l._id),
      poId: String(po._id),
      poNo: po.no + (Number(po.rev) > 0 ? ` Rev ${po.rev}` : ''),
      poDate: istDay(po.createdAt),
      poStatus: po.status,
      vendorId: String(po.vendorId),
      vendorName: lookups.vendorName(po.vendorId),
      itemId: item?.id ?? '',
      itemCode: item?.code ?? '',
      itemName: item?.name ?? (l.description || '—'),
      category: item?.category ?? '',
      description: (l.description ?? '').trim(),
      measurement: (l.measurement ?? '').trim(),
      unit: (l.unit || item?.unit) ?? '',
      qty,
      rate,
      amount,
      taxPct,
      taxAmount,
      total: r2(amount + taxAmount),
      currency: po.currency ?? 'INR',
      projects: [...(projectsOf.get(String(l._id)) ?? poProjects.get(String(l.poId)) ?? [])].sort().join(', '),
    });
  }
  return rows.sort(
    (a, b) =>
      a.itemName.localeCompare(b.itemName) ||
      a.itemCode.localeCompare(b.itemCode) ||
      b.poDate.localeCompare(a.poDate) ||
      b.poNo.localeCompare(a.poNo),
  );
}
