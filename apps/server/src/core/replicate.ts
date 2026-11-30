import type { Db } from '../db/db.js';
import { withOrganisation } from '../db/db.js';
import type { Actor } from './actor.js';
import { savePendingChange, type Preview, type ProposeOptions, type Step } from './changes.js';
import { findActivityType, findList } from './configuration.js';
import { findInstrument } from './instruments.js';
import { invalid, notFound } from './errors.js';
import { resolveOrganisation, type Organisation } from './organisations.js';

export const MAX_REPLICATION_TARGETS = 20;

export type ReplicationInput = {
  fromOrganisation: string;
  kind: 'list' | 'activity_type' | 'instrument';
  key: string;
  toOrganisations: string[];
};

/**
 * Plans copying a list or an activity type from one organisation to others. Records match by key; list items match
 * by value. Rules:
 *  - missing in the target: created;
 *  - list items missing in the target: added;
 *  - anything that exists in the target with different values: left as it is, and reported;
 *  - items only in the target: left alone;
 *  - system lists in the target: never changed.
 * The result is a preview, applied with csnet_apply_change like any other change.
 */
export async function proposeReplication(db: Db, actor: Actor, input: ReplicationInput, options: ProposeOptions): Promise<Preview> {
  const source = await resolveOrganisation(db, input.fromOrganisation);
  const targets = await resolveTargets(db, source, input.toOrganisations);
  const steps: Step[] = [];
  let sourceName = input.key;
  const notes = new Map<string, string[]>();
  const note = (org: Organisation, text: string) => notes.set(org.name, [...(notes.get(org.name) ?? []), text]);

  if (input.kind === 'list') {
    const list = await withOrganisation(db, source.id, (tx) => findList(tx, input.key));
    if (!list) throw notFound(`${source.name} has no list "${input.key}".`);
    sourceName = list.name;
    const items = list.items.filter((i) => i.active);

    for (const target of targets) {
      const base = { orgId: target.id, orgName: target.name };
      const existing = await withOrganisation(db, target.id, (tx) => findList(tx, input.key));
      if (!existing) {
        steps.push({
          ...base,
          op: 'create_list',
          key: list.key,
          name: list.name,
          description: list.description,
          items: items.map((i) => ({ value: i.value, label: i.label, sortOrder: i.sortOrder })),
        });
        continue;
      }
      if (existing.isSystem) {
        note(target, `"${existing.name}" is a system list here, so it was left alone.`);
        continue;
      }
      if (existing.name !== list.name) note(target, `The list is called "${existing.name}" here (not "${list.name}"). Left as it is.`);

      const targetItems = new Map(existing.items.map((i) => [i.value.toLowerCase(), i]));
      let nextSort = Math.max(0, ...existing.items.map((i) => i.sortOrder)) + 10;
      for (const item of items) {
        const match = targetItems.get(item.value.toLowerCase());
        if (!match) {
          steps.push({ ...base, op: 'add_list_item', listKey: existing.key, listId: existing.id, value: item.value, label: item.label, sortOrder: nextSort });
          nextSort += 10;
        } else if (match.label !== item.label || !match.active) {
          note(target, `Item "${item.value}" differs here (${match.active ? `"${match.label}"` : 'switched off'}). Left as it is.`);
        }
      }
      const sourceValues = new Set(items.map((i) => i.value.toLowerCase()));
      const onlyHere = existing.items.filter((i) => i.active && !sourceValues.has(i.value.toLowerCase())).length;
      if (onlyHere > 0) note(target, `${onlyHere} item${onlyHere === 1 ? '' : 's'} only in this organisation, left alone.`);
    }
  } else if (input.kind === 'instrument') {
    const instrument = await withOrganisation(db, source.id, (tx) => findInstrument(tx, input.key));
    if (!instrument) throw notFound(`${source.name} has no instrument "${input.key}".`);
    if (!instrument.published) throw invalid(`Publish "${instrument.name}" in ${source.name} before copying it.`);
    sourceName = instrument.name;
    for (const target of targets) {
      const existing = await withOrganisation(db, target.id, (tx) => findInstrument(tx, input.key));
      if (existing) {
        note(target, `"${existing.name}" already exists here. Left as it is.`);
        continue;
      }
      steps.push({
        orgId: target.id,
        orgName: target.name,
        op: 'create_instrument',
        key: instrument.key,
        name: instrument.name,
        definition: instrument.published,
        summary: [`Version ${instrument.publishedVersion} from ${source.name}, as a draft to review and publish`],
      });
      if (instrument.published.licence?.status === 'licensed') note(target, `Licensed instrument: only use it if ${target.name} holds a licence to use it electronically.`);
    }
  } else {
    const type = await withOrganisation(db, source.id, (tx) => findActivityType(tx, input.key));
    if (!type) throw notFound(`${source.name} has no activity type "${input.key}".`);
    sourceName = type.name;
    for (const target of targets) {
      const existing = await withOrganisation(db, target.id, (tx) => findActivityType(tx, input.key));
      if (!existing) {
        steps.push({ orgId: target.id, orgName: target.name, op: 'create_activity_type', key: type.key, name: type.name, description: type.description, active: type.active });
      } else if (existing.name !== type.name || existing.description !== type.description || existing.active !== type.active) {
        note(target, `"${existing.name}" already exists here with different details. Left as it is.`);
      } else {
        note(target, `"${existing.name}" is already the same here.`);
      }
    }
  }

  const what = { list: 'the list', activity_type: 'the activity type', instrument: 'the instrument' }[input.kind] + ` "${sourceName}"`;
  return savePendingChange(db, actor, 'replication', `Copy ${what} from ${source.name} to ${targets.map((t) => t.name).join(', ')}`, steps, notes, options);
}

async function resolveTargets(db: Db, source: Organisation, references: string[]): Promise<Organisation[]> {
  if (references.length === 0) throw invalid('Name at least one organisation to copy to.');
  if (references.length > MAX_REPLICATION_TARGETS) throw invalid(`Copy to at most ${MAX_REPLICATION_TARGETS} organisations at a time.`);
  const targets = new Map<string, Organisation>();
  for (const reference of references) {
    const org = await resolveOrganisation(db, reference);
    if (org.id === source.id) throw invalid(`${org.name} is the organisation being copied from.`);
    targets.set(org.id, org);
  }
  return [...targets.values()];
}
