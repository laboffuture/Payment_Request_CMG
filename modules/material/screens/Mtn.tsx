'use client';

import { PageHeader, Tabs } from '@mm/components/ui';
import { useSession } from '@mm/lib/session';
import { useRemembered } from '@/lib/remembered';
import { SendToSite } from '@mm/features/store/SendToSite';
import { SendBack } from '@mm/features/store/SendBack';
import { TransferList } from '@mm/features/store/TransferList';

type View = 'SEND' | 'RETURN' | 'NOTES';

/**
 * Material Transfer Note. The store sends material to a site against its MR; a site engineer
 * sends extra material back to the store. Every transfer note, both ways, is listed here; the
 * receiving side receives it on Material Receive Note.
 */
export default function MtnPage() {
  const { me } = useSession();
  const store = me.role === 'STORE' || me.role === 'ADMIN';
  const site = me.role === 'SITE' || me.role === 'ADMIN';
  const tabs = [
    ...(store ? [{ value: 'SEND' as const, label: 'Send to site' }] : []),
    ...(site ? [{ value: 'RETURN' as const, label: 'Send back to store' }] : []),
    { value: 'NOTES' as const, label: 'Transfer notes' },
  ];
  const [saved, setView] = useRemembered<View>('mm.mtn.view', tabs[0]!.value);
  const view = tabs.some((t) => t.value === saved) ? saved : tabs[0]!.value;

  return (
    <>
      <PageHeader
        title="Material Transfer Note"
        subtitle={
          store && !site
            ? 'Send material from the store to a site against its MR. Sites send extra material back here too; you receive it on Material Receive Note.'
            : site && !store
              ? 'Send extra material from your site back to the store. What the store sends you is received on Material Receive Note.'
              : 'Store to site against MRs, and site back to store. The receiving side receives each on Material Receive Note.'
        }
      />
      <Tabs tabs={tabs} active={view} onChange={setView} />
      <div className="mt-3">
        {view === 'SEND' ? <SendToSite /> : null}
        {view === 'RETURN' ? <SendBack /> : null}
        {view === 'NOTES' ? <TransferList emptyText="No transfer notes yet" /> : null}
      </div>
    </>
  );
}
