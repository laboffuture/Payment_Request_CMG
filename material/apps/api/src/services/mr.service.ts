import { Types, type ClientSession } from 'mongoose';
import { lineCalc, mrNoFor, num, shouldCloseMr, stock } from '@cm/calc';
import {
  MAX_BOQ_FILES,
  MR_HANDOVER_ACTION,
  qsLabelForTrack,
  qsRoleForTrack,
  earliestRequiredDateFor,
  isBuyer,
  isPettyCash,
  takesTypedWork,
  asksDeliverTo,
  type DeliverTo,
  skipsQs,
  MSG,
  type MapNewItemInput,
  type MrCommentInput,
  type MrLineDropInput,
  type MrLineQueryInput,
  type MrDetailDto,
  type MrDto,
  type MrLineDetailDto,
  type MrLineDto,
  type MrListQuery,
  type LinkedPoDto,
  type BoqFileDto,
  type MrPrintDto,
  type PmApproveInput,
  type QsApproveInput,
  type TrailRowDto,
  type UpsertMrInput,
  type MrTrack,
} from '@cm/shared';
import { inTransaction } from '../db.js';
import { AUDIT, writeAudit } from '../lib/audit.js';
import { nextItemCode, nextMrNo } from '../lib/counters.js';
import { badRequest, conflict, forbidden, notFound, stale } from '../lib/errors.js';
import { emit } from '../lib/notify.js';
import { bumpSyncStamp } from '../lib/sync.js';
import { buildLookups, companyFor, today, trailFor, type Lookups } from '../lib/lookups.js';
import { loadWorld } from '../lib/world.js';
import { enqueueEmails } from '../jobs/queues.js';
import { deleteFile, signedUrlFor, uploadBoq } from '../lib/files.js';
import { knownUnit } from './unit.service.js';
import { Item, Project } from '../models/masters.js';
import { toolsProjectId } from '../lib/toolsProject.js';
import { firstApproverOf, firstApproverProjects, type FirstApprovers } from '../lib/firstApprover.js';
import { canPostPettyGrn } from './petty.service.js';
import { Mr, MrLine } from '../models/mr.js';
import { Issue, IssueLine, StockLedger } from '../models/stock.js';
import { AuditLog, EmailOutbox, Notification } from '../models/system.js';
import { Po, PoAlloc } from '../models/po.js';
import { Rfq, RfqLine } from '../models/rfq.js';
import { canSeeProject, projectScopeOf, type Actor } from '../middleware/auth.js';
import { LOF, actsAsQs, assertQsOf, assertTrack, qsQueueFilter, trackFilter, trackOfProject, worksLof } from '../lib/track.js';
import { toCompanyDto } from './masters.service.js';

/**
 * Material requests — the site form, the QS queue and the split approval.
 * Prototype origin: VIEWS.mrs / mrview / approvals, A.saveMR, A.qsApprove,
 * A.sendBack, A.rejectMR, A.approveNew, A.mapNew, A.rejectNew, refreshMR.
 */

const oid = (v: string) => new Types.ObjectId(v);

// ---------------------------------------------------------------------------
// Serializers
// ---------------------------------------------------------------------------


function lineName(line: Record<string, any>, lookups: Lookups): string {
  const item = line.itemId ? lookups.item(line.itemId) : null;
  return item ? item.name : line.newItemName || '—';
}

/**
 * The unit the line is ordered in. The site engineer may pick one that differs
 * from the item master's own (steel bought by the length, not by weight), and
 * an approver may change it again — so an explicit unit always wins.
 */
function lineUnit(line: Record<string, any>, lookups: Lookups): string {
  if (line.unit) return line.unit;
  const item = line.itemId ? lookups.item(line.itemId) : null;
  return item ? item.unit : line.newUnit || '';
}

/** The site engineer's description, when QS or the material admin has since corrected it; '' otherwise. */
function correctedFrom(line: Record<string, any>): string {
  const was = line.requestedDescription ?? '';
  return was && was !== (line.description ?? '') ? was : '';
}

/**
 * True once a PM or QS has altered the quantity, the measurement, the unit or (QS and the
 * material admin) the description. requestedQty is only filled on submit, so a draft never
 * counts as changed.
 */
function approverChanged(line: Record<string, any>): boolean {
  if (line.requestedQty === null || line.requestedQty === undefined) return false;
  return (
    !!correctedFrom(line) ||
    num(line.qty) !== num(line.requestedQty) ||
    (line.measurement ?? '') !== (line.requestedMeasurement ?? '') ||
    (line.unit ?? '') !== (line.requestedUnit ?? '')
  );
}

export function toMrLineDto(line: Record<string, any>, lookups: Lookups): MrLineDto {
  const item = line.itemId ? lookups.item(line.itemId) : null;
  return {
    id: String(line._id),
    sn: line.sn,
    itemId: line.itemId ? String(line.itemId) : null,
    itemCode: item?.code ?? null,
    name: lineName(line, lookups),
    brand: item?.brand ?? '',
    unit: lineUnit(line, lookups),
    category: item?.category ?? line.newCategory ?? '',
    newStatus: line.newStatus ?? 'NONE',
    newItemName: line.newItemName ?? '',
    newUnit: line.newUnit ?? '',
    newCategory: line.newCategory ?? '',
    newSpec: line.newSpec ?? '',
    qty: num(line.qty),
    description: line.description ?? '',
    measurement: line.measurement ?? '',
    requestedQty: num(line.requestedQty ?? line.qty),
    requestedMeasurement: line.requestedMeasurement ?? line.measurement ?? '',
    requestedUnit: line.requestedUnit ?? '',
    requestedDescription: correctedFrom(line),
    // What the site engineer sees at a glance: "an approver touched this line".
    changed: approverChanged(line),
    boqRef: line.boqRef ?? '',
    remarks: line.remarks ?? '',
    rate: num(line.rate ?? 0),
    storeQty: line.storeQty ?? null,
    poQty: line.poQty ?? null,
    qsRemark: line.qsRemark ?? '',
    qsQuery: line.qsQuery ?? '',
    lineStatus: line.lineStatus,
  };
}

/**
 * The BOQ files on an MR. Folds in the single file the first version of the
 * feature stored, so an MR raised before the change keeps its attachment.
 */
function boqFilesOf(mr: Record<string, any>): Record<string, any>[] {
  const files = (mr.boqFiles ?? []) as Record<string, any>[];
  if (files.length) return files;
  return mr.boq ? [mr.boq] : [];
}

export function toMrDto(
  mr: Record<string, any>,
  lookups: Lookups,
  counts: { lines: number; newItems: number },
): MrDto {
  const project = String(mr.projectId);
  const overdue =
    (mr.status === 'APPROVED' ||
      mr.status === 'PROC_REVIEW' ||
      mr.status === 'GRN_PENDING' ||
      mr.status === 'QS_PENDING' ||
      mr.status === 'PM_PENDING') &&
    mr.requiredDate < today();

  return {
    id: String(mr._id),
    rv: mr.rv ?? 0,
    createdAt: mr.createdAt.toISOString(),
    updatedAt: mr.updatedAt.toISOString(),
    no: mr.no ?? '',
    projectId: project,
    projectCode: lookups.projectCode(project),
    projectName: lookups.projectName(project),
    requiredDate: mr.requiredDate,
    remarks: mr.remarks ?? '',
    requestType: mr.requestType ?? 'MATERIAL',
    deliverTo: mr.deliverTo ?? '',
    track: (mr.track ?? '') as MrTrack,
    status: mr.status,
    createdBy: String(mr.createdBy),
    createdByName: lookups.userName(mr.createdBy),
    submittedAt: mr.submittedAt ? mr.submittedAt.toISOString() : null,
    lastComment: mr.lastComment ?? '',
    qsBy: mr.qsBy ? String(mr.qsBy) : null,
    qsByName: mr.qsBy ? lookups.userName(mr.qsBy) : null,
    qsAt: mr.qsAt ? mr.qsAt.toISOString() : null,
    pmBy: mr.pmBy ? String(mr.pmBy) : null,
    pmByName: mr.pmBy ? lookups.userName(mr.pmBy) : null,
    pmAt: mr.pmAt ? mr.pmAt.toISOString() : null,
    lastCommentByName: mr.lastCommentBy ? lookups.userName(mr.lastCommentBy) : '',
    lastCommentRole: mr.lastCommentRole ?? '',
    splitFrom: mr.splitFrom ?? '',
    boqFileCount: boqFilesOf(mr).length,
    closedAt: mr.closedAt ? mr.closedAt.toISOString() : null,
    lineCount: counts.lines,
    newItemCount: counts.newItems,
    overdue,
  };
}

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

/**
 * §3: a site user sees only their own MRs; everyone else sees every submitted
 * MR. Drafts belong to their author alone.
 */
function listFilterFor(
  actor: Actor,
  query: MrListQuery,
  firstApprovers: FirstApprovers,
  queried: Types.ObjectId[] = [],
): Record<string, unknown> {
  const filter: Record<string, unknown> = {};

  if (actor.role === 'SITE') {
    filter.createdBy = oid(actor.id);
  } else if (actor.role === 'PM' || actor.role === 'ADMIN') {
    // A Project Manager and the material administrator raise requests too: every submitted
    // MR, and their own drafts.
    filter.$or = [{ status: { $ne: 'DRAFT' } }, { createdBy: oid(actor.id) }];
  } else {
    filter.status = { $ne: 'DRAFT' };
  }

  if (query.queue === 'pm') {
    filter.status = 'PM_PENDING';
    delete filter.createdBy;
  } else if (query.queue === 'qs') {
    filter.status = 'QS_PENDING';
    delete filter.createdBy;
    // QS works TOP ROCK GLOBAL's MRs, the Quantity Verifier LAB OF FUTURE's.
    Object.assign(filter, qsQueueFilter(actor));
  } else if (query.queue === 'petty') {
    // Procurement: petty cash to review. A site engineer: their own, waiting for a GRN.
    filter.status = actor.role === 'SITE' ? 'GRN_PENDING' : 'PROC_REVIEW';
  } else if (query.status === 'QUERIED') {
    // Open MRs with a query waiting on an item; a closed or rejected one has nothing to answer.
    filter.status = { $nin: ['DRAFT', 'CLOSED', 'REJECTED'] };
    filter._id = { $in: queried };
  } else if (query.status) {
    filter.status = query.status;
    if (query.status === 'DRAFT') filter.createdBy = oid(actor.id);
  }
  // A queue or a status tab names the status itself; the PM's draft rule no longer applies.
  if (filter.$or && (query.queue || query.status)) delete filter.$or;

  if (query.projectId) filter.projectId = oid(query.projectId);
  // LAB OF FUTURE's requests only for its own people.
  Object.assign(filter, trackFilter(actor));

  // A project-scoped site engineer or project manager never sees another project's request.
  const scope = projectScopeOf(actor);
  if (scope) filter.projectId = { $in: scope.map(oid) };
  // The Quantity Verifier: LAB OF FUTURE's projects only.
  if (actor.mrProjectIds) {
    filter.$and = [...((filter.$and as unknown[]) ?? []), { projectId: { $in: actor.mrProjectIds.map(oid) } }];
  }

  // The corporate purchase and IT assets projects' MRs wait for Operations and the IT
  // Manager, not in a PM's approvals.
  if (query.queue === 'pm' && actor.role === 'PM' && firstApprovers.size) {
    filter.$and = [{ projectId: { $nin: [...firstApprovers.keys()].map(oid) } }];
  }

  return filter;
}

