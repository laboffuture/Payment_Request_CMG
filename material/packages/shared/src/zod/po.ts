import { z } from 'zod';
import { isoDate, money, objectId, percent, qty } from './common.js';
import {
  CURRENCIES,
  DELIVER_TO,
  PO_DISCOUNT,
  PO_EXTRA_CHARGES,
  PO_PAYMENT_MODES,
  PO_ROUND_OFF,
  TAX_MODES,
  VENDOR_DOC_TYPES,
} from '../enums.js';
import { MSG } from '../messages.js';

/**
 * Purchase orders.
 * Prototype origin: savePOCore(), A.savePO, A.poApprove, A.poReject,
 * A.poCancel, A.poRevise, A.poAck.
 */

/**
 * One row of the wizard's "On this PO" table: an MR line, how much of it, and
 * the rate/tax for its item. Lines are grouped into one `poLine` per
 * item+rate+tax, with a `poAlloc` per row (§5).
 */
export const poRowInput = z.object({
  mrLineId: objectId,
  qty: qty,
  rate: money,
  gstPct: percent.default(0),
  /** what procurement writes for the vendor — printed on the PO in place of the item name */
  description: z.string().trim().max(5000).optional().default(''),
});
export type PoRowInput = z.infer<typeof poRowInput>;

/**
 * A line of work procurement adds to a sub-contractor PO (SUB-...) alone: typed out, with no
 * MR and no item-master entry. It is priced, printed and approved with the PO; it is not
 * received through a GRN (there is no item to stock).
 */
export const poWorkLineInput = z.object({
  /** the item's name: saved in the item master (Sub-Contract), or matched to the one already there */
  name: z.string().trim().min(1, 'Give the item name of each added line').max(160, 'Keep the item name under 160 characters'),
  /** optional details printed under the name on this PO */
  description: z.string().trim().max(2000).optional().default(''),
  unit: z.string().trim().min(1, 'Give the unit of each added line').max(20),
  qty: qty.refine((v) => v > 0, { message: 'Give the quantity of each added line' }),
  rate: money.refine((v) => v > 0, { message: 'Give the rate of each added line' }),
  gstPct: percent.default(0),
});
export type PoWorkLineInput = z.infer<typeof poWorkLineInput>;

/**
 * One extra charge on a PO: its amount, and the tax on it as entered by procurement.
 * Round-off may be negative and carries no tax; a Discount is a minus amount and carries no
 * tax; every other charge is an amount above zero.
 */
export const poChargeInput = z
  .object({
    type: z.enum(PO_EXTRA_CHARGES),
    amount: z.number().finite().min(-10_000_000).max(10_000_000),
    tax: z.number().finite().min(0, 'The tax on a charge cannot be negative').max(10_000_000).optional().default(0),
  })
  .refine((c) => c.type !== PO_ROUND_OFF || !c.tax, { message: 'Round-off carries no tax' })
  .refine((c) => c.type !== PO_DISCOUNT || !c.tax, { message: 'A discount carries no tax' })
  .refine((c) => c.type !== PO_DISCOUNT || c.amount < 0, { message: 'A discount is taken off the total' })
  .refine((c) => c.amount !== 0, { message: 'Enter an amount for the charge, or remove it' })
  .refine((c) => c.type === PO_ROUND_OFF || c.type === PO_DISCOUNT || c.amount > 0, {
    message: 'A charge is an amount above zero (only Round-off can be negative)',
  });

export const upsertPoInput = z.object({
  vendorId: objectId,
  companyId: objectId,
  deliverTo: z.enum(DELIVER_TO).default('STORE'),
  deliveryDate: isoDate.or(z.literal('')).optional().default(''),
  /** printed on the PO; empty = main store / the site, and the company's address */
  deliveryAddress: z.string().trim().max(500).optional().default(''),
  billingAddress: z.string().trim().max(500).optional().default(''),
  terms: z.string().trim().max(200).optional().default(''),
  notes: z.string().trim().max(4000).optional().default(''),
  /** terms & conditions for this order; empty = the company's standard PO terms */
  conditions: z.string().trim().max(8000).optional().default(''),
  /** Credit or Bank; empty on a PO saved before it was asked */
  paymentMode: z.enum(PO_PAYMENT_MODES).or(z.literal('')).optional().default(''),
  /** the vendor's credit period, on a Credit PO */
  creditDays: z.number().int().min(0).max(365).nullable().optional().default(null),
  /** an advance on a purchase order, as % of the order; null = none */
  advancePct: z.number().int().min(1).max(100).nullable().optional().default(null),
  /** within how many days the advance is paid */
  advanceDays: z.number().int().min(1).max(365).nullable().optional().default(null),
  taxMode: z.enum(TAX_MODES).default('VAT'),
  /** the currency the order is placed in — the company's is the default */
  currency: z.enum(CURRENCIES).optional(),
  /** why this vendor without an enquiry */
  reason: z.string().trim().max(200).optional().default(''),
  rows: z.array(poRowInput).min(1, MSG.poNoLines),
  /** work lines added by procurement - a sub-contractor PO only */
  workLines: z.array(poWorkLineInput).max(50).optional().default([]),
  /** optional extra charges; each kind at most once */
  charges: z
    .array(poChargeInput)
    .max(PO_EXTRA_CHARGES.length)
    .optional()
    .default([])
    .refine((list) => new Set(list.map((c) => c.type)).size === list.length, {
      message: 'Each extra charge can be added once',
    }),
  /** true = submit for approval, false = save as a draft */
  submit: z.boolean().default(false),
  rv: z.number().int().min(0).optional(),
});
export type UpsertPoInput = z.infer<typeof upsertPoInput>;

