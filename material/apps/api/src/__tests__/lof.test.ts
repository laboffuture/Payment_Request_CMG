import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOF_COMPANY, MSG } from '@cm/shared';
import { buildApp, resetDb, signIn, startDb, stopDb } from './harness.js';
import { seed } from '../seed/seed.js';
import { Mr, Po, Project, User } from '../models/index.js';
import { hashPassword } from '../lib/password.js';

/**
 * LAB OF FUTURE's own flow: Site Engineer → Project Manager → Quantity Verifier → Procurement →
 * Quantity Verifier → Management,
 * every step by people with LAB OF FUTURE under Companies, and its POs skip the Procurement
 * Manager. Somebody without it neither sees nor acts on LAB OF FUTURE's records, and the
 * CMG flow is untouched.
 */
let app: Express;
let site: Awaited<ReturnType<typeof signIn>>;
let pm: Awaited<ReturnType<typeof signIn>>;
let qs: Awaited<ReturnType<typeof signIn>>;
let proc: Awaited<ReturnType<typeof signIn>>;
let pmgr: Awaited<ReturnType<typeof signIn>>;
let mgmt: Awaited<ReturnType<typeof signIn>>;
let qv: Awaited<ReturnType<typeof signIn>>;

const ids: Record<string, string> = {};
// Far enough ahead for any required-date rule.
const DUE = '2030-06-30';

const joinLof = (login: string) => User.updateOne({ login }, { $set: { companies: [LOF_COMPANY] } });

beforeAll(async () => {
  await startDb();
  app = await buildApp();
  await resetDb();
  await seed();

  site = await signIn(app, 'site1', 'demo123');
  pm = await signIn(app, 'pm1', 'demo123');
  qs = await signIn(app, 'qs', 'demo123');
  proc = await signIn(app, 'proc', 'demo123');
  pmgr = await signIn(app, 'pmgr', 'demo123');
  mgmt = await signIn(app, 'mgmt', 'demo123');
  // The Quantity Verifier, who does QS's steps on LAB OF FUTURE's records.
  await User.create({
    login: 'qv', name: 'Quantity Verifier', email: 'qv@example.com', role: 'VIEW', active: true,
    emailOn: true, passwordHash: await hashPassword('demo123'), projectIds: [],
  });
  qv = await signIn(app, 'qv', 'demo123');

  const reference = await site.get('/api/reference');
  const project = reference.body.projects.find((p: { code: string }) => p.code === 'PRJ-0114');
  const items = await site.get('/api/items?limit=200');
  const item = items.body.find((i: { code: string }) => i.code === 'ITM-00231');
  ids.projectId = project.id;
  ids.itemId = item.id;
  ids.vendorId = reference.body.vendors[0].id;
  ids.companyId = reference.body.companies[0].id;

  // A CMG request raised before the project becomes LAB OF FUTURE's keeps the CMG flow.
  const before = await site.post('/api/mrs').send(mrBody());
  expect(before.status).toBe(201);
  ids.cmgMrId = before.body.id;

  await Project.updateOne({ _id: project.id }, { $set: { company: LOF_COMPANY } });
}, 180_000);

afterAll(stopDb);

function mrBody() {
  return {
    projectId: ids.projectId,
    requiredDate: DUE,
    deliverTo: 'STORE',
    submit: true,
    lines: [
      {
        itemId: ids.itemId,
        qty: 50,
        description: 'Gypsum board for the lab partitions',
        measurement: '12.5 mm',
        unit: 'Nos',
        boqRef: 'LAB-1',
      },
    ],
  };
}

