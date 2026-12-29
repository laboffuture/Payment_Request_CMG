import { Types, type ClientSession } from 'mongoose';
import { allocReceived, issueRows, lineCalc, lineUnit, num, stock } from '@cm/calc';
import {
  MSG,
  type AcceptIssueInput,
  type BoqFileDto,
  type CreateIssueInput,
  type CreateReturnInput,
  type GrnDto,
  type GrnOpenPoDto,
  type IssuableMrDto,
  type IssueDetailDto,
  type IssueDto,
  type OpenPoRowDto,
  type OpenPosQuery,
  type PostGrnInput,
  type SiteHoldingDto,
  type TransferDirection,
} from '@cm/shared';
import { inTransaction } from '../db.js';
import { AUDIT, writeAudit } from '../lib/audit.js';
import { nextGrnNo, nextReceiveNo, nextTransferNo } from '../lib/counters.js';
import { badRequest, conflict, forbidden, notFound, stale } from '../lib/errors.js';
import { emit } from '../lib/notify.js';
import { bumpSyncStamp } from '../lib/sync.js';
import { buildLookups } from '../lib/lookups.js';
import { loadWorld } from '../lib/world.js';
import { deleteFile, signedUrlFor, uploadBoq } from '../lib/files.js';
import { enqueueEmails } from '../jobs/queues.js';
import { sitePoIdsOf } from '../lib/siteScope.js';
import { Mr, MrLine } from '../models/mr.js';
import { Project } from '../models/masters.js';
import { Po, PoAlloc, PoLine, VendorDoc } from '../models/po.js';
import { Grn, GrnLine, Issue, IssueLine, StockLedger, StoreStock } from '../models/stock.js';
import { canSeeProject, projectScopeOf, type Actor } from '../middleware/auth.js';
import { closeMrIfComplete } from './mr.service.js';
import { refreshPoStatus } from './po.service.js';

/**
 * Receiving, issuing and site acceptance — everything that moves stock.
 * Prototype origin: VIEWS.grn / issue / issues / receive, grnSection(),
 * A.postGRN, A.createIssue, A.acceptIssue.
 *
 * Every movement writes an append-only `stockLedger` row inside the same
 * transaction as the document that caused it (§5).
 */

const oid = (v: string) => new Types.ObjectId(v);

// ---------------------------------------------------------------------------
// GRN
// ---------------------------------------------------------------------------

/**
 * Open POs for a location, and — when one is picked — its receivable lines.
 * Plan decision (d)(7): a project-scoped site user only ever sees deliveries
 * for their own projects.
 */
