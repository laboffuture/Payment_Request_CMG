'use client';

import { useMemo, useState } from 'react';
import { useRouter } from '@mm/lib/nav';
import { useQuery } from '@tanstack/react-query';
import { PO_LIST_TABS, PO_ST, isBuyer, type PoDto } from '@cm/shared';
import { get } from '@mm/lib/api';
import { Btn, PageHeader, Tabs } from '@mm/components/ui';
import { PoTable } from '@mm/features/po/PoTable';
import { useSession } from '@mm/lib/session';
import { useRemembered } from '@/lib/remembered';

/** The month a PO was raised in, India time, as on the printed PO: "2026-12". */
const poMonth = (createdAt: string): string =>
  new Date(Date.parse(createdAt) + 330 * 60000).toISOString().slice(0, 7);

/** "2026-12" -> "Dec 2026". */
const monthLabel = (m: string): string =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Prototype: VIEWS.pos — the register with its status tabs. */
export default function PosPage() {
  const { me } = useSession();
  const router = useRouter();
  const [status, setStatus] = useRemembered<string>('mm.pos.status', '');
  const [search, setSearch] = useRemembered('mm.pos.search', '');
  const [site, setSite] = useRemembered('mm.pos.site', '');
  const [category, setCategory] = useRemembered('mm.pos.category', '');
  const [month, setMonth] = useRemembered('mm.pos.month', '');
  const [vendorId, setVendorId] = useRemembered('mm.pos.vendorId', '');
  const [payment, setPayment] = useRemembered('mm.pos.payment', '');

  const list = useQuery({
    queryKey: ['pos', status],
    queryFn: () => get<{ rows: PoDto[] }>(`/pos${status ? `?status=${status}` : ''}`),
  });

  // Every word typed must appear somewhere on the PO: its number, vendor, projects,
  // enquiry, who raised it, the total or the status.
  const all = list.data?.rows;

  // The choices in each filter: what the POs loaded carry, plus the one picked, so a
  // choice stays put when a status tab has none of it.
  const options = useMemo(() => {
    const sites = new Set<string>();
    const categories = new Set<string>();
    const months = new Set<string>();
    const vendors = new Map<string, string>();
    for (const p of all ?? []) {
      p.projectCodes.forEach((c) => c && c !== '—' && sites.add(c));
      (p.categories ?? []).forEach((c) => categories.add(c));
      months.add(poMonth(p.createdAt));
      vendors.set(p.vendorId, p.vendorName);
    }
    if (site) sites.add(site);
    if (category) categories.add(category);
    if (month) months.add(month);
    const byName = (a: string, b: string) => a.localeCompare(b);
    return {
      sites: [...sites].sort(byName),
      categories: [...categories].sort(byName),
      months: [...months].sort().reverse(),
      vendors: [...vendors].sort((a, b) => byName(a[1], b[1])),
    };
  }, [all, site, category, month]);

  const filtered = Boolean(site || category || month || vendorId || payment);
  const rows = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    if (!all) return [];
    return all.filter((p) => {
      if (site && !p.projectCodes.includes(site)) return false;
      if (category && !(p.categories ?? []).includes(category)) return false;
      if (month && poMonth(p.createdAt) !== month) return false;
      if (vendorId && p.vendorId !== vendorId) return false;
      if (payment === 'done' && !p.paidAt) return false;
      if (
        payment === 'pending' &&
        (p.paidAt || !['APPROVED', 'PARTIAL', 'RECEIVED'].includes(p.status))
      ) {
        return false;
      }
      if (!words.length) return true;
      const text = [
        p.no,
        p.displayNo,
        p.vendorName,
        p.projectCodes.join(' '),
        p.rfqNo,
        p.createdByName,
        p.total,
        // as printed, so "93,880" finds it as well as "93880"
        p.total.toLocaleString('en-IN'),
        p.total.toLocaleString('en-US'),
        PO_ST[p.status]?.label,
      ]
        .join(' ')
        .toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [all, search, site, category, month, vendorId, payment]);

  const tabs = PO_LIST_TABS.map((value) => ({
    value: value as string,
    label: value ? PO_ST[value].label : 'All',
  }));

  return (
    <>
      <PageHeader
        title="Purchase orders"
        subtitle={
          (search.trim() || filtered) && all
            ? `${rows.length} of ${all.length} match`
            : 'One PO can carry lines for several projects and MRs.'
        }
        actions={
          <>
            <input
              type="search"
              aria-label="Search purchase orders"
              placeholder="Search PO no., vendor, project or amount"
              className="min-w-[230px]"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {isBuyer(me.role) ? (
              <Btn variant="primary" onClick={() => router.push('/pos/new')}>
                + Create PO
              </Btn>
            ) : null}
          </>
        }
      />
      <Tabs tabs={tabs} active={status} onChange={setStatus} />
      <div className="flex flex-wrap gap-2 items-center mb-3 noprint" role="group" aria-label="Filter purchase orders">
        <select aria-label="Site" className="max-w-[200px]" value={site} onChange={(e) => setSite(e.target.value)}>
          <option value="">All sites</option>
          {options.sites.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          aria-label="Category"
          className="max-w-[220px]"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">All categories</option>
          {options.categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select aria-label="Month" className="max-w-[160px]" value={month} onChange={(e) => setMonth(e.target.value)}>
          <option value="">All months</option>
          {options.months.map((m) => (
            <option key={m} value={m}>
              {monthLabel(m)}
            </option>
          ))}
        </select>
        <select
          aria-label="Vendor"
          className="max-w-[240px]"
          value={vendorId}
          onChange={(e) => setVendorId(e.target.value)}
        >
          <option value="">All vendors</option>
          {options.vendors.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <select aria-label="Payment" value={payment} onChange={(e) => setPayment(e.target.value)}>
          <option value="">Any payment</option>
          <option value="done">Payment done</option>
          <option value="pending">Payment pending</option>
        </select>
        {filtered ? (
          <Btn
            onClick={() => {
              setSite('');
              setCategory('');
              setMonth('');
              setVendorId('');
              setPayment('');
            }}
          >
            Clear filters
          </Btn>
        ) : null}
      </div>
      {list.isLoading ? (
        <div className="text-mut">Loading…</div>
      ) : (
        <PoTable rows={rows} canDelete={me.role === 'ADMIN'} />
      )}
    </>
  );
}