function assertCanRead(actor: Actor, mr: Record<string, any>): void {
  if (actor.role === 'VENDOR') throw forbidden();
  assertTrack(actor, mr);
  if (mr.status === 'DRAFT' && String(mr.createdBy) !== actor.id) throw forbidden();
  if (!canSeeProject(actor, String(mr.projectId))) throw forbidden();
  if (actor.mrProjectIds && !actor.mrProjectIds.includes(String(mr.projectId))) throw forbidden();
}

/**
 * Where a submitted MR goes: to the Project Manager - or, when he raised it, to QS. A
 * corporate purchase or IT assets MR always waits for Operations or the IT Manager first
 * (status PM_PENDING), whoever raised it.
 */
const submittedStatus = (actor: Actor, deptApproved: boolean): 'PM_PENDING' | 'QS_PENDING' =>
  actor.role === 'PM' && !deptApproved ? 'QS_PENDING' : 'PM_PENDING';

/**
 * The flow a request takes, fixed when it is first submitted: LAB OF FUTURE's own when the
 * project belongs to that company - and then only its people may submit it.
 */
async function submittedTrack(actor: Actor, projectId: unknown, session: ClientSession): Promise<MrTrack> {
  const track = await trackOfProject(projectId, session);
  if (track === LOF && !worksLof(actor)) throw badRequest(MSG.lofRaiser);
  return track;
}

/** Prototype: canEdit — the creator, while the MR is a draft or sent back. */
const canEdit = (actor: Actor, mr: Record<string, any>): boolean =>
  String(mr.createdBy) === actor.id &&
  (mr.status === 'DRAFT' || mr.status === 'SENT_BACK');

/**
 * The material administrator may correct a submitted MR - project, date, items, quantities,
 * anything - until QS has verified it: while it is with the PM, waiting for QS, or sent back.
 * The MR stays where it is in the flow; the change is on its history.
 */
const ADMIN_EDITABLE = ['PM_PENDING', 'QS_PENDING', 'SENT_BACK'];
/** QS may correct any submitted MR, at any stage, the same way - saved in place. */
const canAdminEdit = (actor: Actor, mr: Record<string, any>): boolean =>
  (actor.role === 'ADMIN' && ADMIN_EDITABLE.includes(mr.status)) ||
  (actsAsQs(actor, mr) && mr.status !== 'DRAFT');

/** What is already ordered, on an enquiry or issued against each line - a correction cannot undo it. */
type LineTies = Map<string, { held: number; issued: number }>;
async function lineTiesOf(mrId: unknown): Promise<LineTies> {
  const world = await loadWorld({ includeClosed: true });
  const ties: LineTies = new Map();
  for (const line of world.mrLines.filter((l) => String(l.mrId) === String(mrId))) {
    const c = lineCalc(world, line);
    ties.set(String(line.id), { held: num(c.poAlloc + c.rfqOpen), issued: num(c.issuedGross) });
  }
  return ties;
}

/**
 * The material administrator raises an MR the way a site engineer does: picked from the item
 * master, asked where to deliver, sent to the Project Manager.
 */
const raisesLikeSite = (actor: Actor): boolean => actor.role === 'SITE' || actor.role === 'ADMIN';

/** Where the requester wants it delivered - asked of a site engineer or the administrator. */
const deliverToFrom = (actor: Actor, input: UpsertMrInput): DeliverTo | '' =>
  raisesLikeSite(actor) && asksDeliverTo(input.requestType) ? input.deliverTo || '' : '';

/** QS may close an MR as already purchased while it waits for QS, or once approved and open. */
const canQsClose = (actor: Actor, mr: Record<string, any>): boolean =>
  actsAsQs(actor, mr) && (mr.status === 'QS_PENDING' || mr.status === 'APPROVED');

const canQs = (actor: Actor, mr: Record<string, any>): boolean =>
  actsAsQs(actor, mr) && mr.status === 'QS_PENDING';

/**
 * The first approval, before QS ever sees the request: Operations for the corporate purchase
 * project, the IT Manager for the IT assets project, the Project Manager (of that project,
 * when kept to some) for every other.
 */
const canPm = (actor: Actor, mr: Record<string, any>, firstApprovers: FirstApprovers): boolean => {
  if (mr.status !== 'PM_PENDING') return false;
  const dept = firstApproverOf(mr.projectId, firstApprovers);
  return dept
    ? actor.role === dept.role
    : actor.role === 'PM' && canSeeProject(actor, String(mr.projectId));
};

/** Refuses the first-approval actions to anyone but the approver canPm names. */
async function assertFirstApprover(actor: Actor, mr: Record<string, any>): Promise<void> {
  if (mr.status !== 'PM_PENDING') throw conflict(MSG.mrNotWithPm);
  if (!canPm(actor, mr, await firstApproverProjects())) throw forbidden();
}

/** Who gave the first approval, as the history and notices name them. */
const approverName = (actor: Actor) =>
  actor.role === 'OPS' ? 'Operations' : actor.role === 'IT' ? 'the IT Manager' : 'the Project Manager';
const approverRole = (actor: Actor) =>
  actor.role === 'OPS' ? 'Operations' : actor.role === 'IT' ? 'IT Manager' : 'PM';

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/**
 * MRs with a query open on an item: QS asked the site engineer about it (answered by
 * resubmitting), or procurement asked QS about it from Consolidate MRs (answered by QS).
 */
async function queriedMrIds(): Promise<Types.ObjectId[]> {
  return MrLine.distinct('mrId', {
    $or: [
      { qsQuery: { $nin: ['', null] }, lineStatus: { $ne: 'REJECTED' } },
      { procHold: 'QUERY' },
    ],
  });
}

export async function listMrs(
  actor: Actor,
  query: MrListQuery,
): Promise<{ rows: MrDto[]; total: number }> {
  const filter = listFilterFor(
    actor,
    query,
    await firstApproverProjects(),
    query.status === 'QUERIED' ? await queriedMrIds() : [],
  );
  // Both approval queues are worked by due date; every other list is newest first.
  const sort: Record<string, 1 | -1> =
    query.queue ? { requiredDate: 1 } : { createdAt: -1 };

  const [rows, total, lookups] = await Promise.all([
    Mr.find(filter)
      .sort(sort)
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    Mr.countDocuments(filter),
    buildLookups(),
  ]);

  const ids = rows.map((m) => m._id);
  const [lines, handovers] = await Promise.all([
    MrLine.find({ mrId: { $in: ids } })
      .select('mrId newStatus itemId newItemName description procHold')
      .lean(),
    // When each MR reached whoever has it now, for the Due column.
    AuditLog.aggregate<{ _id: Types.ObjectId; at: Date }>([
      { $match: { docType: 'MR', docId: { $in: ids }, action: { $regex: MR_HANDOVER_ACTION } } },
      { $group: { _id: '$docId', at: { $max: '$at' } } },
    ]),
  ]);
  const stageSince = new Map(handovers.map((h) => [String(h._id), h.at.toISOString()]));
  const procQuery = new Set(
    lines.filter((l) => l.procHold && l.procHold !== 'NONE').map((l) => String(l.mrId)),
  );

  const counts = new Map<string, { lines: number; newItems: number }>();
  // What each MR asks for, so the list can be searched by material.
  const materials = new Map<string, string[]>();
  for (const line of lines) {
    const key = String(line.mrId);
    const item = line.itemId ? lookups.item(line.itemId) : null;
    const words = materials.get(key) ?? [];
    words.push(item?.name ?? line.newItemName ?? '', item?.code ?? '', line.description ?? '');
    materials.set(key, words);
    const entry = counts.get(key) ?? { lines: 0, newItems: 0 };
    entry.lines += 1;
    if (line.newStatus === 'PENDING') entry.newItems += 1;
    counts.set(key, entry);
  }

  return {
    rows: rows.map((m) => ({
      ...toMrDto(m, lookups, counts.get(String(m._id)) ?? { lines: 0, newItems: 0 }),
      materialText: (materials.get(String(m._id)) ?? []).filter(Boolean).join(' '),
      stageSince: stageSince.get(String(m._id)) ?? null,
      procQuery: procQuery.has(String(m._id)),
    })),
    total,
  };
}

