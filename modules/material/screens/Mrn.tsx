'use client';

import { useQuery } from '@tanstack/react-query';
import type { IssueDto } from '@cm/shared';
import { get } from '@mm/lib/api';
import { EmptyState, PageHeader, Tabs } from '@mm/components/ui';
import { useSession } from '@mm/lib/session';
import { useRemembered } from '@/lib/remembered';
import { GrnSection } from '@mm/features/store/GrnSection';
import { ReceiveCard } from '@mm/features/store/ReceiveCard';
import { TransferList } from '@mm/features/store/TransferList';

/**
 * Material Receive Note. The site receives what the store sent (and POs delivered straight
 * to site); the store receives what a site sent back. Each receipt gets its MRN number.
 */
export default function MrnPage() {
  const { me } = useSession();
  const store = me.role === 'STORE' || me.role === 'ADMIN';
  const site = me.role === 'SITE' || me.role === 'ADMIN';
  const [view, setView] = useRemembered<'RECEIVE' | 'RECEIVED'>('mm.mrn.view', 'RECEIVE');

  return (
    <>
      <PageHeader
        title="Material Receive Note"
        subtitle={
          store && !site
            ? 'Receive material a site sent back to the store. What you receive goes into store stock.'
            : site && !store
              ? 'Receive what the store sent you, and POs delivered straight to your site. Each needs the delivery note or a photo attached.'
              : 'Sites receive what the store sent and POs delivered to site; the store receives what sites sent back.'
        }
      />
      <Tabs
        tabs={[
          { value: 'RECEIVE', label: 'To receive' },
          { value: 'RECEIVED', label: 'Received' },
        ]}
        active={view}
        onChange={setView}
      />
      <div className="mt-3">
        {view === 'RECEIVED' ? (
          <TransferList status="ACCEPTED" emptyText="Nothing received yet" />
        ) : (
          <>
            {site ? (
              <>
                <h2>From the store</h2>
                <Waiting direction="TO_SITE" empty="Nothing on its way from the store." />
                <h2>PO delivered to site</h2>
                <GrnSection location="SITE" />
              </>
            ) : null}
            {store ? (
              <>
                <h2>Sent back from sites</h2>
                <Waiting direction="TO_STORE" empty="Nothing on its way back from a site." />
              </>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}

function Waiting({ direction, empty }: { direction: 'TO_SITE' | 'TO_STORE'; empty: string }) {
  const pending = useQuery({
    queryKey: ['issues', 'to-receive', direction],
    queryFn: () => get<IssueDto[]>(`/issues?direction=${direction}&status=ISSUED`),
  });
  if (pending.isLoading) return <div className="text-mut">Loading…</div>;
  const rows = pending.data ?? [];
  if (!rows.length) return <EmptyState text={empty} />;
  return (
    <div className="flex flex-col gap-3">
      {rows.map((issue) => (
        <ReceiveCard key={issue.id} issueId={issue.id} />
      ))}
    </div>
  );
}