describe('the LAB OF FUTURE flow', () => {
  it('only a LAB OF FUTURE site engineer may submit on a LAB OF FUTURE project', async () => {
    const refused = await site.post('/api/mrs').send(mrBody());
    expect(refused.status).toBe(400);
    expect(refused.body.error ?? refused.body.message).toContain('LAB OF FUTURE');

    await joinLof('site1');
    const created = await site.post('/api/mrs').send(mrBody());
    expect(created.status).toBe(201);
    expect(created.body.track).toBe('LOF');
    expect(created.body.status).toBe('PM_PENDING');
    ids.mrId = created.body.id;
  });

  it('the request raised before the change keeps the CMG flow', async () => {
    const mr = await Mr.findById(ids.cmgMrId).lean();
    expect(mr?.track ?? '').toBe('');
  });

  it('a Project Manager outside LAB OF FUTURE neither sees nor approves it', async () => {
    const list = await pm.get('/api/mrs?queue=pm');
    expect(list.body.rows.map((r: { id: string }) => r.id)).not.toContain(ids.mrId);
    expect(list.body.rows.map((r: { id: string }) => r.id)).toContain(ids.cmgMrId);
    expect((await pm.get(`/api/mrs/${ids.mrId}`)).status).toBe(403);
  });

  it('the LAB OF FUTURE Project Manager passes it on', async () => {
    await joinLof('pm1');
    const mr = await pm.get(`/api/mrs/${ids.mrId}`);
    expect(mr.status).toBe(200);
    ids.mrLineId = mr.body.lines[0].id;
    await pm
      .post(`/api/mrs/${ids.mrId}/pm-approve`)
      .send({ lines: [{ id: ids.mrLineId, qty: 50 }] })
      .expect(200);
  });

  it('the Quantity Verifier approves it for PO; QS never gets it, even with LAB OF FUTURE', async () => {
    const body = { lines: [{ id: ids.mrLineId, qty: 50, storeQty: 0, poQty: 50 }] };
    // A Quantity Verifier outside LAB OF FUTURE neither sees nor approves it.
    expect((await qv.get('/api/mrs?queue=qs')).body.rows.map((r: { id: string }) => r.id)).not.toContain(ids.mrId);
    expect((await qv.post(`/api/mrs/${ids.mrId}/qs-approve`).send(body)).status).toBe(403);

    await joinLof('qs');
    expect((await qs.get('/api/mrs?queue=qs')).body.rows.map((r: { id: string }) => r.id)).not.toContain(ids.mrId);
    const refused = await qs.post(`/api/mrs/${ids.mrId}/qs-approve`).send(body);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe(MSG.qsStepOwner('Quantity Verifier'));

    await joinLof('qv');
    expect((await qv.get('/api/mrs?queue=qs')).body.rows.map((r: { id: string }) => r.id)).toEqual([ids.mrId]);
    expect((await qv.get('/api/me/counts')).body.qsQueue).toBe(1);
    const detail = await qv.get(`/api/mrs/${ids.mrId}`);
    expect(detail.body.canQs).toBe(true);
    await qv.post(`/api/mrs/${ids.mrId}/qs-approve`).send(body).expect(200);
    expect((await Mr.findById(ids.mrId).lean())?.lastCommentRole).toBe('Quantity Verifier');
  });

  it('procurement outside LAB OF FUTURE does not see the line in Consolidate MRs', async () => {
    const pool = await proc.get('/api/pool');
    expect(pool.body.map((r: { mrLineId: string }) => r.mrLineId)).not.toContain(ids.mrLineId);
    const po = await proc.post('/api/pos').send(poBody());
    expect(po.status).toBe(403);
    expect(po.body.error ?? po.body.message).toBe(MSG.lofOnly);
  });

  it('LAB OF FUTURE procurement raises the PO, which goes straight to the Quantity Verifier', async () => {
    await joinLof('proc');
    const pool = await proc.get('/api/pool');
    expect(pool.body.map((r: { mrLineId: string }) => r.mrLineId)).toContain(ids.mrLineId);
    const po = await proc.post('/api/pos').send(poBody());
    expect(po.status).toBe(201);
    ids.poId = po.body.id;
    const saved = await Po.findById(ids.poId).lean();
    expect(saved?.track).toBe('LOF');
    expect(saved?.status).toBe('QS_VALIDATION');
  });

  it('the Procurement Manager is not in it', async () => {
    const list = await pmgr.get('/api/pos');
    expect(list.body.rows.map((r: { id: string }) => r.id)).not.toContain(ids.poId);
    expect((await pmgr.post(`/api/pos/${ids.poId}/approve`).send({})).status).toBe(403);
  });

  it('the Quantity Verifier validates it, and LAB OF FUTURE management gives the final word', async () => {
    expect((await qs.get('/api/pos?status=QS_VALIDATION')).body.rows.map((r: { id: string }) => r.id)).not.toContain(ids.poId);
    expect((await qs.post(`/api/pos/${ids.poId}/validate`).send({ ok: true })).status).toBe(403);
    expect((await qv.get('/api/pos?status=QS_VALIDATION')).body.rows.map((r: { id: string }) => r.id)).toEqual([ids.poId]);
    expect((await qv.get('/api/me/counts')).body.poValidations).toBe(1);
    expect((await qv.get(`/api/pos/${ids.poId}`)).body.canValidate).toBe(true);
    await qv.post(`/api/pos/${ids.poId}/validate`).send({ ok: true }).expect(200);
    expect((await Po.findById(ids.poId).lean())?.status).toBe('MGMT_APPROVAL');

    expect((await mgmt.post(`/api/pos/${ids.poId}/mgmt-approve`).send({})).status).toBe(403);
    await joinLof('mgmt');
    await mgmt.post(`/api/pos/${ids.poId}/mgmt-approve`).send({}).expect(200);
    expect((await Po.findById(ids.poId).lean())?.status).toBe('APPROVED');
  });

  it('the CMG request on the same project still goes to the Procurement Manager', async () => {
    const mr = await pm.get(`/api/mrs/${ids.cmgMrId}`);
    const lineId = mr.body.lines[0].id;
    await pm.post(`/api/mrs/${ids.cmgMrId}/pm-approve`).send({ lines: [{ id: lineId, qty: 50 }] }).expect(200);
    await qs
      .post(`/api/mrs/${ids.cmgMrId}/qs-approve`)
      .send({ lines: [{ id: lineId, qty: 50, storeQty: 0, poQty: 50 }] })
      .expect(200);
    // One PO cannot mix the two flows.
    const mixed = await proc.post('/api/pos').send({
      ...poBody(),
      rows: [
        { mrLineId: lineId, qty: 10, rate: 20, gstPct: 5 },
        { mrLineId: ids.mrLineId, qty: 1, rate: 20, gstPct: 5 },
      ],
    });
    expect(mixed.status).toBe(400);
    expect(mixed.body.error).toBe(MSG.lofMixed);
    const po = await proc.post('/api/pos').send({ ...poBody(), rows: [{ mrLineId: lineId, qty: 50, rate: 20, gstPct: 5 }] });
    expect(po.status).toBe(201);
    const saved = await Po.findById(po.body.id).lean();
    expect(saved?.track ?? '').toBe('');
    expect(saved?.status).toBe('PENDING_APPROVAL');
  });
});

function poBody() {
  return {
    vendorId: ids.vendorId,
    companyId: ids.companyId,
    rows: [{ mrLineId: ids.mrLineId, qty: 50, rate: 20, gstPct: 5 }],
    submit: true,
    taxMode: 'VAT',
    deliverTo: 'STORE',
  };
}