export async function getMr(actor: Actor, id: string): Promise<MrDetailDto> {
  const mr = await Mr.findById(id).lean();
  if (!mr) throw notFound();
  assertCanRead(actor, mr);

  const [lines, lookups, world, company] = await Promise.all([
    MrLine.find({ mrId: id }).sort({ sn: 1 }).lean(),
    buildLookups(),
    loadWorld({ includeClosed: true }),
    companyFor(),
  ]);

  const lineDtos: MrLineDetailDto[] = lines.map((line) => {
    const calcLine = world.mrLines.find((l) => l.id === String(line._id));
    const calc = calcLine
      ? lineCalc(world, calcLine)
      : lineCalc(world, {
          id: String(line._id),
          mrId: String(line.mrId),
          sn: line.sn,
          itemId: line.itemId ? String(line.itemId) : null,
          qty: num(line.qty),
          storeQty: line.storeQty,
          poQty: line.poQty,
          lineStatus: line.lineStatus,
        });

    const s = line.itemId ? stock(world, String(line.itemId)) : null;

    const staff = actor.role !== 'SITE' && actor.role !== 'VENDOR';
    const links = (files: Record<string, any>[] | undefined) =>
      (files ?? []).map((f) => ({
        id: f.publicId,
        name: f.name ?? '',
        size: num(f.size),
        url: signedUrlFor(f.publicId),
      }));
    const procurement =
      staff && ((line.procRemark ?? '') || (line.qsReply ?? ''))
        ? {
            procHold: (line.procHold ?? 'NONE') as 'NONE' | 'QUERY' | 'REJECT',
            procRemark: line.procRemark ?? '',
            procByName: line.procBy ? lookups.userName(line.procBy) : '',
            procFiles: links(line.procFiles),
            qsReply: line.qsReply ?? '',
            qsReplyFiles: links(line.qsReplyFiles),
          }
        : {};

    return {
      ...toMrLineDto(line, lookups),
      ...procurement,
      grnQty: line.grnQty ?? null,
      calc: {
        store: calc.store,
        po: calc.po,
        approved: calc.approved,
        cut: calc.cut,
        poAlloc: calc.poAlloc,
        rfqOpen: calc.rfqOpen,
        poolOpen: calc.poolOpen,
        received: calc.received,
        recStore: calc.recStore,
        recSite: calc.recSite,
        issuable: calc.issuable,
        issuedGross: calc.issuedGross,
        issuedNet: calc.issuedNet,
        pendingIssue: calc.pendingIssue,
        accepted: calc.accepted,
        siteAcc: calc.siteAcc,
        balance: calc.balance,
        closed: calc.closed,
      },
      available: s?.available ?? 0,
      onHand: s?.onHand ?? 0,
    };
  });

  const lineIds = lines.map((l) => l._id);
  const [allocs, issues, trail, rfqLines] = await Promise.all([
    PoAlloc.find({ mrLineId: { $in: lineIds } }).select('poId qty').lean(),
    Issue.find({ mrId: id }).select('no status').lean(),
    trailFor('MR', id, lookups),
    RfqLine.find({ 'allocs.mrLineId': { $in: lineIds } }).select('rfqId').lean(),
  ]);

  // Everything procurement, the Procurement Manager and management did with
  // this request — the requester and the PM see the same chain they do.
  const poIds = [...new Set(allocs.map((a) => String(a.poId)))];
  const pos = await Po.find({ _id: { $in: poIds } }).lean();

  const linkedPos: LinkedPoDto[] = pos
    .map((po) => {
      const mine = allocs.filter((a) => String(a.poId) === String(po._id));
      return {
        id: String(po._id),
        no: po.no + (num(po.rev) > 0 ? ` Rev ${po.rev}` : ''),
        status: po.status,
        vendorName: lookups.vendorName(po.vendorId),
        qty: num(mine.reduce((sum, a) => sum + num(a.qty), 0)),
        total: num(po.total),
        raisedByName: lookups.userName(po.createdBy),
        raisedAt: po.createdAt.toISOString(),
        procMgrByName: po.procMgrBy ? lookups.userName(po.procMgrBy) : null,
        procMgrAt: po.procMgrAt ? po.procMgrAt.toISOString() : null,
        qsByName: po.qsBy ? lookups.userName(po.qsBy) : null,
        qsAt: po.qsAt ? po.qsAt.toISOString() : null,
        qsRemark: po.qsRemark ?? '',
        // Before the Procurement Manager passes it on, who will validate is the MR's project's rule.
        validator: (['DRAFT', 'PENDING_APPROVAL', 'REJECTED'].includes(po.status)
          ? skipsQs(lookups.projectCode(mr.projectId))
          : po.validatorRole === 'IT')
          ? ('IT' as const)
          : ('QS' as const),
        approvedByName: po.approvedBy ? lookups.userName(po.approvedBy) : null,
        approvedAt: po.approvedAt ? po.approvedAt.toISOString() : null,
        lastComment: po.lastComment ?? '',
        lastCommentRole: po.lastCommentRole ?? '',
        lastCommentByName: po.lastCommentBy ? lookups.userName(po.lastCommentBy) : '',
      };
    })
    .sort((a, b) => a.raisedAt.localeCompare(b.raisedAt));

  // The enquiry stage, which comes before any PO exists.
  const rfqIds = [...new Set(rfqLines.map((l) => String(l.rfqId)))];
  const rfqs = await Rfq.find({ _id: { $in: rfqIds } })
    .select('no status dueAt')
    .lean();

  // QS follows the request from start to end: the MR's own trail, then its
  // enquiries and POs (raised, checked, approved, received) in one time line.
  let fullTrail: TrailRowDto[] = trail;
  if (actsAsQs(actor, mr) && (rfqs.length || pos.length)) {
    const [rfqTrails, poTrails] = await Promise.all([
      Promise.all(rfqs.map((r) => trailFor('RFQ', String(r._id), lookups))),
      Promise.all(pos.map((p) => trailFor('PO', String(p._id), lookups))),
    ]);
    fullTrail = [
      ...trail.map((row) => ({ ...row, doc: mr.no })),
      ...rfqTrails.flatMap((rows, k) => rows.map((row) => ({ ...row, doc: rfqs[k]!.no }))),
      ...poTrails.flatMap((rows, k) => rows.map((row) => ({ ...row, doc: pos[k]!.no }))),
    ].sort((a, b) => a.at.localeCompare(b.at));
  }

  return {
    ...toMrDto(mr, lookups, {
      lines: lines.length,
      newItems: lines.filter((l) => l.newStatus === 'PENDING').length,
    }),
    lines: lineDtos,
    trail: actor.role === 'VENDOR' ? [] : fullTrail,
    linkedPos,
    linkedRfqs: rfqs.map((r) => ({
      id: String(r._id),
      no: r.no,
      status: r.status,
      dueAt: r.dueAt ? r.dueAt.toISOString() : '',
    })),
    linkedIssues: issues.map((i) => ({
      id: String(i._id),
      no: i.no,
      status: i.status,
    })),
    canEdit: canEdit(actor, mr) || canAdminEdit(actor, mr),
    canQs: canQs(actor, mr),
    canQsClose: canQsClose(actor, mr),
    canPm: canPm(actor, mr, await firstApproverProjects()),
    canProcReview: isBuyer(actor.role) && mr.status === 'PROC_REVIEW',
    canPostGrn: canPostPettyGrn(actor, mr),
    pettyGrn: mr.pettyGrn?.no
      ? {
          no: mr.pettyGrn.no,
          billNo: mr.pettyGrn.billNo ?? '',
          remark: mr.pettyGrn.remark ?? '',
          byName: mr.pettyGrn.by ? lookups.userName(mr.pettyGrn.by) : '',
          at: mr.pettyGrn.at ? new Date(mr.pettyGrn.at).toISOString() : '',
          files: (mr.pettyGrn.files ?? []).map((f: Record<string, any>) => ({
            id: f.publicId,
            name: f.name ?? '',
            size: num(f.size),
            url: signedUrlFor(f.publicId),
          })),
        }
      : null,
    // The requester and both approvers all open the same files.
    boqFiles: boqFilesOf(mr).map(toBoqFileDto),
    companyName: company?.name ?? '',
    companyLegalName: company?.legalName || company?.name || '',
    companyLogoUrl: company?.logo?.url ?? null,
  };
}

/** Prototype: mrDoc(m) — everything the paper MR form needs. */
export async function getMrsForPrint(
  actor: Actor,
  ids: string[],
): Promise<MrPrintDto[]> {
  const mrs = await Mr.find({ _id: { $in: ids.map(oid) } }).lean();
  const lookups = await buildLookups();
  const company = await companyFor();

  const out: MrPrintDto[] = [];
  for (const mr of mrs) {
    assertCanRead(actor, mr);
    const lines = await MrLine.find({ mrId: mr._id }).sort({ sn: 1 }).lean();
    out.push({
      mr: toMrDto(mr, lookups, {
        lines: lines.length,
        newItems: lines.filter((l) => l.newStatus === 'PENDING').length,
      }),
      lines: lines.map((l) => toMrLineDto(l, lookups)),
      company: company ? toCompanyDto(company) : null,
      requestedByName: lookups.userName(mr.createdBy),
      qsName: mr.qsBy ? lookups.userName(mr.qsBy) : null,
      qsAt: mr.qsAt ? mr.qsAt.toISOString() : null,
    });
  }
  // Keep the order the caller asked for.
  return ids
    .map((id) => out.find((row) => row.mr.id === id))
    .filter((row): row is MrPrintDto => !!row);
}

// ---------------------------------------------------------------------------
// Create / update — prototype A.saveMR
// ---------------------------------------------------------------------------

async function validateMrInput(
  actor: Actor,
  input: UpsertMrInput,
  /** when a sent-back MR was submitted before - its 5 days count from then */
  submittedBefore: Date | null = null,
): Promise<void> {
  // A Tools & Assets request is always for the tools project, whatever was sent.
  if (input.requestType === 'TOOLS') {
    const tools = await toolsProjectId();
    if (!tools) throw badRequest('The TRG TOOLS & ASSET project is not set up yet - ask the administrator');
    input.projectId = tools;
  }
  if (!input.projectId) throw badRequest(MSG.mrNoProject);
  if (!canSeeProject(actor, input.projectId)) {
    throw forbidden('You cannot raise a material request for that project');
  }
  const project = await Project.findById(input.projectId).select('_id').lean();
  if (!project) throw badRequest(MSG.mrNoProject);

  if (!input.submit) return;

  // Everything below only applies when the MR is actually being submitted.
  if (!input.requiredDate) throw badRequest(MSG.mrNoDate);
  const earliest = earliestRequiredDateFor(submittedBefore);
  if (input.requiredDate < earliest) throw badRequest(MSG.mrDateTooSoon(earliest));

  const active = input.lines;
  if (!active.length) throw badRequest(MSG.mrNoLines);
  if (active.some((l) => num(l.qty) <= 0)) throw badRequest(MSG.mrQtyRequired);
  // A description is compulsory on submit — a draft may still be a sketch.
  if (active.some((l) => !l.description?.trim())) {
    throw badRequest(MSG.mrDescriptionRequired);
  }
  // So is the B.O.Q reference. An admin correction of an older MR is not held to it.
  if (active.some((l) => !l.boqRef?.trim())) throw badRequest(MSG.mrBoqRefRequired);
  // The site engineer says where a material or tools request is to be delivered.
  if (raisesLikeSite(actor) && asksDeliverTo(input.requestType) && !input.deliverTo) {
    throw badRequest('Choose where it is to be delivered - site or store');
  }

  // The same item may be on an MR more than once — the same glass in two sizes
  // is two lines, each with its own measurement, quantity and description.
}

export async function createMr(actor: Actor, input: UpsertMrInput): Promise<MrDto> {
  await validateMrInput(actor, input);

  const { id, outboxIds } = await inTransaction(async (session) => {
    const mr = await newMrDocument(actor, input, session);
    const outbox = await writeLines(mr, input, actor, session, true);
    await bumpSyncStamp(session);
    return { id: String(mr._id), outboxIds: outbox };
  });

  await enqueueEmails(outboxIds);
  const lookups = await buildLookups();
  const saved = await Mr.findById(id).lean();
  return toMrDto(saved!, lookups, {
    lines: input.lines.length,
    newItems: input.lines.filter((l) => !l.itemId).length,
  });
}

async function newMrDocument(
  actor: Actor,
  input: UpsertMrInput,
  session: ClientSession,
) {
  const project = await Project.findById(input.projectId).select('code').session(session).lean();
  const deptApproved = !!firstApproverOf(input.projectId, await firstApproverProjects());
  const track = input.submit ? await submittedTrack(actor, input.projectId, session) : '';

  const [mr] = await Mr.create(
    [
      {
        no: input.submit ? await nextMrNo(project!.code, session, input.requestType) : '',
        projectId: input.projectId,
        requiredDate: input.requiredDate,
        remarks: input.remarks,
        requestType: input.requestType,
        deliverTo: deliverToFrom(actor, input),
        status: input.submit ? submittedStatus(actor, deptApproved) : 'DRAFT',
        createdBy: actor.id,
        track,
        submittedAt: input.submit ? new Date() : null,
        ...(input.submit && actor.role === 'PM' && !deptApproved ? { pmBy: actor.id, pmAt: new Date() } : {}),
      },
    ],
    { session, ordered: true },
  );
  return mr!;
}

/**
 * Replaces the MR's lines with what the form posted, keeping the ids of lines
 * that already existed so PO/RFQ/issue allocations stay attached.
 */
