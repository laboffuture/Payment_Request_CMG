import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MSG } from '@cm/shared';
import { buildApp, resetDb, signIn, startDb, stopDb } from './harness.js';
import { seed } from '../seed/seed.js';

/** Services, Software and Certification: typed-in work lines, like sub-contract work, numbered MR-. */
let app: Express;
let site: Awaited<ReturnType<typeof signIn>>;
let projectId = '';
const due = () => new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
const work = (name: string, category: string) => ({
  newItemName: name,
  newCategory: category,
  newUnit: 'Nos',
  unit: 'Nos',
  qty: 2,
  rate: 1500,
  description: `${name} for level 2`,
  measurement: '-',
  boqRef: 'L2',
});

beforeAll(async () => {
  await startDb();
  app = await buildApp();
  await resetDb();
  await seed();
  site = await signIn(app, 'site1', 'demo123');
  const reference = await site.get('/api/reference');
  projectId = reference.body.projects.find((p: { code: string }) => p.code === 'PRJ-0114').id;
}, 180_000);

afterAll(stopDb);

describe('new request types', () => {
  for (const [type, category] of [
    ['SERVICES', 'Services'],
    ['SOFTWARE', 'Software'],
    ['CERTIFICATION', 'Certification'],
  ] as const) {
    it(`${type}: takes typed-in work, numbered MR-, no delivery place`, async () => {
      const res = await site.post('/api/mrs').send({
        projectId,
        requiredDate: due(),
        requestType: type,
        submit: true,
        lines: [work(`${category} work`, category)],
      });
      expect(res.status).toBe(201);
      const mr = (await site.get(`/api/mrs/${res.body.id}`)).body;
      expect(mr.requestType).toBe(type);
      expect(mr.no).toMatch(/^MR-/);
      expect(mr.deliverTo || '').toBe('');
      expect(mr.lines[0]).toMatchObject({ newItemName: `${category} work`, newCategory: category, rate: 1500 });
    });
  }

  it('a material request still refuses typed-in lines', async () => {
    const res = await site.post('/api/mrs').send({
      projectId,
      requiredDate: due(),
      requestType: 'MATERIAL',
      deliverTo: 'SITE',
      submit: true,
      lines: [work('Something new', 'General')],
    });
    expect(res.status).toBe(400);
    expect(res.body.message ?? res.body.error).toContain(MSG.mrNoNewItems);
  });
});
