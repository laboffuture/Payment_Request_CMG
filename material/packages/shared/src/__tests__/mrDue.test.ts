import { describe, expect, it } from 'vitest';
import { MR_HANDOVER_ACTION, daysText, mrDue } from '../mrDue.js';

const now = Date.parse('2026-12-30T10:00:00Z');
const base = { createdAt: '2026-12-20T09:00:00Z', submittedAt: '2026-12-21T09:00:00Z' };

describe('mrDue', () => {
  it('counts the days with whoever has it now, from its latest handover', () => {
    expect(mrDue({ ...base, status: 'QS_PENDING', stageSince: '2026-12-26T11:00:00Z' }, now)).toEqual({
      holder: 'QS',
      label: 'With QS',
      days: 3,
      open: true,
    });
    expect(mrDue({ ...base, status: 'PM_PENDING' }, now).days).toBe(9);
    expect(mrDue({ ...base, status: 'SENT_BACK', stageSince: '2026-12-30T08:00:00Z' }, now).label).toBe(
      'With Site engineer',
    );
    expect(mrDue({ ...base, status: 'DRAFT', submittedAt: null }, now).days).toBe(10);
  });

  it('names the department for each stage', () => {
    expect(mrDue({ ...base, status: 'APPROVED' }, now).holder).toBe('Procurement');
    expect(mrDue({ ...base, status: 'APPROVED', procQuery: true }, now).holder).toBe('QS');
    expect(mrDue({ ...base, status: 'PROC_REVIEW' }, now).holder).toBe('Procurement');
    expect(mrDue({ ...base, status: 'GRN_PENDING' }, now).holder).toBe('Site engineer');
    expect(mrDue({ ...base, status: 'PM_PENDING', projectCode: 'TRG-IT' }, now).holder).not.toBe('PM');
  });

  it('shows how long a finished MR took', () => {
    expect(mrDue({ ...base, status: 'CLOSED', stageSince: '2026-12-25T09:00:00Z' }, now)).toEqual({
      holder: '',
      label: 'Closed in',
      days: 4,
      open: false,
    });
    expect(mrDue({ ...base, status: 'REJECTED', stageSince: '2026-12-21T15:00:00Z' }, now).days).toBe(0);
  });

  it('knows a handover from an edit', () => {
    for (const a of [
      'Submitted to the Project Manager',
      'PM approved and passed to QS',
      'IT Manager approved and sent to procurement - no QS step for TRG-IT',
      'QS approved split',
      'Procurement raised a query to QS',
      'QS answered - back with procurement',
      'Sent back by QS',
      'Rejected by the Project Manager',
      'Closed by QS - already purchased',
      'Petty cash approved by procurement - site to post the GRN',
      'GRN-26-0091 posted for petty cash (bill Kumar)',
    ]) expect(MR_HANDOVER_ACTION.test(a)).toBe(true);
    for (const a of ['Draft saved', 'QS changed 2 line(s)', 'Edited by QS', 'New item mapped', 'Material issued', 'Number changed'])
      expect(MR_HANDOVER_ACTION.test(a)).toBe(false);
  });

  it('says the days plainly', () => {
    expect([0, 1, 5].map(daysText)).toEqual(['today', '1 day', '5 days']);
  });
});