async function writeLines(
  mr: Record<string, any>,
  input: UpsertMrInput,
  actor: Actor,
  session: ClientSession,
  isNew: boolean,
  /** the material administrator correcting a submitted MR: lines QS removed stay on record */
  adminEdit = false,
  /** QS correcting an MR it has already verified: what each line already has against it */
  ties: LineTies | null = null,
): Promise<string[]> {
  const keep: Types.ObjectId[] = [];
  // Once verified, the approved split follows the quantity: more goes to be bought,
  // less comes off what is still to buy, then off what the store is still to send.
  const splitFollows = !!ties && (mr.status === 'APPROVED' || mr.status === 'PROC_REVIEW');

  for (const [index, line] of input.lines.entries()) {
    const isNewItem = !line.itemId;
    // Site engineers pick from the item master only: free-typed "new items" were creating
    // duplicates of what is already there. A new-item line already on this MR (from before
    // the rule) can stay while the MR is edited; a fresh one is refused.
    // Sub-contract, services, software and certification work is typed in line by line (heading, description, quantity, rate, per):
    // it is not in the item master, so each line arrives as a new item for QS to clear.
    // The administrator correcting someone else's MR is not held to it.
    const masterOnly = actor.role === 'SITE' || actor.role === 'PM' || (actor.role === 'ADMIN' && !adminEdit) || !!ties;
    if (isNewItem && masterOnly && !takesTypedWork(input.requestType)) {
      const already = line.id
        ? await MrLine.exists({ _id: line.id, mrId: mr._id, itemId: null }).session(session)
        : null;
      if (!already) throw badRequest(MSG.mrNoNewItems);
    }
    const payload = {
      mrId: mr._id,
      sn: index + 1,
      itemId: line.itemId ?? null,
      newItemName: isNewItem ? line.newItemName : '',
      newUnit: isNewItem && line.newUnit ? await knownUnit(line.newUnit) : '',
      newCategory: isNewItem ? line.newCategory : '',
      newSpec: isNewItem ? line.newSpec : '',
      qty: num(line.qty),
      description: line.description ?? '',
      measurement: line.measurement ?? '',
      unit: line.unit ? await knownUnit(line.unit) : '',
      boqRef: line.boqRef,
      remarks: line.remarks,
      rate: num(line.rate ?? 0),
    };

    // On submit we freeze what the site engineer asked for. Every later change
    // by the PM or QS is then visibly a change, not a silent rewrite.
    const asRequested = input.submit || (adminEdit && !line.id)
      ? {
          // Resubmitting answers QS's questions on the lines.
          qsQuery: '',
          requestedQty: num(line.qty),
          requestedMeasurement: line.measurement ?? '',
          requestedUnit: line.unit ?? '',
          requestedDescription: line.description ?? '',
        }
      : {};

    if (line.id) {
      const existing = await MrLine.findOne({ _id: line.id, mrId: mr._id }).session(session);
      if (existing) {
        // The material admin correcting the description: the site engineer's own words stay on record.
        if (adminEdit && !existing.requestedDescription && (existing.description ?? '') !== payload.description) {
          existing.requestedDescription = existing.description ?? '';
        }
        const wasQty = num(existing.qty);
        Object.assign(existing, payload, asRequested);
        if (splitFollows && payload.qty !== wasQty) {
          const tie = ties!.get(String(existing._id)) ?? { held: 0, issued: 0 };
          let store = num(existing.storeQty ?? 0);
          let po = num(existing.poQty ?? 0);
          if (payload.qty > wasQty) po = num(po + payload.qty - wasQty);
          let over = num(store + po - payload.qty);
          if (over > 0) {
            const offPo = Math.min(over, Math.max(0, num(po - tie.held)));
            po = num(po - offPo);
            over = num(over - offPo);
            store = num(store - Math.min(over, Math.max(0, num(store - tie.issued))));
          }
          existing.storeQty = store;
          existing.poQty = po;
        }
        await existing.save({ session });
        keep.push(existing._id);
        continue;
      }
    }

    const [created] = await MrLine.create(
      [
        {
          ...payload,
          ...asRequested,
          // A brand-new item waits for QS to clear it.
          newStatus: isNewItem ? 'PENDING' : 'NONE',
          lineStatus: 'ACTIVE',
          // A line QS adds to a verified MR is approved as it is added: to be bought.
          ...(splitFollows ? { storeQty: 0, poQty: num(line.qty) } : {}),
        },
      ],
      { session, ordered: true },
    );
    keep.push(created!._id);
  }

  await MrLine.deleteMany(
    { mrId: mr._id, _id: { $nin: keep }, ...(adminEdit ? { lineStatus: { $ne: 'REJECTED' } } : {}) },
    { session },
  );

  if (adminEdit) {
    await writeAudit(session, 'MR', mr._id, actsAsQs(actor, mr) ? `Edited by ${qsLabelForTrack(mr.track)}` : 'Edited by the material admin', actor.id, `${input.lines.length} item(s)`);
    return [];
  }

  const wasSentBack = mr.status === 'SENT_BACK';
  const action = input.submit
    ? wasSentBack
      ? AUDIT.MR_RESUBMITTED
      : AUDIT.MR_SUBMITTED
    : AUDIT.MR_DRAFT_SAVED;
  await writeAudit(session, 'MR', mr._id, action, actor.id);

  if (!input.submit) return [];

  const lookups = await buildLookups();
  const dept = firstApproverOf(mr.projectId, await firstApproverProjects());
  if (actor.role === 'PM' && !dept) {
    // The Project Manager's own request: there is no one above him to review it, so it
    // goes straight to QS, as if he had raised and approved it in one step.
    await writeAudit(session, 'MR', mr._id, AUDIT.MR_PM_APPROVED, actor.id, 'Raised by the Project Manager');
    return emit(session, 'MR_PM_APPROVED', {
      title: `${mr.no} ${wasSentBack ? 'resubmitted' : 'raised'} by the Project Manager — now with QS (${lookups.projectCode(
        mr.projectId,
      )}), need by ${mr.requiredDate}`,
      body: `${input.lines.length} item(s) raised by ${actor.name}`,
      link: `mr:${String(mr._id)}`,
      to: [{ role: qsRoleForTrack(mr.track) }],
      actorId: actor.id,
    });
  }
  return emit(session, 'MR_SUBMITTED', {
    title: `${mr.no} ${wasSentBack ? 'resubmitted' : 'submitted'} — ${lookups.projectCode(
      mr.projectId,
    )}, need by ${mr.requiredDate}`,
    body: `${input.lines.length} item(s) raised by ${actor.name}`,
    link: `mr:${String(mr._id)}`,
    // The Project Manager reviews it first - Operations or the IT Manager for their own
    // project; QS is notified once it is passed on.
    to: [{ role: dept ? dept.role : 'PM' }],
    // a Project Manager limited to other projects is not told
    projectId: mr.projectId,
    actorId: actor.id,
  });
}

export async function updateMr(
  actor: Actor,
  id: string,
  input: UpsertMrInput,
): Promise<MrDto> {
  const prior = await Mr.findById(id).select('status submittedAt').lean();
  await validateMrInput(actor, input, prior?.status === 'SENT_BACK' ? (prior.submittedAt ?? null) : null);

  const outboxIds = await inTransaction(async (session) => {
    const mr = await Mr.findById(id).session(session);
    if (!mr) throw notFound();
    const adminEdit = !canEdit(actor, mr) && canAdminEdit(actor, mr);
    if (!canEdit(actor, mr) && !adminEdit) throw forbidden(MSG.mrEditNotAllowed);
    if (input.rv !== undefined && input.rv !== (mr.rv ?? 0)) throw stale();
    if (adminEdit) {
      // A correction, not a submission: the MR keeps its place in the flow, and it must
      // still be a complete request.
      input.submit = false;
      if (!input.requiredDate) throw badRequest(MSG.mrNoDate);
      if (!input.lines.length) throw badRequest(MSG.mrNoLines);
      if (input.lines.some((l) => num(l.qty) <= 0)) throw badRequest(MSG.mrQtyRequired);
      if (input.lines.some((l) => !l.description?.trim())) throw badRequest(MSG.mrDescriptionRequired);
    }

    const wasSentBack = mr.status === 'SENT_BACK';
    const before = { status: mr.status, no: mr.no };

    // QS correcting an MR already verified: what is ordered, on an enquiry or issued stays.
    const ties = adminEdit && !ADMIN_EDITABLE.includes(mr.status) ? await lineTiesOf(mr._id) : null;
    if (ties) {
      const lookups = await buildLookups();
      const rows = new Map(input.lines.filter((l) => l.id).map((l) => [String(l.id), l]));
      const current = await MrLine.find({ mrId: mr._id, lineStatus: { $ne: 'REJECTED' } }).session(session);
      let tied = false;
      for (const line of current) {
        const tie = ties.get(String(line._id));
        const floor = tie ? num(tie.held + tie.issued) : 0;
        if (floor <= 0) continue;
        tied = true;
        const name = lineName(line.toObject(), lookups);
        const row = rows.get(String(line._id));
        if (!row) throw conflict(`${name} is already ordered or issued - it cannot be removed from the MR`);
        if (String(row.itemId ?? '') !== String(line.itemId ?? '')) {
          throw conflict(`${name} is already ordered or issued - the item cannot be changed`);
        }
        if (num(row.qty) < floor) {
          throw conflict(`${name}: ${floor} is already ordered or issued - the quantity cannot go below that`);
        }
      }
      if (tied && String(mr.projectId) !== String(input.projectId)) {
        throw conflict('Part of this MR is already ordered or issued - its project cannot be changed');
      }
    }

    mr.projectId = oid(input.projectId) as never;
    mr.requiredDate = input.requiredDate;
    mr.remarks = input.remarks;
    mr.requestType = input.requestType;
    // Only the requester chooses it (a site engineer, or the administrator on their own MR);
    // the administrator correcting someone else's MR leaves it as it was.
    if (actor.role === 'SITE' || (actor.role === 'ADMIN' && !adminEdit)) mr.deliverTo = deliverToFrom(actor, input) as never;
    else if (!asksDeliverTo(input.requestType)) mr.deliverTo = '' as never;
    // A numbered request whose type is changed keeps its number but takes the
    // matching start: MR- for most requests, SUB- for a sub-contractor request.
    if (mr.no) mr.no = mrNoFor(mr.no, mr.requestType);

    if (input.submit) {
      if (!mr.no) {
        const project = await Project.findById(input.projectId)
          .select('code')
          .session(session)
          .lean();
        mr.no = await nextMrNo(project!.code, session, mr.requestType);
      }
      const deptApproved = !!firstApproverOf(mr.projectId, await firstApproverProjects());
      // The flow is fixed when the request is first submitted; one sent back keeps it.
      if (!mr.submittedAt) mr.track = await submittedTrack(actor, mr.projectId, session);
      mr.status = submittedStatus(actor, deptApproved);
      mr.submittedAt = new Date();
      if (actor.role === 'PM' && !deptApproved) {
        mr.pmBy = oid(actor.id) as never;
        mr.pmAt = new Date();
      }
    }

    await mr.save({ session });

    const outbox = await writeLines(
      { ...mr.toObject(), status: before.status },
      input,
      actor,
      session,
      false,
      adminEdit,
      ties,
    );

    await bumpSyncStamp(session);
    void wasSentBack;
    return outbox;
  });

  await enqueueEmails(outboxIds);
  const lookups = await buildLookups();
  const saved = await Mr.findById(id).lean();
  const lineCount = await MrLine.countDocuments({ mrId: id });
  return toMrDto(saved!, lookups, { lines: lineCount, newItems: 0 });
}

