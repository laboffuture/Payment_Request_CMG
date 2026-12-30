import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  MAX_BOQ_BYTES,
  MAX_BOQ_FILES,
  REPORT_TAB_VALUES,
  acceptIssueInput,
  createIssueInput,
  createReturnInput,
  isReportTab,
  openPosQuery,
  postGrnInput,
  mrCommentInput,
  pettyApproveInput,
  pettyGrnInput,
} from '@cm/shared';
import { sendCsv, wrap } from '../lib/http.js';
import { validateBody } from '../middleware/validate.js';
import { actorOf, authorize, requireAuth } from '../middleware/auth.js';
import { idempotency } from '../middleware/idempotency.js';
import { buildCsv, csvFilename } from '../lib/csv.js';
import { badRequest } from '../lib/errors.js';
import {
  acceptIssue,
  createIssue,
  getIssue,
  grnFileLinks,
  ISSUED_REPORT_COLUMNS,
  TO_ISSUE_REPORT_COLUMNS,
  issuableMrs,
  issuedReportRows,
  issueFileLinks,
  listGrns,
  listIssues,
  createReturn,
  siteHoldings,
  openPos,
  postGrn,
  toIssueReportRows,
} from '../services/store.service.js';
import { buildXlsx, xlsxFilename } from '../lib/xlsx.js';
import { report, reportCsvRows } from '../services/reports.service.js';
import { pettyApprove, pettyReject, pettySendBack, postPettyGrn } from '../services/petty.service.js';

export const storeRouter: Router = Router();

/**
 * A receipt can arrive with its papers: the form sends the usual JSON in a `payload`
 * field beside the files. A plain JSON request passes through both of these untouched.
 */
const receiptUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BOQ_BYTES },
}).array('files', MAX_BOQ_FILES);

function unwrapPayload(req: Request, _res: Response, next: NextFunction): void {
  const payload = (req.body as { payload?: unknown } | undefined)?.payload;
  if (typeof payload === 'string') {
    try {
      req.body = JSON.parse(payload);
    } catch {
      return next(badRequest('The form could not be read — reload the page and try again'));
    }
  }
  next();
}
const filesOf = (req: Request): Express.Multer.File[] => (req.files ?? []) as Express.Multer.File[];


// ---------------------------------------------------------------------------
// Project petty cash - procurement reviews (no PO), then the site posts the GRN

storeRouter.post(
  '/mrs/:id/petty-approve',
  requireAuth,
  authorize('PROC'),
  idempotency,
  validateBody(pettyApproveInput),
  wrap(async (req, res) => {
    await pettyApprove(actorOf(req), req.params.id!, req.body);
    res.json({ ok: true });
  }),
);

storeRouter.post(
  '/mrs/:id/petty-send-back',
  requireAuth,
  authorize('PROC'),
  validateBody(mrCommentInput),
  wrap(async (req, res) => {
    await pettySendBack(actorOf(req), req.params.id!, req.body);
    res.json({ ok: true });
  }),
);

storeRouter.post(
  '/mrs/:id/petty-reject',
  requireAuth,
  authorize('PROC'),
  validateBody(mrCommentInput),
  wrap(async (req, res) => {
    await pettyReject(actorOf(req), req.params.id!, req.body);
    res.json({ ok: true });
  }),
);

storeRouter.post(
  '/mrs/:id/petty-grn',
  requireAuth,
  authorize('SITE', 'PM', 'ADMIN'),
  receiptUpload,
  unwrapPayload,
  idempotency,
  validateBody(pettyGrnInput),
  wrap(async (req, res) => {
    res.status(201).json(await postPettyGrn(actorOf(req), req.params.id!, req.body, filesOf(req)));
  }),
);

// ---------------------------------------------------------------------------
// GRN — prototype VIEWS.grn / grnSection()
// ---------------------------------------------------------------------------

storeRouter.get(
  '/grn/open-pos',
  requireAuth,
  authorize('STORE', 'SITE', 'ADMIN'),
  wrap(async (req, res) => {
    res.json(await openPos(actorOf(req), openPosQuery.parse(req.query)));
  }),
);

storeRouter.get(
  '/grns',
  requireAuth,
  authorize('STORE', 'SITE', 'PROC', 'MGMT', 'VIEW', 'OPS', 'IT', 'ADMIN'),
  wrap(async (_req, res) => res.json(await listGrns())),
);

storeRouter.post(
  '/grns',
  requireAuth,
  authorize('STORE', 'SITE', 'ADMIN'),
  receiptUpload,
  unwrapPayload,
  idempotency,
  validateBody(postGrnInput),
  wrap(async (req, res) => {
    res.status(201).json(await postGrn(actorOf(req), req.body, filesOf(req)));
  }),
);

/** What was attached to a receipt — the delivery note, photos. */
storeRouter.get(
  '/grns/:id/files',
  requireAuth,
  authorize('STORE', 'SITE', 'PROC', 'PROC_MGR', 'QS', 'PM', 'MGMT', 'VIEW', 'OPS', 'IT', 'ADMIN'),
  wrap(async (req, res) => res.json(await grnFileLinks(req.params.id!))),
);

// ---------------------------------------------------------------------------
// Issue to site — prototype VIEWS.issue / issues / receive
// ---------------------------------------------------------------------------

