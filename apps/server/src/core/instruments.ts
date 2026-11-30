import type { Db, Sql } from '../db/db.js';
import { withOrganisation } from '../db/db.js';
import { allItems, describeChanges, normalize, same, score, SCHEMA, validate, type Definition, type Responses, type Result } from '../measure/engine.js';
import type { Actor } from './actor.js';
import { savePendingChange, type Preview, type ProposeOptions, type Step } from './changes.js';
import { invalid, notFound } from './errors.js';
import { resolveOrganisation } from './organisations.js';

/**
 * Measurement instruments: each organisation has its own copies, edited as a draft and published as numbered
 * versions. Every change goes through the same preview-then-apply flow and audit as the rest of the configuration.
 */

export const MAX_DEFINITION_BYTES = 512 * 1024;
const MAX_QUESTIONS = 500;

export type InstrumentSummary = {
  id: string;
  key: string;
  name: string;
  licenceStatus: string;
  publishedVersion: number | null;
  draftVersion: number;
  active: boolean;
  questionCount: number;
  unpublishedChanges: boolean;
};

export type Instrument = InstrumentSummary & { draft: Definition; published: Definition | null };

type Row = {
  id: string;
  key: string;
  name: string;
  licence_status: string;
  published_version: number | null;
  draft_version: number;
  active: boolean;
  draft: Definition;
  published: Definition | null;
};

const select = `select i.id, i.key, i.name, i.licence_status, i.published_version, i.draft_version, i.active, i.draft, v.definition as published
  from measure_instruments i
  left join measure_instrument_versions v on v.instrument_id = i.id and v.version = i.published_version`;

function toInstrument(row: Row): Instrument {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    licenceStatus: row.licence_status,
    publishedVersion: row.published_version,
    draftVersion: row.draft_version,
    active: row.active,
    questionCount: allItems(row.draft).filter((x) => !['info', 'break'].includes(x.item.type ?? '')).length,
    unpublishedChanges: !row.published || !same(row.published, row.draft),
    draft: row.draft,
    published: row.published,
  };
}

export async function findInstrument(tx: Sql, key: string): Promise<Instrument | undefined> {
  const [row] = await tx.query<Row>(`${select} where i.key = $1`, [key]);
  return row ? toInstrument(row) : undefined;
}

export async function listInstruments(db: Db, organisationId: string): Promise<InstrumentSummary[]> {
  const rows = await withOrganisation(db, organisationId, (tx) => tx.query<Row>(`${select} order by i.name`));
  return rows.map((row) => {
    const { draft: _draft, published: _published, ...summary } = toInstrument(row);
    return summary;
  });
}

export async function getInstrument(db: Db, organisationId: string, key: string): Promise<Instrument> {
  const instrument = await withOrganisation(db, organisationId, (tx) => findInstrument(tx, key));
  if (!instrument) throw notFound(`No instrument "${key}" in this organisation.`);
  return instrument;
}

/** The instrument key used in CSnet, made from the definition's id ("peem-v2" becomes "peem_v2"). */
export function keyFor(definition: Definition): string {
  const key = String(definition.id ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/, '')
    .slice(0, 60);
  return key.length >= 2 ? key : `instrument_${key || 'new'}`;
}

/** Checks a definition someone (or an AI assistant) supplied. Throws with every error; returns the warnings. */
export function checkDefinition(input: unknown): { definition: Definition; warnings: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('The definition must be a JSON object in the csnet-measure/1 format.');
  const text = JSON.stringify(input);
  if (Buffer.byteLength(text) > MAX_DEFINITION_BYTES) throw invalid('That definition is too large (more than 512 KB).');
  const definition = normalize(JSON.parse(text) as Definition);
  if (definition.schema !== SCHEMA) throw invalid(`The definition's "schema" must be "${SCHEMA}".`);
  if (allItems(definition).length > MAX_QUESTIONS) throw invalid(`An instrument can have at most ${MAX_QUESTIONS} questions.`);
  const problems = validate(definition);
  const errors = problems.filter((p) => p.level === 'error').map((p) => p.message);
  if (errors.length) throw invalid(`The instrument can't be saved yet: ${errors.join(' ')}`);
  return { definition, warnings: problems.filter((p) => p.level === 'warning').map((p) => p.message) };
}