/** Prototype: A.delMR — only a draft can be deleted. */
export async function deleteMr(actor: Actor, id: string): Promise<void> {
  await inTransaction(async (session) => {
    const mr = await Mr.findById(id).session(session);
    if (!mr) throw notFound();
    assertTrack(actor, mr);
    if (String(mr.createdBy) !== actor.id) throw forbidden();
    if (mr.status !== 'DRAFT') throw conflict(MSG.mrDeleteNotAllowed);

    await MrLine.deleteMany({ mrId: mr._id }, { session });
    await Mr.deleteOne({ _id: mr._id }, { session });
    await bumpSyncStamp(session);
  });
}

/**
 * The administrator removes an MR in any status — a duplicate, a mistake, a test.
 *
 * Refused while anything downstream still points at its lines (a PO, an
 * enquiry, an issue or a stock movement): deleting it then would leave those
 * documents referring to nothing. The message names them, so they can be dealt
 * with first. The MR's own notifications and unsent emails go with it; its
 * trail stays, with the deletion added, so there is a record of who removed it.
 */
export async function adminDeleteMr(actor: Actor, id: string): Promise<{ no: string }> {
  const { no, files } = await inTransaction(async (session) => {
    const mr = await Mr.findById(id).session(session);
    if (!mr) throw notFound();
    assertTrack(actor, mr);

    const lineIds = (
      await MrLine.find({ mrId: mr._id }).select('_id').session(session).lean()
    ).map((l) => l._id);

    const [allocs, rfqLines, issues, issueLines, ledger] = await Promise.all([
      PoAlloc.find({ mrLineId: { $in: lineIds } }).select('poId').session(session).lean(),
      RfqLine.find({ 'allocs.mrLineId': { $in: lineIds } }).select('rfqId').session(session).lean(),
      Issue.find({ mrId: mr._id }).select('no').session(session).lean(),
      IssueLine.countDocuments({ mrLineId: { $in: lineIds } }).session(session),
      StockLedger.countDocuments({ mrLineId: { $in: lineIds } }).session(session),
    ]);

    // A cancelled or rejected PO and a closed enquiry are history: they do not stop
    // the delete, and keep showing the MR number they were raised for.
    const blockers: string[] = [];
    if (allocs.length) {
      const pos = await Po.find({
        _id: { $in: allocs.map((a) => a.poId) },
        status: { $nin: ['CANCELLED', 'REJECTED'] },
      })
        .select('no')
        .session(session)
        .lean();
      if (pos.length) blockers.push(`PO ${pos.map((p) => p.no).join(', ')}`);
    }
    if (rfqLines.length) {
      const rfqs = await Rfq.find({
        _id: { $in: rfqLines.map((l) => l.rfqId) },
        status: { $ne: 'CLOSED' },
      })
        .select('no')
        .session(session)
        .lean();
      if (rfqs.length) blockers.push(`enquiry ${rfqs.map((r) => r.no).join(', ')}`);
    }
    if (issues.length) blockers.push(`issue ${issues.map((i) => i.no).join(', ')}`);
    else if (issueLines || ledger) blockers.push('stock already issued against it');
    if (blockers.length) {
      throw conflict(
        `${mr.no || 'This MR'} cannot be deleted: it is used on ${blockers.join('; ')}. ` +
          'Cancel or revise those first.',
      );
    }

    const link = `mr:${String(mr._id)}`;
    await MrLine.deleteMany({ mrId: mr._id }, { session });
    await Notification.deleteMany({ link }, { session });
    await EmailOutbox.deleteMany(
      { status: { $ne: 'SENT' }, body: { $regex: String(mr._id) } },
      { session },
    );
    await writeAudit(session, 'MR', mr._id, AUDIT.MR_DELETED, actor.id, mr.no);
    const stored = boqFilesOf(mr.toObject()).map((f) => String(f.publicId ?? ''));
    await Mr.deleteOne({ _id: mr._id }, { session });
    await bumpSyncStamp(session);
    return { no: mr.no, files: stored.filter(Boolean) };
  });

  // The attachments go once the MR no longer exists to point at them.
  for (const file of files) await deleteFile(file).catch(() => undefined);
  return { no };
}

// ---------------------------------------------------------------------------
// New items — prototype A.approveNew / A.mapNew / A.rejectNew
// ---------------------------------------------------------------------------

export async function approveNewItem(actor: Actor, lineId: string): Promise<void> {
  await inTransaction(async (session) => {
    const line = await MrLine.findById(lineId).session(session);
    if (!line) throw notFound();
    assertQsOf(actor, await Mr.findById(line.mrId).select('track').session(session).lean());
    if (line.newStatus !== 'PENDING') {
      throw conflict('That line has already been cleared');
    }

    const name = line.newItemName.trim();
    // Plan decision (d)(5): the prototype skipped this check here.
    // The new item has no brand yet, so it clashes only with a brand-less entry of that name.
    const clash = await Item.findOne({ name, brand: '' })
      .collation({ locale: 'en', strength: 2 })
      .select('code')
      .session(session)
      .lean();
    if (clash) throw conflict(MSG.itemAlreadyInMaster(clash.code));

    const [item] = await Item.create(
      [
        {
          code: await nextItemCode(session),
          name,
          unit: line.newUnit || 'Nos',
          category: line.newCategory || 'General',
          subCategory: '',
          spec: line.newSpec ?? '',
          active: true,
          createdBy: actor.id,
        },
      ],
      { session, ordered: true },
    );

    line.itemId = item!._id as never;
    line.newStatus = 'APPROVED';
    await line.save({ session });

    await writeAudit(
      session,
      'MR',
      line.mrId,
      AUDIT.MR_NEW_ITEM_APPROVED,
      actor.id,
      `${item!.code} ${item!.name}`,
    );
    await bumpSyncStamp(session);
  });
}

export async function mapNewItem(
  actor: Actor,
  lineId: string,
  input: MapNewItemInput,
): Promise<void> {
  await inTransaction(async (session) => {
    const line = await MrLine.findById(lineId).session(session);
    if (!line) throw notFound();
    assertQsOf(actor, await Mr.findById(line.mrId).select('track').session(session).lean());
    if (line.newStatus !== 'PENDING') {
      throw conflict('That line has already been cleared');
    }

    const target = await Item.findById(input.itemId).select('code name').session(session).lean();
    if (!target) throw badRequest(MSG.qsChooseMapTarget);

    // Mapping onto an item that is already on the MR is fine: an item may be
    // requested on several lines (different measurements).

    line.itemId = target._id as never;
    line.newStatus = 'MAPPED';
    await line.save({ session });

    await writeAudit(
      session,
      'MR',
      line.mrId,
      AUDIT.MR_NEW_ITEM_MAPPED,
      actor.id,
      `${line.newItemName} → ${target.code}`,
    );
    await bumpSyncStamp(session);
  });
}

export async function rejectNewItem(actor: Actor, lineId: string): Promise<void> {
  await inTransaction(async (session) => {
    const line = await MrLine.findById(lineId).session(session);
    if (!line) throw notFound();
    assertQsOf(actor, await Mr.findById(line.mrId).select('track').session(session).lean());

    line.newStatus = 'REJECTED';
    line.lineStatus = 'REJECTED';
    await line.save({ session });

    await writeAudit(
      session,
      'MR',
      line.mrId,
      AUDIT.MR_NEW_ITEM_REJECTED,
      actor.id,
      line.newItemName,
    );
    await bumpSyncStamp(session);
  });
}

// ---------------------------------------------------------------------------
// Project Manager review — the first approval step
// ---------------------------------------------------------------------------

/**
 * Applies an approver's edits to the lines of an MR.
 *
 * Both the PM and QS may change the quantity, the measurement and the unit, or
 * drop a line altogether. The line keeps the original request alongside, so the
 * site engineer can always see what was changed and by how much.
 */
async function applyReviewedLines(
  lines: any[],
  rows: readonly {
    id: string;
    qty: number;
    measurement: string;
    unit?: string;
    description?: string;
    rejected: boolean;
    remark: string;
  }[],
  session: ClientSession,
  /** QS may correct the description too; the PM may not */
  descriptions = false,
): Promise<{ changed: number; kept: number; rejected: string[]; lookups: Lookups }> {
  const byId = new Map(lines.map((l) => [String(l._id), l]));
  const lookups = await buildLookups();

  let changed = 0;
  let kept = 0;
  const rejected: string[] = [];

  for (const row of rows) {
    const line = byId.get(row.id);
    if (!line) continue;

    if (row.rejected) {
      line.lineStatus = 'REJECTED';
      line.storeQty = 0;
      line.poQty = 0;
      if (row.remark) line.remarks = row.remark;
      rejected.push(lineName(line.toObject(), lookups));
      await line.save({ session });
      continue;
    }

    if (num(row.qty) <= 0) throw badRequest(MSG.mrQtyRequired);

    const wasQty = num(line.qty);
    const wasMeasurement = line.measurement ?? '';
    const wasUnit = line.unit ?? '';
    const wasDescription = line.description ?? '';

    line.qty = num(row.qty);
    if (descriptions && row.description !== undefined && !row.description.trim()) {
      throw badRequest(MSG.mrDescriptionRequired);
    }
    if (descriptions && row.description !== undefined && row.description !== wasDescription) {
      // The site engineer's own words stay on record beside the correction.
      if (!line.requestedDescription) line.requestedDescription = wasDescription;
      line.description = row.description;
    }
    line.measurement = row.measurement ?? '';
    if (row.unit) line.unit = await knownUnit(row.unit);
    if (row.remark) line.remarks = row.remark;

    if (
      wasQty !== num(line.qty) ||
      wasMeasurement !== line.measurement ||
      wasUnit !== (line.unit ?? '') ||
      wasDescription !== (line.description ?? '')
    ) {
      changed += 1;
    }
    kept += 1;
    await line.save({ session });
  }

  return { changed, kept, rejected, lookups };
}

/** Wording both approvers reuse when telling the requester what happened. */
function changeNote(
  changed: number,
  rejected: string[],
  who: string,
  comment: string,
): string {
  return (
    (changed ? `${changed} line(s) changed by ${who}. ` : '') +
    (rejected.length ? `Dropped: ${rejected.join(', ')}. ` : '') +
    (comment ? `${who}: ${comment}` : '')
  ).trim();
}

/**
 * The PM approves the request and passes it to QS, having optionally corrected
 * the quantities, measurements and units the site engineer asked for.
 * A line the PM rejects is dropped here and never reaches QS.
 */
