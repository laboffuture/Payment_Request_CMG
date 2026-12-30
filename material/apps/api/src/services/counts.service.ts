import { Types } from 'mongoose';
import { issueRows, poolRows } from '@cm/calc';
import { isBuyer, isFirstApproverRole, type Counts } from '@cm/shared';
import type { Actor } from '../middleware/auth.js';
import { loadWorld } from '../lib/world.js';
import { Issue, Mr, MrLine, Po, RfqVendor, VendorDoc } from '../models/index.js';
import { unreadCount } from './notification.service.js';
import { projectScopeOf } from '../middleware/auth.js';
import { firstApproverProjects } from '../lib/firstApprover.js';
import { sitePoIdsOf } from '../lib/siteScope.js';
import { canSeeTrack, qsQueueFilter, trackFilter } from '../lib/track.js';

/**
 * Sidebar badges.
 * Prototype: counts(role).
 *
 * Plan decision (d)(7): the SITE "receive" badge is scoped to the user's own
 * projects — the prototype counted every issue note in the system.
 */
export async function countsFor(actor: Actor): Promise<Counts> {
  const counts: Counts = { notifications: await unreadCount(actor) };
  const role = actor.role;
  // LAB OF FUTURE's work is counted only for its own people.
  const tf = trackFilter(actor);

  // MRs waiting for their first approval: the PM's, or for Operations and the IT Manager
  // their own project's (the PM never sees those).
  if (role === 'PM' || isFirstApproverRole(role)) {
    const scope = projectScopeOf(actor);
    const depts = [...(await firstApproverProjects()).keys()];
    counts.pmQueue = await Mr.countDocuments({
      status: 'PM_PENDING',
      ...tf,
      ...(scope ? { projectId: { $in: scope } } : {}),
      ...(role === 'PM' && depts.length ? { $and: [{ projectId: { $nin: depts } }] } : {}),
    });
  }

  if (role === 'QS' || role === 'VIEW') {
    // MRs to split, plus the lines procurement sent back with a query or a rejection. QS
    // works TOP ROCK GLOBAL's, the Quantity Verifier LAB OF FUTURE's.
    const qf = qsQueueFilter(actor);
    const theirs = await Mr.distinct('_id', qf);
    counts.qsQueue =
      (await Mr.countDocuments({ status: 'QS_PENDING', ...qf })) +
      (await MrLine.countDocuments({ procHold: { $in: ['QUERY', 'REJECT'] }, mrId: { $in: theirs } }));
    // POs waiting for validation (LAB OF FUTURE's come straight from procurement).
    counts.poValidations = await Po.countDocuments({ status: 'QS_VALIDATION', ...qf });
  }

  if (role === 'IT') {
    // TRG-IT POs the Procurement Manager has passed to the IT Manager instead of QS.
    counts.poValidations = await Po.countDocuments({ status: 'IT_VALIDATION' });
  }

  if (role === 'MGMT') {
    counts.poMgmtApprovals = await Po.countDocuments({ status: 'MGMT_APPROVAL', ...tf });
  }

  if (isBuyer(role) || role === 'QS') {
    const world = await loadWorld();
    counts.pool = poolRows(world).filter((row) => canSeeTrack(actor, row.mr)).length;
  }
  if (isBuyer(role)) {
    counts.docs = await VendorDoc.countDocuments({ status: 'SUBMITTED' });
  }

  if (isBuyer(role)) {
    // Project petty cash waiting for procurement's review.
    counts.pettyCash = await Mr.countDocuments({ status: 'PROC_REVIEW', ...tf });
  }

  if (role === 'PROC_MGR') {
    counts.poApprovals = await Po.countDocuments({
      status: 'PENDING_APPROVAL',
      createdBy: { $ne: actor.id },
      ...tf,
    });
  }

  if (role === 'STORE') {
    const world = await loadWorld();
    counts.issue = issueRows(world).length;
  }
  // POs to receive at the main store: the storekeeper's, and the admin's too.
  if (role === 'STORE' || role === 'ADMIN') {
    counts.grn = await Po.countDocuments({
      status: { $in: ['APPROVED', 'PARTIAL'] },
      deliverTo: 'STORE',
    });
  }

  // Site returns waiting for the store's Material Receive Note.
  if (role === 'STORE' || role === 'ADMIN') {
    counts.storeReceive = await Issue.countDocuments({ direction: 'TO_STORE', status: 'ISSUED' });
  }

  // The admin follows site receipts too, across every project.
  if (role === 'SITE' || role === 'ADMIN') {
    const scope = projectScopeOf(actor);
    // what the store sent, waiting for the site's Material Receive Note
    const issueFilter: Record<string, unknown> = { status: 'ISSUED', direction: { $ne: 'TO_STORE' } };
    if (scope) issueFilter.projectId = { $in: scope };

    const [pendingIssues, sitePos] = await Promise.all([
      Issue.countDocuments(issueFilter),
      countSitePosForActor(actor),
    ]);
    counts.receive = pendingIssues + sitePos;
    // Their own petty cash, approved by procurement, waiting for the GRN.
    if (role === 'SITE') {
      counts.pettyCash = await Mr.countDocuments({ status: 'GRN_PENDING', createdBy: actor.id });
    }
  }

  if (role === 'VENDOR' && actor.vendorId) {
    counts.vendorRfqs = await RfqVendor.countDocuments({
      vendorId: actor.vendorId,
      status: 'INVITED',
    });
  }

  return counts;
}

/**
 * Direct-to-site POs the actor may receive. A site user restricted to some
 * projects must not see another project's delivery — plan decision (d)(7).
 */
async function countSitePosForActor(actor: Actor): Promise<number> {
  // A site engineer: the POs the receive list shows them - their sites' and their own MRs'.
  const own = await sitePoIdsOf(actor);
  if (own) {
    return Po.countDocuments({
      _id: { $in: [...own].map((id) => new Types.ObjectId(id)) },
      status: { $in: ['APPROVED', 'PARTIAL'] },
      deliverTo: 'SITE',
    });
  }
  const scope = projectScopeOf(actor);
  if (!scope) {
    return Po.countDocuments({
      status: { $in: ['APPROVED', 'PARTIAL'] },
      deliverTo: 'SITE',
    });
  }

  const rows = await Po.aggregate<{ count: number }>([
    { $match: { status: { $in: ['APPROVED', 'PARTIAL'] }, deliverTo: 'SITE' } },
    {
      $lookup: {
        from: 'poallocs',
        localField: '_id',
        foreignField: 'poId',
        as: 'allocs',
      },
    },
    {
      $match: {
        'allocs.projectId': {
          $in: scope.map((id) => new (Mr.base.Types.ObjectId)(id)),
        },
      },
    },
    { $count: 'count' },
  ]);

  return rows[0]?.count ?? 0;
}
