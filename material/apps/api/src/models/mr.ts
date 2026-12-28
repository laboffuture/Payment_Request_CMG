import { Schema, Types } from 'mongoose';
import {
  DELIVER_TO,
  MR_LINE_STATUSES,
  MR_STATUSES,
  NEW_ITEM_STATUSES,
  PROC_HOLDS,
  REQUEST_TYPES,
  type MrLineStatus,
  type MrStatus,
  type NewItemStatus,
  type ProcHold,
  type RequestType,
  type DeliverTo,
} from '@cm/shared';
import {
  defineModel,
  fileSchema,
  baseOptions,
  optionalRefTo,
  qtyField,
  refTo,
  type StoredFileDoc,
  type Timestamped,
} from './base.js';

/**
 * Material requests.
 * `no` is empty until the first submit — plan decision (d)(22), which keeps the
 * per-project counter gap-free.
 */
export interface IMr extends Timestamped {
  no: string;
  projectId: Types.ObjectId;
  /** 'LOF' once submitted on a LAB OF FUTURE project; '' is the CMG flow */
  track: string;
  /** YYYY-MM-DD */
  requiredDate: string;
  remarks: string;
  /** material, tools or services - the same process for each */
  requestType: RequestType;
  /** the site engineer's choice: deliver to the site or into the store ('' = not asked) */
  deliverTo: DeliverTo | '';
  status: MrStatus;
  createdBy: Types.ObjectId;
  submittedAt: Date | null;
  lastComment: string;
  qsBy: Types.ObjectId | null;
  qsAt: Date | null;
  /** the Project Manager who let it through to QS */
  pmBy: Types.ObjectId | null;
  pmAt: Date | null;
  /** who left the last comment, so the UI can name them and their role */
  lastCommentBy: Types.ObjectId | null;
  lastCommentRole: string;
  /**
   * Optional bill of quantities. A BOQ normally arrives as several sheets, so
   * this is a list; each file is keyed by its own storage id.
   */
  boqFiles: StoredFileDoc[];
  /** the single file the first version of this feature stored — read only */
  boq: StoredFileDoc | null;
  closedAt: Date | null;
  /** the MR whose queried items QS moved to this one, while approving the rest there */
  splitFrom: string;
  /** project petty cash: procurement's review (no PO is raised) */
  procReviewBy: Types.ObjectId | null;
  procReviewAt: Date | null;
  /** project petty cash: the GRN the site engineer posts for what was bought */
  pettyGrn: {
    no: string;
    billNo: string;
    remark: string;
    by: Types.ObjectId | null;
    at: Date | null;
    files: StoredFileDoc[];
  } | null;
}

/** The GRN a site engineer posts for a project petty cash request. */
const pettyGrnSchema = new Schema(
  {
    no: { type: String, default: '' },
    billNo: { type: String, default: '' },
    remark: { type: String, default: '' },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    at: { type: Date, default: null },
    files: { type: [fileSchema], default: [] },
  },
  { _id: false },
);

const mrSchema = new Schema<IMr>(
  {
    // Indexed below with a partial filter, since drafts share the empty string.
    no: { type: String, default: '', trim: true },
    projectId: refTo('Project'),
    track: { type: String, default: '', index: true },
    // A draft may be saved before the date is chosen; submitting requires it (mr.service).
    requiredDate: { type: String, default: '' },
    remarks: { type: String, default: '' },
    requestType: { type: String, enum: REQUEST_TYPES, default: 'MATERIAL', index: true },
    deliverTo: { type: String, enum: [...DELIVER_TO, ''], default: '' },
    status: {
      type: String,
      enum: MR_STATUSES,
      default: 'DRAFT',
      required: true,
      index: true,
    },
    createdBy: refTo('User'),
    submittedAt: { type: Date, default: null },
    lastComment: { type: String, default: '' },
    qsBy: optionalRefTo('User'),
    qsAt: { type: Date, default: null },
    pmBy: optionalRefTo('User'),
    pmAt: { type: Date, default: null },
    lastCommentBy: optionalRefTo('User'),
    lastCommentRole: { type: String, default: '' },
    boqFiles: { type: [fileSchema], default: [] },
    boq: { type: fileSchema, default: null },
    closedAt: { type: Date, default: null },
    splitFrom: { type: String, default: '' },
    procReviewBy: optionalRefTo('User'),
    procReviewAt: { type: Date, default: null },
    pettyGrn: { type: pettyGrnSchema, default: null },
  },
  baseOptions(),
);

// A number is unique once allocated; drafts (no === '') are exempt.
mrSchema.index(
  { no: 1 },
  { unique: true, partialFilterExpression: { no: { $gt: '' } } },
);
// The two list queries: "my MRs, newest first" and "the QS queue by due date".
mrSchema.index({ createdBy: 1, createdAt: -1 });
mrSchema.index({ status: 1, requiredDate: 1 });
mrSchema.index({ projectId: 1, status: 1 });

