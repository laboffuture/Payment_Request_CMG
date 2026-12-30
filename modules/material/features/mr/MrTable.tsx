'use client';

import { useRouter } from '@mm/lib/nav';
import { REQUEST_TYPE_LABELS, daysText, mrChipFor, mrDue, type MrDto } from '@cm/shared';
import { DataTable, type Column } from '@mm/components/DataTable';
import { Btn, Chip, Tag } from '@mm/components/ui';
import { fmtDate } from '@mm/lib/format';
import { useSession } from '@mm/lib/session';
import { AdminDeleteMr } from './AdminDeleteMr';

const nameOnly = (name: string, code: string): string => {
  const text = (name ?? '').trim();
  return code && text.toLowerCase().startsWith(code.toLowerCase())
    ? text.slice(code.length).replace(/^[\s·\-—:|]+/, '')
    : text;
};

/**
 * The MR register.
 * Prototype origin: mrTable(list) — used by the home page, My MRs / All MRs
 * and the QS queue.
 */
export function MrTable({ rows }: { rows: MrDto[] }) {
  const router = useRouter();
  const { me } = useSession();
  const isAdmin = me.role === 'ADMIN';

  const columns: Column<MrDto>[] = [
    {
      key: 'no',
      header: 'MR no.',
      // Kept on one line so the number never breaks beside a long project name.
      render: (m) => (
        <span style={{ whiteSpace: 'nowrap' }}>
          <span className="font-mono">{m.no || 'Draft'}</span>
          <span className="block text-mut text-[11px]">
            {REQUEST_TYPE_LABELS[m.requestType ?? 'MATERIAL']}
          </span>
        </span>
      ),
    },
    {
      key: 'project',
      header: 'Project',
      render: (m) => <span style={{ whiteSpace: 'nowrap' }}>{m.projectCode}</span>,
    },
    {
      key: 'projectName',
      header: 'Project name',
      // The API's name leads with the code ("TRG-J02-006 · KADARA …"); the code has
      // its own column, so only the name is shown here.
      render: (m) => nameOnly(m.projectName, m.projectCode) || '—',
    },
    {
      key: 'required',
      header: 'Required',
      render: (m) => (
        <span className="flex items-center gap-2 justify-end desk:justify-start">
          {fmtDate(m.requiredDate)}
          {m.overdue ? <Tag label="OVERDUE" tone="red" /> : null}
        </span>
      ),
    },
    {
      key: 'lines',
      header: 'Lines',
      render: (m) => (
        <span style={{ whiteSpace: 'nowrap' }}>
          {`${m.lineCount}${m.newItemCount ? ` · ${m.newItemCount} new` : ''}`}
        </span>
      ),
    },
    { key: 'by', header: 'Raised by', render: (m) => m.createdByName },
    {
      key: 'raised',
      header: 'Raised on',
      // When it was sent for approval (the date on the printed MR); a draft shows when it was started.
      render: (m) => (
        <span style={{ whiteSpace: 'nowrap' }}>{fmtDate(m.submittedAt ?? m.createdAt)}</span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (m) => <Chip spec={mrChipFor(m.status, m.projectCode, m.track)} />,
    },
    {
      key: 'due',
      header: 'Due',
      // How many days it has been with whoever has it now; a finished MR shows how long it took.
      render: (m) => {
        const due = mrDue(m);
        const late = due.open && due.days >= 7 ? 'red' : due.open && due.days >= 3 ? 'amb' : '';
        return (
          <span style={{ whiteSpace: 'nowrap' }} title={due.open ? `${due.label} for ${daysText(due.days)}` : undefined}>
            <span className="block text-mut text-[11px]">{due.label}</span>
            <b style={late ? { color: `var(--${late})` } : undefined}>
              {!due.open && due.days === 0 ? 'the same day' : daysText(due.days)}
            </b>
          </span>
        );
      },
    },
    {
      key: 'pdf',
      header: '',
      render: (m) => (
        <span className="flex gap-2" style={{ whiteSpace: 'nowrap' }}>
          <Btn small onClick={() => router.push(`/mrs/print?ids=${m.id}`)}>
            PDF
          </Btn>
          {isAdmin ? <AdminDeleteMr id={m.id} no={m.no} small /> : null}
        </span>
      ),
    },
  ];

  return (
    <DataTable
      columns={columns}
      rows={rows}
      rowKey={(m) => m.id}
      onRowClick={(m) => router.push(`/mrs/${m.id}`)}
      emptyText="No material requests"
    />
  );
}
