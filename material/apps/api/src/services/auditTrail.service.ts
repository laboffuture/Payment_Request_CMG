import { AuditLog } from '../models/system.js';
import { Mr } from '../models/mr.js';
import { Po } from '../models/po.js';
import { Rfq } from '../models/rfq.js';
import { buildLookups } from '../lib/lookups.js';

/** One line of the Audit Trail, in the shape the payment side's trail uses too. */
export interface AuditTrailRow {
  id: string;
  /** when, ISO (UTC) */
  at: string;
  /** the MR / PO / enquiry number */
  reference: string;
  /** the screen that opens it, e.g. /mrs/<id>; null when it no longer exists */
  link: string | null;
  /** its project, or the PO's vendor */
  detail: string;
  area: string;
  action: string;
  before: string;
  after: string;
  actor: string;
}

export interface AuditTrailQuery {
  q: string;
  actor: string;
  action: string;
  area: string;
  from: string;
  to: string;
  offset: number;
  limit: number;
}

const AREA: Record<string, string> = { MR: 'Material request', PO: 'Purchase order', RFQ: 'Enquiry' };
const PATH: Record<string, string> = { MR: '/mrs/', PO: '/pos/', RFQ: '/rfqs/' };

/** An India day's start, as a UTC instant. */
const istStart = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 330 * 60000);

/**
 * The Material side of the Audit Trail: every logged step on MRs, POs and enquiries,
 * newest first, with the document's number and who did it. The log is a few thousand
 * rows, so it is read whole and filtered here.
 */
export async function auditTrail(query: AuditTrailQuery) {
  const filter: Record<string, unknown> = {};
  if (query.area) filter.docType = query.area;
  if (query.action) filter.action = query.action;
  const at: Record<string, Date> = {};
  if (query.from) at.$gte = istStart(query.from);
  if (query.to) at.$lt = new Date(istStart(query.to).getTime() + 864e5);
  if (Object.keys(at).length) filter.at = at;

  const [logs, lookups, actions] = await Promise.all([
    AuditLog.find(filter).sort({ at: -1, _id: -1 }).lean(),
    buildLookups(),
    AuditLog.distinct('action'),
  ]);

  const idsOf = (t: string) => [...new Set(logs.filter((l) => l.docType === t).map((l) => String(l.docId)))];
  const [mrs, pos, rfqs] = await Promise.all([
    Mr.find({ _id: { $in: idsOf('MR') } }).select('no projectId').lean(),
    Po.find({ _id: { $in: idsOf('PO') } }).select('no vendorId').lean(),
    Rfq.find({ _id: { $in: idsOf('RFQ') } }).select('no').lean(),
  ]);
  const docs = new Map<string, { no: string; detail: string }>();
  for (const m of mrs) docs.set(`MR${m._id}`, { no: m.no, detail: lookups.projectCode(m.projectId) });
  for (const p of pos) docs.set(`PO${p._id}`, { no: p.no, detail: lookups.vendorName(p.vendorId) });
  for (const r of rfqs) docs.set(`RFQ${r._id}`, { no: r.no, detail: '' });

  const actorOf = (id: unknown) => (id ? lookups.userName(id) : 'System / IT data fix');
  let rows: AuditTrailRow[] = logs.map((l) => {
    const doc = docs.get(`${l.docType}${l.docId}`);
    return {
      id: String(l._id),
      at: (l.at ?? l.createdAt).toISOString(),
      reference: doc?.no ?? `${AREA[l.docType] ?? l.docType} (deleted)`,
      link: doc ? `${PATH[l.docType]}${l.docId}` : null,
      detail: doc?.detail ?? '',
      area: AREA[l.docType] ?? l.docType,
      action: l.action,
      before: '',
      after: l.note ?? '',
      actor: actorOf(l.userId),
    };
  });

  const actors = [...new Set(rows.map((r) => r.actor))].sort((a, b) => a.localeCompare(b));
  if (query.actor) rows = rows.filter((r) => r.actor === query.actor);
  const words = query.q.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) {
    rows = rows.filter((r) => {
      const text = [r.reference, r.detail, r.area, r.action, r.after, r.actor].join(' ').toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }

  return {
    total: rows.length,
    actors,
    actions: (actions as string[]).sort((a, b) => a.localeCompare(b)),
    areas: Object.entries(AREA).map(([value, label]) => ({ value, label })),
    rows: rows.slice(query.offset, query.offset + query.limit),
  };
}
