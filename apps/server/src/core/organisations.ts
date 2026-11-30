import type { Sql } from '../db/db.js';
import { invalid, notFound } from './errors.js';

export type Organisation = { id: string; slug: string; name: string };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listOrganisations(sql: Sql, search?: string): Promise<Organisation[]> {
  const term = search?.trim();
  if (term) {
    return sql.query<Organisation>(
      `select id, slug, name from organisations
       where name ilike '%' || $1 || '%' or slug ilike '%' || $1 || '%'
       order by name limit 50`,
      [escapeLike(term)],
    );
  }
  return sql.query<Organisation>('select id, slug, name from organisations order by name limit 200');
}

/**
 * Finds the organisation a request names: by id, by slug, or by exact name (ignoring case).
 * Ambiguous or unknown names are refused rather than guessed.
 */
export async function resolveOrganisation(sql: Sql, reference: string): Promise<Organisation> {
  const ref = reference.trim();
  if (ref.length === 0) throw invalid('Name the organisation to work in.');

  const rows = uuid.test(ref)
    ? await sql.query<Organisation>('select id, slug, name from organisations where id = $1', [ref])
    : await sql.query<Organisation>(
        'select id, slug, name from organisations where slug = lower($1) or lower(name) = lower($1)',
        [ref],
      );

  if (rows.length === 1) return rows[0]!;
  if (rows.length > 1) throw invalid(`More than one organisation matches "${ref}". Use its slug.`);
  throw notFound(`No organisation called "${ref}". Use csnet_list_organisations to see the names.`);
}

export async function createOrganisation(sql: Sql, slug: string, name: string): Promise<Organisation> {
  const [row] = await sql.query<Organisation>(
    'insert into organisations (slug, name) values ($1, $2) returning id, slug, name',
    [slug, name],
  );
  return row!;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => '\\' + c);
}
