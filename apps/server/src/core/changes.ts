import type { Db, Sql } from '../db/db.js';
import { inOrganisation, withOrganisation } from '../db/db.js';
import type { Actor } from './actor.js';
import { audit } from './audit.js';
import { findActivityType, findList } from './configuration.js';
import { conflict, expired, forbidden, invalid, notFound, UserError } from './errors.js';
import { resolveOrganisation, type Organisation } from './organisations.js';
import type { Definition } from '../measure/engine.js';

/**
 * Every configuration change happens in two steps:
 *  1. propose: work out exactly what would change, with before and after values, and save it as a pending change;
 *  2. apply:   the same person confirms by applying it.
 * Applying runs every step in one transaction, checks each record still has the version the preview saw,
 * and writes the audit records in the same transaction. Either everything is applied or nothing is.
 */

type ItemFields = { label: string; sortOrder: number; active: boolean };
type ListFields = { name: string; description: string | null };
type ActivityTypeFields = { name: string; description: string | null; active: boolean };

export type Step = { orgId: string; orgName: string } & (
  | { op: 'create_list'; key: string; name: string; description: string | null; items: { value: string; label: string; sortOrder: number }[] }
  | { op: 'update_list'; key: string; listId: string; expectedVersion: number; before: ListFields; after: ListFields }
  | { op: 'add_list_item'; listKey: string; listId: string; value: string; label: string; sortOrder: number }
  | { op: 'update_list_item'; listKey: string; itemId: string; value: string; expectedVersion: number; before: ItemFields; after: ItemFields }
  | { op: 'create_activity_type'; key: string; name: string; description: string | null; active: boolean }
  | { op: 'update_activity_type'; key: string; id: string; expectedVersion: number; before: ActivityTypeFields; after: ActivityTypeFields }
  | { op: 'create_instrument'; key: string; name: string; definition: Definition; summary: string[] }
  | { op: 'update_instrument'; key: string; id: string; expectedDraftVersion: number; before: Definition; after: Definition; summary: string[] }
  | { op: 'publish_instrument'; key: string; id: string; expectedDraftVersion: number; version: number; definition: Definition; summary: string[] }
  | { op: 'set_instrument_active'; key: string; id: string; expectedDraftVersion: number; before: { active: boolean }; after: { active: boolean } }
);

export type Preview = {
  changeId: string | null;
  expiresAt: string | null;
  summary: string;
  organisations: { organisation: string; changes: PreviewLine[]; notes: string[] }[];
  howToApply: string;
};

type PreviewLine = { action: string; target: string; before?: unknown; after?: unknown };

export type ProposeOptions = { previewMinutes: number };

// ---------- lists ----------

export type ListChangeInput = {
  organisation: string;
  listKey: string;
  name?: string | undefined;
  /** undefined leaves the description as it is; null clears it. */
  description?: string | null | undefined;
  addItems?: { value: string; label: string; sortOrder?: number | undefined }[] | undefined;
  updateItems?: { value: string; label?: string | undefined; sortOrder?: number | undefined; active?: boolean | undefined }[] | undefined;
};

