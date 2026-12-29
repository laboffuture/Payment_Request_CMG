import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, resetDb, signIn, startDb, stopDb } from './harness.js';
import { seed } from '../seed/seed.js';

/** QS sees Consolidate MRs to check it, and cannot act on it: no enquiry, query, rejection or PO. */
let app: Express;
let qs: Awaited<ReturnType<typeof signIn>>;
let proc: Awaited<ReturnType<typeof signIn>>;

beforeAll(async () => {
  await startDb();
  app = await buildApp();
  await resetDb();
  await seed();
  qs = await signIn(app, 'qs', 'demo123');
  proc = await signIn(app, 'proc', 'demo123');
}, 180_000);

afterAll(stopDb);

describe('Consolidate MRs for QS', () => {
  it('QS sees the same list as procurement, with its count', async () => {
    const mine = await qs.get('/api/pool').expect(200);
    const theirs = await proc.get('/api/pool').expect(200);
    expect(mine.body.length).toBe(theirs.body.length);
    const counts = await qs.get('/api/me/counts').expect(200);
    expect(counts.body.pool).toBe(mine.body.length);
    await qs.get('/api/pool/status').expect(200);
  });

  it('QS may open the site-wise analysis', async () => {
    const rows = (await qs.get('/api/pool')).body as { mrLineId: string; openQty: number }[];
    const picks = rows.slice(0, 2).map((r) => ({ mrLineId: r.mrLineId, qty: r.openQty }));
    expect((await qs.post('/api/pool/analysis').send({ picks })).status).toBe(200);
  });

  it('QS cannot raise a PO or an enquiry, or send lines back', async () => {
    expect((await qs.post('/api/pos').send({})).status).toBe(403);
    expect((await qs.post('/api/rfqs').send({})).status).toBe(403);
    expect((await qs.post('/api/pool/hold').send({})).status).toBe(403);
  });
});
