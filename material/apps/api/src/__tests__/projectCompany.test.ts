import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOF_COMPANY } from '@cm/shared';
import { buildApp, resetDb, signIn, startDb, stopDb } from './harness.js';
import { seed } from '../seed/seed.js';
import { trackOfProject } from '../lib/track.js';

/** A project's company is any Payment app company; only LAB OF FUTURE changes the flow. */
let app: Express;
let admin: Awaited<ReturnType<typeof signIn>>;

beforeAll(async () => {
  await startDb();
  app = await buildApp();
  await resetDb();
  await seed();
  admin = await signIn(app, 'admin', 'demo123');
}, 180_000);

afterAll(stopDb);

const save = async (company: string) => {
  const [project] = (await admin.get('/api/admin/projects')).body;
  const res = await admin
    .put(`/api/admin/projects/${project.id}`)
    .send({ code: project.code, name: project.name, company });
  return { res, id: project.id as string };
};

describe('project company', () => {
  it('keeps any company by name, on the usual flow', async () => {
    const { res, id } = await save('  NAIL   IT ');
    expect(res.status).toBe(200);
    expect(res.body.company).toBe('NAIL IT');
    expect(await trackOfProject(id)).toBe('');
  });

  it('keeps TOP ROCK GLOBAL as blank, as before', async () => {
    const { res } = await save('Top Rock Global');
    expect(res.status).toBe(200);
    expect(res.body.company).toBe('');
  });

  it('LAB OF FUTURE still gives its own flow', async () => {
    const { res, id } = await save(LOF_COMPANY);
    expect(res.body.company).toBe(LOF_COMPANY);
    expect(await trackOfProject(id)).toBe('LOF');
  });
});
