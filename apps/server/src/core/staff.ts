import type { Sql } from '../db/db.js';

export type StaffUser = { id: string; subject: string; email: string; displayName: string };

/** Records a staff member's sign-in, creating them the first time. */
export async function upsertStaff(sql: Sql, subject: string, email: string, displayName: string): Promise<StaffUser> {
  const [row] = await sql.query<StaffUser>(
    `insert into staff_users (subject, email, display_name, last_sign_in_at) values ($1, $2, $3, now())
     on conflict (subject) do update set email = excluded.email, display_name = excluded.display_name, last_sign_in_at = now()
     returning id, subject, email, display_name as "displayName"`,
    [subject, email, displayName],
  );
  return row!;
}

export async function getStaff(sql: Sql, id: string): Promise<StaffUser | undefined> {
  const [row] = await sql.query<StaffUser>(
    'select id, subject, email, display_name as "displayName" from staff_users where id = $1',
    [id],
  );
  return row;
}
