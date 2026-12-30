/**
 * Status machines and their chip labels/colours.
 * Prototype origin: MR_ST, PO_ST, RFQ_ST, RV_ST, IS_ST, DOC_ST, st().
 *
 * Decision (d)(1): the prototype tests for both `SUBMITTED` and `QS_PENDING`
 * but only ever writes `QS_PENDING`. Only `QS_PENDING` exists here.
 */

import { firstApproverForProjectCode } from './enums.js';

/** Colour token names as used by the CSS variables (--<tone> / --<tone>s). */
export type ChipTone =
  | 'gry'
  | 'blu'
  | 'pur'
  | 'red'
  | 'ac'
  | 'grn'
  | 'amb';

export interface ChipSpec {
  label: string;
  tone: ChipTone;
}

export const MR_STATUSES = [
  'DRAFT',
  'PM_PENDING',
  'QS_PENDING',
  'SENT_BACK',
  'REJECTED',
  'APPROVED',
  'CLOSED',
  // Project petty cash only: procurement reviews, then the site posts the GRN.
  'PROC_REVIEW',
  'GRN_PENDING',
  'GRN_POSTED',
] as const;
export type MrStatus = (typeof MR_STATUSES)[number];

/** Prototype: MR_ST */
export const MR_ST: Record<MrStatus, ChipSpec> = {
  DRAFT: { label: 'Draft', tone: 'gry' },
  PM_PENDING: { label: 'With PM', tone: 'amb' },
  QS_PENDING: { label: 'With QS', tone: 'blu' },
  SENT_BACK: { label: 'Sent back', tone: 'pur' },
  REJECTED: { label: 'Rejected', tone: 'red' },
  APPROVED: { label: 'In progress', tone: 'ac' },
  CLOSED: { label: 'Closed', tone: 'grn' },
  PROC_REVIEW: { label: 'With procurement', tone: 'blu' },
  GRN_PENDING: { label: 'Awaiting GRN', tone: 'amb' },
  GRN_POSTED: { label: 'GRN posted', tone: 'grn' },
};

export const MR_LINE_STATUSES = ['ACTIVE', 'REJECTED'] as const;
export type MrLineStatus = (typeof MR_LINE_STATUSES)[number];

/**
 * Procurement can send an approved line back to QS from Consolidate MRs - with a query,
 * or rejecting it. While QS has it the line is out of the pool.
 */
export const PROC_HOLDS = ['NONE', 'QUERY', 'REJECT'] as const;
export type ProcHold = (typeof PROC_HOLDS)[number];

export const NEW_ITEM_STATUSES = [
  'NONE',
  'PENDING',
  'APPROVED',
  'MAPPED',
  'REJECTED',
] as const;
export type NewItemStatus = (typeof NEW_ITEM_STATUSES)[number];

export const PO_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'QS_VALIDATION',
  // TRG-IT: the IT Manager validates instead of QS (QS_SKIP_PROJECT_CODES).
  'IT_VALIDATION',
  'MGMT_APPROVAL',
  'APPROVED',
  'PARTIAL',
  'RECEIVED',
  'REJECTED',
  'CANCELLED',
] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

/** Prototype: PO_ST */
export const PO_ST: Record<PoStatus, ChipSpec> = {
  DRAFT: { label: 'Draft', tone: 'gry' },
  PENDING_APPROVAL: { label: 'With Procurement Manager', tone: 'amb' },
  QS_VALIDATION: { label: 'With QS for validation', tone: 'amb' },
  IT_VALIDATION: { label: 'With IT Manager for validation', tone: 'amb' },
  MGMT_APPROVAL: { label: 'With management', tone: 'amb' },
  APPROVED: { label: 'Approved', tone: 'ac' },
  PARTIAL: { label: 'Part received', tone: 'amb' },
  RECEIVED: { label: 'Received', tone: 'grn' },
  REJECTED: { label: 'Rejected', tone: 'red' },
  CANCELLED: { label: 'Cancelled', tone: 'gry' },
};

export const RFQ_STATUSES = ['OPEN', 'AWARDED', 'CLOSED'] as const;
export type RfqStatus = (typeof RFQ_STATUSES)[number];

/** Prototype: RFQ_ST */
export const RFQ_ST: Record<RfqStatus, ChipSpec> = {
  OPEN: { label: 'Open', tone: 'blu' },
  AWARDED: { label: 'Awarded', tone: 'grn' },
  CLOSED: { label: 'Closed', tone: 'gry' },
};

export const RFQ_VENDOR_STATUSES = [
  'INVITED',
  'ACCEPTED',
  'DECLINED',
  'QUOTED',
] as const;
export type RfqVendorStatus = (typeof RFQ_VENDOR_STATUSES)[number];

