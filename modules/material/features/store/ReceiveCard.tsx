'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MSG, TRANSFER_DIRECTION_LABELS, type IssueDetailDto } from '@cm/shared';
import { get, newIdempotencyKey, postWithFiles } from '@mm/lib/api';
import { Btn, Card, Stack, Tag } from '@mm/components/ui';
import { useToast } from '@mm/components/Toast';
import { useAction } from '@mm/lib/hooks';
import { ReceiptFiles } from '@mm/features/store/ReceiptFiles';
import { fmtDateTime, qty } from '@mm/lib/format';

/**
 * A Material Receive Note: the other side receives a Material Transfer Note, line by line.
 * Received at site (store to site), a paper or photo is required and a shortfall returns to
 * store stock; received at the store (site to store), what arrived goes into store stock and
 * a shortfall stays with the site.
 */
export function ReceiveCard({ issueId }: { issueId: string }) {
  const toast = useToast();
  const [accepted, setAccepted] = useState<Record<string, string>>({});
  const [remark, setRemark] = useState('');
  const [files, setFiles] = useState<File[]>([]);

  const issue = useQuery({
    queryKey: ['issue', issueId],
    queryFn: () => get<IssueDetailDto>(`/issues/${issueId}`),
  });

  const accept = useAction(
    () =>
      postWithFiles<{ receiveNo: string }>(
        `/issues/${issueId}/accept`,
        {
          rv: issue.data?.rv,
          remark,
          lines: (issue.data?.lines ?? []).map((line) => ({
            issueLineId: line.id,
            qtyAccepted: Number(accepted[line.id] ?? line.qtyIssued) || 0,
          })),
        },
        files,
        newIdempotencyKey(),
      ),
    {
      success: (r) => `${issue.data?.no ?? 'Transfer'} received — ${r.receiveNo}`,
      invalidate: [['issues'], ['issue', issueId], ['inventory'], ['mrs'], ['site-holdings']],
    },
  );

  if (!issue.data) return null;
  const data = issue.data;
  const toStore = data.direction === 'TO_STORE';

  const submit = () => {
    for (const line of data.lines) {
      const value = Number(accepted[line.id] ?? line.qtyIssued) || 0;
      if (value < 0 || value > line.qtyIssued) return toast(MSG.acceptRange);
    }
    if (data.receiptFileRequired && !files.length) return toast(MSG.receiptFileRequired);
    accept.mutate(undefined);
  };

  return (
    <Card>
      <Stack>
        <div className="flex justify-between items-center gap-3 flex-wrap">
          <span className="flex items-center gap-2">
            <b className="font-mono">{data.no}</b>
            <Tag label={TRANSFER_DIRECTION_LABELS[data.direction]} tone={toStore ? 'pur' : 'ac'} />
          </span>
          <span className="text-mut text-sm">
            {data.projectCode}
            {data.mrNo ? ` · ${data.mrNo}` : ''} · sent by {data.createdByName}{' '}
            {fmtDateTime(data.createdAt)}
            {data.vehicle ? ` · ${data.vehicle}` : ''}
          </span>
        </div>
        {data.note ? <div className="text-sm">Note: {data.note}</div> : null}

        {data.lines.map((line) => (
          <div
            key={line.id}
            className="flex justify-between items-end gap-3 flex-wrap border-t border-line2 pt-2"
          >
            <div>
              <b>{line.itemName}</b>
              <div className="text-mut text-sm">
                Sent {qty(line.qtyIssued)} {line.unit}
              </div>
            </div>
            <label className="field">
              Received
              <input
                type="number"
                min={0}
                step="any"
                aria-label={`Received quantity for ${line.itemName}`}
                className="w-24 font-semibold"
                value={accepted[line.id] ?? String(line.qtyIssued)}
                onChange={(e) => setAccepted({ ...accepted, [line.id]: e.target.value })}
              />
            </label>
          </div>
        ))}

        <input
          placeholder="Remark (short / damaged)"
          aria-label={`Remark for ${data.no}`}
          value={remark}
          onChange={(e) => setRemark(e.target.value)}
        />

        <ReceiptFiles
          files={files}
          onChange={setFiles}
          required={data.receiptFileRequired}
          label="Signed transfer note / photo"
        />

        <div className="flex justify-between items-center gap-3 flex-wrap">
          <span className="text-mut text-xs">
            {toStore
              ? 'What you receive goes into store stock; anything short stays with the site.'
              : 'Anything short goes back to store stock.'}
          </span>
          <Btn variant="dark" disabled={accept.isPending} onClick={submit}>
            Receive (Material Receive Note)
          </Btn>
        </div>
      </Stack>
    </Card>
  );
}
