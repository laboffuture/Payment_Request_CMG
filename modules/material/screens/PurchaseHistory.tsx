'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import type { PurchaseHistoryRowDto } from '@cm/shared';
import { useRouter } from '@mm/lib/nav';
import { downloadFile, get } from '@mm/lib/api';
import { DataTable, type Column } from '@mm/components/DataTable';
import { Btn, Grid, PageHeader, Tile } from '@mm/components/ui';
import { fmtDate, money, qty } from '@mm/lib/format';
import { useReference } from '@mm/lib/reference';
import { useRemembered } from '@/lib/remembered';

/**
 * Purchase History - every item bought on a PO that went through (approved, part received
 * or received): from which vendor, at what rate and amount, on which PO and when. Grouped
 * by item, newest PO first; the whole list or one item's history downloads as CSV or .xlsx.
 * Procurement, the Procurement Manager and the administrators only - the Material API decides that.
 */
export default function PurchaseHistory() {
  const router = useRouter();
  const [search, setSearch] = useRemembered('mm.purchaseHistory.search', '');
  const [vendorId, setVendorId] = useRemembered('mm.purchaseHistory.vendorId', '');
  const [project, setProject] = useRemembered('mm.purchaseHistory.project', '');
  const reference = useReference();
  const [from, setFrom] = useRemembered('mm.purchaseHistory.from', '');
  const [to, setTo] = useRemembered('mm.purchaseHistory.to', '');

  const history = useQuery({
    queryKey: ['purchase-history'],
    queryFn: () => get<PurchaseHistoryRowDto[]>('/purchase-history'),
  });
  const rows = useMemo(() => history.data ?? [], [history.data]);

  // The vendors that appear in the history, by name.
  const vendors = useMemo(() => {
    const byId = new Map(rows.map((r) => [r.vendorId, r.vendorName]));
    return [...byId].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);

  // The projects that appear in the history, by code, with the name where known.
  const projects = useMemo(() => {
    const codes = new Set(rows.flatMap((r) => (r.projects ? r.projects.split(', ') : [])));
    const nameOf = new Map(reference.projects.map((p) => [p.code, p.name]));
    return [...codes].sort().map((code) => [code, nameOf.get(code) ? `${code} — ${nameOf.get(code)}` : code]);
  }, [rows, reference.projects]);

  // Every word typed must appear somewhere on the line: "cement ultratech" finds that vendor's cement.
  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter((r) => {
      if (from && r.poDate < from) return false;
      if (to && r.poDate > to) return false;
      if (vendorId && r.vendorId !== vendorId) return false;
      if (project && !r.projects.split(', ').includes(project)) return false;
      if (!words.length) return true;
      const text = [r.itemName, r.itemCode, r.category, r.description, r.measurement, r.vendorName, r.poNo, r.projects]
        .join(' ')
        .toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [rows, search, vendorId, project, from, to]);

  // Per item, over what is shown: how many times bought, the quantity and the amount.
  const perItem = useMemo(() => {
    const m = new Map<string, { times: number; qty: number; total: number; units: Set<string> }>();
    for (const r of shown) {
      const key = r.itemId || r.itemName;
      const t = m.get(key) ?? { times: 0, qty: 0, total: 0, units: new Set<string>() };
      t.times += 1;
      t.qty += r.qty;
      t.total += r.total;
      t.units.add(r.unit);
      m.set(key, t);
    }
    return m;
  }, [shown]);

  const totals = useMemo(
    () => ({
      amount: shown.reduce((s, r) => s + r.amount, 0),
      total: shown.reduce((s, r) => s + r.total, 0),
      pos: new Set(shown.map((r) => r.poId)).size,
      vendors: new Set(shown.map((r) => r.vendorId)).size,
    }),
    [shown],
  );

  /** The download: the filters on screen, and one item when given. */
  const download = (format: 'csv' | 'xlsx', itemId?: string) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    if (vendorId) q.set('vendorId', vendorId);
    if (project) q.set('project', project);
    if (search.trim()) q.set('q', search.trim());
    if (itemId) q.set('itemId', itemId);
    downloadFile(`/purchase-history.${format}?${q}`);
  };

  const groupFor = (r: PurchaseHistoryRowDto): string => {
    const t = perItem.get(r.itemId || r.itemName);
    const unit = t && t.units.size === 1 ? ` ${r.unit}` : '';
    const code = r.itemCode ? `  ${r.itemCode}` : '';
    const cat = r.category ? ` · ${r.category}` : '';
    return `${r.itemName}${code}${cat} — bought ${t?.times ?? 0} time(s) · ${
      unit ? `qty ${qty(Math.round((t?.qty ?? 0) * 1000) / 1000)}${unit} · ` : ''
    }total ${money(t?.total ?? 0)}`;
  };

  const columns: Column<PurchaseHistoryRowDto>[] = [
    {
      key: 'vendor',
      header: 'Vendor',
      render: (r) => r.vendorName,
    },
    {
      key: 'po',
      header: 'PO no.',
      render: (r) => <span className="font-mono">{r.poNo}</span>,
    },
    {
      key: 'date',
      header: 'PO date',
      render: (r) => <span className="whitespace-nowrap">{fmtDate(r.poDate)}</span>,
    },
    {
      key: 'desc',
      header: 'Description',
      render: (r) =>
        [r.description, r.measurement].filter(Boolean).join(' — ') || <span className="text-mut">—</span>,
    },
    { key: 'project', header: 'Project', render: (r) => r.projects || '—' },
    {
      key: 'qty',
      header: 'Qty',
      align: 'right',
      render: (r) => (
        <span className="whitespace-nowrap">
          {qty(r.qty)} {r.unit}
        </span>
      ),
    },
    { key: 'rate', header: 'Rate', align: 'right', render: (r) => money(r.rate) },
    { key: 'amount', header: 'Amount', align: 'right', render: (r) => money(r.amount) },
    { key: 'tax', header: 'Tax %', align: 'right', render: (r) => `${r.taxPct}%` },
    { key: 'total', header: 'Total', align: 'right', render: (r) => <b>{money(r.total)}</b> },
  ];

  return (
    <>
      <PageHeader
        title="Purchase History"
        subtitle="Every item bought on an approved PO - vendor, rate, amount, PO number and date. Download the whole list, or one item from its heading."
      />

      {/* The filters and downloads stay in view while the list scrolls. */}
      <div className="mm-sticky-bar flex flex-wrap gap-2 items-center mb-3 noprint">
        <input
          aria-label="Search"
          placeholder="Search item, vendor, PO no. or project"
          className="min-w-[220px] flex-1 max-w-[320px]"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Vendor"
          className="max-w-[240px]"
          // a long name would otherwise stretch the box across the bar
          style={{ width: 240 }}
          value={vendorId}
          onChange={(e) => setVendorId(e.target.value)}
        >
          <option value="">All vendors</option>
          {vendors.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="Project"
          className="max-w-[240px]"
          // a long name would otherwise stretch the box across the bar
          style={{ width: 240 }}
          value={project}
          onChange={(e) => setProject(e.target.value)}
        >
          <option value="">All projects</option>
          {projects.map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
        <span className="mm-range" role="group" aria-label="PO date range">
          <span>PO date</span>
          <input
            type="date"
            aria-label="PO date from"
            value={from}
            max={to || undefined}
            onChange={(e) => setFrom(e.target.value)}
          />
          <i>to</i>
          <input
            type="date"
            aria-label="PO date to"
            value={to}
            min={from || undefined}
            onChange={(e) => setTo(e.target.value)}
          />
          {from || to ? (
            <button
              type="button"
              aria-label="Clear the PO date range"
              title="Clear the PO date range"
              onClick={() => {
                setFrom('');
                setTo('');
              }}
            >
              ×
            </button>
          ) : null}
        </span>
        <Btn title="Everything shown below, as a CSV file" onClick={() => download('csv')}>
          <Download size={14} aria-hidden /> Excel (CSV)
        </Btn>
        <Btn title="Everything shown below, as an Excel file" onClick={() => download('xlsx')}>
          <Download size={14} aria-hidden /> Excel (.xlsx)
        </Btn>
      </div>

      <Grid className="mb-3">
        <Tile label="Items" value={perItem.size} />
        <Tile label="Purchase orders" value={totals.pos} />
        <Tile label="Vendors" value={totals.vendors} />
        <Tile label="Amount (before tax)" value={money(totals.amount)} />
        <Tile label="Total (with tax)" value={money(totals.total)} />
      </Grid>

      {history.isLoading ? (
        <p className="queue-empty">Loading…</p>
      ) : history.isError ? (
        <p className="queue-empty">
          {history.error instanceof Error ? history.error.message : 'The purchase history could not be loaded.'}
        </p>
      ) : (
        <DataTable
          columns={columns}
          rows={shown}
          rowKey={(r) => r.poLineId}
          onRowClick={(r) => router.push(`/pos/${r.poId}`)}
          groupBy={groupFor}
          groupActions={(r) =>
            r.itemId ? (
              <>
                <Btn small title={`${r.itemName}: its purchase history as a CSV file`} onClick={() => download('csv', r.itemId)}>
                  <Download size={12} aria-hidden /> CSV
                </Btn>
                <Btn small title={`${r.itemName}: its purchase history as an Excel file`} onClick={() => download('xlsx', r.itemId)}>
                  <Download size={12} aria-hidden /> .xlsx
                </Btn>
              </>
            ) : null
          }
          emptyText={rows.length ? 'Nothing matches these filters.' : 'Nothing has been purchased yet.'}
        />
      )}
    </>
  );
}
