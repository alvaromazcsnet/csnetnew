import type { Db } from './db.js';
import { withOrganisation } from './db.js';

/**
 * Made-up demo data for development and tests. Never loaded in production (see config.ts).
 */
export const demo = {
  organisations: [
    { slug: 'template', name: 'CSnet Template (test)' },
    { slug: 'harbourside', name: 'Harbourside Family Services (test)' },
    { slug: 'northside', name: 'Northside Youth Service (test)' },
  ],
  devStaff: [
    { key: 'alex', email: 'alex.rivera@example.org', displayName: 'Alex Rivera (test)' },
    { key: 'lee', email: 'lee.okafor@example.org', displayName: 'Lee Okafor (test)' },
  ],
};

export async function seedDemoData(db: Db): Promise<void> {
  const [existing] = await db.query<{ n: number }>('select count(*)::int as n from organisations');
  if ((existing?.n ?? 0) > 0) return;

  const ids: Record<string, string> = {};
  for (const org of demo.organisations) {
    const [row] = await db.query<{ id: string }>('insert into organisations (slug, name) values ($1, $2) returning id', [org.slug, org.name]);
    ids[org.slug] = row!.id;
  }

  for (const slug of ['template', 'harbourside']) {
    const orgId = ids[slug]!;
    await withOrganisation(db, orgId, async (tx) => {
      const [referral] = await tx.query<{ id: string }>(
        `insert into lists (org_id, key, name, description) values ($1, 'referral_source', 'Referral source', 'Where a referral came from') returning id`,
        [orgId],
      );
      const items: [string, string][] = [
        ['self', 'Self-referred'],
        ['gp', 'GP'],
        ['school', 'School'],
        ...(slug === 'template' ? ([['police', 'Police']] as [string, string][]) : []),
      ];
      for (const [index, [value, label]] of items.entries()) {
        await tx.query(`insert into list_items (org_id, list_id, value, label, sort_order) values ($1, $2, $3, $4, $5)`, [orgId, referral!.id, value, label, (index + 1) * 10]);
      }
      const [gender] = await tx.query<{ id: string }>(
        `insert into lists (org_id, key, name, is_system) values ($1, 'gender', 'Gender', true) returning id`,
        [orgId],
      );
      for (const [index, [value, label]] of ([['female', 'Female'], ['male', 'Male'], ['non_binary', 'Non-binary'], ['not_stated', 'Not stated']] as const).entries()) {
        await tx.query(`insert into list_items (org_id, list_id, value, label, sort_order) values ($1, $2, $3, $4, $5)`, [orgId, gender!.id, value, label, (index + 1) * 10]);
      }
      await tx.query(
        `insert into activity_types (org_id, key, name, description) values ($1, 'family_support', 'Family Support', 'Case work with families')`,
        [orgId],
      );
    });
  }

  await withOrganisation(db, ids.template!, (tx) =>
    tx.query(`insert into activity_types (org_id, key, name, description) values ($1, 'financial_counselling', 'Financial Counselling', null)`, [ids.template!]),
  );
}