export async function pmApprove(
  actor: Actor,
  id: string,
  input: PmApproveInput,
): Promise<void> {
  const outboxIds = await inTransaction(async (session) => {
    const mr = await Mr.findById(id).session(session);
    if (!mr) throw notFound();
    assertTrack(actor, mr);
    await assertFirstApprover(actor, mr);
    if (input.rv !== undefined && input.rv !== (mr.rv ?? 0)) throw stale();

    const lines = await MrLine.find({
      mrId: mr._id,
      lineStatus: { $ne: 'REJECTED' },
    }).session(session);

    const { changed, kept, rejected, lookups } = await applyReviewedLines(
      lines,
      input.lines,
      session,
    );
    // Rejecting every line is a rejection of the request, not an approval.
    if (!kept) throw badRequest(MSG.pmNothingApproved);

    // TRG-IT: no QS step. Everything goes to procurement for PO (petty cash to procurement's
    // review) - unless a line asks for a new item, which only QS can add to the item master.
    const projectCode = lookups.projectCode(mr.projectId);
    const keptLines = lines.filter((l) => l.lineStatus !== 'REJECTED');
    const direct = skipsQs(projectCode) && !keptLines.some((l) => l.newStatus === 'PENDING');
    const petty = isPettyCash(mr.requestType);
    let poTotal = 0;
    if (direct) {
      for (const line of keptLines) {
        line.storeQty = 0;
        line.poQty = num(line.qty);
        poTotal = num(poTotal + num(line.qty));
        await line.save({ session });
      }
    }

    mr.status = direct ? (petty ? 'PROC_REVIEW' : 'APPROVED') : 'QS_PENDING';
    mr.pmBy = oid(actor.id) as never;
    mr.pmAt = new Date();
    if (input.comment) {
      mr.lastComment = input.comment;
      mr.lastCommentBy = oid(actor.id) as never;
      mr.lastCommentRole = approverRole(actor);
    }
    await mr.save({ session });

    await writeAudit(
      session,
      'MR',
      mr._id,
      direct
        ? `${approverRole(actor)} approved and sent to procurement - no QS step for ${projectCode}`
        : AUDIT.MR_PM_APPROVED,
      actor.id,
      direct ? [`PO ${poTotal}`, input.comment].filter(Boolean).join(' · ') : input.comment,
    );
    if (changed || rejected.length) {
      await writeAudit(
        session,
        'MR',
        mr._id,
        AUDIT.MR_PM_CHANGED(changed + rejected.length),
        actor.id,
        rejected.length ? `dropped: ${rejected.join(', ')}` : '',
      );
    }

    const note = changeNote(changed, rejected, actor.role === 'PM' ? 'the PM' : approverName(actor), input.comment);

    if (direct) {
      const outbox = await emit(session, petty ? 'PETTY_CASH_REVIEW' : 'MR_APPROVED', {
        title: `${mr.no} approved by ${approverName(actor)} — now with procurement (${projectCode})`,
        body: note || `${kept} item(s) for PO, approved by ${actor.name}`,
        link: `mr:${String(mr._id)}`,
        to: [{ role: 'PROC' }, petty ? { role: 'PROC_MGR' } : null, { userId: mr.createdBy }],
        actorId: actor.id,
      });
      await bumpSyncStamp(session);
      return outbox;
    }

    const outbox = await emit(session, 'MR_PM_APPROVED', {
      title: `${mr.no} approved by ${approverName(actor)} — now with QS (${lookups.projectCode(
        mr.projectId,
      )})`,
      body: note || `${kept} item(s) passed to QS by ${actor.name}`,
      link: `mr:${String(mr._id)}`,
      // QS picks it up next; the requester is told what the PM changed.
      to: [{ role: qsRoleForTrack(mr.track) }, { userId: mr.createdBy }],
      actorId: actor.id,
    });

    await bumpSyncStamp(session);
    return outbox;
  });

  await enqueueEmails(outboxIds);
}

/** The PM sends it back for the site engineer to correct and resubmit. */
export async function pmSendBack(
  actor: Actor,
  id: string,
  input: MrCommentInput,
): Promise<void> {
  const outboxIds = await inTransaction(async (session) => {
    const mr = await Mr.findById(id).session(session);
    if (!mr) throw notFound();
    assertTrack(actor, mr);
    await assertFirstApprover(actor, mr);
    if (input.rv !== undefined && input.rv !== (mr.rv ?? 0)) throw stale();

    mr.status = 'SENT_BACK';
    mr.lastComment = input.comment;
    mr.lastCommentBy = oid(actor.id) as never;
    mr.lastCommentRole = approverRole(actor);
    await mr.save({ session });

    await writeAudit(session, 'MR', mr._id, AUDIT.MR_PM_SENT_BACK, actor.id, input.comment);
    const outbox = await emit(session, 'MR_SENT_BACK', {
      title: `${mr.no} sent back by ${approverName(actor)}`,
      body: input.comment,
      link: `mr:${String(mr._id)}`,
      to: [{ userId: mr.createdBy }],
      actorId: actor.id,
    });

    await bumpSyncStamp(session);
    return outbox;
  });

  await enqueueEmails(outboxIds);
}

/** The PM rejects outright — the request stops here and never reaches QS. */
export async function pmReject(
  actor: Actor,
  id: string,
  input: MrCommentInput,
): Promise<void> {
  const outboxIds = await inTransaction(async (session) => {
    const mr = await Mr.findById(id).session(session);
    if (!mr) throw notFound();
    assertTrack(actor, mr);
    await assertFirstApprover(actor, mr);
    if (input.rv !== undefined && input.rv !== (mr.rv ?? 0)) throw stale();

    mr.status = 'REJECTED';
    mr.lastComment = input.comment;
    mr.lastCommentBy = oid(actor.id) as never;
    mr.lastCommentRole = approverRole(actor);
    await mr.save({ session });

    await writeAudit(session, 'MR', mr._id, AUDIT.MR_PM_REJECTED, actor.id, input.comment);
    const outbox = await emit(session, 'MR_PM_REJECTED', {
      title: `${mr.no} rejected by ${approverName(actor)}`,
      body: input.comment,
      link: `mr:${String(mr._id)}`,
      to: [{ userId: mr.createdBy }],
      actorId: actor.id,
    });

    await bumpSyncStamp(session);
    return outbox;
  });

  await enqueueEmails(outboxIds);
}

// ---------------------------------------------------------------------------
// Bill of quantities — optional, attached by the site engineer
// ---------------------------------------------------------------------------

/** One stored BOQ file, with a link that expires. Keyed by its storage id. */
function toBoqFileDto(file: Record<string, any>): BoqFileDto {
  return {
    id: file.publicId,
    name: file.name,
    size: num(file.size),
    url: signedUrlFor(file.publicId),
  };
}

/** The MR, if this actor is the one allowed to change its attachments. */
async function mrForBoqEdit(actor: Actor, id: string) {
  const mr = await Mr.findById(id);
  if (!mr) throw notFound();
  assertTrack(actor, mr);
  if (String(mr.createdBy) !== actor.id) throw forbidden();
  if (!canEdit(actor, mr)) throw conflict(MSG.mrEditNotAllowed);
  return mr;
}

/**
 * Attaches BOQ files to an MR, adding to whatever is already there rather than
 * replacing it — a bill of quantities usually arrives as several sheets, and
 * the engineer should be able to add the next one without losing the last.
 *
 * Optional by design: an MR is raised perfectly well without any. Once
 * submitted, the PM and QS see the same files.
 */
export async function attachBoq(
  actor: Actor,
  id: string,
  files: Express.Multer.File[],
): Promise<BoqFileDto[]> {
  if (!files?.length) throw badRequest(MSG.boqNoFiles);

  const mr = await mrForBoqEdit(actor, id);
  const already = (mr.boqFiles ?? []).length;
  if (already + files.length > MAX_BOQ_FILES) {
    throw badRequest(MSG.boqTooMany(MAX_BOQ_FILES));
  }

  // Upload them all before touching the MR, so a bad file in the middle of a
  // batch does not leave the request half-changed.
  const stored = [];
  for (const file of files) {
    stored.push(await uploadBoq(file, 'boq'));
  }

  mr.boqFiles = [...(mr.boqFiles ?? []), ...stored] as never;
  await mr.save();

  return (mr.boqFiles as unknown as Record<string, any>[]).map(toBoqFileDto);
}

/**
 * Removes one file, while the MR is still the site engineer's to edit.
 * `fileId` is the file's storage id, which is random — knowing an MR's id is
 * not enough to guess what is attached to it.
 */
export async function removeBoqFile(
  actor: Actor,
  id: string,
  fileId: string,
): Promise<BoqFileDto[]> {
  const mr = await mrForBoqEdit(actor, id);

  const files = (mr.boqFiles ?? []) as unknown as Record<string, any>[];
  const keep = files.filter((f) => f.publicId !== fileId);
  // The legacy single attachment is removable by its id too.
  const legacy = mr.boq?.publicId === fileId;

  if (keep.length === files.length && !legacy) throw notFound(MSG.boqNotFound);

  mr.boqFiles = keep as never;
  if (legacy) mr.boq = null;
  await mr.save();

  // Only drop the bytes once the MR no longer points at them.
  await deleteFile(fileId);

  return boqFilesOf(mr.toObject()).map(toBoqFileDto);
}

/**
 * QS approving an MR while querying some of its items: the queried items move to a new MR
 * of their own - same project, requester and required date - which goes back to the site
 * engineer with QS's question on each, and returns through the usual flow once answered.
 * The rest of the MR is approved there and then. At least one item must stay to approve.
 */
async function splitQueriedLines(
  actor: Actor,
  mr: InstanceType<typeof Mr>,
  input: QsApproveInput,
  session: ClientSession,
): Promise<{ no: string; outbox: string[] }> {
  const lookups = await buildLookups();
  const active = await MrLine.find({ mrId: mr._id, lineStatus: { $ne: 'REJECTED' } }).sort({ sn: 1 }).session(session);
  const asked = new Map(input.queries.map((q) => [q.lineId, q.remark]));
  const queried = active.filter((l) => asked.has(String(l._id)));
  if (queried.length !== asked.size) throw badRequest('One of those items is no longer on the MR');
  if (queried.length === active.length) {
    throw badRequest('Every item is queried - send the query without approving, and the whole MR goes back');
  }

  const project = await Project.findById(mr.projectId).select('code').session(session).lean();
  const said = queried.map((l) => `${lineName(l.toObject(), lookups)}: ${asked.get(String(l._id))}`);
  const comment = `Queried by QS from ${mr.no} — ${said.join(' · ')}`.slice(0, 2000);
  const [child] = await Mr.create(
    [
      {
        no: await nextMrNo(project!.code, session, mr.requestType),
        projectId: mr.projectId,
        requiredDate: mr.requiredDate,
        remarks: mr.remarks,
        requestType: mr.requestType,
        status: 'SENT_BACK',
        createdBy: mr.createdBy,
        submittedAt: mr.submittedAt,
        pmBy: mr.pmBy,
        pmAt: mr.pmAt,
        lastComment: comment,
        lastCommentBy: oid(actor.id),
        lastCommentRole: qsLabelForTrack(mr.track),
        splitFrom: mr.no,
      },
    ],
    { session, ordered: true },
  );

  for (const [index, line] of queried.entries()) {
    line.mrId = child!._id as never;
    line.sn = index + 1;
    line.qsQuery = asked.get(String(line._id))!;
    line.qsQueryBy = oid(actor.id) as never;
    line.qsQueryAt = new Date();
    await line.save({ session });
  }
  // Their split is not part of this approval.
  input.lines = input.lines.filter((row) => !asked.has(row.id));

  const moved = `${queried.length} queried item(s) moved to ${child!.no}: ${said.join(' · ')}`.slice(0, 2000);
  await writeAudit(session, 'MR', mr._id, AUDIT.MR_QS_LINE_QUERY(queried.length), actor.id, moved);
  await writeAudit(session, 'MR', child!._id, AUDIT.MR_QS_LINE_QUERY(queried.length), actor.id, comment);
  const outbox = await emit(session, 'MR_SENT_BACK', {
    title: `${child!.no}: QS has a query on ${queried.length} item(s) taken out of ${mr.no}`,
    body: comment,
    link: `mr:${String(child!._id)}`,
    to: [{ userId: mr.createdBy }, mr.pmBy ? { userId: mr.pmBy } : null],
    actorId: actor.id,
  });
  return { no: child!.no, outbox };
}