/** Prototype: RV_ST */
export const RV_ST: Record<RfqVendorStatus, ChipSpec> = {
  INVITED: { label: 'Invited', tone: 'blu' },
  ACCEPTED: { label: 'Accepted', tone: 'ac' },
  DECLINED: { label: 'Declined', tone: 'red' },
  QUOTED: { label: 'Quoted', tone: 'grn' },
};

export const ISSUE_STATUSES = ['ISSUED', 'ACCEPTED'] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

/** Prototype: IS_ST */
export const IS_ST: Record<IssueStatus, ChipSpec> = {
  // a Material Transfer Note on its way, waiting for the other side's Material Receive Note
  ISSUED: { label: 'In transit', tone: 'amb' },
  ACCEPTED: { label: 'Received', tone: 'grn' },
};

export const VENDOR_DOC_STATUSES = [
  'SUBMITTED',
  'VERIFIED',
  'REJECTED',
] as const;
export type VendorDocStatus = (typeof VENDOR_DOC_STATUSES)[number];

/** Prototype: DOC_ST */
export const DOC_ST: Record<VendorDocStatus, ChipSpec> = {
  SUBMITTED: { label: 'Submitted', tone: 'blu' },
  VERIFIED: { label: 'Verified', tone: 'grn' },
  REJECTED: { label: 'Rejected', tone: 'red' },
};

export const EMAIL_STATUSES = [
  'QUEUED',
  'SENDING',
  'SENT',
  'FAILED',
  'SKIPPED',
] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

/** Prototype: the outbox status chips on VIEWS.outbox. */
export const EMAIL_ST: Record<EmailStatus, ChipSpec> = {
  QUEUED: { label: 'Queued', tone: 'amb' },
  SENDING: { label: 'Sending', tone: 'blu' },
  SENT: { label: 'Sent', tone: 'grn' },
  FAILED: { label: 'Failed', tone: 'red' },
  SKIPPED: { label: 'No address', tone: 'gry' },
};

/** Prototype: st() — unknown statuses fall back to a grey chip of their own name. */
/**
 * Where a material that QS approved for purchase has got to, for procurement.
 *
 *   PENDING        nothing ordered yet
 *   ON_ENQUIRY     out to vendors on an enquiry, no PO yet
 *   PART_ORDERED   some of it is on a PO, the rest still to order
 *   PO_COMPLETE    all of it is on a PO; nothing received yet
 *   PART_DELIVERED some of it has been received
 *   DELIVERED      all of it has been received
 *   QUERY          procurement asked QS a question; waiting for the answer
 *   PROC_REJECTED  procurement sent it back to QS as not to be bought
 */
export const MATERIAL_STATUSES = [
  'PENDING',
  'ON_ENQUIRY',
  'PART_ORDERED',
  'PO_COMPLETE',
  'PART_DELIVERED',
  'DELIVERED',
  'QUERY',
  'PROC_REJECTED',
] as const;
export type MaterialStatus = (typeof MATERIAL_STATUSES)[number];

export const MATERIAL_ST: Record<MaterialStatus, ChipSpec> = {
  PENDING: { label: 'Pending', tone: 'amb' },
  ON_ENQUIRY: { label: 'On enquiry', tone: 'pur' },
  PART_ORDERED: { label: 'Part ordered', tone: 'blu' },
  PO_COMPLETE: { label: 'PO complete', tone: 'ac' },
  PART_DELIVERED: { label: 'Part delivered', tone: 'blu' },
  DELIVERED: { label: 'Delivered', tone: 'grn' },
  QUERY: { label: 'Query raised', tone: 'red' },
  PROC_REJECTED: { label: 'Rejected — with QS', tone: 'gry' },
};

/**
 * The one rule both lists use. Quantities are the line's: what QS approved to buy, what
 * is on live POs, what has been received against them, and what is out on an enquiry.
 */
export function materialStatusOf(q: {
  hold: string | null | undefined;
  toBuy: number;
  onPo: number;
  received: number;
  onEnquiry: number;
}): MaterialStatus {
  if (q.hold === 'QUERY') return 'QUERY';
  if (q.hold === 'REJECT') return 'PROC_REJECTED';
  const eps = 1e-9;
  if (q.toBuy > 0 && q.received + eps >= q.toBuy) return 'DELIVERED';
  if (q.received > eps) return 'PART_DELIVERED';
  if (q.toBuy > 0 && q.onPo + eps >= q.toBuy) return 'PO_COMPLETE';
  if (q.onPo > eps) return 'PART_ORDERED';
  if (q.onEnquiry > eps) return 'ON_ENQUIRY';
  return 'PENDING';
}

/**
 * An MR's status chip. One waiting for its first approval on a corporate purchase or IT
 * assets project is with Operations or the IT Manager, not the PM.
 */