export async function proposeInstrumentSave(
  db: Db,
  actor: Actor,
  input: { organisation: string; definition: unknown; key?: string | undefined },
  options: ProposeOptions,
): Promise<Preview> {
  const org = await resolveOrganisation(db, input.organisation);
  const { definition, warnings } = checkDefinition(input.definition);
  const key = input.key ?? keyFor(definition);
  const step = await withOrganisation(db, org.id, async (tx): Promise<Step | null> => {
    const existing = await findInstrument(tx, key);
    const base = { orgId: org.id, orgName: org.name, key };
    if (!existing) return { ...base, op: 'create_instrument', name: definition.name, definition, summary: describeChanges(null, definition) };
    if (same(existing.draft, definition)) return null;
    return { ...base, op: 'update_instrument', id: existing.id, expectedDraftVersion: existing.draftVersion, before: existing.draft, after: definition, summary: describeChanges(existing.draft, definition) };
  });
  if (!step) throw invalid('Nothing would change: the draft already looks like that.');
  const notes = new Map<string, string[]>();
  const licenceNote = definition.licence?.status === 'licensed' ? [`Licensed instrument: only use it if ${org.name} holds a licence to use it electronically.`] : [];
  if (warnings.length || licenceNote.length) notes.set(org.name, [...warnings, ...licenceNote]);
  const verb = step.op === 'create_instrument' ? 'Create' : 'Change the draft of';
  return savePendingChange(db, actor, 'instrument', `${verb} the instrument "${definition.name}" in ${org.name}`, [step], notes, options);
}

export async function proposeInstrumentPublish(db: Db, actor: Actor, input: { organisation: string; key: string }, options: ProposeOptions): Promise<Preview> {
  const org = await resolveOrganisation(db, input.organisation);
  const instrument = await getInstrument(db, org.id, input.key);
  const { definition, warnings } = checkDefinition(instrument.draft);
  if (instrument.published && same(instrument.published, definition)) {
    throw invalid(`Version ${instrument.publishedVersion} is already the same as the draft. Change the draft first.`);
  }
  const version = (instrument.publishedVersion ?? 0) + 1;
  const step: Step = {
    orgId: org.id,
    orgName: org.name,
    op: 'publish_instrument',
    key: instrument.key,
    id: instrument.id,
    expectedDraftVersion: instrument.draftVersion,
    version,
    definition,
    summary: instrument.published ? describeChanges(instrument.published, definition) : ['First published version'],
  };
  const notes = new Map<string, string[]>();
  notes.set(org.name, ['Published versions can\'t be changed. Results will record which version was used.', ...warnings]);
  return savePendingChange(db, actor, 'instrument', `Publish version ${version} of "${instrument.name}" in ${org.name}`, [step], notes, options);
}

export async function proposeInstrumentActive(db: Db, actor: Actor, input: { organisation: string; key: string; active: boolean }, options: ProposeOptions): Promise<Preview> {
  const org = await resolveOrganisation(db, input.organisation);
  const instrument = await getInstrument(db, org.id, input.key);
  if (instrument.active === input.active) throw invalid(`"${instrument.name}" is already ${input.active ? 'switched on' : 'switched off'}.`);
  const step: Step = {
    orgId: org.id,
    orgName: org.name,
    op: 'set_instrument_active',
    key: instrument.key,
    id: instrument.id,
    expectedDraftVersion: instrument.draftVersion,
    before: { active: instrument.active },
    after: { active: input.active },
  };
  return savePendingChange(db, actor, 'instrument', `${input.active ? 'Switch on' : 'Switch off'} "${instrument.name}" in ${org.name}`, [step], new Map(), options);
}

/** Scores test answers against the draft or the published version. Nothing is stored. */
export async function tryInstrument(db: Db, organisationId: string, key: string, responses: Responses, which: 'draft' | 'published'): Promise<Result & { version: number | 'draft' }> {
  const instrument = await getInstrument(db, organisationId, key);
  const definition = which === 'published' ? instrument.published : instrument.draft;
  if (!definition) throw invalid(`"${instrument.name}" hasn't been published yet. Try the draft instead.`);
  return { ...score(definition, responses), version: which === 'published' ? instrument.publishedVersion! : 'draft' };
}