storeRouter.get(
  '/issues/pending',
  requireAuth,
  authorize('STORE', 'ADMIN'),
  wrap(async (_req, res) => res.json(await issuableMrs())),
);

/**
 * The Issue to site page's downloads, as CSV or .xlsx: Material issued (every issue
 * note line, by the day it was issued - from / to, India days) or To issue (the list
 * the page shows). Before '/issues/:id', which would otherwise take the name as an id.
 */
storeRouter.get(
  '/issues/report.:format(csv|xlsx)',
  requireAuth,
  authorize('STORE', 'ADMIN'),
  wrap(async (req, res) => {
    const text = (k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string).trim() : '');
    const day = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(text(k)) ? text(k) : '');
    const pending = text('kind') === 'to-issue';
    const from = day('from');
    const to = day('to');
    const columns: string[] = pending ? [...TO_ISSUE_REPORT_COLUMNS] : [...ISSUED_REPORT_COLUMNS];
    const rows = pending ? await toIssueReportRows() : await issuedReportRows(from, to);
    const base = pending ? 'to-issue' : 'material-issued';
    if (req.params.format === 'xlsx') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${xlsxFilename(base)}"`);
      res.send(buildXlsx(pending ? 'To issue' : 'Material issued', columns, rows));
      return;
    }
    sendCsv(res, csvFilename(base), buildCsv(columns, rows));
  }),
);

storeRouter.get(
  '/issues',
  requireAuth,
  authorize('STORE', 'SITE', 'PROC', 'MGMT', 'VIEW', 'OPS', 'IT', 'ADMIN'),
  wrap(async (req, res) => {
    const text = (k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string) : '');
    res.json(await listIssues(actorOf(req), { direction: text('direction'), status: text('status') }));
  }),
);

/** What a project has at site and may send back to the store. Before '/issues/:id'. */
storeRouter.get(
  '/issues/site-holdings',
  requireAuth,
  authorize('SITE', 'STORE', 'ADMIN'),
  wrap(async (req, res) => {
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
    res.json(await siteHoldings(actorOf(req), projectId));
  }),
);

/** A Material Transfer Note from a site back to the store. */
storeRouter.post(
  '/issues/returns',
  requireAuth,
  authorize('SITE', 'ADMIN'),
  idempotency,
  validateBody(createReturnInput),
  wrap(async (req, res) => {
    res.status(201).json(await createReturn(actorOf(req), req.body));
  }),
);

storeRouter.get(
  '/issues/:id',
  requireAuth,
  authorize('STORE', 'SITE', 'PROC', 'MGMT', 'VIEW', 'OPS', 'IT', 'ADMIN'),
  wrap(async (req, res) => {
    res.json(await getIssue(actorOf(req), req.params.id!));
  }),
);

storeRouter.post(
  '/issues',
  requireAuth,
  authorize('STORE', 'ADMIN'),
  idempotency,
  validateBody(createIssueInput),
  wrap(async (req, res) => {
    res.status(201).json(await createIssue(actorOf(req), req.body));
  }),
);

storeRouter.post(
  '/issues/:id/accept',
  requireAuth,
  // the site receives what the store sent; the store what a site sent back
  authorize('SITE', 'STORE', 'ADMIN'),
  receiptUpload,
  unwrapPayload,
  idempotency,
  validateBody(acceptIssueInput),
  wrap(async (req, res) => {
    const { receiveNo } = await acceptIssue(actorOf(req), req.params.id!, req.body, filesOf(req));
    res.json({ ok: true, receiveNo });
  }),
);

/** What the site attached when accepting an issue. */
storeRouter.get(
  '/issues/:id/files',
  requireAuth,
  authorize('STORE', 'SITE', 'PROC', 'PROC_MGR', 'QS', 'PM', 'MGMT', 'VIEW', 'OPS', 'IT', 'ADMIN'),
  wrap(async (req, res) => res.json(await issueFileLinks(actorOf(req), req.params.id!))),
);

// ---------------------------------------------------------------------------
// Reports — prototype VIEWS.reports
// ---------------------------------------------------------------------------

const reportParams = z.object({ tab: z.enum(REPORT_TAB_VALUES as [string, ...string[]]) });

storeRouter.get(
  '/reports/tabs',
  requireAuth,
  authorize('SITE', 'PM', 'QS', 'PROC', 'STORE', 'MGMT', 'VIEW', 'ADMIN'),
  wrap(async (_req, res) => {
    const { REPORT_TABS } = await import('@cm/shared');
    res.json(REPORT_TABS);
  }),
);

storeRouter.get(
  '/reports/:tab',
  requireAuth,
  authorize('SITE', 'PM', 'QS', 'PROC', 'STORE', 'MGMT', 'VIEW', 'ADMIN'),
  wrap(async (req, res) => {
    const raw = String(req.params.tab ?? '').replace(/\.csv$/, '');
    if (!isReportTab(raw)) throw badRequest('Unknown report');
    reportParams.parse({ tab: raw });

    const projectId = typeof req.query.project === 'string' ? req.query.project : '';
    const result = await report(actorOf(req), raw, projectId);

    // `/reports/pos.csv` downloads the same rows.
    if (String(req.params.tab).endsWith('.csv')) {
      sendCsv(
        res,
        csvFilename(`material-${raw}`),
        buildCsv(result.columns, reportCsvRows(result)),
      );
      return;
    }

    res.json(result);
  }),
);
