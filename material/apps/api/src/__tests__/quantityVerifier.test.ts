import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOF_COMPANY, NAV, ROLE_NAMES } from '@cm/shared';
import { buildApp, resetDb, signIn, startDb, stopDb } from './harness.js';
import { seed } from '../seed/seed.js';
import { Project, User } from '../models/index.js';
import { hashPassword } from '../lib/password.js';
import { materialRolesOf } from '../lib/paymentSso.js';

/**
 * The Quantity Verifier (role code VIEW): the dashboard, all MRs, the item master to keep,
 * and reports - nothing in the approval or purchase chain.
 */
let app: Express;
let qv: Awaited<ReturnType<typeof signIn>>;

beforeAll(async () => {
  await startDb();
  app = await buildApp();
  await resetDb();
  await seed();
  await User.create({
    login: 'qv',
    name: 'Quantity Verifier',
    email: 'qv@example.com',
    role: 'VIEW',
    active: true,
    emailOn: true,
    passwordHash: await hashPassword('demo123'),
    projectIds: [],
  });
  qv = await signIn(app, 'qv', 'demo123');
}, 180_000);

afterAll(stopDb);

describe('Quantity Verifier', () => {
  it('comes from the payment role of that name, with its own menu', () => {
    expect(materialRolesOf({ roles: ['Quantity Verifier'] } as never)).toEqual(['VIEW']);
    expect(ROLE_NAMES.VIEW).toBe('Quantity Verifier');
    expect(NAV.VIEW.map((n) => n.href)).toEqual(['/', '/qs', '/pos/validate', '/mrs', '/admin/items', '/reports']);
  });

  it("sees only the MRs of LAB OF FUTURE's projects, and the reports", async () => {
    const site = await signIn(app, 'site1', 'demo123');
    const reference = await site.get('/api/reference');
    const project = reference.body.projects.find((p: { code: string }) => p.code === 'PRJ-0114');
    const items = await site.get('/api/items?limit=200');
    const item = items.body.find((i: { code: string }) => i.code === 'ITM-00231');
    const created = await site.post('/api/mrs').send({
      projectId: project.id,
      requiredDate: '2030-06-30',
      deliverTo: 'STORE',
      submit: true,
      lines: [{ itemId: item.id, qty: 5, description: 'Board', measurement: '12 mm', unit: 'Nos', boqRef: 'L1' }],
    });
    expect(created.status).toBe(201);
    const ids = async () => ((await qv.get('/api/mrs')).body.rows as { id: string }[]).map((r) => r.id);

    // No LAB OF FUTURE project yet: no MRs at all.
    expect(await ids()).toEqual([]);
    expect((await qv.get(`/api/mrs/${created.body.id}`)).status).toBe(403);

    // Once the project is LAB OF FUTURE's, its MRs are the Quantity Verifier's to see.
    await Project.updateOne({ _id: project.id }, { $set: { company: LOF_COMPANY } });
    expect(await ids()).toContain(created.body.id);
    expect((await qv.get(`/api/mrs/${created.body.id}`)).status).toBe(200);
    expect((await qv.get('/api/reports/tabs')).status).toBe(200);
    await Project.updateOne({ _id: project.id }, { $set: { company: '' } });
  });

  it('keeps the item master: lists, adds and edits items', async () => {
    const list = await qv.get('/api/admin/items');
    expect(list.status).toBe(200);
    const category = list.body.items[0].category;
    const added = await qv
      .post('/api/admin/items')
      .set('Idempotency-Key', 'qv-item-1')
      .send({ name: 'Servo Motor SG90 test', unit: 'Nos', category });
    expect(added.status).toBe(201);
    const edited = await qv.put(`/api/admin/items/${added.body.id}`).send({ spec: 'Micro 180 deg' });
    expect(edited.status).toBe(200);
  });

  it('acts nowhere else', async () => {
    expect((await qv.get('/api/pool')).status).toBe(403);
    // Outside LAB OF FUTURE its queues are empty: QS's TOP ROCK GLOBAL work stays with QS.
    expect((await qv.get('/api/mrs?queue=qs')).body.rows).toEqual([]);
    expect((await qv.get('/api/admin/users')).status).toBe(403);
    const mrs = (await qv.get('/api/mrs')).body.rows as { id: string }[];
    if (mrs.length) {
      const detail = await qv.get(`/api/mrs/${mrs[0]!.id}`);
      expect(detail.body.canPm || detail.body.canQs).toBeFalsy();
    }
  });
});
