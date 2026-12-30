'use client';

import { Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useParams, useRouter } from '@mm/lib/nav';
import { useQuery } from '@tanstack/react-query';
import {
  BRAND_LOGO_URL,
  REQUEST_TYPE_LABELS,
  isPettyCash,
  IS_ST,
  mrChipFor,
  MSG,
  PO_ST,
  RFQ_ST,
  ROLE_NAMES,
  chipFor,
  firstApproverForProjectCode,
  skipsQs,
  type ItemDto,
  type LinkedPoDto,
  type MrDetailDto,
  type MrLineDetailDto,
  type Role,
  type Unit,
} from '@cm/shared';
import { downloadFile, get, newIdempotencyKey, post, postWithFiles } from '@mm/lib/api';
import { ReceiptFiles } from '@mm/features/store/ReceiptFiles';
import { Modal } from '@mm/components/Modal';
import { DataTable, type Column } from '@mm/components/DataTable';
import {
  Btn,
  Card,
  Chip,
  PageHeader,
  ProgressBar,
  Stack,
  Tag,
  Trail,
} from '@mm/components/ui';
import { HoldFiles } from '@mm/features/pool/ProcHolds';
import { UnitOptions } from '@mm/components/UnitOptions';
import { useToast } from '@mm/components/Toast';
import { useAction } from '@mm/lib/hooks';
import { fmtDate, fmtDateTime, money, qty } from '@mm/lib/format';
import { useSession } from '@mm/lib/session';
import { AttachmentLinks } from '@mm/features/mr/MrAttachments';
import { AdminDeleteMr } from '@mm/features/mr/AdminDeleteMr';
import { ItemSearchSelect } from '@mm/components/ItemSearchSelect';

/**
 * Prototype: VIEWS.mrview — lines, progress bars, the approval panels, the
 * new-item panel, linked documents and the trail.
 *
 * The request is reviewed twice: first by the Project Manager, then by QS.
 * Both may change the quantity, the measurement and the unit, or drop a line,
 * and whatever they do is shown back to the site engineer on this page.
 */
export default function MrDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { me } = useSession();

  const mr = useQuery({
    queryKey: ['mr', id],
    queryFn: () => get<MrDetailDto>(`/mrs/${id}`),
  });

  if (mr.isLoading) return <div className="text-mut">Loading…</div>;
  if (!mr.data) return <div className="errb">Not found</div>;

  const data = mr.data;
  const approved = data.status === 'APPROVED' || data.status === 'CLOSED';
  const pending = data.lines.filter((l) => l.newStatus === 'PENDING');

  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-3 flex-wrap">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={data.companyLogoUrl || BRAND_LOGO_URL}
              alt="Chandramari Group"
              className="h-9 w-auto object-contain"
            />
            <span className="font-mono">{data.no || 'Draft'}</span>
            <Chip spec={mrChipFor(data.status, data.projectCode, data.track)} />
            <Tag label={REQUEST_TYPE_LABELS[data.requestType ?? 'MATERIAL'].toUpperCase()} tone="ac" />
            {data.track === 'LOF' ? <Tag label="LAB OF FUTURE" tone="pur" /> : null}
          </span>
        }
        subtitle={
          <>
            {data.projectName} · raised by {data.createdByName} ·{' '}
            {fmtDateTime(data.submittedAt ?? data.createdAt)}
            <div className="mt-2 text-ink">
              Required date (all items): <b>{fmtDate(data.requiredDate)}</b>{' '}
              {data.overdue ? <Tag label="OVERDUE" tone="red" /> : null}
              {data.deliverTo ? (
                <>
                  {' '}· Deliver to: <b>{data.deliverTo === 'SITE' ? 'Site' : 'Store'}</b>
                </>
              ) : null}
            </div>
          </>
        }
        actions={
          <>
            {data.canEdit ? (
              <Btn variant="primary" onClick={() => router.push(`/mrs/${id}/edit`)}>
                Edit{data.status === 'SENT_BACK' ? ' & resubmit' : ''}
              </Btn>
            ) : null}
            <Btn onClick={() => router.push(`/mrs/print?ids=${id}`)}>MR form / PDF</Btn>
            {/* The same MR, line by line, as a spreadsheet: quantities, what QS approved, who signed. */}
            <Btn
              title="Download this MR, line by line, to open in Excel"
              onClick={() => downloadFile(`/mrs/export.csv?ids=${id}`)}
            >
              <Download size={14} aria-hidden /> Excel (CSV)
            </Btn>
            {me.role === 'ADMIN' ? <AdminDeleteMr id={id} no={data.no} leaveTo="/mrs" /> : null}
          </>
        }
      />

      {data.splitFrom ? (
        <div className="card mb-3 text-sm">
          These items were queried by QS out of <b className="font-mono">{data.splitFrom}</b>; the rest
          of that MR was approved.
        </div>
      ) : null}
      <ApprovalBanner mr={data} />
      {data.canQsClose ? <QsClosePurchased mr={data} /> : null}
      <BoqBanner mr={data} />

      {data.canPm ? <PmPanel mr={data} /> : null}

      {data.canQs && pending.length ? <NewItemPanel lines={pending} mrId={id} /> : null}

      {data.canQs && !pending.length ? (
        <QsPanel mr={data} />
      ) : data.canPm ? null : (
        <>
          <LinesTable lines={data.lines} approved={approved} qsMr={data.canQs ? data : null} />
          {data.canQs ? (
            <QsDecisionPanel mr={data} pending={pending.length} review={null} />
          ) : null}
        </>
      )}

      {data.remarks ? (
        <Card className="mt-3">
          <span className="text-mut">MR remarks:</span> {data.remarks}
        </Card>
      ) : null}

      {data.canProcReview ? <PettyReviewPanel mr={data} /> : null}
      {data.canPostGrn ? <PettyGrnPanel mr={data} /> : null}
      {data.pettyGrn ? <PettyGrnCard mr={data} /> : null}

      {approved ? <ProcurementProgress mr={data} /> : null}

      {approved && data.linkedIssues.length ? (
        <>
          <h2>Material Transfer Notes</h2>
          <div className="flex flex-wrap gap-[10px]">
            {data.linkedIssues.map((issue) => (
              <Btn key={issue.id} small onClick={() => router.push(`/mtn/${issue.id}`)}>
                <span className="font-mono">{issue.no}</span>
                <Chip spec={chipFor(IS_ST, issue.status)} />
              </Btn>
            ))}
          </div>
        </>
      ) : null}

      {me.role !== 'VENDOR' ? (
        <Trail
          rows={data.trail}
          title={me.role === 'QS' || me.role === 'VIEW' ? 'Trail — start to end (MR, enquiry, PO, receipts)' : 'Trail'}
        />
      ) : null}
    </>
  );
}

/**
 * QS: the material on this MR was already bought (or is already at site from the store), so
 * nothing more should be issued or purchased against it. Closing it cancels what is still
 * waiting and closes the MR with QS's reason; what already went out stays on record.
 */
