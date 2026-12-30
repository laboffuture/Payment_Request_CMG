import type { ClientSession } from 'mongoose';
import { LOF_COMPANY, MSG, qsLabelForTrack, qsRoleForTrack, trackOfCompany, type MrTrack } from '@cm/shared';
import { badRequest, forbidden } from './errors.js';
import { Mr, MrLine } from '../models/mr.js';
import { Po } from '../models/po.js';
import { Rfq } from '../models/rfq.js';
import { Project } from '../models/masters.js';
import type { Actor } from '../middleware/auth.js';

/**
 * LAB OF FUTURE's own material flow. An MR submitted on a project of that company carries
 * track 'LOF', and so do the enquiries and POs made from its lines. Only people with
 * LAB OF FUTURE ticked under Companies on their login see such records or act on them;
 * the material administrator watches everything. Everything else is the CMG flow, which
 * everybody sees exactly as before.
 */
export const LOF: MrTrack = 'LOF';

/**
 * May this person see and work LAB OF FUTURE records? A vendor is already kept to its own
 * enquiries and POs, whichever company they are for.
 */
export const worksLof = (actor: Actor): boolean =>
  actor.role === 'ADMIN' || actor.role === 'VENDOR' || !!actor.lof;

/** A Mongo filter that keeps LAB OF FUTURE records from anybody outside it. */
export const trackFilter = (actor: Actor): Record<string, unknown> =>
  worksLof(actor) ? {} : { track: { $ne: LOF } };

export const canSeeTrack = (actor: Actor, doc: { track?: string | null } | null | undefined): boolean =>
  (doc?.track ?? '') !== LOF || worksLof(actor);

/** Refuse a LAB OF FUTURE record to somebody outside it - as if it were not there. */
export function assertTrack(actor: Actor, doc: { track?: string | null } | null | undefined): void {
  if (!canSeeTrack(actor, doc)) throw forbidden(MSG.lofOnly);
}

/**
 * Is this person the one who does QS's work on this record? QS on TOP ROCK GLOBAL's, the
 * Quantity Verifier on LAB OF FUTURE's.
 */
export const actsAsQs = (actor: Actor, doc: { track?: string | null } | null | undefined): boolean =>
  actor.role === qsRoleForTrack(doc?.track) && canSeeTrack(actor, doc);

/** Refuse QS's step on this record to anybody else. */
export function assertQsOf(actor: Actor, doc: { track?: string | null } | null | undefined): void {
  if (!actsAsQs(actor, doc)) throw forbidden(MSG.qsStepOwner(qsLabelForTrack(doc?.track)));
}

/**
 * QS's queues: QS works TOP ROCK GLOBAL's records, the Quantity Verifier LAB OF FUTURE's
 * (and only if LAB OF FUTURE is ticked on their login). Anyone else: no filter.
 */
export const qsQueueFilter = (actor: Actor): Record<string, unknown> =>
  actor.role === 'QS' ? { track: { $ne: LOF } } : actor.role === 'VIEW' ? (worksLof(actor) ? { track: LOF } : { _id: null }) : {};

/** The flow an MR on this project is stamped with when it is submitted. */
export async function trackOfProject(projectId: unknown, session?: ClientSession): Promise<MrTrack> {
  const q = Project.findById(projectId).select('company');
  const project = await (session ? q.session(session) : q).lean();
  return trackOfCompany(project?.company);
}

/** Is this login one of LAB OF FUTURE's people? */
export const isLofCompanyMember = (companies: readonly string[] | null | undefined): boolean =>
  (companies ?? []).includes(LOF_COMPANY);

/**
 * The one track of a set of MR lines - the lines of one PO or one enquiry. LAB OF FUTURE
 * lines and CMG lines never share a PO or an enquiry: they go to different approvers.
 */
export async function trackOfMrLines(lineIds: unknown[], session?: ClientSession): Promise<MrTrack> {
  if (!lineIds.length) return '';
  const lq = MrLine.find({ _id: { $in: lineIds } }).select('mrId');
  const lines = await (session ? lq.session(session) : lq).lean();
  const mq = Mr.find({ _id: { $in: lines.map((l) => l.mrId) } }).select('track');
  const mrs = await (session ? mq.session(session) : mq).lean();
  const tracks = new Set(mrs.map((m) => (m.track ?? '') as MrTrack));
  if (tracks.size > 1) throw badRequest(MSG.lofMixed);
  return [...tracks][0] ?? '';
}

/** The track of whatever a notification's link points at ("mr:<id>", "po:<id>", "rfq:<id>"). */
export async function trackOfLink(link: string, session?: ClientSession): Promise<MrTrack> {
  const m = /^(mr|po|rfq):([0-9a-f]{24})$/.exec(link || '');
  if (!m) return '';
  const model = m[1] === 'mr' ? Mr : m[1] === 'po' ? Po : Rfq;
  const q = (model as typeof Mr).findById(m[2]).select('track');
  const doc = await (session ? q.session(session) : q).lean();
  return ((doc?.track ?? '') as MrTrack) || '';
}
