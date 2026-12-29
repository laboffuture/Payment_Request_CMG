'use client';

import { useRouter } from '@mm/lib/nav';
import { useQuery } from '@tanstack/react-query';
import { IS_ST, TRANSFER_DIRECTION_LABELS, chipFor, type IssueDto } from '@cm/shared';
import { get } from '@mm/lib/api';
import { DataTable, type Column } from '@mm/components/DataTable';
import { Chip } from '@mm/components/ui';
import { fmtDateTime } from '@mm/lib/format';

/**
 * Material Transfer Notes, newest first, with their Material Receive Note once received.
 * The store's issue notes from before (MIN-...) are here as store-to-site transfers.
 */
export function TransferList({
  status,
  emptyText,
}: {
  /** ISSUED = in transit, ACCEPTED = received; empty = all */
  status?: 'ISSUED' | 'ACCEPTED';
  emptyText: string;
}) {
  const router = useRouter();
  const list = useQuery({
    queryKey: ['issues', 'list', status ?? ''],
    queryFn: () => get<IssueDto[]>(`/issues${status ? `?status=${status}` : ''}`),
  });

  const columns: Column<IssueDto>[] = [
    { key: 'no', header: 'MTN no.', render: (i) => <span className="font-mono">{i.no}</span> },
    { key: 'dir', header: 'Direction', render: (i) => TRANSFER_DIRECTION_LABELS[i.direction] },
    { key: 'date', header: 'Sent', render: (i) => fmtDateTime(i.createdAt) },
    { key: 'project', header: 'Project', render: (i) => i.projectCode },
    {
      key: 'mr',
      header: 'MR',
      render: (i) => (i.mrNo ? <span className="font-mono">{i.mrNo}</span> : <span className="text-mut">—</span>),
    },
    { key: 'by', header: 'Sent by', render: (i) => i.createdByName },
    { key: 'lines', header: 'Lines', align: 'right', render: (i) => i.lineCount },
    { key: 'status', header: 'Status', render: (i) => <Chip spec={chipFor(IS_ST, i.status)} /> },
    {
      key: 'mrn',
      header: 'MRN no.',
      render: (i) =>
        i.receiveNo ? (
          <span className="font-mono">{i.receiveNo}</span>
        ) : i.status === 'ACCEPTED' ? (
          <span className="text-mut">received {i.acceptedAt ? fmtDateTime(i.acceptedAt) : ''}</span>
        ) : (
          <span className="text-mut">—</span>
        ),
    },
  ];

  if (list.isLoading) return <div className="text-mut">Loading…</div>;
  return (
    <DataTable
      columns={columns}
      rows={list.data ?? []}
      rowKey={(i) => i.id}
      onRowClick={(i) => router.push(`/mtn/${i.id}`)}
      emptyText={emptyText}
    />
  );
}