export const Mr = defineModel<IMr>('Mr', mrSchema);

/**
 * MR lines live in their own collection so PO allocations, RFQ allocations,
 * issue lines and GRN lines can all point at a stable id (§5).
 */
export interface IMrLine extends Timestamped {
  mrId: Types.ObjectId;
  sn: number;
  /** null while a new item is still waiting for QS */
  itemId: Types.ObjectId | null;
  newItemName: string;
  newUnit: string;
  newCategory: string;
  newSpec: string;
  newStatus: NewItemStatus;
  qty: number;
  /** what is wanted, in the engineer's words — required on submit */
  description: string;
  /** free text: "2400 × 1200 × 12.5 mm", "M20", "6 m lengths" … */
  measurement: string;
  /** the unit this line is ordered in; blank falls back to the item's unit */
  unit: string;
  /**
   * What the site engineer asked for before any approver touched it. Kept so
   * the change a PM or QS made stays visible to everyone.
   */
  requestedQty: number;
  requestedMeasurement: string;
  requestedUnit: string;
  /** the site engineer's own description, kept once QS or the material admin corrects it */
  requestedDescription: string;
  /** sub-contract work: the rate the site puts on it, per unit */
  rate: number;
  boqRef: string;
  remarks: string;
  /** null until QS splits the line */
  storeQty: number | null;
  poQty: number | null;
  qsRemark: string;
  /** QS's question about this item, sent back to the site engineer; cleared on resubmit */
  qsQuery: string;
  qsQueryBy: Types.ObjectId | null;
  qsQueryAt: Date | null;
  lineStatus: MrLineStatus;
  /** procurement sent the line back to QS from Consolidate MRs; NONE = with procurement */
  procHold: ProcHold;
  procRemark: string;
  procBy: Types.ObjectId | null;
  procAt: Date | null;
  /** what procurement attached to its query / rejection - a photo, a quotation, a drawing */
  procFiles: StoredFileDoc[];
  /** QS's last answer to procurement, shown to procurement beside the line */
  qsReply: string;
  /** what QS attached to that answer */
  qsReplyFiles: StoredFileDoc[];
  qsReplyBy: Types.ObjectId | null;
  qsReplyAt: Date | null;
  /** project petty cash: the quantity received on the site engineer's GRN */
  grnQty: number | null;
}

const mrLineSchema = new Schema<IMrLine>(
  {
    mrId: refTo('Mr'),
    sn: { type: Number, required: true },
    itemId: optionalRefTo('Item'),
    newItemName: { type: String, default: '' },
    newUnit: { type: String, default: '' },
    newCategory: { type: String, default: '' },
    newSpec: { type: String, default: '' },
    newStatus: { type: String, enum: NEW_ITEM_STATUSES, default: 'NONE', index: true },
    qty: qtyField(),
    description: { type: String, default: '', maxlength: 5000 },
    measurement: { type: String, default: '', maxlength: 120 },
    unit: { type: String, default: '' },
    requestedQty: qtyField(false),
    requestedMeasurement: { type: String, default: '' },
    requestedUnit: { type: String, default: '' },
    requestedDescription: { type: String, default: '' },
    rate: { type: Number, default: 0 },
    boqRef: { type: String, default: '', maxlength: 30 },
    remarks: { type: String, default: '', maxlength: 250 },
    storeQty: { type: Number, default: null, min: 0 },
    poQty: { type: Number, default: null, min: 0 },
    qsRemark: { type: String, default: '' },
    qsQuery: { type: String, default: '' },
    qsQueryBy: optionalRefTo('User'),
    qsQueryAt: { type: Date, default: null },
    procHold: { type: String, enum: PROC_HOLDS, default: 'NONE', index: true },
    procRemark: { type: String, default: '' },
    procBy: optionalRefTo('User'),
    procAt: { type: Date, default: null },
    procFiles: { type: [fileSchema], default: [] },
    qsReply: { type: String, default: '' },
    qsReplyFiles: { type: [fileSchema], default: [] },
    qsReplyBy: optionalRefTo('User'),
    qsReplyAt: { type: Date, default: null },
    grnQty: { type: Number, default: null, min: 0 },
    lineStatus: {
      type: String,
      enum: MR_LINE_STATUSES,
      default: 'ACTIVE',
      index: true,
    },
  },
  baseOptions(),
);

mrLineSchema.index({ mrId: 1, sn: 1 });
// The pool and the issue queue both scan approved lines by item.
mrLineSchema.index({ itemId: 1, lineStatus: 1 });

export const MrLine = defineModel<IMrLine>('MrLine', mrLineSchema);
