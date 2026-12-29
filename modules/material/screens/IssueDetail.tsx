'use client';

import { useParams } from '@mm/lib/nav';
import { useQuery } from '@tanstack/react-query';
import { IS_ST, TRANSFER_DIRECTION_LABELS, chipFor, type IssueDetailDto } from '@cm/shared';
import { get } from '@mm/lib/api';
import { DataTable } from '@mm/components/DataTable';
import { Chip, PageHeader, Tag } from '@mm/components/ui';
import { fmtDateTime, qty } from '@mm/lib/format';
import { AttachmentButton } from '@mm/features/mr/MrAttachments';

/**
 * One Material Transfer Note and its Material Receive Note (prototype A.showIssue), on its own
 * route so the `iss:<id>` deep link in an email works for site users too (plan decision
 * (d)(8)). The store's older issue notes (MIN-...) open here as store-to-site transfers.
 */
export default function IssueDetailPage() {
  const { id } = useParams<{ id: string }>();

  const issue = useQuery({
    queryKey: ['issue', id],
    queryFn: () => get<IssueDetailDto>(`/issues/${id}`),
  });

  if (issue.isLoading) return <div className="text-mut">Loading…</div>;
  if (!issue.data) return <div className="errb">Not found</div>;

  const data = issue.data;

  const toStore = data.direction === 'TO_STORE';

  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-3 flex-wrap">
            <span>Material Transfer Note</span>
            <span className="font-mono">{data.no}</span>
            <Tag label={TRANSFER_DIRECTION_LABELS[data.direction]} tone={toStore ? 'pur' : 'ac'} />
            <Chip spec={chipFor(IS_ST, data.status)} />
          </span>
        }
        subtitle={
          <>
            {data.projectCode}
            {data.mrNo ? ` · ${data.mrNo}` : ''} · sent by {data.createdByName}{' '}
            {fmtDateTime(data.createdAt)}
            {data.vehicle ? ` · ${data.vehicle}` : ''}
            {data.note ? <div>Note: {data.note}</div> : null}
            {data.acceptedByName ? (
              <div>
                {data.receiveNo ? (
                  <>
                    Material Receive Note <span className="font-mono">{data.receiveNo}</span> ·{' '}
                  </>
                ) : null}
                Received {toStore ? 'at the store' : 'at site'} by {data.acceptedByName}{' '}
                {fmtDateTime(data.acceptedAt)}
                {data.remark ? ` · ${data.remark}` : ''}
              </div>
            ) : (
              <div>In transit - the {toStore ? 'store' : 'site'} receives it on Material Receive Note.</div>
            )}
            {data.acceptFileCount ? (
              <div className="mt-1">
                <AttachmentButton
                  mrId={data.id}
                  count={data.acceptFileCount}
                  linksPath={`/issues/${data.id}/files`}
                  title="Open what was attached on receipt"
                />
              </div>
            ) : null}
          </>
        }
      />

      <DataTable
        columns={[
          { key: 'item', header: 'Item', render: (l) => <b>{l.itemName}</b> },
          {
            key: 'issued',
            header: 'Sent',
            align: 'right',
            render: (l) => `${qty(l.qtyIssued)} ${l.unit}`,
          },
          {
            key: 'accepted',
            header: 'Received',
            align: 'right',
            render: (l) => (data.status === 'ACCEPTED' ? qty(l.qtyAccepted) : '—'),
          },
        ]}
        rows={data.lines}
        rowKey={(l) => l.id}
        emptyText="No lines"
      />
    </>
  );
}
