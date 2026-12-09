import { Types } from 'mongoose';
import { isFirstApproverRole } from '@cm/shared';
import type { Actor } from '../middleware/auth.js';
import { Mr, MrLine } from '../models/mr.js';
import { PoAlloc } from '../models/po.js';

/**
 * A site engineer sees the POs carrying material for the sites (projects) they are assigned
 * to - whoever raised the MR - and the POs raised against their own MRs; one with no site
 * assigned sees only the latter. Operations and the IT Manager see only the POs carrying their
 * own project's material. Every other PO is for the people who buy, check and receive it.
 * Null for any other role — no such limit.
 */
export async function sitePoIdsOf(actor: Actor): Promise<Set<string> | null> {
  if (isFirstApproverRole(actor.role)) {
    const ids = actor.projectIds.filter((id) => Types.ObjectId.isValid(id)).map((id) => new Types.ObjectId(id));
    const poIds = await PoAlloc.find({ projectId: { $in: ids } }).distinct('poId');
    return new Set(poIds.map(String));
  }
  if (actor.role !== 'SITE') return null;
  if (!Types.ObjectId.isValid(actor.id)) return new Set();
  const mrIds = await Mr.find({ createdBy: new Types.ObjectId(actor.id) }).distinct('_id');
  const lineIds = await MrLine.find({ mrId: { $in: mrIds } }).distinct('_id');
  const [mine, sites] = await Promise.all([
    PoAlloc.find({ mrLineId: { $in: lineIds } }).distinct('poId'),
    PoAlloc.find({ projectId: { $in: siteIdsOf(actor) } }).distinct('poId'),
  ]);
  return new Set([...mine, ...sites].map(String));
}

/** The sites (projects) a site engineer is assigned to; none assigned = none here. */
export const siteIdsOf = (actor: Actor): Types.ObjectId[] =>
  actor.projectIds.filter((id) => Types.ObjectId.isValid(id)).map((id) => new Types.ObjectId(id));