/**
 * Fresh signed links to every BOQ file, for whoever may read the MR — the
 * requester, the Project Manager and QS all need them.
 */
export async function boqLinks(actor: Actor, id: string): Promise<BoqFileDto[]> {
  const mr = await Mr.findById(id).lean();
  if (!mr) throw notFound();
  assertCanRead(actor, mr);
  return boqFilesOf(mr).map(toBoqFileDto);
}

// ---------------------------------------------------------------------------
// QS decisions — prototype A.qsApprove / A.sendBack / A.rejectMR
// ---------------------------------------------------------------------------

export async function qsApprove(
  actor: Actor,
  id: string,
  input: QsApproveInput,
): Promise<void> {
  const outboxIds = await inTransaction(async (session) => {
    const mr = await Mr.findById(id).session(session);
    if (!mr) throw notFound();
    assertTrack(actor, mr);
    assertQsOf(actor, mr);
    if (mr.status !== 'QS_PENDING') {
      throw conflict('This MR is no longer waiting for QS');
    }
    if (input.rv !== undefined && input.rv !== (mr.rv ?? 0)) throw stale();

    // Queried items leave for a new MR, back with the site engineer; the rest is approved here.
    const split = input.queries.length ? await splitQueriedLines(actor, mr, input, session) : null;

    const lines = await MrLine.find({ mrId: mr._id }).session(session);

    if (lines.some((l) => l.newStatus === 'PENDING')) {
      throw badRequest(MSG.qsClearNewItems);
    }

    // Project petty cash is bought at site: nothing from the store, and the whole
    // approved quantity is what the site may buy. It goes to procurement for review.
    const petty = isPettyCash(mr.requestType);
    if (petty) {
      input.lines = input.lines.map((row) => ({ ...row, storeQty: 0, poQty: num(row.qty) }));
    }

    const active = lines.filter((l) => l.lineStatus !== 'REJECTED');
    const byId = new Map(active.map((l) => [String(l._id), l]));
    const lookups = await buildLookups();

    // Every item on the MR must be in the split. One QS added after the page opened
    // would otherwise be approved with nothing for the store or a PO, and never reach
    // procurement.
    const inSplit = new Set(input.lines.map((row) => row.id));
    const missing = active.filter((l) => !inSplit.has(String(l._id)));
    if (missing.length) {
      throw conflict(
        `The MR has changed since this page was opened: ${missing
          .map((l) => lineName(l.toObject(), lookups))
          .join(', ')} ${missing.length === 1 ? 'is' : 'are'} not in the split. Reload the page and check the split again.`,
      );
    }

    // Validate the whole split before writing any of it. QS may have revised
    // the quantity on the way through, so the split is judged against the
    // quantity QS is approving, not the one that arrived.
    const storeByItem = new Map<string, number>();
    let approvedAny = 0;

    for (const row of input.lines) {
      const line = byId.get(row.id);
      if (!line || row.rejected) continue;

      const store = num(row.storeQty);
      const po = num(row.poQty);
      if (store < 0 || po < 0) throw badRequest(MSG.qsNegative);

      const name = lineName(line.toObject(), lookups);
      const approving = num(row.qty);
      if (store + po > approving) {
        throw badRequest(
          MSG.qsOverRequested(name, String(num(store + po)), String(approving)),
        );
      }
      if (store + po > 0) approvedAny += 1;

      if (line.itemId && store > 0) {
        const key = String(line.itemId);
        storeByItem.set(key, num((storeByItem.get(key) ?? 0) + store));
      }
    }

    if (!approvedAny) throw badRequest(MSG.qsNothingApproved);

    // Plan decision (d)(17): availability is checked inside the transaction,
    // so two QS users approving at once cannot over-commit the same stock.
    if (storeByItem.size) {
      const world = await loadWorld();
      for (const [itemId, wanted] of storeByItem) {
        const available = stock(world, itemId).available;
        if (wanted > available) {
          const item = lookups.item(itemId);
          throw badRequest(
            MSG.qsOverAvailable(item?.name ?? 'Item', String(num(available))),
          );
        }
      }
    }

    // The same quantity / measurement / unit edits the PM could make, and the description.
    const { changed, rejected } = await applyReviewedLines(
      active,
      input.lines,
      session,
      true,
    );

    for (const row of input.lines) {
      const line = byId.get(row.id);
      if (!line || row.rejected) continue;
      line.storeQty = num(row.storeQty);
      line.poQty = num(row.poQty);
      line.qsRemark = row.qsRemark;
      await line.save({ session });
    }

    mr.status = petty ? 'PROC_REVIEW' : 'APPROVED';
    mr.qsBy = oid(actor.id) as never;
    mr.qsAt = new Date();
    mr.lastComment = input.comment;
    mr.lastCommentBy = oid(actor.id) as never;
    mr.lastCommentRole = qsLabelForTrack(mr.track);
    await mr.save({ session });

    const kept = input.lines.filter((r) => !r.rejected);
    const storeTotal = num(kept.reduce((sum, r) => sum + num(r.storeQty), 0));
    const poTotal = num(kept.reduce((sum, r) => sum + num(r.poQty), 0));

    await writeAudit(
      session,
      'MR',
      mr._id,
      petty ? 'QS approved petty cash - sent to procurement for review' : AUDIT.MR_QS_APPROVED,
      actor.id,
      petty ? `qty ${poTotal}` : `store ${storeTotal} · PO ${poTotal}`,
    );
    if (changed || rejected.length) {
      await writeAudit(
        session,
        'MR',
        mr._id,
        AUDIT.MR_QS_CHANGED(changed + rejected.length),
        actor.id,
        rejected.length ? `dropped: ${rejected.join(', ')}` : '',
      );
    }

    const note = changeNote(changed, rejected, qsLabelForTrack(mr.track), input.comment);

    const outbox = petty
      ? await emit(session, 'PETTY_CASH_REVIEW', {
          title: `${mr.no} petty cash approved by QS — procurement to review (${lookups.projectCode(mr.projectId)})`,
          body: note,
          link: `mr:${String(mr._id)}`,
          to: [
            { role: 'PROC' },
            { role: 'PROC_MGR' },
            { userId: mr.createdBy },
            mr.pmBy ? { userId: mr.pmBy } : null,
          ],
          actorId: actor.id,
        })
      : await emit(session, 'MR_APPROVED', {
      title: `${mr.no} approved by QS — ${lookups.projectCode(mr.projectId)}`,
      body:
        `From store: ${storeTotal} · For PO: ${poTotal}` +
        (note ? `\n${note}` : ''),
      link: `mr:${String(mr._id)}`,
      to: [
        { userId: mr.createdBy },
        // The PM approved it, so the PM is told what QS made of it.
        mr.pmBy ? { userId: mr.pmBy } : null,
        poTotal > 0 ? { role: 'PROC' } : null,
        storeTotal > 0 ? { role: 'STORE' } : null,
      ],
      actorId: actor.id,
    });

    await bumpSyncStamp(session);
    return [...(split?.outbox ?? []), ...outbox];
  });

  await enqueueEmails(outboxIds);
  // An MR can already be complete if QS approved only store quantity that is
  // immediately satisfied — check, exactly as the prototype's refreshMR does.
  await closeMrIfComplete(id, actor.id);
}

export async function sendBackMr(
  actor: Actor,
  id: string,
  input: MrCommentInput,
): Promise<void> {
  const outboxIds = await inTransaction(async (session) => {
    const mr = await Mr.findById(id).session(session);
    if (!mr) throw notFound();
    assertTrack(actor, mr);
    assertQsOf(actor, mr);
    if (mr.status !== 'QS_PENDING') throw conflict(MSG.mrNotWithQs);
    if (input.rv !== undefined && input.rv !== (mr.rv ?? 0)) throw stale();

    mr.status = 'SENT_BACK';
    mr.lastComment = input.comment;
    mr.lastCommentBy = oid(actor.id) as never;
    mr.lastCommentRole = qsLabelForTrack(mr.track);
    await mr.save({ session });

    await writeAudit(session, 'MR', mr._id, AUDIT.MR_SENT_BACK, actor.id, input.comment);
    const outbox = await emit(session, 'MR_SENT_BACK', {
      title: `${mr.no} sent back by QS`,
      body: input.comment,
      link: `mr:${String(mr._id)}`,
      // The PM passed it to QS, so the PM needs to know it came back.
      to: [{ userId: mr.createdBy }, mr.pmBy ? { userId: mr.pmBy } : null],
      actorId: actor.id,
    });

    await bumpSyncStamp(session);
    return outbox;
  });

  await enqueueEmails(outboxIds);
}

/**
 * QS's questions about particular items. Each question is written on its line, and the MR
 * goes back to the site engineer, who changes those items and resubmits - which clears the
 * questions. QS can query several items at once; the MR's comment lists them all.
 */
export async function queryMrLines(
  actor: Actor,
  id: string,
  input: MrLineQueryInput,
): Promise<void> {
  const outboxIds = await inTransaction(async (session) => {
    const mr = await Mr.findById(id).session(session);
    if (!mr) throw notFound();
    assertTrack(actor, mr);
    assertQsOf(actor, mr);
    if (mr.status !== 'QS_PENDING') throw conflict(MSG.mrNotWithQs);
    if (input.rv !== undefined && input.rv !== (mr.rv ?? 0)) throw stale();

    const lookups = await buildLookups();
    const said: string[] = [];
    for (const q of input.queries) {
      const line = await MrLine.findOne({ _id: q.lineId, mrId: mr._id }).session(session);
      if (!line || line.lineStatus === 'REJECTED') throw badRequest('One of those items is no longer on the MR');
      line.qsQuery = q.remark;
      line.qsQueryBy = oid(actor.id) as never;
      line.qsQueryAt = new Date();
      await line.save({ session });
      const name = line.itemId ? (lookups.item(line.itemId)?.name ?? 'item') : line.newItemName;
      said.push(`${line.sn}. ${name}: ${q.remark}`);
    }

    const comment = `Query on ${said.length} item(s) — ${said.join(' · ')}`.slice(0, 2000);
    mr.status = 'SENT_BACK';
    mr.lastComment = comment;
    mr.lastCommentBy = oid(actor.id) as never;
    mr.lastCommentRole = qsLabelForTrack(mr.track);
    await mr.save({ session });

    await writeAudit(session, 'MR', mr._id, AUDIT.MR_QS_LINE_QUERY(said.length), actor.id, comment);
    const outbox = await emit(session, 'MR_SENT_BACK', {
      title: `${mr.no}: QS has a query on ${said.length} item(s)`,
      body: comment,
      link: `mr:${String(mr._id)}`,
      to: [{ userId: mr.createdBy }, mr.pmBy ? { userId: mr.pmBy } : null],
      actorId: actor.id,
    });
    await bumpSyncStamp(session);
    return outbox;
  });
  await enqueueEmails(outboxIds);
}

