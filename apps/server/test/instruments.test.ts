import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '../src/core/actor.js';
import { applyChange } from '../src/core/changes.js';
import { getInstrument, listInstruments, proposeInstrumentActive, proposeInstrumentPublish, proposeInstrumentSave, tryInstrument } from '../src/core/instruments.js';
import { resolveOrganisation } from '../src/core/organisations.js';
import { proposeReplication } from '../src/core/replicate.js';
import { withOrganisation, type Db } from '../src/db/db.js';
import { exampleInstrument } from '../src/measure/format.js';
import { testActor, testDb } from './helpers.js';

const options = { previewMinutes: 15 };
const definition = () => JSON.parse(JSON.stringify(exampleInstrument));

describe('measurement instruments', () => {
  let db: Db;
  let alex: Actor;
  let harbourside: string;
  let template: string;

  beforeAll(async () => {
    db = await testDb();
    alex = await testActor(db);
    harbourside = (await resolveOrganisation(db, 'harbourside')).id;
    template = (await resolveOrganisation(db, 'template')).id;
  });
  afterAll(() => db.close());

  it('has the example instrument published in the template', async () => {
    const [instrument] = await listInstruments(db, template);
    expect(instrument).toMatchObject({ key: 'weekly_wellbeing_check', publishedVersion: 1, questionCount: 5, unpublishedChanges: false });
  });

  it('copies a published instrument to another organisation as a draft', async () => {
    const preview = await proposeReplication(db, alex, { fromOrganisation: 'template', kind: 'instrument', key: 'weekly_wellbeing_check', toOrganisations: ['harbourside'] }, options);
    expect(preview.organisations[0]!.changes[0]!.action).toBe('Create instrument (draft)');
    await applyChange(db, alex, preview.changeId!);
    const copied = await getInstrument(db, harbourside, 'weekly_wellbeing_check');
    expect(copied.publishedVersion).toBeNull();
    expect(copied.draft).toEqual(exampleInstrument);
  });

  it('publishes numbered versions that never change, and edits the draft separately', async () => {
    const first = await proposeInstrumentPublish(db, alex, { organisation: 'harbourside', key: 'weekly_wellbeing_check' }, options);
    await applyChange(db, alex, first.changeId!);

    const edited = definition();
    edited.sections[0].items[1].text = 'I slept badly';
    const save = await proposeInstrumentSave(db, alex, { organisation: 'harbourside', definition: edited }, options);
    expect(save.organisations[0]!.changes[0]).toMatchObject({ action: 'Update instrument draft', after: { changes: 'Changed: 2. I slept badly' } });
    await applyChange(db, alex, save.changeId!);

    let instrument = await getInstrument(db, harbourside, 'weekly_wellbeing_check');
    expect(instrument.publishedVersion).toBe(1);
    expect(instrument.unpublishedChanges).toBe(true);
    expect(instrument.published!.sections![0]!.items![1]!.text).toBe('I had trouble sleeping');

    const second = await proposeInstrumentPublish(db, alex, { organisation: 'harbourside', key: 'weekly_wellbeing_check' }, options);
    expect(second.summary).toMatch(/Publish version 2/);
    await applyChange(db, alex, second.changeId!);
    instrument = await getInstrument(db, harbourside, 'weekly_wellbeing_check');
    expect(instrument.publishedVersion).toBe(2);

    const [v1] = await withOrganisation(db, harbourside, (tx) => tx.query<{ by: string }>(`select published_by as by from measure_instrument_versions where version = 1`));
    expect(v1!.by).toBe(alex.email);
    await expect(db.query(`set role csnet_app; update measure_instrument_versions set definition = '{}'`)).rejects.toThrow();
    await db.query('reset role');
  });

  it('refuses to save a definition with errors, and explains them', async () => {
    const broken = definition();
    broken.id = 'broken-one';
    broken.sections[0].items = [];
    broken.sections[1].items = [];
    await expect(proposeInstrumentSave(db, alex, { organisation: 'harbourside', definition: broken }, options)).rejects.toThrow(/Add at least one question/);
    await expect(proposeInstrumentSave(db, alex, { organisation: 'harbourside', definition: { schema: 'something-else' } }, options)).rejects.toThrow(/csnet-measure\/1/);
  });

  it('notes licensed instruments', async () => {
    const licensed = definition();
    licensed.id = 'licensed-example';
    licensed.name = 'Licensed example (made up)';
    licensed.licence = { status: 'licensed', holder: 'Harbourside' };
    const preview = await proposeInstrumentSave(db, alex, { organisation: 'harbourside', definition: licensed }, options);
    expect(preview.organisations[0]!.notes.join(' ')).toMatch(/holds a licence/);
  });

  it('scores test answers without saving anything', async () => {
    const result = await tryInstrument(db, harbourside, 'weekly_wellbeing_check', { q1: 0, q2: 3, q3: 3, q4: 2 }, 'published');
    expect(result.version).toBe(2);
    expect(result.scores[0]).toMatchObject({ value: 11, band: 'High' });
    expect(result.alerts).toHaveLength(1);
  });

  it('switches instruments off instead of deleting them', async () => {
    const preview = await proposeInstrumentActive(db, alex, { organisation: 'harbourside', key: 'weekly_wellbeing_check', active: false }, options);
    await applyChange(db, alex, preview.changeId!);
    expect((await getInstrument(db, harbourside, 'weekly_wellbeing_check')).active).toBe(false);
  });
});