export async function proposeListChange(db: Db, actor: Actor, input: ListChangeInput, options: ProposeOptions): Promise<Preview> {
  const org = await resolveOrganisation(db, input.organisation);
  let listTitle = input.listKey;
  const steps = await withOrganisation(db, org.id, async (tx) => {
    const list = await findList(tx, input.listKey);
    if (list) listTitle = list.name;
    const base = { orgId: org.id, orgName: org.name };
    const out: Step[] = [];
    const addItems = input.addItems ?? [];
    const updateItems = input.updateItems ?? [];
    assertUnique(addItems.map((i) => i.value), 'addItems');
    assertUnique(updateItems.map((i) => i.value), 'updateItems');

    if (!list) {
      if (!input.name) throw invalid(`There's no list "${input.listKey}" in ${org.name} yet. Give a name to create it.`);
      if (updateItems.length > 0) throw invalid('A new list has no items to update. Use addItems.');
      out.push({
        ...base,
        op: 'create_list',
        key: input.listKey,
        name: input.name,
        description: input.description ?? null,
        items: addItems.map((item, index) => ({ value: item.value, label: item.label, sortOrder: item.sortOrder ?? (index + 1) * 10 })),
      });
      return out;
    }

    if (list.isSystem) throw forbidden(`"${list.name}" is a system list and can't be changed.`);

    const after: ListFields = {
      name: input.name ?? list.name,
      description: input.description === undefined ? list.description : input.description,
    };
    if (after.name !== list.name || after.description !== list.description) {
      out.push({
        ...base,
        op: 'update_list',
        key: list.key,
        listId: list.id,
        expectedVersion: list.version,
        before: { name: list.name, description: list.description },
        after,
      });
    }

    const byValue = new Map(list.items.map((item) => [item.value.toLowerCase(), item]));
    let nextSort = Math.max(0, ...list.items.map((i) => i.sortOrder)) + 10;
    for (const item of addItems) {
      if (byValue.has(item.value.toLowerCase())) {
        throw invalid(`"${list.name}" already has an item "${item.value}". Change that item instead of adding it again.`);
      }
      out.push({ ...base, op: 'add_list_item', listKey: list.key, listId: list.id, value: item.value, label: item.label, sortOrder: item.sortOrder ?? nextSort });
      nextSort += 10;
    }

    for (const change of updateItems) {
      const item = byValue.get(change.value.toLowerCase());
      if (!item) throw invalid(`"${list.name}" has no item "${change.value}". Add it as a new item instead.`);
      const before: ItemFields = { label: item.label, sortOrder: item.sortOrder, active: item.active };
      const next: ItemFields = {
        label: change.label ?? item.label,
        sortOrder: change.sortOrder ?? item.sortOrder,
        active: change.active ?? item.active,
      };
      if (next.label !== before.label || next.sortOrder !== before.sortOrder || next.active !== before.active) {
        out.push({ ...base, op: 'update_list_item', listKey: list.key, itemId: item.id, value: item.value, expectedVersion: item.version, before, after: next });
      }
    }
    return out;
  });

  if (steps.length === 0) throw invalid('Nothing would change: the list already looks like that.');
  const first = steps[0]!;
  const title = first.op === 'create_list' ? `Create the list "${first.name}"` : `Change the list "${listTitle}"`;
  return savePendingChange(db, actor, 'list', `${title} in ${org.name}`, steps, new Map(), options);
}

// ---------- activity types ----------

export type ActivityTypeChangeInput = {
  organisation: string;
  key: string;
  name?: string | undefined;
  description?: string | null | undefined;
  active?: boolean | undefined;
};

export async function proposeActivityTypeChange(db: Db, actor: Actor, input: ActivityTypeChangeInput, options: ProposeOptions): Promise<Preview> {
  const org = await resolveOrganisation(db, input.organisation);
  let typeTitle = input.name ?? input.key;
  const steps = await withOrganisation(db, org.id, async (tx) => {
    const existing = await findActivityType(tx, input.key);
    if (existing) typeTitle = existing.name;
    const base = { orgId: org.id, orgName: org.name };
    if (!existing) {
      if (!input.name) throw invalid(`There's no activity type "${input.key}" in ${org.name} yet. Give a name to create it.`);
      return [{ ...base, op: 'create_activity_type', key: input.key, name: input.name, description: input.description ?? null, active: input.active ?? true } satisfies Step];
    }
    const before: ActivityTypeFields = { name: existing.name, description: existing.description, active: existing.active };
    const after: ActivityTypeFields = {
      name: input.name ?? existing.name,
      description: input.description === undefined ? existing.description : input.description,
      active: input.active ?? existing.active,
    };
    if (after.name === before.name && after.description === before.description && after.active === before.active) return [];
    return [{ ...base, op: 'update_activity_type', key: existing.key, id: existing.id, expectedVersion: existing.version, before, after } satisfies Step];
  });

  if (steps.length === 0) throw invalid('Nothing would change: the activity type already looks like that.');
  const verb = steps[0]!.op === 'create_activity_type' ? 'Create' : 'Change';
  return savePendingChange(db, actor, 'activity_type', `${verb} the activity type "${typeTitle}" in ${org.name}`, steps, new Map(), options);
}