function QsClosePurchased({ mr }: { mr: MrDetailDto }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const close = useAction(() => post(`/mrs/${mr.id}/qs-close`, { comment: reason.trim(), rv: mr.rv }), {
    success: `${mr.no} closed - already purchased`,
    invalidate: [['mr', mr.id], ['mrs'], ['pool'], ['inventory'], ['counts']],
    onDone: () => setOpen(false),
  });
  return (
    <Card className="mb-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <span className="text-sm">
          <b>Already purchased?</b>{' '}
          <span className="text-mut">
            If this material was already bought or is already at site, close the MR so the store
            and procurement do not act on it.
          </span>
        </span>
        <Btn variant="danger" onClick={() => setOpen(true)}>
          Already purchased - close MR
        </Btn>
      </div>
      {open ? (
        <Modal
          title={`Close ${mr.no} - already purchased`}
          onClose={() => setOpen(false)}
          footer={
            <>
              <Btn onClick={() => setOpen(false)}>Cancel</Btn>
              <Btn variant="danger" disabled={close.isPending || reason.trim().length < 3} onClick={() => close.mutate(undefined)}>
                {close.isPending ? 'Closing…' : 'Close MR'}
              </Btn>
            </>
          }
        >
          <p className="mt-0 text-sm">
            Whatever is still waiting on this MR - to be issued from the store or to be bought by
            procurement - is cancelled, and the MR is closed. What was already issued, ordered or
            received stays on record. If part of it is still on an open enquiry or a PO not yet
            received, the MR closes anyway and procurement is told which ones to cancel. The site
            engineer, the PM, procurement and the store are told.
          </p>
          <label className="field">
            Reason *
            <textarea
              rows={3}
              maxLength={500}
              placeholder="e.g. Already purchased locally by site - bill no. 1234"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
        </Modal>
      ) : null}
    </Card>
  );
}

/** Who last acted on the request, and what they said about it. */
function ApprovalBanner({ mr }: { mr: MrDetailDto }) {
  const who = mr.lastCommentRole
    ? `${mr.lastCommentRole}${mr.lastCommentByName ? ` (${mr.lastCommentByName})` : ''}`
    : '';

  if (mr.status === 'REJECTED') {
    return (
      <div className="errb mb-3">
        <b>Rejected{who ? ` by ${who}` : ''}:</b> {mr.lastComment || 'No reason given'}
      </div>
    );
  }

  if (mr.status === 'SENT_BACK') {
    return (
      <div className="warn mb-3">
        <b>Sent back{who ? ` by ${who}` : ''}:</b> {mr.lastComment || 'No comment'}
      </div>
    );
  }

  // Once the PM has passed it on, everyone can see that they did and when.
  if (mr.pmByName && mr.lastComment) {
    return (
      <div className="warn mb-3">
        <b>Project Manager ({mr.pmByName}):</b> {mr.lastComment}
      </div>
    );
  }

  return null;
}

/** The optional bill of quantities — the requester, the PM and QS all see it. */
function BoqBanner({ mr }: { mr: MrDetailDto }) {
  if (!mr.boqFiles.length) return null;

  return (
    <Card className="mb-3">
      <div className="flex items-start gap-[10px] flex-wrap">
        <Tag label="BOQ" tone="ac" />
        <div className="min-w-0">
          <div className="flex flex-col gap-1">
            <AttachmentLinks mrId={mr.id} files={mr.boqFiles} />
          </div>
          <span className="text-mut text-sm">
            {mr.boqFiles.length} file(s) attached by the site engineer
          </span>
        </div>
      </div>
    </Card>
  );
}

/** "50 Nos (asked 70 Nos)" — the change, wherever a quantity is shown. */
function QtyWithRequest({ line }: { line: MrLineDetailDto }) {
  if (!line.changed) return <b>{qty(line.qty)}</b>;

  return (
    <span>
      <b>{qty(line.qty)}</b>
      <div className="text-mut text-xs">
        asked {qty(line.requestedQty)}
        {line.requestedUnit && line.requestedUnit !== line.unit
          ? ` ${line.requestedUnit}`
          : ''}
      </div>
    </span>
  );
}

/** Before approval the table is simply what was asked for. */
function LinesTable({
  lines,
  approved,
  qsMr,
}: {
  lines: MrLineDetailDto[];
  approved: boolean;
  /** set when the reader is QS and the MR is waiting for QS: adds Query / Delete per item */
  qsMr?: MrDetailDto | null;
}) {
  const requested: Column<MrLineDetailDto>[] = [
    { key: 'sn', header: '#', render: (l) => l.sn },
    { key: 'boq', header: 'BOQ ref', render: (l) => l.boqRef },
    {
      key: 'item',
      header: 'Item',
      render: (l) => (
        <span className="flex items-center gap-2 justify-end desk:justify-start">
          <b>{l.name}</b>
          {l.newStatus === 'PENDING' ? <Tag label="NEW" tone="amb" /> : null}
          {l.newStatus === 'APPROVED' ? <Tag label="NEW → MASTER" tone="grn" /> : null}
          {l.newStatus === 'MAPPED' ? <Tag label="MAPPED" tone="ac" /> : null}
          {l.changed ? <Tag label="CHANGED" tone="amb" /> : null}
          {l.lineStatus === 'REJECTED' ? <Tag label="LINE REJECTED" tone="red" /> : null}
          {l.qsQuery ? <Tag label="QS QUERY" tone="red" /> : null}
        </span>
      ),
    },
    {
      key: 'description',
      header: 'Description',
      render: (l) => (
        <span className="whitespace-pre-line">
          {l.description || '—'}
          {l.requestedDescription ? (
            <span className="block text-xs text-mut mt-1">Site engineer wrote: {l.requestedDescription}</span>
          ) : null}
          {l.rate ? (
            <span className="block text-xs text-mut mt-1">
              Rate {money(l.rate)} per {l.unit} · Amount {money(l.rate * l.qty)}
            </span>
          ) : null}
          {l.qsQuery ? (
            <span className="block text-xs text-[#b42318] mt-1">QS asks: {l.qsQuery}</span>
          ) : null}
          {l.lineStatus === 'REJECTED' && l.qsRemark ? (
            <span className="block text-xs text-mut mt-1">Removed: {l.qsRemark}</span>
          ) : null}
          <ProcurementNotes line={l} />
        </span>
      ),
    },
    {
      key: 'measurement',
      header: 'Measurement',
      render: (l) => (
        <span>
          {l.measurement || '—'}
          {l.changed && l.requestedMeasurement !== l.measurement ? (
            <div className="text-mut text-xs">asked {l.requestedMeasurement || '—'}</div>
          ) : null}
        </span>
      ),
    },
    { key: 'unit', header: 'Unit', render: (l) => l.unit },
    {
      key: 'qty',
      header: 'Qty',
      align: 'right',
      render: (l) => <QtyWithRequest line={l} />,
    },
    { key: 'remarks', header: 'Remarks', render: (l) => l.remarks },
    ...(qsMr ? [qsActionColumn(qsMr)] : []),
  ];

  // After approval every line shows its whole journey (§7).
  const tracked: Column<MrLineDetailDto>[] = [
    {
      key: 'item',
      header: 'Item',
      render: (l) => (
        <span>
          <b>{l.name}</b>
          <div className="text-mut text-xs">
            {l.description ? <div>{l.description}</div> : null}
            {l.requestedDescription ? <div>Site engineer wrote: {l.requestedDescription}</div> : null}
            {l.unit}
            {l.measurement ? ` · ${l.measurement}` : ''}
            {l.qsRemark ? ` · QS: ${l.qsRemark}` : ''}
          </div>
          <ProcurementNotes line={l} />
        </span>
      ),
    },
    {
      key: 'req',
      header: 'Approved qty',
      align: 'right',
      render: (l) => <QtyWithRequest line={l} />,
    },
    { key: 'store', header: 'From store', align: 'right', render: (l) => qty(l.calc.store) },
    { key: 'po', header: 'For PO', align: 'right', render: (l) => qty(l.calc.po) },
    {
      key: 'cut',
      header: 'Not approved',
      align: 'right',
      render: (l) => <span className={l.calc.cut ? 'text-red' : ''}>{qty(l.calc.cut)}</span>,
    },
    { key: 'onpo', header: 'On PO', align: 'right', render: (l) => qty(l.calc.poAlloc) },
    { key: 'recd', header: 'Received', align: 'right', render: (l) => qty(l.calc.received) },
    {
      key: 'issued',
      header: 'Issued',
      align: 'right',
      render: (l) => qty(l.calc.issuedGross),
    },
    { key: 'site', header: 'Site accepted', align: 'right', render: (l) => qty(l.calc.siteAcc) },
    {
      key: 'balance',
      header: 'Balance',
      align: 'right',
      render: (l) => <b>{qty(l.calc.balance)}</b>,
    },
    {
      key: 'progress',
      header: 'Progress',
      render: (l) => (
        <ProgressBar
          percent={l.calc.approved ? (l.calc.siteAcc / l.calc.approved) * 100 : 0}
          done={l.calc.closed}
        />
      ),
    },
  ];

  return (
    <DataTable
      columns={approved ? tracked : requested}
      rows={lines}
      rowKey={(l) => l.id}
      rowClassName={(l) => (l.lineStatus === 'REJECTED' ? 'opacity-55' : '')}
      emptyText="No items"
    />
  );
}

