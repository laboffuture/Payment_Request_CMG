'use client';

import { useQuery } from '@tanstack/react-query';
import type { MrDto } from '@cm/shared';
import { get } from '@mm/lib/api';
import { PageHeader } from '@mm/components/ui';
import { useSession } from '@mm/lib/session';
import { MrTable } from '@mm/features/mr/MrTable';
import { ProcHolds } from '@mm/features/pool/ProcHolds';

/**
 * Prototype: VIEWS.approvals — the QS queue, sorted by required date so the
 * most urgent request is at the top.
 */
export default function QsQueuePage() {
  const { me } = useSession();
  // The Quantity Verifier does QS's work on LAB OF FUTURE's MRs.
  const qv = me.role === 'VIEW';
  const list = useQuery({
    queryKey: ['mrs', 'qs-queue'],
    queryFn: () => get<{ rows: MrDto[] }>('/mrs?queue=qs'),
  });

  const rows = list.data?.rows ?? [];

  return (
    <>
      <PageHeader
        title={qv ? 'QV queue' : 'QS queue'}
        subtitle={
          qv
            ? "LAB OF FUTURE's MRs, after the Project Manager. Clear any new items, then split each line into from-store and for-PO. Sorted by required date."
            : 'MRs come here straight from site. Clear any new items, then split each line into from-store and for-PO. Sorted by required date.'
        }
      />
      <ProcHolds canAnswer />
      {list.isLoading ? <div className="text-mut">Loading…</div> : <MrTable rows={rows} />}
    </>
  );
}