/** A revision keeps the vendor but needs a reason (§6). */
export const revisePoInput = upsertPoInput.extend({
  revisionReason: z.string().trim().min(1, MSG.poRevisionReason).max(500),
});
export type RevisePoInput = z.infer<typeof revisePoInput>;

export const poCommentInput = z.object({
  comment: z.string().trim().max(2000).optional().default(''),
  rv: z.number().int().min(0).optional(),
});
export type PoCommentInput = z.infer<typeof poCommentInput>;

/** Rejecting needs a reason. */
export const poRejectInput = z.object({
  comment: z.string().trim().min(1, MSG.docRejectReason).max(2000),
  rv: z.number().int().min(0).optional(),
});
export type PoRejectInput = z.infer<typeof poRejectInput>;

/** Why procurement is cancelling the PO - asked every time, kept on the PO and its history. */
export const poCancelInput = z.object({
  reason: z.string().trim().min(3, 'Give the reason for cancelling this PO').max(500),
});
export type PoCancelInput = z.infer<typeof poCancelInput>;

/** Procurement's "Payment done" tick on an approved PO (false takes it off again). */
export const poPaymentInput = z.object({ paid: z.boolean() });
export type PoPaymentInput = z.infer<typeof poPaymentInput>;

/**
 * QS's validation answer: "is everything you specified on this PO?"
 * A "no" has to say what is missing, because procurement is the one who has to
 * put it right.
 */
export const poValidateInput = z
  .object({
    ok: z.boolean(),
    remark: z.string().trim().max(2000).optional().default(''),
    rv: z.number().int().min(0).optional(),
  })
  .refine((v) => v.ok || v.remark.length > 0, {
    message: MSG.poValidationRemark,
    path: ['remark'],
  });
export type PoValidateInput = z.infer<typeof poValidateInput>;

export const PO_LIST_TABS = [
  '',
  'DRAFT',
  'PENDING_APPROVAL',
  'QS_VALIDATION',
  'IT_VALIDATION',
  'MGMT_APPROVAL',
  'APPROVED',
  'PARTIAL',
  'RECEIVED',
  'REJECTED',
  'CANCELLED',
] as const;

export const poListQuery = z.object({
  status: z.enum(PO_LIST_TABS).optional().default(''),
  projectId: objectId.or(z.literal('')).optional().default(''),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type PoListQuery = z.infer<typeof poListQuery>;

// ---------------------------------------------------------------------------
// Vendor documents (invoices and delivery orders)
// ---------------------------------------------------------------------------

/** Multipart, so the fields arrive as strings. */
export const vendorDocInput = z.object({
  poId: objectId,
  docType: z.enum(VENDOR_DOC_TYPES),
  docNo: z.string().trim().min(1, MSG.docNoRequired).max(60),
  docDate: isoDate.or(z.literal('')).optional().default(''),
  amount: z.coerce.number().min(0).default(0),
});
export type VendorDocInput = z.infer<typeof vendorDocInput>;

export const rejectDocInput = z.object({
  remark: z.string().trim().min(1, MSG.docRejectReason).max(500),
});
export type RejectDocInput = z.infer<typeof rejectDocInput>;

export const DOC_LIST_TABS = ['SUBMITTED', 'VERIFIED', 'REJECTED', ''] as const;

export const docListQuery = z.object({
  status: z.enum(DOC_LIST_TABS).optional().default('SUBMITTED'),
});
export type DocListQuery = z.infer<typeof docListQuery>;

/**
 * Asking the system which vendor to use for a set of items. The rows are the
 * ones already picked from the pool, so the answer is about this order rather
 * than about vendors in general.
 */
export const poRecommendQuery = z.object({
  rows: z
    .array(z.object({ itemId: objectId, qty: qty }))
    .min(1),
});
export type PoRecommendQuery = z.infer<typeof poRecommendQuery>;
