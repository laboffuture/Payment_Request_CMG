import type { Express } from 'express';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MSG } from '@cm/shared';
import { buildApp, resetDb, signIn, startDb, stopDb } from './harness.js';
import { seed } from '../seed/seed.js';
import { Issue, IssueLine, StockLedger } from '../models/stock.js';
import { Item, Project, User } from '../models/index.js';

/**
 * Material Transfer Note, site back to store, and the store's Material Receive Note: a site
 * sends back only what it has at site; the store's receipt puts it into store stock, and a
 * shortfall stays with the site.
 */
let app: Express;
let site: Awaited<ReturnType<typeof signIn>>;
let site2: Awaited<ReturnType<typeof signIn>>;
let store: Awaited<ReturnType<typeof signIn>>;
const ids: Record<string, string> = {};

type Holding = { itemId: string; received: number; sentBack: number; held: number };
const holdingsOf = async (projectId: string) =>
  (await site.get(`/api/issues/site-holdings?projectId=${projectId}`).expect(200)).body as Holding[];

beforeAll(async () => {
  await startDb();
  app = await buildApp();
  await resetDb();
  await seed();
  site = await signIn(app, 'site1', 'demo123');
  site2 = await signIn(app, 'site2', 'demo123');
  store = await signIn(app, 'store', 'demo123');

  const project = await Project.findOne({ code: 'PRJ-0114' }).lean();
  const [x, y] = await Item.find({}).sort({ code: 1 }).limit(2).lean();
  const storeUser = await User.findOne({ login: 'store' }).lean();
  ids.projectId = String(project!._id);
  ids.x = String(x!._id);
  ids.y = String(y!._id);

  // At site already: 20 of X received from the store, 5 of Y from a PO delivered to site.
  const [issue] = await Issue.create([
    {
      no: 'MIN-26-9001',
      mrId: new Types.ObjectId(),
      projectId: project!._id,
      status: 'ACCEPTED',
      createdBy: storeUser!._id,
    },
  ]);
  await IssueLine.create([
    { issueId: issue!._id, mrLineId: new Types.ObjectId(), itemId: x!._id, qtyIssued: 20, qtyAccepted: 20 },
  ]);
  await StockLedger.create([
    {
      at: new Date(),
      itemId: y!._id,
      docType: 'SITE_GRN',
      docNo: 'GRN-26-9001',
      refNo: 'PO-26-9001',
      projectId: project!._id,
      mrLineId: null,
      qtyIn: 0,
      qtyOut: 5,
    },
  ]);
}, 180_000);

afterAll(stopDb);

describe('sending material back from site', () => {
  it("shows what the site has, and only to that site's people", async () => {
    const rows = await holdingsOf(ids.projectId);
    expect(rows.find((r) => r.itemId === ids.x)?.held).toBe(20);
    expect(rows.find((r) => r.itemId === ids.y)?.held).toBe(5);
    expect((await site2.get(`/api/issues/site-holdings?projectId=${ids.projectId}`)).status).toBe(403);
  });

  it('refuses more than the site has', async () => {
    const res = await site
      .post('/api/issues/returns')
      .send({ projectId: ids.projectId, lines: [{ itemId: ids.x, qty: 25 }] });
    expect(res.status).toBe(400);
    expect(res.body.error ?? res.body.message).toContain('only 20');
  });

  it('refuses a return with no quantity, and one from the store', async () => {
    const none = await site
      .post('/api/issues/returns')
      .send({ projectId: ids.projectId, lines: [{ itemId: ids.x, qty: 0 }] });
    expect(none.status).toBe(400);
    expect(none.body.error ?? none.body.message).toBe(MSG.returnQtyRequired);
    expect(
      (await store.post('/api/issues/returns').send({ projectId: ids.projectId, lines: [{ itemId: ids.x, qty: 1 }] }))
        .status,
    ).toBe(403);
  });

  it('creates the transfer note; store stock waits for the store to receive it', async () => {
    const res = await site.post('/api/issues/returns').send({
      projectId: ids.projectId,
      vehicle: 'Van 2',
      remark: 'Extra after the partition work',
      lines: [
        { itemId: ids.x, qty: 8 },
        { itemId: ids.y, qty: 5 },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.no).toMatch(/^MTN-\d{2}-\d{4}$/);
    const issue = await Issue.findOne({ no: res.body.no }).lean();
    expect(issue?.direction).toBe('TO_STORE');
    ids.returnId = String(issue!._id);
    expect(await StockLedger.countDocuments({ docType: 'SITE_RETURN' })).toBe(0);

    const rows = await holdingsOf(ids.projectId);
    expect(rows.find((r) => r.itemId === ids.x)?.held).toBe(12);
    expect(rows.find((r) => r.itemId === ids.y)?.held).toBe(0);
  });

  it('is waiting for the store, and the site cannot receive it', async () => {
    const counts = await store.get('/api/me/counts');
    expect(counts.body.storeReceive).toBe(1);
    const waiting = await store.get('/api/issues?direction=TO_STORE&status=ISSUED');
    expect(waiting.body.map((i: { id: string }) => i.id)).toContain(ids.returnId);
    const detail = await site.get(`/api/issues/${ids.returnId}`);
    expect(detail.body.canAccept).toBe(false);
    const refused = await site.post(`/api/issues/${ids.returnId}/accept`).send({
      lines: detail.body.lines.map((l: { id: string }) => ({ issueLineId: l.id, qtyAccepted: 1 })),
    });
    expect(refused.status).toBe(403);
  });

  it('the store receives it into stock; the shortfall stays with the site', async () => {
    const detail = await store.get(`/api/issues/${ids.returnId}`);
    expect(detail.body.canAccept).toBe(true);
    expect(detail.body.receiptFileRequired).toBe(false);
    const lineOf = (itemName: string) =>
      detail.body.lines.find((l: { itemName: string }) => l.itemName === itemName);
    const xName = (await Item.findById(ids.x).lean())!.name;
    const yName = (await Item.findById(ids.y).lean())!.name;

    const res = await store.post(`/api/issues/${ids.returnId}/accept`).send({
      rv: detail.body.rv,
      remark: '2 X not on the van',
      lines: [
        { issueLineId: lineOf(xName).id, qtyAccepted: 6 },
        { issueLineId: lineOf(yName).id, qtyAccepted: 5 },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.receiveNo).toMatch(/^MRN-\d{2}-\d{4}$/);

    const rows = await StockLedger.find({ docType: 'SITE_RETURN' }).lean();
    expect(rows.map((r) => r.qtyIn).sort()).toEqual([5, 6]);

    const held = await holdingsOf(ids.projectId);
    // 20 received, 6 went back: the 2 that did not arrive are still the site's.
    expect(held.find((r) => r.itemId === ids.x)?.held).toBe(14);
    expect((await store.get('/api/me/counts')).body.storeReceive).toBe(0);

    const list = await site.get('/api/issues?status=ACCEPTED');
    const done = list.body.find((i: { id: string }) => i.id === ids.returnId);
    expect(done.receiveNo).toBe(res.body.receiveNo);
    expect(done.direction).toBe('TO_STORE');
  });

  it('lists the older issue notes as store-to-site transfers', async () => {
    const list = await site.get('/api/issues');
    const old = list.body.find((i: { no: string }) => i.no === 'MIN-26-9001');
    expect(old.direction).toBe('TO_SITE');
    expect(old.receiveNo).toBe('');
  });
});
