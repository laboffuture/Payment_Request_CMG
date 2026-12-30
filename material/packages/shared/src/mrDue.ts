import { firstApproverForProjectCode } from './enums.js';

/**
 * The audit entries that hand an MR to someone else: submitted, approved, sent back,
 * queried, answered, rejected, closed. Edits, new-item checks and issues are not handovers.
 * The time of the latest one is when the MR reached whoever has it now.
 */
export const MR_HANDOVER_ACTION =
  /^(Submitted to|Resubmitted to|PM approved|.+ approved and sent to procurement|QS approved|Procurement raised|Procurement rejected|QS answered|QS cancelled|Petty cash|Sent back|QS queried|Rejected by|Closed|GRN-.+ posted for petty cash)/;

const DAY = 24 * 60 * 60 * 1000;

export interface MrDueInput {
  status: string;
  projectCode?: string | null;
  createdAt: string;
  submittedAt: string | null;
  /** when it reached its current holder; null when no handover is recorded */
  stageSince?: string | null;
  /** procurement has a query or a rejection open with QS on one of its materials */
  procQuery?: boolean;
  /** 'LOF' = LAB OF FUTURE, whose QS step is the Quantity Verifier's */
  track?: string | null;
}

export interface MrDue {
  /** who has it now ('Site engineer', 'PM', 'QS', 'Procurement', ...), or '' once finished */
  holder: string;
  /** what the column shows: "With QS" / "Closed in" / "Rejected after" */
  label: string;
  /** whole days with the holder, or the days it took for a finished MR */
  days: number;
  /** still waiting on someone */
  open: boolean;
}

const wholeDays = (from: string | null | undefined, to: number): number => {
  const start = from ? Date.parse(from) : NaN;
  return Number.isFinite(start) ? Math.max(0, Math.floor((to - start) / DAY)) : 0;
};

/** How many days an MR has been with the department that has it now. */
export function mrDue(mr: MrDueInput, now: number = Date.now()): MrDue {
  const since = mr.stageSince ?? mr.submittedAt ?? mr.createdAt;
  const finished = (label: string): MrDue => {
    const end = Date.parse(since);
    return {
      holder: '',
      label,
      days: wholeDays(mr.submittedAt ?? mr.createdAt, Number.isFinite(end) ? end : now),
      open: false,
    };
  };
  const open = (holder: string): MrDue => ({
    holder,
    label: `With ${holder}`,
    days: wholeDays(mr.status === 'DRAFT' ? mr.createdAt : since, now),
    open: true,
  });

  const qs = mr.track === 'LOF' ? 'Quantity Verifier' : 'QS';
  switch (mr.status) {
    case 'DRAFT':
    case 'SENT_BACK':
    case 'GRN_PENDING':
      return open('Site engineer');
    case 'PM_PENDING':
      return open(firstApproverForProjectCode(mr.projectCode)?.approver ?? 'PM');
    case 'QS_PENDING':
      return open(qs);
    case 'APPROVED':
      return open(mr.procQuery ? qs : 'Procurement');
    case 'PROC_REVIEW':
      return open('Procurement');
    case 'REJECTED':
      return finished('Rejected after');
    default:
      // CLOSED, GRN_POSTED
      return finished('Closed in');
  }
}

export const daysText = (days: number): string =>
  days === 0 ? 'today' : days === 1 ? '1 day' : `${days} days`;
