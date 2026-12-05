import { Router, type NextFunction, type Request, type Response } from 'express';
import { wrap } from '../lib/http.js';
import { forbidden, unauthenticated } from '../lib/errors.js';
import { paymentActorFor, paymentSessionOf } from '../lib/paymentSso.js';
import { auditTrail } from '../services/auditTrail.service.js';

export const auditTrailRouter: Router = Router();

/**
 * The Audit Trail is for the Administrator and the Audit Head - roles held on the
 * one application's login, so they are read from that session rather than from a
 * material role (the Audit Head has none).
 */
const TRAIL_ROLES = ['Administrator', 'Audit Head'];

async function requireTrailRole(req: Request, _res: Response, next: NextFunction) {
  try {
    const actor = await paymentActorFor(paymentSessionOf(req));
    if (!actor) throw unauthenticated();
    if (!actor.roles.some((r) => TRAIL_ROLES.includes(r))) throw forbidden();
    next();
  } catch (err) {
    next(err);
  }
}

const PAGE_MAX = 200;
const EXPORT_MAX = 50000;
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** ?q, actor, action, area (MR | PO | RFQ), from / to (India days), offset / limit; ?all=1 for the downloads. */
auditTrailRouter.get(
  '/audit-trail',
  requireTrailRole,
  wrap(async (req, res) => {
    const text = (k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string).trim() : '');
    const all = text('all') === '1';
    const area = ['MR', 'PO', 'RFQ'].includes(text('area')) ? text('area') : '';
    res.json(
      await auditTrail({
        q: text('q'),
        actor: text('actor'),
        action: text('action'),
        area,
        from: isDay(text('from')) ? text('from') : '',
        to: isDay(text('to')) ? text('to') : '',
        offset: all ? 0 : Math.max(0, Number(text('offset')) || 0),
        limit: all ? EXPORT_MAX : Math.min(PAGE_MAX, Math.max(1, Number(text('limit')) || 50)),
      }),
    );
  }),
);