// ---------- saving, applying, cancelling ----------

export async function savePendingChange(
  db: Db,
  actor: Actor,
  kind: string,
  summary: string,
  steps: Step[],
  notes: Map<string, string[]>,
  options: ProposeOptions,
): Promise<Preview> {
  const orgNames = new Map<string, string>();
  for (const step of steps) orgNames.set(step.orgId, step.orgName);

  let changeId: string | null = null;
  let expiresAt: string | null = null;
  if (steps.length > 0) {
    const [row] = await db.query<{ id: string; expires_at: Date | string }>(
      `insert into pending_changes (staff_id, client_id, kind, summary, org_ids, steps, expires_at)
       values ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7)) returning id, expires_at`,
      [actor.staffId, actor.clientId, kind, summary, [...orgNames.keys()], JSON.stringify(steps), options.previewMinutes],
    );
    changeId = row!.id;
    expiresAt = new Date(row!.expires_at).toISOString();
    await audit(db, {
      action: 'change.proposed',
      outcome: 'ok',
      actor,
      targetType: 'change',
      targetId: changeId,
      detail: { kind, summary, organisations: [...orgNames.values()], steps: steps.length },
    });
  }

  const organisations = new Map<string, { organisation: string; changes: PreviewLine[]; notes: string[] }>();
  const entry = (name: string) => {
    let value = organisations.get(name);
    if (!value) {
      value = { organisation: name, changes: [], notes: [] };
      organisations.set(name, value);
    }
    return value;
  };
  for (const step of steps) entry(step.orgName).changes.push(describe(step));
  for (const [name, lines] of notes) entry(name).notes.push(...lines);

  return {
    changeId,
    expiresAt,
    summary,
    organisations: [...organisations.values()],
    howToApply: changeId
      ? `Nothing has changed yet. Show this preview to the person. If they confirm, call csnet_apply_change with changeId ${changeId} before it expires.`
      : 'Nothing needs to change.',
  };
}

export type ApplyResult = { changeId: string; applied: number; summary: string };

export async function applyChange(db: Db, actor: Actor, changeId: string): Promise<ApplyResult> {
  try {
    const result = await db.transaction(async (tx) => {
      const change = await lockChange(tx, actor, changeId);
      const steps = change.steps;
      await tx.query(`select set_config('app.actor', $1, true)`, [actor.email]);
      for (const step of steps) {
        await inOrganisation(tx, step.orgId, () => runStep(tx, step));
        await audit(tx, {
          action: `config.${step.op}`,
          outcome: 'ok',
          actor,
          orgId: step.orgId,
          targetType: targetType(step),
          targetId: targetId(step),
          before: 'before' in step ? step.before : null,
          after: afterValues(step),
          detail: { changeId },
        });
      }
      await tx.query(`update pending_changes set status = 'applied', finished_at = now(), result = $2 where id = $1`, [
        changeId,
        JSON.stringify({ applied: steps.length }),
      ]);
      await audit(tx, { action: 'change.applied', outcome: 'ok', actor, targetType: 'change', targetId: changeId, detail: { summary: change.summary, steps: steps.length } });
      return { changeId, applied: steps.length, summary: change.summary };
    });
    return result;
  } catch (error) {
    const userError = toUserError(error);
    // Nothing was applied: the transaction rolled back. Record why, and stop this change being retried as is.
    if (userError.code === 'conflict') {
      await db.query(`update pending_changes set status = 'failed', finished_at = now(), result = $2 where id = $1 and status = 'pending'`, [
        changeId,
        JSON.stringify({ error: userError.message }),
      ]);
    }
    await audit(db, { action: 'change.apply', outcome: 'refused', actor, targetType: 'change', targetId: isUuid(changeId) ? changeId : undefined, detail: { reason: userError.message } });
    throw userError;
  }
}

export async function cancelChange(db: Db, actor: Actor, changeId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockChange(tx, actor, changeId, { allowExpired: true });
    await tx.query(`update pending_changes set status = 'cancelled', finished_at = now() where id = $1`, [changeId]);
    await audit(tx, { action: 'change.cancelled', outcome: 'ok', actor, targetType: 'change', targetId: changeId });
  });
}

