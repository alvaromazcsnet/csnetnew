import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrganisation, type Db } from '../src/db/db.js';
import { testDb } from './helpers.js';

describe('database rules', () => {
  let db: Db;
  let harbourside: string;
  let northside: string;

  beforeAll(async () => {
    db = await testDb();
    const orgs = await db.query<{ id: string; slug: string }>('select id, slug from organisations');
    harbourside = orgs.find((o) => o.slug === 'harbourside')!.id;
    northside = orgs.find((o) => o.slug === 'northside')!.id;
  });
  afterAll(() => db.close());

  it("only shows an organisation's own configuration, even to a query with no filter", async () => {
    const seenByHarbourside = await withOrganisation(db, harbourside, (tx) => tx.query<{ org_id: string }>('select org_id from lists'));
    const seenByNorthside = await withOrganisation(db, northside, (tx) => tx.query('select * from lists'));

    expect(seenByHarbourside.length).toBeGreaterThan(0);
    expect(seenByHarbourside.every((row) => row.org_id === harbourside)).toBe(true);
    expect(seenByNorthside).toEqual([]);
  });

  it("refuses to write a row into another organisation", async () => {
    await expect(
      withOrganisation(db, northside, (tx) => tx.query(`insert into lists (org_id, key, name) values ($1, 'sneaky', 'Sneaky')`, [harbourside])),
    ).rejects.toThrow(/row-level security/);
  });

  it("can't change another organisation's rows", async () => {
    const changed = await withOrganisation(db, northside, (tx) => tx.query(`update lists set name = 'Changed' returning id`));
    expect(changed).toEqual([]);
  });

  it('never deletes configuration', async () => {
    await expect(withOrganisation(db, harbourside, (tx) => tx.query('delete from list_items'))).rejects.toThrow(/permission denied/);
  });

  it('keeps the audit log append-only', async () => {
    await db.query(`insert into audit_events (action, outcome) values ('test', 'ok')`);
    await expect(db.query(`update audit_events set action = 'changed'`)).rejects.toThrow(/append-only/);
    await expect(db.query('delete from audit_events')).rejects.toThrow(/append-only/);
    await expect(db.query('truncate audit_events')).rejects.toThrow(/append-only/);
  });

  it('leaves no organisation access behind after a transaction', async () => {
    await withOrganisation(db, harbourside, (tx) => tx.query('select 1'));
    const [row] = await db.query<{ org: string | null; role: string }>(`select current_setting('app.org_id', true) as org, current_user as role`);
    expect(row!.org || null).toBeNull();
    expect(row!.role).not.toBe('csnet_app');
  });
});
