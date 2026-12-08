'use client';

import { Suspense, useMemo, useState } from 'react';
import { useRouter } from '@mm/lib/nav';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import type { MrDto } from '@cm/shared';
import { downloadFile, get } from '@mm/lib/api';
import { Btn, PageHeader, Tabs } from '@mm/components/ui';
import { MrTable } from '@mm/features/mr/MrTable';
import { useSession } from '@mm/lib/session';
import { useReference } from '@mm/lib/reference';
import { useRemembered } from '@/lib/remembered';

/**
 * Prototype: VIEWS.mrs — status tabs, project filter, "PDF — all N shown"
 * and the CSV export.
 */
const TABS = [
  { value: '', label: 'All' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'PM_PENDING', label: 'With PM' },
  { value: 'QS_PENDING', label: 'With QS' },
  { value: 'SENT_BACK', label: 'Sent back' },
  // An item with a query open - QS's to the site engineer, or procurement's to QS.
  { value: 'QUERIED', label: 'Queried' },
  { value: 'APPROVED', label: 'In progress' },
  { value: 'CLOSED', label: 'Closed' },
  { value: 'REJECTED', label: 'Rejected' },
] as const;

export default function MrsPage() {
  return (
    <Suspense>
      <Mrs />
    </Suspense>
  );
}

function Mrs() {
  const { me } = useSession();
  const router = useRouter();
  const reference = useReference();
  const [status, setStatus] = useRemembered<string>('mm.mrs.status', '');
  const [projectId, setProjectId] = useRemembered('mm.mrs.projectId', '');
  const [search, setSearch] = useRemembered('mm.mrs.search', '');

  // Only a site engineer and the administrator keep drafts of their own here.
  const tabs = TABS.filter((t) => t.value !== 'DRAFT' || me.role === 'SITE' || me.role === 'ADMIN');

  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (projectId) params.set('projectId', projectId);

  const list = useQuery({
    queryKey: ['mrs', status, projectId],
    queryFn: () => get<{ rows: MrDto[]; total: number }>(`/mrs?${params}`),
  });

  const all = list.data?.rows;
  // Every word typed has to appear somewhere in the MR: its number, project,
  // who raised it, its remarks, or a material it asks for.
  const rows = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    if (!all || !words.length) return all ?? [];
    return all.filter((m) => {
      const text = [m.no, m.projectCode, m.projectName, m.createdByName, m.remarks, m.materialText]
        .join(' ')
        .toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [all, search]);
  const ids = rows.map((r) => r.id).join(',');

  return (
    <>
      <PageHeader
        title={me.role === 'SITE' ? 'My material requests' : 'All material requests'}
        subtitle={
          search.trim() && all ? `${rows.length} of ${all.length} match` : `${rows.length} shown`
        }
        actions={
          <>
            <input
              type="search"
              aria-label="Search material requests"
              placeholder="Search MR no., project, material or person"
              className="min-w-[230px]"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              aria-label="Project"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              <option value="">All projects</option>
              {reference.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code}
                </option>
              ))}
            </select>

            {(me.role === 'SITE' || me.role === 'PM' || me.role === 'ADMIN') ? (
              <Btn variant="primary" onClick={() => router.push('/mrs/new')}>
                + New request
              </Btn>
            ) : null}

            {rows.length ? (
              <>
                <Btn
                  title={`Download all ${rows.length} shown as one PDF`}
                  onClick={() => router.push(`/mrs/print?ids=${ids}`)}
                >
                  <Download size={14} aria-hidden /> PDF
                </Btn>
                <Btn
                  title={`Download all ${rows.length} shown as Excel (CSV)`}
                  onClick={() => downloadFile(`/mrs/export.csv?ids=${ids}`)}
                >
                  <Download size={14} aria-hidden /> Excel (CSV)
                </Btn>
              </>
            ) : null}
          </>
        }
      />

      <Tabs tabs={tabs} active={status} onChange={setStatus} />

      {list.isLoading ? <div className="text-mut">Loading…</div> : <MrTable rows={rows} />}
    </>
  );
}