async function lockChange(tx: Sql, actor: Actor, changeId: string, opts: { allowExpired?: boolean } = {}) {
  if (!isUuid(changeId)) throw notFound('No change with that id.');
  const [change] = await tx.query<{ staff_id: string; status: string; expired: boolean; summary: string; steps: Step[] }>(
    `select staff_id, status, expires_at <= now() as expired, summary, steps from pending_changes where id = $1 for update`,
    [changeId],
  );
  // Someone else's change looks exactly like a missing one.
  if (!change || change.staff_id !== actor.staffId) throw notFound('No change with that id.');
  if (change.status !== 'pending') throw conflict(`This change was already ${change.status}. Preview it again to make a new one.`);
  if (change.expired && !opts.allowExpired) throw expired('This preview has expired. Preview the change again.');
  return change;
}

async function runStep(tx: Sql, step: Step): Promise<void> {
  const changedSince = (what: string) => conflict(`${what} in ${step.orgName} changed after the preview, so nothing was applied. Preview the change again.`);
  switch (step.op) {
    case 'create_list': {
      const [list] = await tx.query<{ id: string }>(
        `insert into lists (org_id, key, name, description) values ($1, $2, $3, $4) returning id`,
        [step.orgId, step.key, step.name, step.description],
      );
      for (const item of step.items) {
        await tx.query(`insert into list_items (org_id, list_id, value, label, sort_order) values ($1, $2, $3, $4, $5)`, [
          step.orgId,
          list!.id,
          item.value,
          item.label,
          item.sortOrder,
        ]);
      }
      return;
    }
    case 'update_list': {
      const rows = await tx.query(
        `update lists set name = $3, description = $4, version = version + 1, updated_at = now()
         where id = $1 and version = $2 and not is_system returning id`,
        [step.listId, step.expectedVersion, step.after.name, step.after.description],
      );
      if (rows.length === 0) throw changedSince(`The list "${step.key}"`);
      return;
    }
    case 'add_list_item': {
      const rows = await tx.query(
        `insert into list_items (org_id, list_id, value, label, sort_order)
         select $1, id, $3, $4, $5 from lists where id = $2 and not is_system returning id`,
        [step.orgId, step.listId, step.value, step.label, step.sortOrder],
      );
      if (rows.length === 0) throw changedSince(`The list "${step.listKey}"`);
      return;
    }
    case 'update_list_item': {
      const rows = await tx.query(
        `update list_items set label = $3, sort_order = $4, active = $5, version = version + 1, updated_at = now()
         where id = $1 and version = $2 returning id`,
        [step.itemId, step.expectedVersion, step.after.label, step.after.sortOrder, step.after.active],
      );
      if (rows.length === 0) throw changedSince(`The item "${step.value}" in list "${step.listKey}"`);
      return;
    }
    case 'create_activity_type': {
      await tx.query(`insert into activity_types (org_id, key, name, description, active) values ($1, $2, $3, $4, $5)`, [
        step.orgId,
        step.key,
        step.name,
        step.description,
        step.active,
      ]);
      return;
    }
    case 'update_activity_type': {
      const rows = await tx.query(
        `update activity_types set name = $3, description = $4, active = $5, version = version + 1, updated_at = now()
         where id = $1 and version = $2 returning id`,
        [step.id, step.expectedVersion, step.after.name, step.after.description, step.after.active],
      );
      if (rows.length === 0) throw changedSince(`The activity type "${step.key}"`);
      return;
    }
    case 'create_instrument': {
      await tx.query(
        `insert into measure_instruments (org_id, key, name, licence_status, draft) values ($1, $2, $3, $4, $5)`,
        [step.orgId, step.key, step.name, step.definition.licence?.status ?? 'own', JSON.stringify(step.definition)],
      );
      return;
    }
    case 'update_instrument': {
      const rows = await tx.query(
        `update measure_instruments set draft = $3, name = $4, licence_status = $5, draft_version = draft_version + 1, updated_at = now()
         where id = $1 and draft_version = $2 returning id`,
        [step.id, step.expectedDraftVersion, JSON.stringify(step.after), step.after.name, step.after.licence?.status ?? 'own'],
      );
      if (rows.length === 0) throw changedSince(`The instrument "${step.key}"`);
      return;
    }
    case 'publish_instrument': {
      const rows = await tx.query(
        `update measure_instruments set published_version = $3, updated_at = now()
         where id = $1 and draft_version = $2 and coalesce(published_version, 0) = $3 - 1 returning id`,
        [step.id, step.expectedDraftVersion, step.version],
      );
      if (rows.length === 0) throw changedSince(`The instrument "${step.key}"`);
      await tx.query(
        `insert into measure_instrument_versions (org_id, instrument_id, version, definition, published_by) values ($1, $2, $3, $4, current_setting('app.actor', true))`,
        [step.orgId, step.id, step.version, JSON.stringify(step.definition)],
      );
      return;
    }
    case 'set_instrument_active': {
      const rows = await tx.query(
        `update measure_instruments set active = $3, draft_version = draft_version + 1, updated_at = now() where id = $1 and draft_version = $2 returning id`,
        [step.id, step.expectedDraftVersion, step.after.active],
      );
      if (rows.length === 0) throw changedSince(`The instrument "${step.key}"`);
      return;
    }
  }
}