/**
 * QS's actions on one item while the MR is with QS:
 *   Query  - a question about the item goes back to the site engineer. From the approval
 *            table (`approveRest` given) the queried items move to a new MR for the site
 *            engineer and the rest of this one is approved with the split on screen; without
 *            it (new items still to clear) the whole MR goes back.
 *   Delete - the item is not wanted; it is removed straight away, with an optional reason.
 */
type ApproveRest = (queriedIds: string[]) => Record<string, unknown>[];

function qsActionColumn(mr: MrDetailDto, approveRest?: ApproveRest): Column<MrLineDetailDto> {
  return {
    key: 'qsActions',
    header: 'Action',
    render: (l) =>
      l.lineStatus === 'REJECTED' ? (
        <span className="text-mut text-xs">Removed{l.qsRemark ? ` — ${l.qsRemark}` : ''}</span>
      ) : (
        <QsLineActions mr={mr} line={l} approveRest={approveRest} />
      ),
  };
}

function QsLineActions({
  mr,
  line,
  approveRest,
}: {
  mr: MrDetailDto;
  line: MrLineDetailDto;
  approveRest?: ApproveRest;
}) {
  const [open, setOpen] = useState<'query' | 'delete' | null>(null);
  return (
    <>
      <span className="inline-flex gap-[6px] whitespace-nowrap">
        <Btn small onClick={() => setOpen('query')}>
          Query
        </Btn>
        <Btn small variant="danger" onClick={() => setOpen('delete')}>
          Delete
        </Btn>
      </span>
      {open === 'query' ? (
        <QueryItemsModal mr={mr} first={line} approveRest={approveRest} onClose={() => setOpen(null)} />
      ) : null}
      {open === 'delete' ? <DeleteItemModal mr={mr} line={line} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function QueryItemsModal({
  mr,
  first,
  approveRest,
  onClose,
}: {
  mr: MrDetailDto;
  first: MrLineDetailDto;
  approveRest?: ApproveRest;
  onClose: () => void;
}) {
  const toast = useToast();
  const lines = mr.lines.filter((l) => l.lineStatus !== 'REJECTED');
  const [asked, setAsked] = useState<Record<string, string>>({ [first.id]: '' });
  const queries = () =>
    Object.entries(asked).map(([lineId, remark]) => ({ lineId, remark: remark.trim() }));
  const count = Object.keys(asked).length;
  // Querying only some items approves the others now; querying all of them sends the MR back.
  const splits = !!approveRest && count < lines.length;
  const send = useAction(
    () =>
      splits
        ? post(`/mrs/${mr.id}/qs-approve`, {
            rv: mr.rv,
            comment: '',
            lines: approveRest!(Object.keys(asked)),
            queries: queries(),
          })
        : post(`/mrs/${mr.id}/line-queries`, { rv: mr.rv, queries: queries() }),
    {
      success: splits
        ? `Queried item(s) sent to the site engineer on a new MR; the rest of ${mr.no} is approved`
        : 'Query sent to the site engineer',
      invalidate: [['mr', mr.id], ['mrs'], ['pool'], ['inventory'], ['counts']],
      onDone: onClose,
    },
  );
  const submit = () => {
    const blank = Object.entries(asked).find(([, remark]) => !remark.trim());
    if (blank) return toast('Write the question for each item you have ticked');
    send.mutate(undefined);
  };

  return (
    <Modal
      title="Query items with the site engineer"
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn variant="primary" disabled={send.isPending || !count} onClick={submit}>
            {send.isPending
              ? 'Sending…'
              : splits
                ? `Send query (${count}) and approve the other ${lines.length - count}`
                : `Send query (${count} item${count === 1 ? '' : 's'})`}
          </Btn>
        </>
      }
    >
      {splits ? (
        <p className="mt-0 text-sm">
          The ticked item(s) move to a <b>new MR</b> that goes back to <b>{mr.createdByName}</b> with
          your question on each; they change them and resubmit it. The other{' '}
          {lines.length - count} item(s) of {mr.no} are <b>approved now</b>, with the quantities and
          the store / PO split on screen, and go on to the next step.
        </p>
      ) : (
        <p className="mt-0 text-sm">
          The MR goes back to <b>{mr.createdByName}</b> with your question on each ticked item. They
          change the item and resubmit. Tick more items to ask about them in the same go.
        </p>
      )}
      <div className="flex flex-col gap-2">
        {lines.map((l) => {
          const on = asked[l.id] !== undefined;
          return (
            <div key={l.id} className={`border rounded-xl px-3 py-2 ${on ? 'border-ac' : 'border-line'}`}>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) =>
                    setAsked((cur) => {
                      const next = { ...cur };
                      if (e.target.checked) next[l.id] = '';
                      else delete next[l.id];
                      return next;
                    })
                  }
                />
                <span>
                  <b>
                    {l.sn}. {l.name}
                  </b>
                  <span className="text-mut text-xs">
                    {' '}
                    · {qty(l.qty)} {l.unit}
                    {l.description ? ` · ${l.description}` : ''}
                  </span>
                </span>
              </label>
              {on ? (
                <input
                  className="mt-2 w-full"
                  autoFocus={l.id === first.id}
                  maxLength={500}
                  placeholder="Your question — e.g. which grade? wrong item, use 18mm plywood instead"
                  aria-label={`Question about ${l.name}`}
                  value={asked[l.id]}
                  onChange={(e) => setAsked((cur) => ({ ...cur, [l.id]: e.target.value }))}
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

function DeleteItemModal({
  mr,
  line,
  onClose,
}: {
  mr: MrDetailDto;
  line: MrLineDetailDto;
  onClose: () => void;
}) {
  const [remark, setRemark] = useState('');
  const drop = useAction(() => post(`/mrs/${mr.id}/lines/${line.id}/drop`, { remark }), {
    success: `${line.name} removed from ${mr.no}`,
    invalidate: [['mr', mr.id], ['mrs'], ['counts']],
    onDone: onClose,
  });
  return (
    <Modal
      title={`Remove ${line.name}?`}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Keep it</Btn>
          <Btn variant="danger" disabled={drop.isPending} onClick={() => drop.mutate(undefined)}>
            {drop.isPending ? 'Removing…' : 'Remove item'}
          </Btn>
        </>
      }
    >
      <p className="mt-0">
        Item {line.sn} — <b>{line.name}</b> ({qty(line.qty)} {line.unit}) — is taken off {mr.no}. It stays
        on record as removed, with your reason, so the site engineer and the PM can see what went.
      </p>
      <label className="field">
        Reason (optional)
        <input
          maxLength={250}
          placeholder="e.g. not needed for this site / already in stock at site"
          value={remark}
          onChange={(e) => setRemark(e.target.value)}
        />
      </label>
    </Modal>
  );
}

/** Prototype: newItemPanel(pend) — QS clears new items before approving. */
function NewItemPanel({ lines, mrId }: { lines: MrLineDetailDto[]; mrId: string }) {
  const [mapTo, setMapTo] = useState<Record<string, string>>({});
  const toast = useToast();

  const invalidate = [['mr', mrId], ['mrs'], ['items']];

  const approve = useAction((lineId: string) => post(`/mr-lines/${lineId}/approve-new`), {
    success: 'Added to the item master',
    invalidate,
  });
  const map = useAction(
    (lineId: string) => post(`/mr-lines/${lineId}/map`, { itemId: mapTo[lineId] }),
    { success: 'Mapped to the existing item', invalidate },
  );
  const reject = useAction((lineId: string) => post(`/mr-lines/${lineId}/reject`), {
    success: 'Line rejected',
    invalidate,
  });

  return (
    <div className="flex flex-col gap-3 mb-4">
      <h2 className="m-0">New items to clear</h2>
      {lines.map((line) => (
        <div
          key={line.id}
          className="card flex flex-col gap-3 border-[1.5px] border-[#C98A3E] bg-[#FFFBF5]"
        >
          <div className="flex justify-between items-center gap-3">
            <b>
              {line.sn} · {line.newItemName}
            </b>
            <Tag label="NEW" tone="amb" />
          </div>
          <div className="text-mut text-sm">
            Unit {line.unit} · {line.newCategory} · qty {qty(line.qty)}
            {line.measurement ? ` · ${line.measurement}` : ''}
            {line.remarks ? ` · ${line.remarks}` : ''}
          </div>

          <ItemSearchSelect
            ariaLabel={`Map ${line.newItemName} to an existing item`}
            placeholder="Map to existing item — type its name or code"
            value={mapTo[line.id] ?? ''}
            onChange={(itemId) => setMapTo((cur) => ({ ...cur, [line.id]: itemId }))}
          />

          <div className="flex flex-wrap gap-[10px]">
            <Btn small variant="primary" onClick={() => approve.mutate(line.id)}>
              Approve to item master
            </Btn>
            <Btn
              small
              onClick={() =>
                mapTo[line.id] ? map.mutate(line.id) : toast(MSG.qsChooseMapTarget)
              }
            >
              Map to existing
            </Btn>
            <Btn small variant="danger" onClick={() => reject.mutate(line.id)}>
              Reject line
            </Btn>
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The shared review grid — the PM and QS edit the same three fields
// ---------------------------------------------------------------------------

interface ReviewRow {
  qty: string;
  /** QS may correct the site engineer's description; the PM's review leaves it alone */
  description: string;
  measurement: string;
  unit: string;
  rejected: boolean;
  remark: string;
}

const reviewFrom = (lines: MrLineDetailDto[]): Record<string, ReviewRow> =>
  Object.fromEntries(
    lines.map((line) => [
      line.id,
      {
        qty: String(line.qty ?? ''),
        description: line.description ?? '',
        measurement: line.measurement ?? '',
        unit: line.unit || 'Nos',
        rejected: false,
        remark: '',
      },
    ]),
  );

const reviewPayload = (review: Record<string, ReviewRow>, descriptions = false) =>
  Object.entries(review).map(([id, row]) => ({
    id,
    qty: Number(row.qty) || 0,
    ...(descriptions ? { description: row.description.trim() } : {}),
    measurement: row.measurement,
    unit: row.unit as Unit,
    rejected: row.rejected,
    remark: row.remark,
  }));

/**
 * The editable Qty / Unit / Measurement columns both approvers get. QS (descriptions = true)
 * may also correct the item description the site engineer wrote.
 */
function reviewColumns(
  review: Record<string, ReviewRow>,
  patch: (id: string, change: Partial<ReviewRow>) => void,
  descriptions = false,
): Column<MrLineDetailDto>[] {
  return [
    {
      key: 'item',
      header: 'Item',
      render: (l) => (
        <span>
          <b>{l.name}</b>
          {descriptions ? (
            <textarea
              aria-label={`Description for ${l.name}`}
              className="block w-full min-w-[220px] mt-1 text-sm"
              rows={2}
              disabled={review[l.id]?.rejected}
              value={review[l.id]?.description ?? ''}
              onChange={(e) => patch(l.id, { description: e.target.value })}
            />
          ) : null}
          {descriptions && l.requestedDescription ? (
            <div className="text-mut text-xs">Site engineer wrote: {l.requestedDescription}</div>
          ) : null}
          <div className="text-mut text-xs">
            {!descriptions && l.description ? <div className="text-ink">{l.description}</div> : null}
            asked {qty(l.requestedQty)} {l.requestedUnit || l.unit}
            {l.requestedMeasurement ? ` · ${l.requestedMeasurement}` : ''}
            {l.remarks ? ` · ${l.remarks}` : ''}
          </div>
        </span>
      ),
    },
    {
      key: 'qty',
      header: 'Qty',
      render: (l) => (
        <input
          type="number"
          min={0}
          step="any"
          aria-label={`Quantity for ${l.name}`}
          className="w-24 font-semibold"
          disabled={review[l.id]?.rejected}
          value={review[l.id]?.qty ?? ''}
          onChange={(e) => patch(l.id, { qty: e.target.value })}
        />
      ),
    },
    {
      key: 'unit',
      header: 'Unit',
      render: (l) => (
        <select
          aria-label={`Unit for ${l.name}`}
          disabled={review[l.id]?.rejected}
          value={review[l.id]?.unit ?? 'Nos'}
          onChange={(e) => patch(l.id, { unit: e.target.value })}
        >
          <UnitOptions current={review[l.id]?.unit ?? 'Nos'} />
        </select>
      ),
    },
    {
      key: 'measurement',
      header: 'Measurement',
      render: (l) => (
        <input
          aria-label={`Measurement for ${l.name}`}
          maxLength={120}
          placeholder="2400 × 1200 × 12.5 mm"
          disabled={review[l.id]?.rejected}
          value={review[l.id]?.measurement ?? ''}
          onChange={(e) => patch(l.id, { measurement: e.target.value })}
        />
      ),
    },
    {
      key: 'remark',
      header: 'Reason for the change',
      render: (l) => (
        <input
          aria-label={`Reason for ${l.name}`}
          maxLength={250}
          placeholder="Seen by the site engineer"
          value={review[l.id]?.remark ?? ''}
          onChange={(e) => patch(l.id, { remark: e.target.value })}
        />
      ),
    },
    {
      key: 'reject',
      header: 'Drop line',
      render: (l) => (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            aria-label={`Drop ${l.name}`}
            checked={review[l.id]?.rejected ?? false}
            onChange={(e) => patch(l.id, { rejected: e.target.checked })}
          />
          <span className="text-mut text-xs">Not needed</span>
        </label>
      ),
    },
  ];
}

/**
 * The Project Manager's review: the first stop after site. Approving sends it
 * on to QS; a dropped line never reaches QS at all.
 */
function PmPanel({ mr }: { mr: MrDetailDto }) {
  const toast = useToast();
  const active = useMemo(
    () => mr.lines.filter((l) => l.lineStatus !== 'REJECTED'),
    [mr.lines],
  );

  const [review, setReview] = useState<Record<string, ReviewRow>>(() => reviewFrom(active));
  const [comment, setComment] = useState('');

  const patch = (id: string, change: Partial<ReviewRow>) =>
    setReview((rows) => ({ ...rows, [id]: { ...rows[id]!, ...change } }));

  const invalidate = [['mr', mr.id], ['mrs'], ['counts']];
  // TRG-IT skips QS - unless a line asks for a new item, which only QS can add.
  const toProc = skipsQs(mr.projectCode) && !active.some((l) => l.newStatus === 'PENDING');
  const next = toProc ? 'procurement' : 'QS';

  const approve = useAction(
    () =>
      post(`/mrs/${mr.id}/pm-approve`, {
        rv: mr.rv,
        comment,
        lines: reviewPayload(review),
      }),
    { success: `${mr.no} passed to ${next}`, invalidate },
  );

  const sendBack = useAction(
    () => post(`/mrs/${mr.id}/pm-send-back`, { comment, rv: mr.rv }),
    { success: 'Sent back to the site engineer', invalidate },
  );

  const reject = useAction(() => post(`/mrs/${mr.id}/pm-reject`, { comment, rv: mr.rv }), {
    success: 'MR rejected',
    invalidate,
  });

  const withComment = (run: () => void) =>
    comment.trim() ? run() : toast(MSG.pmCommentRequired);

  const keeping = Object.values(review).filter((r) => !r.rejected).length;

  return (
    <>
      <h2>{`${firstApproverForProjectCode(mr.projectCode)?.approver ?? 'Project Manager'} review`}</h2>
      <DataTable
        columns={reviewColumns(review, patch)}
        rows={active}
        rowKey={(l) => l.id}
        rowClassName={(l) => (review[l.id]?.rejected ? 'opacity-55' : '')}
        emptyText="No lines to review"
      />
      <div className="text-mut text-sm mt-2">
        Change the quantity, the unit or the measurement as needed — the site
        engineer sees what you asked for alongside what they requested.
      </div>

      <Card className="mt-3">
        <Stack>
          <label className="field">
            Comment for the site engineer (required for Send back / Reject)
            <textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
          </label>

          {!keeping ? (
            <div className="warn">{MSG.pmNothingApproved}</div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-[10px]">
            <Btn variant="danger" onClick={() => withComment(() => reject.mutate())}>
              Reject MR
            </Btn>
            <Btn onClick={() => withComment(() => sendBack.mutate())}>Send back</Btn>
            <Btn
              variant="primary"
              disabled={!keeping || approve.isPending}
              onClick={() => approve.mutate()}
            >
              Approve &amp; send to {next}
            </Btn>
          </div>
        </Stack>
      </Card>
    </>
  );
}

interface SplitRow {
  storeQty: string;
  poQty: string;
  qsRemark: string;
}

/**
 * Prototype: qsForm(ls), with the decision box beneath it.
 *
 * One component owns both the review and the split, so what the table shows
 * and what gets posted cannot drift apart.
 */
function QsPanel({ mr }: { mr: MrDetailDto }) {
  const active = useMemo(
    () => mr.lines.filter((l) => l.lineStatus !== 'REJECTED'),
    [mr.lines],
  );

  // Only what QS has changed is kept here. Every item on the MR gets a row from its
  // current state, so an item QS adds while the page is open is in the split too
  // (once it was left out and approved with nothing to buy).
  const [reviewEdits, setReview] = useState<Record<string, ReviewRow>>({});
  const [splitEdits, setSplit] = useState<Record<string, Partial<SplitRow>>>({});

  const review = useMemo(() => {
    const fresh = reviewFrom(active);
    return Object.fromEntries(active.map((l) => [l.id, reviewEdits[l.id] ?? fresh[l.id]!]));
  }, [active, reviewEdits]);

  /* From store is worked out from store stock: as much of the quantity QS is approving
     as the store has available, shared out in line order when two lines ask for the same
     item. For PO is the rest. Both follow the approved quantity until QS types a figure;
     a typed figure stays as typed. */
  const split = useMemo(() => {
    const round = (n: number) => Math.round(n * 1000) / 1000;
    const stockLeft = new Map<string, number>();
    const rows: Record<string, SplitRow> = {};
    for (const line of active) {
      const edited = splitEdits[line.id] ?? {};
      const row = review[line.id];
      const approving = Math.max(0, Number(row?.qty ?? line.qty) || 0);
      const key = line.itemId ?? '';
      const left = key ? (stockLeft.get(key) ?? Math.max(0, line.available)) : 0;
      const fromStock = row?.rejected ? 0 : round(Math.min(approving, left));
      const storeQty = edited.storeQty ?? String(fromStock);
      const store = Math.max(0, Number(storeQty) || 0);
      const poQty = edited.poQty ?? String(row?.rejected ? 0 : round(Math.max(0, approving - store)));
      if (key) stockLeft.set(key, round(Math.max(0, left - store)));
      rows[line.id] = { storeQty, poQty, qsRemark: edited.qsRemark ?? line.qsRemark };
    }
    return rows;
  }, [active, review, splitEdits]);

  /* What the store can send for this line before QS types anything: what is available
     less what earlier lines for the same item take. */
  const stockFor = (id: string) => {
    const target = active.find((l) => l.id === id);
    if (!target?.itemId) return 0;
    let left = Math.max(0, target.available);
    for (const line of active) {
      if (line.id === id) break;
      if (line.itemId === target.itemId) left -= Math.max(0, Number(split[line.id]?.storeQty) || 0);
    }
    const approving = Math.max(0, Number(review[id]?.qty ?? target.qty) || 0);
    return Math.round(Math.max(0, Math.min(approving, left)) * 1000) / 1000;
  };

  const patchReview = (id: string, change: Partial<ReviewRow>) =>
    setReview((rows) => ({ ...rows, [id]: { ...(rows[id] ?? review[id]!), ...change } }));

  const patch = (id: string, change: Partial<SplitRow>) =>
    setSplit((rows) => ({ ...rows, [id]: { ...rows[id], ...change } }));

  /** Back to the figures worked out from store stock. */
  const resetToStock = (id: string) =>
    setSplit((rows) => ({ ...rows, [id]: { qsRemark: rows[id]?.qsRemark } }));

  const columns: Column<MrLineDetailDto>[] = [
    ...reviewColumns(review, patchReview, true).slice(0, 4),
    {
      key: 'avail',
      header: 'Store available',
      align: 'right',
      render: (l) => (
        <span>
          {qty(l.available)}{' '}
          <span className="text-mut text-xs">(on hand {qty(l.onHand)})</span>
        </span>
      ),
    },
    {
      key: 'store',
      header: 'From store',
      render: (l) => {
        const typed =
          splitEdits[l.id]?.storeQty !== undefined || splitEdits[l.id]?.poQty !== undefined;
        return (
          <span>
            <input
              type="number"
              min={0}
              step="any"
              aria-label={`From store for ${l.name}`}
              className="w-24 font-semibold"
              disabled={review[l.id]?.rejected}
              value={split[l.id]?.storeQty ?? '0'}
              onChange={(e) => patch(l.id, { storeQty: e.target.value })}
            />
            {review[l.id]?.rejected ? null : typed ? (
              <div className="text-xs">
                <button type="button" className="text-ac underline" onClick={() => resetToStock(l.id)}>
                  Use store stock ({qty(stockFor(l.id))})
                </button>
              </div>
            ) : (
              <div className="text-mut text-xs">
                {l.itemId ? 'from store stock' : 'new item: none in store'}
              </div>
            )}
          </span>
        );
      },
    },
    {
      key: 'po',
      header: 'For PO',
      render: (l) => (
        <input
          type="number"
          min={0}
          step="any"
          aria-label={`For PO for ${l.name}`}
          className="w-24 font-semibold"
          disabled={review[l.id]?.rejected}
          value={split[l.id]?.poQty ?? '0'}
          onChange={(e) => patch(l.id, { poQty: e.target.value })}
        />
      ),
    },
    {
      key: 'cut',
      header: 'Not approved',
      align: 'right',
      render: (l) => {
        const store = Number(split[l.id]?.storeQty ?? 0);
        const po = Number(split[l.id]?.poQty ?? 0);
        // Judged against the quantity QS is approving, not the one requested.
        const approving = Number(review[l.id]?.qty ?? l.qty) || 0;
        const cut = approving - store - po;
        const overcommitted = cut < 0 || store > l.available;
        return (
          <span className={overcommitted ? 'text-red font-semibold' : ''}>
            {cut < 0 ? `over by ${qty(-cut)}` : qty(cut)}
          </span>
        );
      },
    },
    {
      key: 'qsRemark',
      header: 'QS remark',
      render: (l) => (
        <input
          aria-label={`QS remark for ${l.name}`}
          placeholder="Reason if cut"
          value={split[l.id]?.qsRemark ?? ''}
          onChange={(e) => patch(l.id, { qsRemark: e.target.value })}
        />
      ),
    },
    qsActionColumn(mr, (queriedIds) =>
      reviewPayload(review, true)
        .filter((line) => !queriedIds.includes(line.id))
        .map((line) => ({
          ...line,
          storeQty: Number(split[line.id]?.storeQty) || 0,
          poQty: Number(split[line.id]?.poQty) || 0,
          qsRemark: split[line.id]?.qsRemark ?? '',
        })),
    ),
  ];
  // Petty cash is bought at site with no PO: QS approves the quantity, nothing to split.
  const petty = isPettyCash(mr.requestType);
  const shown = petty
    ? columns.filter((c) => !['avail', 'store', 'po', 'cut'].includes(String(c.key)))
    : columns;

  return (
    <>
      {petty ? (
        <div className="warn mb-2">
          <b>Project petty cash</b> — no PO is raised. Approve the quantities and it goes to
          procurement for review; the site engineer then buys and posts the GRN.
        </div>
      ) : null}
      <DataTable
        columns={shown}
        rows={active}
        rowKey={(l) => l.id}
        rowClassName={(l) => (review[l.id]?.rejected ? 'opacity-55' : '')}
        emptyText="No lines to split"
      />
      <div className="text-mut text-sm mt-2">
        {petty
          ? 'Changing a description, a quantity, a unit or a measurement here is shown to the site engineer and to the Project Manager.'
          : 'Rule: from store + for PO ≤ the quantity you approve, and from store ≤ available stock. Changing a description, a quantity, a unit or a measurement here is shown to the site engineer and to the Project Manager.'}
      </div>
      <QsDecisionPanel mr={mr} pending={0} review={{ review, split }} />
    </>
  );
}

/** Prototype: the QS comment box with Reject / Send back / Approve split. */
function QsDecisionPanel({
  mr,
  pending,
  review,
}: {
  mr: MrDetailDto;
  pending: number;
  review: {
    review: Record<string, ReviewRow>;
    split: Record<string, SplitRow>;
  } | null;
}) {
  const toast = useToast();
  const [comment, setComment] = useState('');

  const invalidate = [['mr', mr.id], ['mrs'], ['pool'], ['inventory'], ['counts']];

  const approve = useAction(
    () =>
      post(`/mrs/${mr.id}/qs-approve`, {
        rv: mr.rv,
        comment,
        lines: reviewPayload(review?.review ?? {}, true).map((line) => ({
          ...line,
          storeQty: Number(review?.split[line.id]?.storeQty) || 0,
          poQty: Number(review?.split[line.id]?.poQty) || 0,
          qsRemark: review?.split[line.id]?.qsRemark ?? '',
        })),
      }),
    { success: `${mr.no} approved by QS`, invalidate },
  );

  const sendBack = useAction(() => post(`/mrs/${mr.id}/send-back`, { comment, rv: mr.rv }), {
    success: 'Sent back to requester',
    invalidate,
  });

  const reject = useAction(() => post(`/mrs/${mr.id}/reject`, { comment, rv: mr.rv }), {
    success: 'MR rejected',
    invalidate,
  });

  const withComment = (run: () => void) =>
    comment.trim() ? run() : toast(MSG.qsCommentRequired);

  return (
    <Card className="mt-3">
      <Stack>
        <label className="field">
          QS comment (required for Send back / Reject)
          <textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
        </label>

        {pending ? (
          <div className="warn">Clear {pending} new item(s) above before approving.</div>
        ) : null}

        <div className="flex flex-wrap justify-end gap-[10px]">
          <Btn variant="danger" onClick={() => withComment(() => reject.mutate())}>
            Reject MR
          </Btn>
          <Btn onClick={() => withComment(() => sendBack.mutate())}>Send back</Btn>
          <Btn
            variant="primary"
            disabled={!!pending || !review || approve.isPending}
            onClick={() => approve.mutate()}
          >
            {isPettyCash(mr.requestType) ? 'Approve — send to procurement' : 'Approve split'}
          </Btn>
        </div>
      </Stack>
    </Card>
  );
}

/**
 * What happened to this request after QS approved it — the enquiry, the
 * purchase order, and every gate the PO passed through.
 *
 * The site engineer and the Project Manager see exactly what procurement, the
 * Procurement Manager and management see: who did what, when, and what they
 * said if they stopped it. Nothing about the chain is withheld from the people
 * who asked for the material.
 */
function ProcurementProgress({ mr }: { mr: MrDetailDto }) {
  const router = useRouter();

  if (!mr.linkedRfqs.length && !mr.linkedPos.length) {
    return (
      <>
        <h2>Procurement</h2>
        <Card>
          <span className="text-mut">
            Approved, but procurement has not raised an enquiry or a purchase
            order for these lines yet.
          </span>
        </Card>
      </>
    );
  }

  return (
    <>
      <h2>Procurement</h2>

      {mr.linkedRfqs.length ? (
        <Card className="mb-3">
          <div className="flex flex-wrap items-center gap-[10px]">
            <span className="text-mut">Enquiries sent to vendors:</span>
            {mr.linkedRfqs.map((rfq) => (
              <Btn key={rfq.id} small onClick={() => router.push(`/rfqs/${rfq.id}`)}>
                <span className="font-mono">{rfq.no}</span>
                <Chip spec={chipFor(RFQ_ST, rfq.status)} />
              </Btn>
            ))}
          </div>
        </Card>
      ) : null}

      <div className="flex flex-col gap-3">
        {mr.linkedPos.map((po) => (
          <PoProgressCard key={po.id} po={po} />
        ))}
      </div>
    </>
  );
}

/** One purchase order, with every gate it has passed or is waiting at. */
function PoProgressCard({ po }: { po: LinkedPoDto }) {
  const router = useRouter();

  const steps = [
    { label: 'Raised by procurement', by: po.raisedByName, at: po.raisedAt },
    { label: 'Procurement Manager', by: po.procMgrByName, at: po.procMgrAt },
    { label: `${po.validator === 'IT' ? 'IT Manager' : 'QS'} validated`, by: po.qsByName, at: po.qsAt },
    { label: 'Management approved', by: po.approvedByName, at: po.approvedAt },
  ];

  const waitingOn: Record<string, number> = {
    PENDING_APPROVAL: 1,
    QS_VALIDATION: 2,
    IT_VALIDATION: 2,
    MGMT_APPROVAL: 3,
  };
  const current = waitingOn[po.status] ?? -1;
  const stopped = po.status === 'REJECTED' || po.status === 'CANCELLED';

  const who = po.lastCommentRole
    ? `${ROLE_NAMES[po.lastCommentRole as Role] ?? po.lastCommentRole}${
        po.lastCommentByName ? ` (${po.lastCommentByName})` : ''
      }`
    : '';

  return (
    <Card>
      <Stack>
        <div className="flex flex-wrap items-center gap-3">
          <button
            className="text-ac underline font-semibold font-mono"
            onClick={() => router.push(`/pos/${po.id}`)}
          >
            {po.no}
          </button>
          <Chip spec={chipFor(PO_ST, po.status)} />
          <span className="text-mut text-sm">
            {po.vendorName} · {qty(po.qty)} from this MR · {money(po.total)} total
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          {steps.map((step, i) => {
            const done = !!step.at;
            const here = i === current && !stopped;
            return (
              <div
                key={step.label}
                className={`px-3 py-2 rounded-card border text-sm ${
                  done
                    ? 'border-line bg-white'
                    : here
                      ? 'border-[1.5px] border-[#C98A3E] bg-[#FFFBF5]'
                      : 'border-line2 bg-grys text-mut'
                }`}
              >
                <b>{step.label}</b>
                <div className="text-mut text-xs">
                  {done
                    ? `${step.by ?? ''} · ${fmtDateTime(step.at!)}`
                    : here
                      ? 'waiting'
                      : stopped
                        ? '—'
                        : 'not yet'}
                </div>
              </div>
            );
          })}
        </div>

        {stopped && po.lastComment ? (
          <div className="errb">
            <b>
              {po.status === 'CANCELLED' ? 'Cancelled' : 'Rejected'}
              {who ? ` by ${who}` : ''}:
            </b>{' '}
            {po.lastComment}
          </div>
        ) : null}

        {!stopped && po.qsRemark && po.qsAt ? (
          <div className="warn">
            <b>
              {po.validator === 'IT' ? 'IT Manager' : 'QS'}
              {po.qsByName ? ` (${po.qsByName})` : ''}:
            </b>{' '}
            {po.qsRemark}
          </div>
        ) : null}
      </Stack>
    </Card>
  );
}

/**
 * Procurement's query or rejection on a line (from Consolidate MRs) and QS's answer, with
 * the files sent each way - so whoever checks the MR sees what was asked and shown.
 */
function ProcurementNotes({ line }: { line: MrLineDetailDto }) {
  if (!line.procRemark && !line.qsReply) return null;
  const waiting = line.procHold === 'QUERY' || line.procHold === 'REJECT';
  return (
    <div className="text-xs mt-1 flex flex-col gap-1">
      {line.procRemark ? (
        <div className="text-[#9a5b00]">
          {waiting ? (
            <Tag
              label={line.procHold === 'QUERY' ? 'PROCUREMENT QUERY' : 'PROCUREMENT REJECTED'}
              tone={line.procHold === 'QUERY' ? 'amb' : 'red'}
            />
          ) : null}{' '}
          <b>Procurement{line.procByName ? ` (${line.procByName})` : ''}:</b> {line.procRemark}
          <HoldFiles files={line.procFiles} />
        </div>
      ) : null}
      {line.qsReply ? (
        <div style={{ color: 'var(--pur)' }}>
          <b>QS answered:</b> {line.qsReply}
          <HoldFiles files={line.qsReplyFiles} />
        </div>
      ) : null}
    </div>
  );
}

/** Project petty cash: procurement reviews it - no PO - and approves, sends back or rejects. */
function PettyReviewPanel({ mr }: { mr: MrDetailDto }) {
  const toast = useToast();
  const [comment, setComment] = useState('');
  const invalidate = [['mr', mr.id], ['mrs'], ['counts']];

  const approve = useAction(() => post(`/mrs/${mr.id}/petty-approve`, { comment, rv: mr.rv }), {
    success: `${mr.no} approved — the site engineer can post the GRN`,
    invalidate,
  });
  const sendBack = useAction(() => post(`/mrs/${mr.id}/petty-send-back`, { comment, rv: mr.rv }), {
    success: 'Sent back to QS',
    invalidate,
  });
  const reject = useAction(() => post(`/mrs/${mr.id}/petty-reject`, { comment, rv: mr.rv }), {
    success: 'Petty cash request rejected',
    invalidate,
  });
  const withComment = (run: () => void) =>
    comment.trim() ? run() : toast('Write a comment for Send back / Reject');

  return (
    <Card className="mt-3">
      <Stack>
        <div>
          <b>Procurement review — project petty cash.</b>{' '}
          <span className="text-mut">
            No PO is raised. Once approved, the site engineer buys the items and posts the GRN.
          </span>
        </div>
        <label className="field">
          Comment (required for Send back / Reject)
          <textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
        </label>
        <div className="flex flex-wrap justify-end gap-[10px]">
          <Btn variant="danger" onClick={() => withComment(() => reject.mutate())}>
            Reject
          </Btn>
          <Btn onClick={() => withComment(() => sendBack.mutate())}>Send back to QS</Btn>
          <Btn variant="primary" disabled={approve.isPending} onClick={() => approve.mutate()}>
            {approve.isPending ? 'Approving…' : 'Approve'}
          </Btn>
        </div>
      </Stack>
    </Card>
  );
}

/** Project petty cash: the site engineer posts the GRN for what was bought. */
function PettyGrnPanel({ mr }: { mr: MrDetailDto }) {
  const toast = useToast();
  const active = mr.lines.filter((l) => l.lineStatus !== 'REJECTED');
  const approvedOf = (l: MrLineDetailDto) => l.poQty ?? l.qty;
  const [got, setGot] = useState<Record<string, string>>(() =>
    Object.fromEntries(active.map((l) => [l.id, String(approvedOf(l))])),
  );
  const [billNo, setBillNo] = useState('');
  const [remark, setRemark] = useState('');
  const [files, setFiles] = useState<File[]>([]);

  const postGrn = useAction(
    () =>
      postWithFiles<{ no: string }>(
        `/mrs/${mr.id}/petty-grn`,
        {
          billNo,
          remark,
          rv: mr.rv,
          lines: active.map((l) => ({ id: l.id, qty: Number(got[l.id]) || 0 })),
        },
        files,
        newIdempotencyKey(),
      ),
    {
      success: (r) => `${r.no} posted`,
      invalidate: [['mr', mr.id], ['mrs'], ['counts']],
    },
  );

  const submit = () => {
    if (!billNo.trim()) return toast('Enter the bill / receipt number');
    if (!files.length) return toast('Attach the bill or a photo of what was bought');
    if (!active.some((l) => Number(got[l.id]) > 0)) {
      return toast('Enter the quantity received for at least one item');
    }
    postGrn.mutate();
  };

  const columns: Column<MrLineDetailDto>[] = [
    { key: 'sn', header: '#', render: (l) => l.sn },
    {
      key: 'item',
      header: 'Item',
      render: (l) => (
        <span>
          {l.name}
          {l.measurement ? <span className="text-mut text-xs"> · {l.measurement}</span> : null}
        </span>
      ),
    },
    { key: 'approved', header: 'Approved', align: 'right', render: (l) => `${qty(approvedOf(l))} ${l.unit}` },
    {
      key: 'got',
      header: 'Received',
      render: (l) => (
        <input
          type="number"
          min={0}
          max={approvedOf(l)}
          step="any"
          aria-label={`Received for ${l.name}`}
          className="w-24 font-semibold"
          value={got[l.id] ?? ''}
          onChange={(e) => setGot((rows) => ({ ...rows, [l.id]: e.target.value }))}
        />
      ),
    },
  ];

  return (
    <Card className="mt-3">
      <Stack>
        <div>
          <b>Post GRN — project petty cash.</b>{' '}
          <span className="text-mut">
            Procurement approved this request. Enter what you bought and attach the bill.
          </span>
        </div>
        <DataTable columns={columns} rows={active} rowKey={(l) => l.id} emptyText="No items" />
        <div className="grid gap-3 desk:grid-cols-[1fr_2fr]">
          <label className="field">
            Bill / receipt no *
            <input value={billNo} onChange={(e) => setBillNo(e.target.value)} />
          </label>
          <label className="field">
            Remark
            <input value={remark} onChange={(e) => setRemark(e.target.value)} />
          </label>
        </div>
        <ReceiptFiles files={files} onChange={setFiles} required label="Bill / photo" />
        <div className="flex justify-end">
          <Btn variant="primary" disabled={postGrn.isPending} onClick={submit}>
            {postGrn.isPending ? 'Posting…' : 'Post GRN'}
          </Btn>
        </div>
      </Stack>
    </Card>
  );
}

/** The GRN posted for a project petty cash request. */
function PettyGrnCard({ mr }: { mr: MrDetailDto }) {
  const grn = mr.pettyGrn!;
  const active = mr.lines.filter((l) => l.lineStatus !== 'REJECTED');
  return (
    <Card className="mt-3">
      <Stack>
        <div className="flex flex-wrap items-center gap-2">
          <Tag label="GRN" tone="grn" />
          <b className="font-mono">{grn.no}</b>
          <span className="text-mut">
            · bill {grn.billNo} · posted by {grn.byName} · {fmtDateTime(grn.at)}
          </span>
        </div>
        {grn.remark ? <div>{grn.remark}</div> : null}
        <DataTable
          columns={[
            { key: 'sn', header: '#', render: (l) => l.sn },
            { key: 'item', header: 'Item', render: (l) => l.name + (l.measurement ? ` · ${l.measurement}` : '') },
            { key: 'approved', header: 'Approved', align: 'right', render: (l) => `${qty(l.poQty ?? l.qty)} ${l.unit}` },
            { key: 'got', header: 'Received', align: 'right', render: (l) => qty(l.grnQty ?? 0) },
          ]}
          rows={active}
          rowKey={(l) => l.id}
          emptyText="No items"
        />
        <HoldFiles files={grn.files} />
      </Stack>
    </Card>
  );
}
