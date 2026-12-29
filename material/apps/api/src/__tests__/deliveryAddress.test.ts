import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, resetDb, signIn, startDb, stopDb } from './harness.js';
import { seed } from '../seed/seed.js';

/** A project's site address and the company's store address are kept until changed here. */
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

describe('delivery addresses', () => {
  it('a project keeps its site address until it is changed', async () => {
    const [project] = (await admin.get('/api/admin/projects')).body;
    const saved = await admin
      .put(`/api/admin/projects/${project.id}`)
      .send({ code: project.code, name: project.name, address: 'Plot 1\nChennai 600115' })
      .expect(200);
    expect(saved.body.address).toBe('Plot 1\nChennai 600115');

    // Saved without an address (an older screen): the address stays.
    const again = await admin
      .put(`/api/admin/projects/${project.id}`)
      .send({ code: project.code, name: `${project.name} 2` })
      .expect(200);
    expect(again.body.address).toBe('Plot 1\nChennai 600115');

    const reference = await admin.get('/api/reference');
    expect(reference.body.projects.find((p: { id: string }) => p.id === project.id).address).toBe(
      'Plot 1\nChennai 600115',
    );
  });

  it('a company keeps its store address until it is changed', async () => {
    const [company] = (await admin.get('/api/admin/companies')).body;
    const { id, rv, createdAt, updatedAt, logoUrl, storeAddress, ...rest } = company;
    const saved = await admin
      .put(`/api/admin/companies/${id}`)
      .send({ ...rest, storeAddress: 'Main store, Guindy' })
      .expect(200);
    expect(saved.body.storeAddress).toBe('Main store, Guindy');
    const again = await admin.put(`/api/admin/companies/${id}`).send(rest).expect(200);
    expect(again.body.storeAddress).toBe('Main store, Guindy');
  });
});