function describe(step: Step): PreviewLine {
  switch (step.op) {
    case 'create_list':
      return { action: 'Create list', target: step.key, after: { name: step.name, description: step.description, items: step.items } };
    case 'update_list':
      return { action: 'Update list', target: step.key, before: step.before, after: step.after };
    case 'add_list_item':
      return { action: 'Add item', target: `${step.listKey} / ${step.value}`, after: { label: step.label, sortOrder: step.sortOrder } };
    case 'update_list_item':
      return { action: step.before.active && !step.after.active ? 'Switch off item' : 'Update item', target: `${step.listKey} / ${step.value}`, before: step.before, after: step.after };
    case 'create_activity_type':
      return { action: 'Create activity type', target: step.key, after: { name: step.name, description: step.description, active: step.active } };
    case 'update_activity_type':
      return { action: 'Update activity type', target: step.key, before: step.before, after: step.after };
    case 'create_instrument':
      return { action: 'Create instrument (draft)', target: step.key, after: { name: step.name, changes: step.summary.join('; ') } };
    case 'update_instrument':
      return { action: 'Update instrument draft', target: step.key, after: { changes: step.summary.join('; ') } };
    case 'publish_instrument':
      return { action: `Publish version ${step.version}`, target: step.key, after: { changes: step.summary.join('; ') } };
    case 'set_instrument_active':
      return { action: step.after.active ? 'Switch on instrument' : 'Switch off instrument', target: step.key, before: step.before, after: step.after };
  }
}

function targetType(step: Step): string {
  if (step.op.endsWith('instrument')) return 'instrument';
  return step.op.endsWith('list_item') ? 'list_item' : step.op.endsWith('list') ? 'list' : 'activity_type';
}

function targetId(step: Step): string {
  switch (step.op) {
    case 'create_list':
    case 'update_list':
    case 'create_activity_type':
    case 'update_activity_type':
    case 'create_instrument':
    case 'update_instrument':
    case 'publish_instrument':
    case 'set_instrument_active':
      return step.key;
    case 'add_list_item':
    case 'update_list_item':
      return `${step.listKey}/${step.value}`;
  }
}

function afterValues(step: Step): unknown {
  const { orgId: _orgId, orgName: _orgName, ...rest } = step;
  return 'after' in rest ? rest.after : rest;
}

function assertUnique(values: string[], field: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    const lower = value.toLowerCase();
    if (seen.has(lower)) throw invalid(`${field} lists "${value}" more than once.`);
    seen.add(lower);
  }
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(value: string): boolean {
  return uuidPattern.test(value);
}

/** Maps database errors to messages a person can act on. Anything unexpected is passed on as it is. */
export function toUserError(error: unknown): UserError {
  if (error instanceof UserError) return error;
  const code = (error as { code?: string } | null)?.code;
  if (code === '23505') return conflict('Something with the same key or value was created after the preview, so nothing was applied. Preview the change again.');
  if (code === '23514') return invalid('A value is not allowed (check keys, values and lengths).');
  throw error;
}

export type { Organisation };