/**
 * QS removes one item from the MR straight away - it is not wanted. The line stays on
 * record as removed, with the reason, so the site engineer and the PM can see what went.
 * The last item cannot be removed this way: rejecting the MR is the answer then.
 */
export async function dropMrLine(
  actor: Actor,
  id: string,
  lineId: string,
  input: MrLineDropInput,
): Promise<void> {
  await inTransaction(async (session) => {
    const mr = await Mr.findById(id).session(session);
    if (!mr) throw notFound();
    assertTrack(actor, mr);
    assertQsOf(actor, mr);
    if (mr.status !== 'QS_PENDING') throw conflict(MSG.mrNotWithQs);
    const line = await MrLine.findOne({ _id: lineId, mrId: mr._id }).session(session);
    if (!line) throw notFound();
    if (line.lineStatus === 'REJECTED') throw conflict('That item is already removed');
    const others = await MrLine.countDocuments({
      mrId: mr._id,
      lineStatus: { $ne: 'REJECTED' },
      _id: { $ne: line._id },
    }).session(session);
    if (!others) {
      throw conflict('This is the last item on the MR — reject the MR instead of removing it');
    }
    const lookups = await buildLookups();
    const name = line.itemId ? (lookups.item(line.itemId)?.name ?? 'an item') : line.newItemName;
    line.lineStatus = 'REJECTED';
    line.qsRemark = input.remark || 'Removed by QS';
    line.qsQuery = '';
    await line.save({ session });
    await writeAudit(session, 'MR', mr._id, AUDIT.MR_QS_LINE_DROPPED(name), actor.id, input.remark);
    await bumpSyncStamp(session);
  });
}

export async function rejectMr(
  actor: Actor,
  id: string,
  input: MrCommentInput,
): Promise<void> {
  const outboxIds = await inTransaction(async (session) => {
    const mr = await Mr.findById(id).session(session);
    if (!mr) throw notFound();
    assertTrack(actor, mr);
    assertQsOf(actor, mr);
    if (mr.status !== 'QS_PENDING') throw conflict(MSG.mrNotWithQs);
    if (input.rv !== undefined && input.rv !== (mr.rv ?? 0)) throw stale();

    mr.status = 'REJECTED';
    mr.lastComment = input.comment;
    mr.lastCommentBy = oid(actor.id) as never;
    mr.lastCommentRole = qsLabelForTrack(mr.track);
    await mr.save({ session });

    await writeAudit(session, 'MR', mr._id, AUDIT.MR_REJECTED, actor.id, input.comment);
    const outbox = await emit(session, 'MR_REJECTED', {
      title: `${mr.no} rejected by QS`,
      body: input.comment,
      link: `mr:${String(mr._id)}`,
      // A QS rejection must reach the requester *and* the PM who approved it.
      to: [{ userId: mr.createdBy }, mr.pmBy ? { userId: mr.pmBy } : null],
      actorId: actor.id,
    });

    await bumpSyncStamp(session);
    return outbox;
  });

  await enqueueEmails(outboxIds);
}

// ---------------------------------------------------------------------------
// Auto-close — prototype refreshMR()
// ---------------------------------------------------------------------------

/**
 * Closes an MR once every approved line has been accepted at site. Called
 * after a GRN, an issue acceptance and a QS approval.
 */
export async function closeMrIfComplete(
  mrId: string,
  actorId: string,
): Promise<void> {
  const world = await loadWorld();
  if (!shouldCloseMr(world, mrId)) return;

  const outboxIds = await inTransaction(async (session) => {
    const mr = await Mr.findById(mrId).session(session);
    if (!mr || mr.status !== 'APPROVED') return [];

    mr.status = 'CLOSED';
    mr.closedAt = new Date();
    await mr.save({ session });

    await writeAudit(
      session,
      'MR',
      mr._id,
      AUDIT.MR_CLOSED,
      actorId,
      'All approved quantity accepted at site',
    );

    const outbox = await emit(session, 'MR_CLOSED', {
      title: `${mr.no} closed — all material received at site`,
      link: `mr:${String(mr._id)}`,
      to: [{ userId: mr.createdBy }, { role: qsRoleForTrack(mr.track) }],
      actorId,
    });

    await bumpSyncStamp(session);
    return outbox;
  });

  await enqueueEmails(outboxIds);
}

/** Prototype: A.mrCsv — the MR list export, column for column. */
export async function mrCsvRows(
  actor: Actor,
  ids: string[],
): Promise<Record<string, unknown>[]> {
  const mrs = await Mr.find({ _id: { $in: ids.map(oid) } }).lean();
  const lookups = await buildLookups();
  const out: Record<string, unknown>[] = [];

  for (const id of ids) {
    const mr = mrs.find((m) => String(m._id) === id);
    if (!mr) continue;
    assertCanRead(actor, mr);

    const lines = await MrLine.find({ mrId: mr._id }).sort({ sn: 1 }).lean();
    for (const line of lines) {
      out.push({
        'MR No': mr.no,
        Date: (mr.submittedAt ?? mr.createdAt).toISOString().slice(0, 10),
        'Job No': lookups.projectCode(mr.projectId),
        'Job Name': lookups.projectName(mr.projectId),
        'S.No': line.sn,
        'BOQ Ref': line.boqRef ?? '',
        Description:
          lineName(line, lookups) +
          (line.description ? ` — ${line.description}` : '') +
          (line.remarks ? ` (${line.remarks})` : ''),
        Measurement: line.measurement ?? '',
        Qty: num(line.qty),
        // Blank unless an approver changed it, so the column reads as an exception.
        'Requested qty': approverChanged(line) ? num(line.requestedQty) : '',
        Unit: lineUnit(line, lookups),
        'Req Date': mr.requiredDate,
        'QS store': line.storeQty ?? '',
        'QS PO': line.poQty ?? '',
        Status:
          line.lineStatus === 'REJECTED' ? 'Line rejected' : mrStatusLabel(mr.status),
        'Requested by': lookups.userName(mr.createdBy),
        PM: mr.pmBy ? lookups.userName(mr.pmBy) : '',
        QS: mr.qsBy ? lookups.userName(mr.qsBy) : '',
      });
    }
  }
  return out;
}

const mrStatusLabel = (status: string): string =>
  ({
    DRAFT: 'Draft',
    PM_PENDING: 'With PM',
    QS_PENDING: 'With QS',
    SENT_BACK: 'Sent back',
    REJECTED: 'Rejected',
    APPROVED: 'In progress',
    CLOSED: 'Closed',
  })[status] ?? status;

/**
 * QS closes an MR whose material was already bought: whatever is still waiting - to be issued
 * from the store, or to be bought by procurement - is cancelled, and the MR is closed with
 * QS's reason. What was already issued, ordered or received stays on record. A line still on
 * an open enquiry or on a PO not yet received no longer stops the close (material bought in an
 * emergency): the MR closes, and procurement is told which enquiries and POs to cancel. Those
 * documents are left as they are - a PO may carry other MRs' lines and is already with the vendor.
 */
export async function qsCloseAsPurchased(actor: Actor, id: string, input: MrCommentInput): Promise<void> {
  const outboxIds = await inTransaction(async (session) => {
    const mr = await Mr.findById(id).session(session);
    if (!mr) throw notFound();
    assertTrack(actor, mr);
    assertQsOf(actor, mr);
    if (!canQsClose(actor, mr)) throw conflict('Only an MR waiting for QS, or approved and still open, can be closed here');
    if (input.rv !== undefined && input.rv !== (mr.rv ?? 0)) throw stale();

    const world = await loadWorld();
    const lookups = await buildLookups();
    const lines = await MrLine.find({ mrId: mr._id, lineStatus: { $ne: 'REJECTED' } }).session(session);
    const stillOpen: string[] = [];
    for (const line of lines) {
      const lineIn = world.mrLines.find((l) => l.id === String(line._id));
      const calc = lineIn ? lineCalc(world, lineIn) : null;
      if (!calc) continue;
      if (calc.rfqOpen > 0) stillOpen.push(`${lineName(line.toObject(), lookups)}: on an open enquiry`);
      if (calc.poAlloc > calc.received) {
        const allocs = await PoAlloc.find({ mrLineId: line._id }).select('poId').session(session).lean();
        const pos = await Po.find({ _id: { $in: allocs.map((a) => a.poId) }, status: { $nin: ['REJECTED', 'CANCELLED'] } })
          .select('no').session(session).lean();
        stillOpen.push(`${lineName(line.toObject(), lookups)}: on ${pos.map((p) => p.no).join(', ') || 'a PO'} not yet received`);
      }
    }
    const openNote = stillOpen.length
      ? ` Still open - cancel or revise if no longer needed: ${stillOpen.join('; ')}.`
      : '';

    // Nothing more is to be issued or bought: keep only what already went out or was ordered.
    for (const line of lines) {
      const lineIn = world.mrLines.find((l) => l.id === String(line._id));
      const calc = lineIn ? lineCalc(world, lineIn) : null;
      line.storeQty = num(Math.min(num(line.storeQty ?? 0), calc ? calc.issuedGross : 0));
      line.poQty = num(calc ? calc.poAlloc : 0);
      await line.save({ session });
    }

    mr.status = 'CLOSED';
    mr.closedAt = new Date();
    mr.qsBy = mr.qsBy ?? (oid(actor.id) as never);
    mr.qsAt = mr.qsAt ?? new Date();
    mr.lastComment = `Already purchased - ${input.comment}`;
    mr.lastCommentBy = oid(actor.id) as never;
    mr.lastCommentRole = qsLabelForTrack(mr.track);
    await mr.save({ session });

    await writeAudit(session, 'MR', mr._id, AUDIT.MR_QS_CLOSED_PURCHASED, actor.id, `${input.comment}${openNote}`);
    const outbox = await emit(session, 'MR_CLOSED', {
      title: `${mr.no} closed by QS - already purchased`,
      body: `${input.comment}${openNote}`,
      link: `mr:${String(mr._id)}`,
      to: [{ userId: mr.createdBy }, mr.pmBy ? { userId: mr.pmBy } : null, { role: 'PROC' }, { role: 'STORE' }],
      actorId: actor.id,
    });
    await bumpSyncStamp(session);
    return outbox;
  });
  await enqueueEmails(outboxIds);
}
