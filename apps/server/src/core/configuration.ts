import type { Db, Sql } from '../db/db.js';
import { withOrganisation } from '../db/db.js';
import { notFound } from './errors.js';

export type ListItem = { id: string; value: string; label: string; sortOrder: number; active: boolean; version: number };
export type List = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  version: number;
  items: ListItem[];
};
export type ListSummary = Omit<List, 'items'> & { itemCount: number; activeItemCount: number };
export type ActivityType = { id: string; key: string; name: string; description: string | null; active: boolean; version: number };

// These run inside withOrganisation / inOrganisation, so row-level security limits them to one organisation.

export async function findList(tx: Sql, key: string): Promise<List | undefined> {
  const [list] = await tx.query<Omit<List, 'items'>>(
    `select id, key, name, description, is_system as "isSystem", version from lists where key = $1`,
    [key],
  );
  if (!list) return undefined;
  const items = await tx.query<ListItem>(
    `select id, value, label, sort_order as "sortOrder", active, version
     from list_items where list_id = $1 order by sort_order, label`,
    [list.id],
  );
  return { ...list, items };
}

export async function findActivityType(tx: Sql, key: string): Promise<ActivityType | undefined> {
  const [row] = await tx.query<ActivityType>(
    `select id, key, name, description, active, version from activity_types where key = $1`,
    [key],
  );
  return row;
}

export async function listSummaries(tx: Sql): Promise<ListSummary[]> {
  return tx.query<ListSummary>(
    `select l.id, l.key, l.name, l.description, l.is_system as "isSystem", l.version,
            count(i.id)::int as "itemCount", count(i.id) filter (where i.active)::int as "activeItemCount"
     from lists l left join list_items i on i.list_id = l.id
     group by l.id order by l.name`,
  );
}

export async function activityTypes(tx: Sql): Promise<ActivityType[]> {
  return tx.query<ActivityType>(
    `select id, key, name, description, active, version from activity_types order by name`,
  );
}

export async function getConfiguration(db: Db, organisationId: string) {
  return withOrganisation(db, organisationId, async (tx) => ({
    lists: await listSummaries(tx),
    activityTypes: await activityTypes(tx),
  }));
}

export async function getList(db: Db, organisationId: string, key: string): Promise<List> {
  const list = await withOrganisation(db, organisationId, (tx) => findList(tx, key));
  if (!list) throw notFound(`No list with key "${key}" in this organisation.`);
  return list;
}
