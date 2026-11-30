import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '../src/core/actor.js';
import { applyChange } from '../src/core/changes.js';
import { getConfiguration, getList } from '../src/core/configuration.js';
import { resolveOrganisation } from '../src/core/organisations.js';
import { proposeReplication } from '../src/core/replicate.js';
import type { Db } from '../src/db/db.js';
import { testActor, testDb } from './helpers.js';

const options = { previewMinutes: 15 };

describe('copying configuration between organisations', () => {
  let db: Db;
  let alex: Actor;
  let harbourside: string;
  let northside: string;

  beforeAll(async () => {
    db = await testDb();
    alex = await testActor(db);
    harbourside = (await resolveOrganisation(db, 'harbourside')).id;
    northside = (await resolveOrganisation(db, 'northside')).id;
    // Make Harbourside's GP item differ from the template, and add an item only Harbourside has.
    await db.query(`set role csnet_app`);
    await db.query(`select set_config('app.org_id', $1, false)`, [harbourside]);
    await db.query(`update list_items set label = 'Doctor' where value = 'gp'`);
    await db.query(`insert into list_items (org_id, list_id, value, label, sort_order) select org_id, id, 'local', 'Local only', 99 from lists where key = 'referral_source'`);
    await db.query(`select set_config('app.org_id', '', false)`);
    await db.query(`reset role`);
  });
  afterAll(() => db.close());

  it('creates what is missing, adds missing items, and leaves differences alone', async () => {
    const preview = await proposeReplication(db, alex, { fromOrganisation: 'template', kind: 'list', key: 'referral_source', toOrganisations: ['harbourside', 'northside'] }, options);

    const byOrg = Object.fromEntries(preview.organisations.map((o) => [o.organisation, o]));
    const harbour = byOrg['Harbourside Family Services (test)']!;
    const north = byOrg['Northside Youth Service (test)']!;
    expect(north.changes.map((c) => c.action)).toEqual(['Create list']);
    expect(harbour.changes.map((c) => c.target)).toEqual(['referral_source / police']);
    expect(harbour.notes.join(' ')).toMatch(/"gp" differs here/);
    expect(harbour.notes.join(' ')).toMatch(/1 item only in this organisation/);

    await applyChange(db, alex, preview.changeId!);

    const harbourList = await getList(db, harbourside, 'referral_source');
    expect(harbourList.items.find((i) => i.value === 'gp')!.label).toBe('Doctor');
    expect(harbourList.items.some((i) => i.value === 'local')).toBe(true);
    expect(harbourList.items.some((i) => i.value === 'police')).toBe(true);
    expect((await getList(db, northside, 'referral_source')).items.map((i) => i.value)).toEqual(['self', 'gp', 'school', 'police']);
  });

  it('applies to every organisation or none', async () => {
    const preview = await proposeReplication(db, alex, { fromOrganisation: 'template', kind: 'activity_type', key: 'financial_counselling', toOrganisations: ['harbourside', 'northside'] }, options);
    // Someone creates it in Northside between the preview and the apply.
    await db.query(`set role csnet_app`);
    await db.query(`select set_config('app.org_id', $1, false)`, [northside]);
    await db.query(`insert into activity_types (org_id, key, name) values ($1, 'financial_counselling', 'Money help')`, [northside]);
    await db.query(`select set_config('app.org_id', '', false)`);
    await db.query(`reset role`);

    await expect(applyChange(db, alex, preview.changeId!)).rejects.toThrow(/created after the preview/);
    const harbour = await getConfiguration(db, harbourside);
    expect(harbour.activityTypes.some((t) => t.key === 'financial_counselling')).toBe(false);
  });

  it('never changes system lists', async () => {
    const preview = await proposeReplication(db, alex, { fromOrganisation: 'template', kind: 'list', key: 'gender', toOrganisations: ['harbourside'] }, options);
    expect(preview.changeId).toBeNull();
    expect(preview.organisations[0]!.notes[0]).toMatch(/system list/);
  });

  it('refuses copying to the source, and too many targets', async () => {
    await expect(proposeReplication(db, alex, { fromOrganisation: 'template', kind: 'list', key: 'referral_source', toOrganisations: ['template'] }, options)).rejects.toThrow(/being copied from/);
    await expect(
      proposeReplication(db, alex, { fromOrganisation: 'template', kind: 'list', key: 'referral_source', toOrganisations: Array.from({ length: 21 }, () => 'northside') }, options),
    ).rejects.toThrow(/at most 20/);
  });
});
