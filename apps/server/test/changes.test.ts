import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '../src/core/actor.js';
import { applyChange, cancelChange, proposeActivityTypeChange, proposeListChange } from '../src/core/changes.js';
import { getConfiguration, getList } from '../src/core/configuration.js';
import { resolveOrganisation } from '../src/core/organisations.js';
import type { Db } from '../src/db/db.js';
import { testActor, testDb } from './helpers.js';

const options = { previewMinutes: 15 };

describe('previewed configuration changes', () => {
  let db: Db;
  let alex: Actor;
  let lee: Actor;
  let harbourside: string;

  beforeAll(async () => {
    db = await testDb();
    alex = await testActor(db, 'alex');
    lee = await testActor(db, 'lee');
    harbourside = (await resolveOrganisation(db, 'harbourside')).id;
  });
  afterAll(() => db.close());

  it('creates a list only once the preview is applied', async () => {
    const preview = await proposeListChange(
      db,
      alex,
      { organisation: 'Harbourside Family Services (test)', listKey: 'housing_status', name: 'Housing status', addItems: [{ value: 'renting', label: 'Renting' }, { value: 'own', label: 'Own home' }] },
      options,
    );
    expect(preview.changeId).toBeTruthy();
    expect(preview.organisations[0]!.changes[0]!.action).toBe('Create list');
    await expect(getList(db, harbourside, 'housing_status')).rejects.toThrow(/No list/);

    const result = await applyChange(db, alex, preview.changeId!);

    expect(result.applied).toBe(1);
    const list = await getList(db, harbourside, 'housing_status');
    expect(list.items.map((i) => i.value)).toEqual(['renting', 'own']);
  });

  it('records each applied change with before and after values', async () => {
    const preview = await proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'referral_source', updateItems: [{ value: 'gp', label: 'General practitioner' }] }, options);
    await applyChange(db, alex, preview.changeId!);

    const [event] = await db.query<{ actor_email: string; org_id: string; target_id: string; before: { label: string }; after: { label: string } }>(
      `select actor_email, org_id, target_id, before, after from audit_events where action = 'config.update_list_item' order by id desc limit 1`,
    );
    expect(event).toMatchObject({ actor_email: alex.email, org_id: harbourside, target_id: 'referral_source/gp' });
    expect(event!.before.label).toBe('GP');
    expect(event!.after.label).toBe('General practitioner');
  });

  it('works once only', async () => {
    const preview = await proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'referral_source', addItems: [{ value: 'hospital', label: 'Hospital' }] }, options);
    await applyChange(db, alex, preview.changeId!);
    await expect(applyChange(db, alex, preview.changeId!)).rejects.toThrow(/already applied/);
  });

  it("can't be applied by someone else, and looks missing to them", async () => {
    const preview = await proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'referral_source', addItems: [{ value: 'court', label: 'Court' }] }, options);
    await expect(applyChange(db, lee, preview.changeId!)).rejects.toThrow('No change with that id.');
    await expect(applyChange(db, alex, '00000000-0000-4000-8000-000000000000')).rejects.toThrow('No change with that id.');
  });

  it('expires', async () => {
    const preview = await proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'referral_source', addItems: [{ value: 'church', label: 'Church' }] }, options);
    await db.query(`update pending_changes set expires_at = now() - interval '1 second' where id = $1`, [preview.changeId]);
    await expect(applyChange(db, alex, preview.changeId!)).rejects.toThrow(/expired/);
  });

  it('applies nothing if the record changed after the preview', async () => {
    const first = await proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'referral_source', updateItems: [{ value: 'school', label: 'School (any)' }] }, options);
    const second = await proposeListChange(db, lee, { organisation: 'harbourside', listKey: 'referral_source', updateItems: [{ value: 'school', label: 'School or TAFE' }], addItems: [{ value: 'tafe', label: 'TAFE' }] }, options);
    await applyChange(db, alex, first.changeId!);

    await expect(applyChange(db, lee, second.changeId!)).rejects.toThrow(/changed after the preview/);

    const list = await getList(db, harbourside, 'referral_source');
    expect(list.items.find((i) => i.value === 'school')!.label).toBe('School (any)');
    expect(list.items.some((i) => i.value === 'tafe')).toBe(false);
    const [row] = await db.query<{ status: string }>('select status from pending_changes where id = $1', [second.changeId]);
    expect(row!.status).toBe('failed');
  });

  it("refuses system lists", async () => {
    await expect(proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'gender', addItems: [{ value: 'x', label: 'X' }] }, options)).rejects.toThrow(/system list/);
  });

  it('refuses a preview that changes nothing', async () => {
    await expect(proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'referral_source', name: 'Referral source' }, options)).rejects.toThrow(/Nothing would change/);
  });

  it('refuses adding an item that already exists, or updating one that does not', async () => {
    await expect(proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'referral_source', addItems: [{ value: 'SELF', label: 'Self' }] }, options)).rejects.toThrow(/already has an item/);
    await expect(proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'referral_source', updateItems: [{ value: 'nope', label: 'Nope' }] }, options)).rejects.toThrow(/has no item/);
  });

  it('clears a description with null and leaves it alone when omitted', async () => {
    const cleared = await proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'referral_source', description: null }, options);
    await applyChange(db, alex, cleared.changeId!);
    expect((await getList(db, harbourside, 'referral_source')).description).toBeNull();

    const renamed = await proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'referral_source', description: 'Who referred the client' }, options);
    await applyChange(db, alex, renamed.changeId!);
    const again = await proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'referral_source', name: 'Referral sources' }, options);
    await applyChange(db, alex, again.changeId!);
    expect((await getList(db, harbourside, 'referral_source')).description).toBe('Who referred the client');
  });

  it('switches items off instead of deleting them', async () => {
    const preview = await proposeListChange(db, alex, { organisation: 'harbourside', listKey: 'referral_source', updateItems: [{ value: 'self', active: false }] }, options);
    expect(preview.organisations[0]!.changes[0]!.action).toBe('Switch off item');
    await applyChange(db, alex, preview.changeId!);
    const item = (await getList(db, harbourside, 'referral_source')).items.find((i) => i.value === 'self');
    expect(item!.active).toBe(false);
  });

  it('creates and updates activity types', async () => {
    const created = await proposeActivityTypeChange(db, alex, { organisation: 'harbourside', key: 'tenancy_support', name: 'Tenancy Support' }, options);
    await applyChange(db, alex, created.changeId!);
    const updated = await proposeActivityTypeChange(db, alex, { organisation: 'harbourside', key: 'tenancy_support', active: false }, options);
    expect(updated.organisations[0]!.changes[0]).toMatchObject({ before: { active: true }, after: { active: false } });
    await applyChange(db, alex, updated.changeId!);

    const configuration = await getConfiguration(db, harbourside);
    expect(configuration.activityTypes.find((t) => t.key === 'tenancy_support')!.active).toBe(false);
  });

  it('can be cancelled', async () => {
    const preview = await proposeActivityTypeChange(db, alex, { organisation: 'harbourside', key: 'cancelled_one', name: 'Never' }, options);
    await cancelChange(db, alex, preview.changeId!);
    await expect(applyChange(db, alex, preview.changeId!)).rejects.toThrow(/already cancelled/);
  });

  it('refuses unknown or ambiguous organisations rather than guessing', async () => {
    await expect(proposeActivityTypeChange(db, alex, { organisation: 'Harbour', key: 'x_y', name: 'X' }, options)).rejects.toThrow(/No organisation called/);
  });
});
