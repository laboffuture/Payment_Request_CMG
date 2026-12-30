import type { Express } from 'express';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mrDue, type MrDto } from '@cm/shared';
import { buildApp, resetDb, signIn, startDb, stopDb } from './harness.js';
import { seed } from '../seed/seed.js';
import { AuditLog } from '../models/system.js';

/**
 * The Due column on the MR list: how long each MR has been with whoever has it now,
 * counted from its latest handover in the trail, not from an edit.
 */
let app: Express;
let site: Awaited<ReturnType<typeof signIn>>;
let pm: Awaited<ReturnType<typeof signIn>>;
const ids: Record<string, string> = {};

const listed = async (who = site) =>
  ((await who.get('/api/mrs').expect(200)).body.rows as MrDto[]).find((m) => m.id === ids.mrId)!;

beforeAll(async () => {
  await startDb();
  app = await buildApp();
  await resetDb();
  await seed();
  site = await signIn(app, 'site1', 'demo123');
  pm = await signIn(app, 'pm1', 'demo123');

  const reference = await site.get('/api/reference');
  const project = reference.body.projects.find((p: { code: string }) => p.code === 'PRJ-0114');
  const items = await site.get('/api/items?limit=200');
  const board = items.body.find((i: { code: string }) => i.code === 'ITM-00231');
  const created = await site.post('/api/mrs').send({
    projectId: project.id,
    requiredDate: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
    deliverTo: 'SITE',
    submit: true,
    lines: [{ itemId: board.id, qty: 10, description: 'Ceiling board for level 2', measurement: '12.5 mm', unit: 'Nos', boqRef: 'L2' }],
  });
  expect(created.status).toBe(201);
  ids.mrId = created.body.id;
}, 180_000);

afterAll(stopDb);

describe('days with the department', () => {
  it('counts from when the site submitted it, while it is with the PM', async () => {
    // As if it was submitted 4 days ago.
    const fourDaysAgo = new Date(Date.now() - 4 * 86_400_000 - 60_000);
    await AuditLog.collection.updateMany({ docId: new Types.ObjectId(ids.mrId) }, { $set: { at: fourDaysAgo } });
    const mr = await listed();
    expect(mr.status).toBe('PM_PENDING');
    expect(mr.stageSince).toBe(fourDaysAgo.toISOString());
    expect(mrDue(mr)).toMatchObject({ holder: 'PM', days: 4, open: true });
  });

  it('starts again when the PM passes it to QS', async () => {
    const detail = await pm.get(`/api/mrs/${ids.mrId}`);
    const res = await pm.post(`/api/mrs/${ids.mrId}/pm-approve`).send({
      rv: detail.body.rv,
      lines: detail.body.lines.map((l: { id: string; qty: number }) => ({
        id: l.id,
        qty: l.qty + 1,
        measurement: '12.5 mm',
        unit: 'Nos',
      })),
    });
    expect(res.status).toBe(200);
    const mr = await listed(pm);
    expect(mr.status).toBe('QS_PENDING');
    // The PM's change of quantity is written too, but is not a handover.
    expect(await AuditLog.countDocuments({ docId: detail.body.id, action: /^PM changed/ })).toBe(1);
    expect(mrDue(mr)).toMatchObject({ holder: 'QS', days: 0 });
    expect(Date.now() - Date.parse(mr.stageSince!)).toBeLessThan(60_000);
    expect(mr.procQuery).toBe(false);
  });
});