export const mrChipFor = (status: string, projectCode?: string | null, track?: string | null): ChipSpec => {
  const dept = status === 'PM_PENDING' ? firstApproverForProjectCode(projectCode) : null;
  if (dept) return { label: `With ${dept.approver}`, tone: 'amb' };
  // LAB OF FUTURE's MRs are checked by the Quantity Verifier, not QS.
  if (status === 'QS_PENDING' && track === 'LOF') return { label: 'With Quantity Verifier', tone: 'blu' };
  return chipFor(MR_ST, status);
};

/** A PO's chip; LAB OF FUTURE's are validated by the Quantity Verifier, not QS. */
export const poChipFor = (status: string, track?: string | null): ChipSpec =>
  status === 'QS_VALIDATION' && track === 'LOF'
    ? { label: 'With Quantity Verifier for validation', tone: 'amb' }
    : chipFor(PO_ST, status);

export const chipFor = <T extends string>(
  map: Record<string, ChipSpec>,
  status: T,
): ChipSpec => map[status] ?? { label: status, tone: 'gry' };

// ---------------------------------------------------------------------------
// Legal transitions (§6). Services reject anything not listed with 409.
// ---------------------------------------------------------------------------

export const MR_TRANSITIONS: Record<MrStatus, readonly MrStatus[]> = {
  DRAFT: ['PM_PENDING'],
  // The Project Manager checks it first, then the Quantity Surveyor.
  PM_PENDING: ['QS_PENDING', 'SENT_BACK', 'REJECTED'],
  QS_PENDING: ['APPROVED', 'PROC_REVIEW', 'SENT_BACK', 'REJECTED'],
  SENT_BACK: ['PM_PENDING'],
  REJECTED: [],
  APPROVED: ['CLOSED'],
  CLOSED: [],
  // Project petty cash: no PO - procurement approves, then the site posts the GRN.
  PROC_REVIEW: ['GRN_PENDING', 'QS_PENDING', 'REJECTED'],
  GRN_PENDING: ['GRN_POSTED'],
  GRN_POSTED: [],
};

/**
 * A PO is checked three times before the vendor ever sees it: the Procurement
 * Manager approves it, QS validates that it really carries what QS asked for,
 * and management gives the final word.
 */
export const PO_TRANSITIONS: Record<PoStatus, readonly PoStatus[]> = {
  // A LAB OF FUTURE PO goes from procurement straight to QS validation.
  DRAFT: ['PENDING_APPROVAL', 'QS_VALIDATION', 'CANCELLED'],
  PENDING_APPROVAL: ['QS_VALIDATION', 'IT_VALIDATION', 'REJECTED', 'CANCELLED'],
  QS_VALIDATION: ['MGMT_APPROVAL', 'REJECTED', 'CANCELLED'],
  IT_VALIDATION: ['MGMT_APPROVAL', 'REJECTED', 'CANCELLED'],
  MGMT_APPROVAL: ['APPROVED', 'REJECTED', 'CANCELLED'],
  // APPROVED -> PENDING_APPROVAL is a revision (rev + 1).
  APPROVED: ['PARTIAL', 'RECEIVED', 'PENDING_APPROVAL', 'QS_VALIDATION', 'CANCELLED'],
  PARTIAL: ['RECEIVED', 'APPROVED', 'PENDING_APPROVAL', 'QS_VALIDATION'],
  RECEIVED: ['PARTIAL'],
  REJECTED: ['PENDING_APPROVAL', 'QS_VALIDATION', 'DRAFT', 'CANCELLED'],
  CANCELLED: [],
};

export const RFQ_TRANSITIONS: Record<RfqStatus, readonly RfqStatus[]> = {
  OPEN: ['AWARDED', 'CLOSED'],
  AWARDED: [],
  CLOSED: [],
};

export const RFQ_VENDOR_TRANSITIONS: Record<
  RfqVendorStatus,
  readonly RfqVendorStatus[]
> = {
  INVITED: ['ACCEPTED', 'DECLINED'],
  ACCEPTED: ['QUOTED', 'DECLINED'],
  QUOTED: ['QUOTED'],
  DECLINED: [],
};

export const ISSUE_TRANSITIONS: Record<IssueStatus, readonly IssueStatus[]> = {
  ISSUED: ['ACCEPTED'],
  ACCEPTED: [],
};

export const VENDOR_DOC_TRANSITIONS: Record<
  VendorDocStatus,
  readonly VendorDocStatus[]
> = {
  SUBMITTED: ['VERIFIED', 'REJECTED'],
  VERIFIED: [],
  REJECTED: [],
};

export const canTransition = <T extends string>(
  table: Record<string, readonly string[]>,
  from: T,
  to: T,
): boolean => (table[from] ?? []).includes(to);