export async function openPos(
  actor: Actor,
  query: OpenPosQuery,
): Promise<{ pos: OpenPoRowDto[]; selected: GrnOpenPoDto | null }> {
  if (query.location === 'STORE' && actor.role !== 'STORE' && actor.role !== 'ADMIN') {
    throw forbidden();
  }
  if (query.location === 'SITE' && actor.role !== 'SITE' && actor.role !== 'ADMIN') {
    throw forbidden();
  }

  const [candidates, lookups, world] = await Promise.all([
    Po.find({
      status: { $in: ['APPROVED', 'PARTIAL'] },
      deliverTo: query.location,
    })
      .sort({ createdAt: -1 })
      .lean(),
    buildLookups(),
    loadWorld({ includeClosed: true }),
  ]);

  const scope = projectScopeOf(actor);
  const own = await sitePoIdsOf(actor);
  const allocs = await PoAlloc.find({
    poId: { $in: candidates.map((p) => p._id) },
  }).lean();

  const visible = candidates.filter((po) => {
    // A site engineer receives the POs for their assigned sites, and those from their own MRs.
    if (own && !own.has(String(po._id))) return false;
    if (!scope) return true;
    return allocs
      .filter((a) => String(a.poId) === String(po._id))
      .some((a) => scope.includes(String(a.projectId)));
  });

  // Each PO with the MRs it serves and who raised them. A site engineer sees the MRs of their
  // own sites (whoever raised them) and their own.
  const visibleIds = new Set(visible.map((po) => String(po._id)));
  const myAllocs = allocs.filter((a) => visibleIds.has(String(a.poId)));
  const allocLines = await MrLine.find({ _id: { $in: myAllocs.map((a) => a.mrLineId) } })
    .select('mrId')
    .lean();
  const lineMr = new Map(allocLines.map((l) => [String(l._id), String(l.mrId)]));
  const allocMrs = await Mr.find({ _id: { $in: [...new Set(lineMr.values())] } })
    .select('no createdBy projectId')
    .lean();
  const mrById = new Map(allocMrs.map((m) => [String(m._id), m]));
  const site = actor.role === 'SITE';
  const mySites = new Set(actor.projectIds.map(String));

  const list: OpenPoRowDto[] = visible.map((po) => {
    const mine = myAllocs.filter((a) => String(a.poId) === String(po._id));
    const mrs = [
      ...new Map(
        mine
          .map((a) => mrById.get(lineMr.get(String(a.mrLineId)) ?? ''))
          .filter((m): m is NonNullable<typeof m> => !!m)
          .filter((m) => !site || String(m.createdBy) === actor.id || mySites.has(String(m.projectId)))
          .map((m) => [String(m._id), m]),
      ).values(),
    ];
    return {
      id: String(po._id),
      no: po.no + (num(po.rev) > 0 ? ` Rev ${po.rev}` : ''),
      vendorName: lookups.vendorName(po.vendorId),
      status: po.status,
      createdAt: po.createdAt.toISOString(),
      deliveryDate: po.deliveryDate ?? '',
      projectCodes: [...new Set(mine.map((a) => lookups.projectCode(a.projectId)))],
      mrNos: mrs.map((m) => m.no).filter(Boolean),
      raisedBy: [...new Set(mrs.map((m) => lookups.userName(m.createdBy)))],
      ordered: num(mine.reduce((sum, a) => sum + num(a.qty), 0)),
      received: num(
        mine.reduce((sum, a) => sum + Math.min(num(a.qty), allocReceived(world, String(a._id))), 0),
      ),
    };
  });

  if (!query.no) return { pos: list, selected: null };

  // Prototype A.findPO: look the number up and explain why it cannot be used.
  const wanted = query.no.trim().toLowerCase();
  const po = await Po.findOne({ no: new RegExp(`^${wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }).lean();
  if (!po) throw notFound(MSG.poNotFound);

  const display = po.no + (num(po.rev) > 0 ? ` Rev ${po.rev}` : '');
  if (!['APPROVED', 'PARTIAL'].includes(po.status)) {
    throw conflict(MSG.poWrongStatusToReceive(display, po.status.toLowerCase()));
  }
  if (po.deliverTo !== query.location) {
    throw conflict(
      MSG.poWrongLocation(display, po.deliverTo === 'SITE' ? 'site' : 'store'),
    );
  }
  if (!visible.some((v) => String(v._id) === String(po._id))) throw forbidden();

  const [poAllocs, poLines] = await Promise.all([
    PoAlloc.find({ poId: po._id }).lean(),
    PoLine.find({ poId: po._id }).lean(),
  ]);

  const mrLines = await MrLine.find({ _id: { $in: poAllocs.map((a) => a.mrLineId) } })
    .select('mrId measurement unit')
    .lean();
  const mrs = await Mr.find({ _id: { $in: mrLines.map((l) => l.mrId) } })
    .select('no')
    .lean();

  const docs = await VendorDoc.find({ poId: po._id, docType: 'DO' })
    .sort({ uploadedAt: 1 })
    .select('docNo')
    .lean();

  const lines = poAllocs.map((alloc) => {
    const poLine = poLines.find((l) => String(l._id) === String(alloc.poLineId));
    const item = lookups.item(poLine?.itemId)!;
    const mrLine = mrLines.find((l) => String(l._id) === String(alloc.mrLineId));
    const mr = mrs.find((m) => String(m._id) === String(mrLine?.mrId));
    const received = allocReceived(world, String(alloc._id));

    return {
      poAllocId: String(alloc._id),
      itemId: item.id,
      itemCode: item.code,
      // the size received matters as much as the item: the same item comes in several
      itemName: mrLine?.measurement?.trim() ? `${item.name} (${mrLine.measurement.trim()})` : item.name,
      unit: poLine?.unit || mrLine?.unit || item.unit,
      projectId: String(alloc.projectId),
      projectCode: lookups.projectCode(alloc.projectId),
      mrNo: mr?.no ?? '',
      ordered: num(alloc.qty),
      receivedBefore: received,
      balance: Math.max(0, num(num(alloc.qty) - received)),
    };
  });

  const { listPos } = await import('./po.service.js');
  const { rows } = await listPos(actor, {
    status: '',
    projectId: '',
    page: 1,
    limit: 500,
  });
  const dto = rows.find((r) => r.id === String(po._id))!;

  return {
    pos: list,
    selected: {
      po: dto,
      lines,
      projectCount: new Set(lines.map((l) => l.projectId)).size,
      suggestedDnNo: docs.length ? docs[docs.length - 1]!.docNo : '',
      vendorDoNos: docs.map((d) => d.docNo),
    },
  };
}

/**
 * Prototype: A.postGRN.
 *
 * A store delivery adds stock. A site delivery posts in *and* out in the same
 * transaction, so it never sits in the main store and counts as accepted at
 * site (§8). Rejected quantity is recorded but stays open on the PO.
 */
/**
 * Stores the papers that come with a receipt - the delivery note, a photo of the goods.
 * Done before the transaction, so a file that is refused stops the receipt rather than
 * leaving one posted without it; `undo` removes them again if the receipt then fails.
 */
export async function storeReceiptFiles(
  files: Express.Multer.File[],
  folder: string,
): Promise<{ stored: Awaited<ReturnType<typeof uploadBoq>>[]; undo: () => Promise<void> }> {
  const stored: Awaited<ReturnType<typeof uploadBoq>>[] = [];
  const undo = async () => {
    for (const file of stored) await deleteFile(file.publicId).catch(() => undefined);
  };
  try {
    for (const file of files) {
      try {
        stored.push(await uploadBoq(file, folder));
      } catch (err) {
        const said = err instanceof Error ? err.message : '';
        if (said === MSG.boqWrongType) {
          throw badRequest(
            `${file.originalname} cannot be attached — use a PDF, an image or a spreadsheet (CSV, XLS, XLSX)`,
          );
        }
        if (said === MSG.boqTooLarge) {
          throw badRequest(`${file.originalname} is larger than 5 MB — compress it and try again`);
        }
        throw err;
      }
    }
  } catch (err) {
    await undo();
    throw err;
  }
  return { stored, undo };
}

const fileLinks = (files: unknown): BoqFileDto[] =>
  ((files ?? []) as Record<string, any>[]).map((file) => ({
    id: file.publicId,
    name: file.name,
    size: num(file.size),
    url: signedUrlFor(file.publicId),
  }));

/** Fresh links to what was attached to a receipt. */
export async function grnFileLinks(id: string): Promise<BoqFileDto[]> {
  const grn = await Grn.findById(id).select('files').lean();
  if (!grn) throw notFound();
  return fileLinks(grn.files);
}

/** Fresh links to what the site attached when accepting an issue. */
export async function issueFileLinks(actor: Actor, id: string): Promise<BoqFileDto[]> {
  const issue = await Issue.findById(id).select('acceptFiles projectId').lean();
  if (!issue) throw notFound();
  if (!canSeeProject(actor, String(issue.projectId))) throw forbidden();
  return fileLinks(issue.acceptFiles);
}

export async function postGrn(
  actor: Actor,
  input: PostGrnInput,
  files: Express.Multer.File[] = [],
): Promise<{ no: string }> {
  if (input.location === 'STORE' && actor.role !== 'STORE' && actor.role !== 'ADMIN') {
    throw forbidden();
  }
  if (input.location === 'SITE' && actor.role !== 'SITE' && actor.role !== 'ADMIN') {
    throw forbidden();
  }

  // A delivery taken at site has no storekeeper to vouch for it: the note or a photo is the proof.
  if (input.location === 'SITE' && !files.length) throw badRequest(MSG.receiptFileRequired);
  const papers = await storeReceiptFiles(files, 'grn');

  const world = await loadWorld({ includeClosed: true });
  const lookups = await buildLookups();
  const own = await sitePoIdsOf(actor);

  const result = await inTransaction(async (session) => {
    const po = await Po.findById(input.poId).session(session);
    if (!po) throw notFound();
    if (own && !own.has(String(po._id))) throw forbidden();
    if (!['APPROVED', 'PARTIAL'].includes(po.status)) {
      throw conflict('That PO can no longer be received against');
    }
    if (po.deliverTo !== input.location) {
      throw conflict(
        MSG.poWrongLocation(po.no, po.deliverTo === 'SITE' ? 'site' : 'store'),
      );
    }

    const allocs = await PoAlloc.find({ poId: po._id }).session(session).lean();
    const poLines = await PoLine.find({ poId: po._id }).session(session).lean();
    const byAlloc = new Map(allocs.map((a) => [String(a._id), a]));

    const rows: { alloc: (typeof allocs)[number]; received: number; rejected: number }[] = [];

    for (const row of input.lines) {
      const alloc = byAlloc.get(row.poAllocId);
      if (!alloc) continue;

      const received = num(row.qtyReceived);
      const rejected = num(row.qtyRejected);
      if (received < 0 || rejected < 0) throw badRequest(MSG.qsNegative);

      const balance = Math.max(
        0,
        num(num(alloc.qty) - allocReceived(world, String(alloc._id))),
      );
      if (received > balance) throw badRequest(MSG.grnOverBalance(String(balance)));

      if (received || rejected) rows.push({ alloc, received, rejected });
    }

    if (!rows.some((r) => r.received > 0)) throw badRequest(MSG.grnQtyRequired);

    const [grn] = await Grn.create(
      [
        {
          no: await nextGrnNo(session),
          poId: po._id,
          location: input.location,
          dnNo: input.dnNo,
          invNo: input.invNo,
          remark: input.remark,
          createdBy: actor.id,
          files: papers.stored,
        },
      ],
      { session, ordered: true },
    );

    const touchedMrs = new Set<string>();
    const projects = new Set<string>();

    for (const row of rows) {
      await GrnLine.create(
        [
          {
            grnId: grn!._id,
            poAllocId: row.alloc._id,
            qtyReceived: row.received,
            qtyRejected: row.rejected,
          },
        ],
        { session, ordered: true },
      );

      if (!row.received) continue;

      const poLine = poLines.find((l) => String(l._id) === String(row.alloc.poLineId));
      const mrLine = await MrLine.findById(row.alloc.mrLineId)
        .select('mrId')
        .session(session)
        .lean();
      if (mrLine) touchedMrs.add(String(mrLine.mrId));
      projects.add(String(row.alloc.projectId));

      await StockLedger.create(
        [
          {
            at: new Date(),
            itemId: poLine!.itemId,
            docType: 'GRN',
            docNo: grn!.no,
            refNo: po.no,
            projectId: row.alloc.projectId,
            mrLineId: row.alloc.mrLineId,
            qtyIn: row.received,
            qtyOut: 0,
            note: input.location === 'SITE' ? 'Delivered to site' : '',
          },
        ],
        { session, ordered: true },
      );

      // A site delivery never rests in the main store.
      if (input.location === 'SITE') {
        await StockLedger.create(
          [
            {
              at: new Date(),
              itemId: poLine!.itemId,
              docType: 'SITE_GRN',
              docNo: grn!.no,
              refNo: po.no,
              projectId: row.alloc.projectId,
              mrLineId: row.alloc.mrLineId,
              qtyIn: 0,
              qtyOut: row.received,
              note: 'Received at site',
            },
          ],
          { session, ordered: true },
        );
      }
    }

    await writeAudit(
      session,
      'PO',
      po._id,
      AUDIT.PO_GRN_POSTED,
      actor.id,
      `${grn!.no} · ${projects.size} project(s)`,
    );

    const requesters: string[] = [];
    for (const mrId of touchedMrs) {
      const mr = await Mr.findById(mrId).select('createdBy').session(session).lean();
      if (mr) requesters.push(String(mr.createdBy));
    }

    const outbox = await emit(session, 'GRN_POSTED', {
      title: `${grn!.no}: goods received against ${po.no} at ${
        input.location === 'SITE' ? 'site' : 'store'
      }`,
      body: `${lookups.vendorName(po.vendorId)} · projects ${[...projects]
        .map(lookups.projectCode)
        .join(', ')}`,
      link: `po:${String(po._id)}`,
      to: [{ role: 'PROC' }, ...requesters.map((u) => ({ userId: u }))],
      actorId: actor.id,
    });

    await bumpSyncStamp(session);
    return { no: grn!.no, poId: String(po._id), mrs: [...touchedMrs], outbox };
  }).catch(async (err: unknown) => {
    // The receipt did not post, so its papers are not kept either.
    await papers.undo();
    throw err;
  });

  await enqueueEmails(result.outbox);
  await refreshPoStatus(result.poId);
  for (const mrId of result.mrs) await closeMrIfComplete(mrId, actor.id);

  return { no: result.no };
}

export async function listGrns(limit = 15): Promise<GrnDto[]> {
  const [grns, lookups] = await Promise.all([
    Grn.find({}).sort({ createdAt: -1 }).limit(limit).lean(),
    buildLookups(),
  ]);

  const pos = await Po.find({ _id: { $in: grns.map((g) => g.poId) } })
    .select('no rev vendorId')
    .lean();
  const lines = await GrnLine.find({ grnId: { $in: grns.map((g) => g._id) } }).lean();
  const allocs = await PoAlloc.find({
    _id: { $in: lines.map((l) => l.poAllocId) },
  })
    .select('projectId')
    .lean();

  return grns.map((grn) => {
    const po = pos.find((p) => String(p._id) === String(grn.poId));
    const myLines = lines.filter(
      (l) => String(l.grnId) === String(grn._id) && num(l.qtyReceived) > 0,
    );
    const codes = new Set(
      myLines
        .map((l) => allocs.find((a) => String(a._id) === String(l.poAllocId)))
        .filter(Boolean)
        .map((a) => lookups.projectCode(a!.projectId)),
    );

    return {
      id: String(grn._id),
      rv: grn.rv ?? 0,
      createdAt: grn.createdAt.toISOString(),
      updatedAt: grn.updatedAt.toISOString(),
      no: grn.no,
      poId: String(grn.poId),
      poNo: po ? po.no + (num(po.rev) > 0 ? ` Rev ${po.rev}` : '') : '',
      vendorName: po ? lookups.vendorName(po.vendorId) : '',
      location: grn.location,
      dnNo: grn.dnNo,
      invNo: grn.invNo ?? '',
      remark: grn.remark ?? '',
      createdByName: lookups.userName(grn.createdBy),
      projectCodes: [...codes],
      fileCount: (grn.files ?? []).length,
    };
  });
}

// ---------------------------------------------------------------------------
// Material Transfer Note, store to site (was Issue to site) — prototype VIEWS.issue
// ---------------------------------------------------------------------------

export async function issuableMrs(): Promise<IssuableMrDto[]> {
  const [world, lookups] = await Promise.all([loadWorld(), buildLookups()]);

  const byMr = new Map<string, IssuableMrDto>();

  for (const row of issueRows(world)) {
    const item = row.line.itemId ? lookups.item(row.line.itemId) : null;
    const onHand = row.line.itemId ? stock(world, row.line.itemId).onHand : 0;

    const entry =
      byMr.get(row.mr.id) ??
      ({
        mrId: row.mr.id,
        mrNo: row.mr.no,
        projectCode: lookups.projectCode(row.mr.projectId),
        projectName: lookups.projectName(row.mr.projectId),
        requiredDate: row.mr.requiredDate,
        lines: [],
      } satisfies IssuableMrDto);

    entry.lines.push({
      mrLineId: row.line.id,
      itemId: row.line.itemId ?? '',
      itemName: item?.name ?? row.line.newItemName ?? '—',
      unit: lineUnit(row.line, item),
      issuable: row.calc.issuable,
      onHand,
      // Prototype: the input defaults to min(issuable, on hand).
      suggested: Math.max(0, Math.min(row.calc.issuable, onHand)),
    });

    byMr.set(row.mr.id, entry);
  }

  return [...byMr.values()].sort((a, b) =>
    a.requiredDate.localeCompare(b.requiredDate),
  );
}

export async function createIssue(
  actor: Actor,
  input: CreateIssueInput,
): Promise<{ no: string }> {
  if (actor.role !== 'STORE' && actor.role !== 'ADMIN') throw forbidden();

  const world = await loadWorld();
  const lookups = await buildLookups();

  const result = await inTransaction(async (session) => {
    const mr = await Mr.findById(input.mrId).session(session);
    if (!mr) throw notFound();
    if (mr.status !== 'APPROVED') throw conflict('That MR is not open for issue');

    const usedByItem = new Map<string, number>();
    const rows: { mrLineId: string; itemId: string; qty: number }[] = [];

    for (const row of input.lines) {
      const qty = num(row.qtyIssued);
      if (qty < 0) throw badRequest(MSG.qsNegative);
      if (!qty) continue;

      const line = world.mrLines.find((l) => l.id === row.mrLineId);
      if (!line || !line.itemId) continue;

      const item = lookups.item(line.itemId);
      const name = item?.name ?? 'Item';
      const calc = lineCalc(world, line);

      if (qty > calc.issuable) {
        throw badRequest(MSG.issueOverIssuable(name, String(calc.issuable)));
      }

      const used = num((usedByItem.get(line.itemId) ?? 0) + qty);
      usedByItem.set(line.itemId, used);
      if (used > stock(world, line.itemId).onHand) {
        throw badRequest(MSG.issueNoStock(name));
      }

      rows.push({ mrLineId: row.mrLineId, itemId: line.itemId, qty });
    }

    if (!rows.length) throw badRequest(MSG.issueQtyRequired);

    const [issue] = await Issue.create(
      [
        {
          // A Material Transfer Note, store to site.
          no: await nextTransferNo(session),
          direction: 'TO_SITE',
          mrId: mr._id,
          projectId: mr.projectId,
          status: 'ISSUED',
          vehicle: input.vehicle,
          createdBy: actor.id,
        },
      ],
      { session, ordered: true },
    );

    // What received stock does not cover comes out of the Store Stock register: the
    // register rows are taken down (oldest code first) and a STORE_STOCK ledger row moves
    // that quantity into the ledger, so the ISSUE row below takes it out again and every
    // count - register, ledger, inventory - stays in step.
    for (const [itemId, used] of usedByItem) {
      const s = stock(world, itemId);
      let need = num(used - Math.max(0, num(s.onHand - s.storeStock)));
      if (need <= 0) continue;
      const held = await StoreStock.find({ itemId: oid(itemId), qty: { $gt: 0 } })
        .sort({ code: 1 })
        .session(session)
        .lean();
      for (const row of held) {
        if (need <= 0) break;
        const take = num(Math.min(need, num(row.qty)));
        const done = await StoreStock.updateOne(
          { _id: row._id, qty: { $gte: take } },
          { $inc: { qty: -take, rv: 1 }, $set: { updatedBy: oid(actor.id) } },
          { session },
        );
        if (!done.modifiedCount) {
          throw conflict('The Store Stock register changed just now - reload and try again');
        }
        await StockLedger.create(
          [
            {
              at: new Date(),
              itemId: oid(itemId),
              docType: 'STORE_STOCK',
              docNo: row.code,
              refNo: issue!.no,
              projectId: null,
              mrLineId: null,
              qtyIn: take,
              qtyOut: 0,
              note: `Taken from Store Stock ${row.code} for ${issue!.no}`,
            },
          ],
          { session, ordered: true },
        );
        need = num(need - take);
      }
      if (need > 0) throw badRequest(MSG.issueNoStock(lookups.item(itemId)?.name ?? 'Item'));
    }

    for (const row of rows) {
      await IssueLine.create(
        [
          {
            issueId: issue!._id,
            mrLineId: oid(row.mrLineId),
            itemId: oid(row.itemId),
            qtyIssued: row.qty,
            qtyAccepted: 0,
          },
        ],
        { session, ordered: true },
      );

      await StockLedger.create(
        [
          {
            at: new Date(),
            itemId: oid(row.itemId),
            docType: 'ISSUE',
            docNo: issue!.no,
            refNo: mr.no,
            projectId: mr.projectId,
            mrLineId: oid(row.mrLineId),
            qtyIn: 0,
            qtyOut: row.qty,
          },
        ],
        { session, ordered: true },
      );
    }

    await writeAudit(session, 'MR', mr._id, AUDIT.MR_ISSUED, actor.id, issue!.no);

    const body = rows
      .map((r) => `• ${lookups.item(r.itemId)?.name ?? ''}: ${r.qty}`)
      .join('\n');

    const outbox = await emit(session, 'ISSUE_CREATED', {
      title: `${issue!.no}: material sent from the store for ${mr.no} — receive it at site (Material Receive Note)`,
      body,
      link: `iss:${String(issue!._id)}`,
      to: [{ userId: mr.createdBy }],
      actorId: actor.id,
    });

    await bumpSyncStamp(session);
    return { no: issue!.no, outbox };
  });

  await enqueueEmails(result.outbox);
  return { no: result.no };
}

// ---------------------------------------------------------------------------
// Material Transfer Notes (both ways) and their Material Receive Notes
// ---------------------------------------------------------------------------

/** Notes from before transfers went both ways carry no direction: they are store to site. */
const directionOf = (issue: { direction?: string | null }): TransferDirection =>
  issue.direction === 'TO_STORE' ? 'TO_STORE' : 'TO_SITE';

function toIssueDto(
  issue: Record<string, any>,
  mrNo: string,
  lineCount: number,
  lookups: Awaited<ReturnType<typeof buildLookups>>,
): IssueDto {
  return {
    id: String(issue._id),
    rv: issue.rv ?? 0,
    createdAt: issue.createdAt.toISOString(),
    updatedAt: issue.updatedAt.toISOString(),
    no: issue.no,
    direction: directionOf(issue),
    receiveNo: issue.receiveNo ?? '',
    mrId: issue.mrId ? String(issue.mrId) : '',
    mrNo,
    projectId: String(issue.projectId),
    projectCode: lookups.projectCode(issue.projectId),
    status: issue.status,
    vehicle: issue.vehicle ?? '',
    createdByName: lookups.userName(issue.createdBy),
    acceptedByName: issue.acceptedBy ? lookups.userName(issue.acceptedBy) : null,
    acceptedAt: issue.acceptedAt ? issue.acceptedAt.toISOString() : null,
    remark: issue.remark ?? '',
    note: issue.note ?? '',
    lineCount,
    acceptFileCount: (issue.acceptFiles ?? []).length,
  };
}

/**
 * Transfer notes, newest first: `direction` TO_SITE or TO_STORE, `status` ISSUED (in transit)
 * or ACCEPTED (received). Plan decision (d)(7): a project-scoped user sees only their projects'.
 */
export async function listIssues(
  actor: Actor,
  query: { direction?: string; status?: string } = {},
): Promise<IssueDto[]> {
  const filter: Record<string, unknown> = {};
  const scope = projectScopeOf(actor);
  if (scope) filter.projectId = { $in: scope.map(oid) };
  if (query.direction === 'TO_STORE') filter.direction = 'TO_STORE';
  if (query.direction === 'TO_SITE') filter.direction = { $ne: 'TO_STORE' };
  if (query.status === 'ISSUED' || query.status === 'ACCEPTED') filter.status = query.status;

  const [issues, lookups] = await Promise.all([
    Issue.find(filter).sort({ createdAt: -1 }).lean(),
    buildLookups(),
  ]);

  const mrs = await Mr.find({ _id: { $in: issues.map((i) => i.mrId).filter(Boolean) } })
    .select('no')
    .lean();
  const counts = await IssueLine.aggregate<{ _id: unknown; n: number }>([
    { $match: { issueId: { $in: issues.map((i) => i._id) } } },
    { $group: { _id: '$issueId', n: { $sum: 1 } } },
  ]);
  const countMap = new Map(counts.map((c) => [String(c._id), c.n]));

  return issues.map((issue) =>
    toIssueDto(
      issue,
      mrs.find((m) => String(m._id) === String(issue.mrId))?.no ?? '',
      countMap.get(String(issue._id)) ?? 0,
      lookups,
    ),
  );
}

/** A day as India sees it, YYYY-MM-DD. */
const istDay = (d: Date): string => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);

/**
 * The material transferred report: one row per line of every Material Transfer Note, both
 * ways, newest first, sent between `from` and `to` (India days, either may be empty).
 */
export async function issuedReportRows(from: string, to: string): Promise<Record<string, unknown>[]> {
  const [issues, lookups] = await Promise.all([
    Issue.find({}).sort({ createdAt: -1 }).lean(),
    buildLookups(),
  ]);
  const shown = issues.filter((i) => {
    const day = istDay(i.createdAt);
    return (!from || day >= from) && (!to || day <= to);
  });
  const ids = shown.map((i) => i._id);
  const [lines, mrs] = await Promise.all([
    IssueLine.find({ issueId: { $in: ids } }).sort({ _id: 1 }).lean(),
    Mr.find({ _id: { $in: shown.map((i) => i.mrId).filter(Boolean) } }).select('no').lean(),
  ]);
  const mrLines = await MrLine.find({ _id: { $in: lines.map((l) => l.mrLineId).filter(Boolean) } })
    .select('itemId newItemName newUnit unit description measurement')
    .lean();
  const mrNo = new Map(mrs.map((m) => [String(m._id), m.no]));
  const mrLineOf = new Map(mrLines.map((l) => [String(l._id), l]));
  const linesOf = new Map<string, typeof lines>();
  for (const l of lines) {
    const k = String(l.issueId);
    if (!linesOf.has(k)) linesOf.set(k, []);
    linesOf.get(k)!.push(l);
  }

  const rows: Record<string, unknown>[] = [];
  for (const issue of shown) {
    for (const line of linesOf.get(String(issue._id)) ?? []) {
      const mrLine = line.mrLineId ? mrLineOf.get(String(line.mrLineId)) : undefined;
      const itemId = line.itemId ?? mrLine?.itemId;
      const item = itemId ? lookups.item(itemId) : null;
      const accepted = issue.status === 'ACCEPTED';
      const toStore = directionOf(issue) === 'TO_STORE';
      rows.push({
        'MTN no.': issue.no,
        Direction: toStore ? 'Site → Store' : 'Store → Site',
        'Sent on': istDay(issue.createdAt),
        'MR no.': mrNo.get(String(issue.mrId)) ?? '',
        'Project code': lookups.projectCode(issue.projectId),
        Project: lookups.projectTitle(issue.projectId),
        'Item code': item?.code ?? '',
        Item: item?.name ?? mrLine?.newItemName ?? '',
        Category: item?.category ?? '',
        Description: [mrLine?.description, mrLine?.measurement].filter(Boolean).join(' - '),
        Unit: mrLine ? lineUnit(mrLine, item) : (item?.unit ?? ''),
        'Qty sent': num(line.qtyIssued),
        'Qty received': accepted ? num(line.qtyAccepted) : '',
        Status: accepted
          ? toStore ? 'Received at store' : 'Received at site'
          : toStore ? 'Waiting for store' : 'Waiting for site',
        'MRN no.': issue.receiveNo ?? '',
        Vehicle: issue.vehicle ?? '',
        'Sent by': issue.createdBy ? lookups.userName(issue.createdBy) : '',
        'Received by': issue.acceptedBy ? lookups.userName(issue.acceptedBy) : '',
        'Received on': issue.acceptedAt ? istDay(issue.acceptedAt) : '',
        Remark: [issue.note, issue.remark].filter(Boolean).join(' / '),
      });
    }
  }
  return rows;
}

export const ISSUED_REPORT_COLUMNS = [
  'MTN no.', 'Direction', 'Sent on', 'MR no.', 'Project code', 'Project', 'Item code', 'Item',
  'Category', 'Description', 'Unit', 'Qty sent', 'Qty received', 'Status', 'MRN no.', 'Vehicle',
  'Sent by', 'Received by', 'Received on', 'Remark',
] as const;

/** The To issue report: what the page lists, one row per MR line. */
export async function toIssueReportRows(): Promise<Record<string, unknown>[]> {
  const [mrs, lookups] = await Promise.all([issuableMrs(), buildLookups()]);
  return mrs.flatMap((mr) =>
    mr.lines.map((l) => ({
      'MR no.': mr.mrNo,
      'Project code': mr.projectCode,
      // the name the page shows starts with the code, which has its own column
      Project: mr.projectName.replace(`${mr.projectCode} · `, ''),
      'Required by': mr.requiredDate,
      'Item code': l.itemId ? (lookups.item(l.itemId)?.code ?? '') : '',
      Item: l.itemName,
      Unit: l.unit,
      'To issue': l.issuable,
      'On hand': l.onHand,
    })),
  );
}

export const TO_ISSUE_REPORT_COLUMNS = [
  'MR no.', 'Project code', 'Project', 'Required by', 'Item code', 'Item', 'Unit', 'To issue', 'On hand',
] as const;

export async function getIssue(actor: Actor, id: string): Promise<IssueDetailDto> {
  const issue = await Issue.findById(id).lean();
  if (!issue) throw notFound();
  if (actor.role === 'VENDOR') throw forbidden();
  if (!canSeeProject(actor, String(issue.projectId))) throw forbidden();

  const [lines, lookups] = await Promise.all([
    IssueLine.find({ issueId: id }).lean(),
    buildLookups(),
  ]);

  const mrLines = await MrLine.find({ _id: { $in: lines.map((l) => l.mrLineId).filter(Boolean) } })
    .select('itemId newItemName newUnit unit')
    .lean();
  const mr = issue.mrId ? await Mr.findById(issue.mrId).select('no').lean() : null;
  const direction = directionOf(issue);
  const open = issue.status === 'ISSUED';

  return {
    ...toIssueDto(issue, mr?.no ?? '', lines.length, lookups),
    lines: lines.map((line) => {
      const mrLine = line.mrLineId
        ? mrLines.find((l) => String(l._id) === String(line.mrLineId))
        : undefined;
      const itemId = mrLine?.itemId ?? line.itemId;
      const item = itemId ? lookups.item(itemId) : null;
      return {
        id: String(line._id),
        mrLineId: line.mrLineId ? String(line.mrLineId) : '',
        itemName: item?.name ?? mrLine?.newItemName ?? '—',
        unit: mrLine ? lineUnit(mrLine, item) : (item?.unit ?? ''),
        qtyIssued: num(line.qtyIssued),
        qtyAccepted: num(line.qtyAccepted),
      };
    }),
    // The other side receives it: the site what the store sent, the store what a site sent back.
    canAccept:
      open &&
      (direction === 'TO_SITE'
        ? actor.role === 'SITE' || actor.role === 'ADMIN'
        : actor.role === 'STORE' || actor.role === 'ADMIN'),
    receiptFileRequired: direction === 'TO_SITE',
  };
}

/**
 * The Material Receive Note: the other side receives a transfer.
 *
 * Store to site (prototype A.acceptIssue): the site receives it with a paper or photo; a
 * shortfall returns to store stock as a RETURN ledger row, and the MR closes once everything
 * is accounted for. Site to store: the store receives it and what arrived goes into store
 * stock (a SITE_RETURN ledger row); a shortfall stays with the site.
 */
export async function acceptIssue(
  actor: Actor,
  id: string,
  input: AcceptIssueInput,
  files: Express.Multer.File[] = [],
): Promise<{ receiveNo: string }> {
  const head = await Issue.findById(id).select('direction').lean();
  if (!head) throw notFound();
  const toStore = directionOf(head) === 'TO_STORE';
  const receiver = toStore ? ['STORE', 'ADMIN'] : ['SITE', 'ADMIN'];
  if (!receiver.includes(actor.role)) throw forbidden();
  // Receiving at site is the site's word that the material arrived: a paper or photo goes with it.
  if (!toStore && !files.length) throw badRequest(MSG.receiptFileRequired);
  const papers = await storeReceiptFiles(files, 'issue');

  const result = await inTransaction(async (session) => {
    const issue = await Issue.findById(id).session(session);
    if (!issue) throw notFound();
    if (issue.status !== 'ISSUED') throw conflict('That transfer note is already received');
    if (!canSeeProject(actor, String(issue.projectId))) throw forbidden();
    if (input.rv !== undefined && input.rv !== (issue.rv ?? 0)) throw stale();

    const lines = await IssueLine.find({ issueId: issue._id }).session(session);
    const byId = new Map(lines.map((l) => [String(l._id), l]));

    for (const row of input.lines) {
      const line = byId.get(row.issueLineId);
      if (!line) continue;
      const accepted = num(row.qtyAccepted);
      if (accepted < 0 || accepted > num(line.qtyIssued)) {
        throw badRequest(MSG.acceptRange);
      }
    }

    const receiveNo = await nextReceiveNo(session);

    for (const row of input.lines) {
      const line = byId.get(row.issueLineId);
      if (!line) continue;

      const accepted = num(row.qtyAccepted);
      line.qtyAccepted = accepted;
      await line.save({ session });

      if (toStore) {
        // What arrived from the site is store stock again.
        if (accepted > 0) {
          await StockLedger.create(
            [
              {
                at: new Date(),
                itemId: line.itemId,
                docType: 'SITE_RETURN',
                docNo: receiveNo,
                refNo: issue.no,
                projectId: issue.projectId,
                mrLineId: null,
                qtyIn: accepted,
                qtyOut: 0,
                note: 'Sent back from site',
              },
            ],
            { session, ordered: true },
          );
        }
        continue;
      }

      const short = num(num(line.qtyIssued) - accepted);
      if (short > 0) {
        await StockLedger.create(
          [
            {
              at: new Date(),
              itemId: line.itemId,
              docType: 'RETURN',
              docNo: issue.no,
              refNo: receiveNo,
              projectId: issue.projectId,
              mrLineId: line.mrLineId,
              qtyIn: short,
              qtyOut: 0,
              note: 'Short / returned at site',
            },
          ],
          { session, ordered: true },
        );
      }
    }

    issue.status = 'ACCEPTED';
    issue.receiveNo = receiveNo;
    issue.acceptedBy = oid(actor.id) as never;
    issue.acceptedAt = new Date();
    issue.remark = input.remark;
    issue.acceptFiles = papers.stored as never;
    await issue.save({ session });

    if (issue.mrId) {
      await writeAudit(
        session,
        'MR',
        issue.mrId,
        AUDIT.MR_SITE_ACCEPTED(issue.no),
        actor.id,
        input.remark,
      );
    }

    const outbox = toStore
      ? await emit(session, 'RETURN_RECEIVED', {
          title: `${issue.no}: received at the store (${receiveNo})`,
          body: input.remark,
          link: `iss:${String(issue._id)}`,
          to: [{ userId: issue.createdBy }],
          actorId: actor.id,
        })
      : await emit(session, 'ISSUE_ACCEPTED', {
          title: `${issue.no}: received at site (${receiveNo})`,
          body: input.remark,
          link: `iss:${String(issue._id)}`,
          to: [{ role: 'STORE' }],
          actorId: actor.id,
        });

    await bumpSyncStamp(session);
    return { mrId: issue.mrId ? String(issue.mrId) : '', receiveNo, outbox };
  }).catch(async (err: unknown) => {
    await papers.undo();
    throw err;
  });

  await enqueueEmails(result.outbox);
  if (result.mrId) await closeMrIfComplete(result.mrId, actor.id);
  return { receiveNo: result.receiveNo };
}

// ---------------------------------------------------------------------------
// Material Transfer Note, site back to store
// ---------------------------------------------------------------------------

type Held = Map<string, { received: number; sentBack: number }>;

/**
 * What a project has had at site, item by item: received from the store (store transfers, as
 * received) and from POs delivered to site, and sent back to the store (on the way, or as the
 * store received it - a shortfall stays with the site).
 */
async function heldAtSite(projectId: Types.ObjectId, session?: ClientSession): Promise<Held> {
  const held: Held = new Map();
  const add = (itemId: unknown, key: 'received' | 'sentBack', qty: number) => {
    if (!itemId || !qty) return;
    const k = String(itemId);
    const row = held.get(k) ?? { received: 0, sentBack: 0 };
    row[key] = num(row[key] + qty);
    held.set(k, row);
  };

  const iq = Issue.find({ projectId }).select('_id direction status');
  const issues = await (session ? iq.session(session) : iq).lean();
  const byIssue = new Map(issues.map((i) => [String(i._id), i]));
  const lq = IssueLine.find({ issueId: { $in: issues.map((i) => i._id) } }).select(
    'issueId itemId qtyIssued qtyAccepted',
  );
  for (const line of await (session ? lq.session(session) : lq).lean()) {
    const issue = byIssue.get(String(line.issueId));
    if (!issue) continue;
    const accepted = issue.status === 'ACCEPTED';
    if (directionOf(issue) === 'TO_STORE') {
      add(line.itemId, 'sentBack', num(accepted ? line.qtyAccepted : line.qtyIssued));
    } else if (accepted) {
      add(line.itemId, 'received', num(line.qtyAccepted));
    }
  }

  const agg = StockLedger.aggregate<{ _id: unknown; qty: number }>([
    { $match: { projectId, docType: 'SITE_GRN', itemId: { $ne: null } } },
    { $group: { _id: '$itemId', qty: { $sum: '$qtyOut' } } },
  ]);
  for (const row of await (session ? agg.session(session) : agg)) {
    add(row._id, 'received', num(row.qty));
  }
  return held;
}

/** What a project has at site and may send back to the store. */
export async function siteHoldings(actor: Actor, projectId: string): Promise<SiteHoldingDto[]> {
  if (!Types.ObjectId.isValid(projectId)) throw badRequest('Choose a project');
  if (!canSeeProject(actor, projectId)) throw forbidden();
  const [held, lookups] = await Promise.all([heldAtSite(oid(projectId)), buildLookups()]);
  return [...held.entries()]
    .map(([itemId, row]) => {
      const item = lookups.item(itemId);
      return {
        itemId,
        itemCode: item?.code ?? '',
        itemName: item?.name ?? '—',
        unit: item?.unit ?? '',
        received: row.received,
        sentBack: row.sentBack,
        held: Math.max(0, num(row.received - row.sentBack)),
      };
    })
    .filter((row) => row.received > 0)
    .sort((a, b) => a.itemName.localeCompare(b.itemName));
}

/**
 * A site sends extra material back to the store: a Material Transfer Note, site to store.
 * Only what the project has at site, less what it already sent back. Store stock is not
 * touched until the store receives it (the Material Receive Note).
 */
export async function createReturn(actor: Actor, input: CreateReturnInput): Promise<{ no: string }> {
  if (actor.role !== 'SITE' && actor.role !== 'ADMIN') throw forbidden();
  if (!canSeeProject(actor, input.projectId)) throw forbidden();
  const lookups = await buildLookups();

  const result = await inTransaction(async (session) => {
    const project = await Project.findById(input.projectId).select('_id').session(session).lean();
    if (!project) throw notFound();

    const want = new Map<string, number>();
    for (const row of input.lines) {
      const qty = num(row.qty);
      if (qty < 0) throw badRequest(MSG.qsNegative);
      if (!qty) continue;
      want.set(row.itemId, num((want.get(row.itemId) ?? 0) + qty));
    }
    if (!want.size) throw badRequest(MSG.returnQtyRequired);

    const held = await heldAtSite(project._id as Types.ObjectId, session);
    for (const [itemId, qty] of want) {
      const row = held.get(itemId);
      const left = row ? Math.max(0, num(row.received - row.sentBack)) : 0;
      if (qty > left) {
        throw badRequest(MSG.returnOverHeld(lookups.item(itemId)?.name ?? 'Item', String(left)));
      }
    }

    const [issue] = await Issue.create(
      [
        {
          no: await nextTransferNo(session),
          direction: 'TO_STORE',
          mrId: null,
          projectId: project._id,
          status: 'ISSUED',
          vehicle: input.vehicle,
          note: input.remark,
          createdBy: actor.id,
        },
      ],
      { session, ordered: true },
    );

    for (const [itemId, qty] of want) {
      await IssueLine.create(
        [{ issueId: issue!._id, mrLineId: null, itemId: oid(itemId), qtyIssued: qty, qtyAccepted: 0 }],
        { session, ordered: true },
      );
    }

    const outbox = await emit(session, 'RETURN_SENT', {
      title: `${issue!.no}: ${lookups.projectCode(project._id)} is sending material back to the store — receive it (Material Receive Note)`,
      body: [...want]
        .map(([itemId, qty]) => `• ${lookups.item(itemId)?.name ?? ''}: ${qty}`)
        .join('\n'),
      link: `iss:${String(issue!._id)}`,
      to: [{ role: 'STORE' }],
      actorId: actor.id,
    });

    await bumpSyncStamp(session);
    return { no: issue!.no, outbox };
  });

  await enqueueEmails(result.outbox);
  return { no: result.no };
}
