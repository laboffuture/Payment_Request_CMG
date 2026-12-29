'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MSG, type SiteHoldingDto } from '@cm/shared';
import { get, newIdempotencyKey, post } from '@mm/lib/api';
import { Btn, Card, EmptyState, Stack } from '@mm/components/ui';
import { useToast } from '@mm/components/Toast';
import { useAction } from '@mm/lib/hooks';
import { useReference } from '@mm/lib/reference';
import { qty } from '@mm/lib/format';
import { useRemembered } from '@/lib/remembered';

/**
 * Material Transfer Note, site to store: a site engineer sends extra material back to the
 * main store. Only what the project has received at site (from the store, or a PO delivered
 * to site), less what it already sent back. The store receives it with a Material Receive
 * Note, and only then is it store stock again.
 */
export function SendBack() {
  const toast = useToast();
  const reference = useReference();
  const [projectId, setProjectId] = useRemembered('mm.mtn.return.project', '');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [vehicle, setVehicle] = useState('');
  const [remark, setRemark] = useState('');
  const [search, setSearch] = useState('');
  const projects = reference.projects.filter((p) => p.active);

  const holdings = useQuery({
    queryKey: ['site-holdings', projectId],
    queryFn: () =>
      get<SiteHoldingDto[]>(`/issues/site-holdings?projectId=${encodeURIComponent(projectId)}`),
    enabled: !!projectId,
  });
  const rows = holdings.data ?? [];
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = rows.filter((r) => {
    if (!words.length || Number(amounts[r.itemId] ?? '') > 0) return true;
    const hay = `${r.itemName} ${r.itemCode} ${r.unit}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });

  const send = useAction(
    () =>
      post<{ no: string }>(
        '/issues/returns',
        {
          projectId,
          vehicle,
          remark,
          lines: rows
            .map((r) => ({ itemId: r.itemId, qty: Number(amounts[r.itemId] ?? '') || 0 }))
            .filter((l) => l.qty > 0),
        },
        newIdempotencyKey(),
      ),
    {
      invalidate: [['issues'], ['site-holdings']],
      onDone: (result) => {
        setAmounts({});
        setVehicle('');
        setRemark('');
        toast(`${result.no} created — waiting for the store's Material Receive Note`);
      },
    },
  );

  const submit = () => {
    let any = false;
    for (const row of rows) {
      const value = Number(amounts[row.itemId] ?? '') || 0;
      if (value < 0) return toast(MSG.qsNegative);
      if (!value) continue;
      any = true;
      if (value > row.held) return toast(MSG.returnOverHeld(row.itemName, qty(row.held)));
    }
    if (!any) return toast(MSG.returnQtyRequired);
    send.mutate(undefined);
  };

  return (
    <>
      <p className="text-mut text-sm mt-0">
        Send extra material from site back to the main store. You can send only what this
        project has received at site, less what it already sent back. The store receives it
        with a Material Receive Note.
      </p>

      <label className="field mb-3" style={{ maxWidth: 420 }}>
        Project
        <select
          value={projectId}
          onChange={(e) => {
            setProjectId(e.target.value);
            setAmounts({});
            setSearch('');
          }}
        >
          <option value="">Choose the site…</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} - {p.name}
            </option>
          ))}
        </select>
      </label>

      {!projectId ? null : holdings.isLoading ? (
        <div className="text-mut">Loading…</div>
      ) : !rows.length ? (
        <EmptyState text="This site has not received any material yet." />
      ) : (
        <Card>
          <Stack>
            <input
              type="search"
              aria-label="Search items at site"
              placeholder={`Search the ${rows.length} items at this site`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="overflow-x-auto">
              <table className="t">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="text-right">Received at site</th>
                    <th className="text-right">Sent back</th>
                    <th className="text-right">At site</th>
                    <th>Send back now</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => (
                    <tr key={row.itemId}>
                      <td data-label="Item">
                        <b>{row.itemName}</b> <span className="text-mut">{row.unit}</span>
                        {row.itemCode ? (
                          <div className="text-mut text-xs font-mono">{row.itemCode}</div>
                        ) : null}
                      </td>
                      <td data-label="Received at site" className="desk:text-right">
                        {qty(row.received)}
                      </td>
                      <td data-label="Sent back" className="desk:text-right">
                        {qty(row.sentBack)}
                      </td>
                      <td data-label="At site" className="desk:text-right">
                        <b>{qty(row.held)}</b>
                      </td>
                      <td data-label="Send back now">
                        <input
                          type="number"
                          min={0}
                          max={row.held}
                          step="any"
                          aria-label={`Quantity to send back for ${row.itemName}`}
                          className="w-24 font-semibold"
                          disabled={!row.held}
                          value={amounts[row.itemId] ?? ''}
                          onChange={(e) => setAmounts({ ...amounts, [row.itemId]: e.target.value })}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap gap-[10px]">
              <input
                className="flex-1 min-w-[200px]"
                placeholder="Vehicle / driver (optional)"
                aria-label="Vehicle"
                value={vehicle}
                onChange={(e) => setVehicle(e.target.value)}
              />
              <input
                className="flex-1 min-w-[200px]"
                placeholder="Why it goes back (optional)"
                aria-label="Note"
                value={remark}
                onChange={(e) => setRemark(e.target.value)}
              />
              <Btn variant="dark" disabled={send.isPending} onClick={submit}>
                Create transfer note
              </Btn>
            </div>
          </Stack>
        </Card>
      )}
    </>
  );
}
