import type { Db } from './db.js';
import { withOrganisation } from './db.js';
import { exampleInstrument } from '../measure/format.js';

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
    { key: 'sam', email: 'sam.lee@example.org', displayName: 'Sam Lee (test)' },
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

  await withOrganisation(db, ids.template!, async (tx) => {
    await tx.query(`insert into activity_types (org_id, key, name, description) values ($1, 'financial_counselling', 'Financial Counselling', null)`, [ids.template!]);
    // A made-up example instrument, published as version 1.
    const definition = JSON.stringify(exampleInstrument);
    const [instrument] = await tx.query<{ id: string }>(
      `insert into measure_instruments (org_id, key, name, draft, published_version) values ($1, 'weekly_wellbeing_check', $2, $3, 1) returning id`,
      [ids.template!, exampleInstrument.name, definition],
    );
    await tx.query(
      `insert into measure_instrument_versions (org_id, instrument_id, version, definition, published_by) values ($1, $2, 1, $3, 'demo data')`,
      [ids.template!, instrument!.id, definition],
    );
  });

  await seedClients(db, ids.harbourside!);
}

/**
 * Harbourside's workers, client fields, and a few made-up clients and cases.
 *   alex: admin, sees contact details    lee: worker, sees contact details    sam: worker, no contact details
 * Nobody is a member of the other organisations, so their clients can't be seen by anyone yet.
 */
async function seedClients(db: Db, orgId: string): Promise<void> {
  await withOrganisation(db, orgId, async (tx) => {
    const member = async (key: string, email: string, name: string, role: string, contact: boolean) =>
      (await tx.query<{ id: string }>(
        `insert into org_members (org_id, subject, email, display_name, role, can_see_contact_details) values ($1, $2, $3, $4, $5, $6) returning id`,
        [orgId, `dev:${key}`, email, name, role, contact],
      ))[0]!.id;
    const alex = await member('alex', 'alex.rivera@example.org', 'Alex Rivera (test)', 'admin', true);
    const lee = await member('lee', 'lee.okafor@example.org', 'Lee Okafor (test)', 'worker', true);
    await member('sam', 'sam.lee@example.org', 'Sam Lee (test)', 'worker', false);

    const [contact] = await tx.query<{ id: string }>(`insert into lists (org_id, key, name) values ($1, 'contact_method', 'Contact method') returning id`, [orgId]);
    for (const [index, [value, label]] of ([['face_to_face', 'Face to face'], ['phone', 'Phone'], ['video', 'Video call'], ['outreach', 'Outreach visit']] as const).entries()) {
      await tx.query(`insert into list_items (org_id, list_id, value, label, sort_order) values ($1, $2, $3, $4, $5)`, [orgId, contact!.id, value, label, (index + 1) * 10]);
    }

    const [language] = await tx.query<{ id: string }>(`insert into lists (org_id, key, name) values ($1, 'language', 'Main language') returning id`, [orgId]);
    for (const [index, [value, label]] of ([['english', 'English'], ['arabic', 'Arabic'], ['vietnamese', 'Vietnamese'], ['other', 'Other']] as const).entries()) {
      await tx.query(`insert into list_items (org_id, list_id, value, label, sort_order) values ($1, $2, $3, $4, $5)`, [orgId, language!.id, value, label, (index + 1) * 10]);
    }
    const fields: [string, string, string, string | null, boolean][] = [
      ['referral_source', 'Referral source', 'choice', 'referral_source', true],
      ['main_language', 'Main language', 'choice', 'language', false],
      ['interpreter_needed', 'Interpreter needed', 'yes_no', null, false],
      ['school', 'School', 'text', null, false],
    ];
    for (const [index, [key, label, type, listKey, required]] of fields.entries()) {
      await tx.query(`insert into client_fields (org_id, key, label, type, list_key, required, sort_order) values ($1, $2, $3, $4, $5, $6, $7)`, [orgId, key, label, type, listKey, required, (index + 1) * 10]);
    }

    const [familySupport] = await tx.query<{ id: string }>(`select id from activity_types where key = 'family_support'`);
    const clients: [string, string, string | null, string, string, boolean, Record<string, unknown>][] = [
      ['Jordan', 'Example', 'Jo', '1990-04-12', 'female', false, { referral_source: 'self', main_language: 'english' }],
      ['Casey', 'Sample', null, '1985-09-03', 'male', true, { referral_source: 'gp' }],
      ['Riley', 'Test', null, '2012-01-20', 'non_binary', false, { referral_source: 'school', school: 'Harbourside Primary (test)' }],
    ];
    let n = 0;
    for (const [first, last, preferred, dob, gender, restricted, custom] of clients) {
      n += 1;
      const [c] = await tx.query<{ id: string }>(
        `insert into clients (org_id, reference, first_name, last_name, preferred_name, date_of_birth, gender, phone, mobile, email, custom, restricted)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
        [orgId, `C-${String(n).padStart(6, '0')}`, first, last, preferred, dob, gender, `02 0000 010${n}`, `0400 000 10${n}`, `${first.toLowerCase()}.${last.toLowerCase()}@example.org`, JSON.stringify(custom), restricted],
      );
      if (first === 'Jordan') {
        const [k1] = await tx.query<{ id: string }>(
          `insert into cases (org_id, reference, client_id, activity_type_id, status, opened_on, worker_member_id) values ($1, 'K-000001', $2, $3, 'open', '2026-02-03', $4) returning id`,
          [orgId, c!.id, familySupport!.id, alex],
        );
        const session = async (at: string, minutes: number, method: string, status: string, who: string) =>
          (await tx.query<{ id: string }>(
            `insert into sessions (org_id, case_id, started_at, duration_minutes, contact_method, status, worker_member_id, recorded_by_member_id)
             values ($1, $2, $3, $4, $5, $6, $7, $7) returning id`,
            [orgId, k1!.id, at, minutes, method, status, who],
          ))[0]!.id;
        const intake = await session('2026-02-03T13:00:00+11:00', 90, 'face_to_face', 'attended', lee);
        await session('2026-11-20T10:00:00+11:00', 60, 'phone', 'attended', alex);
        await session('2026-11-27T10:00:00+11:00', 60, 'face_to_face', 'did_not_attend', alex);
        const note = async (at: string, who: string, body: string, sessionId: string | null, corrects: string | null = null) =>
          (await tx.query<{ id: string }>(
            `insert into case_notes (org_id, case_id, session_id, corrects_note_id, author_member_id, written_at, body) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
            [orgId, k1!.id, sessionId, corrects, who, at, body],
          ))[0]!.id;
        const first = await note('2026-02-03T14:40:00+11:00', lee, 'Intake completed. Referred by the school wellbeing team. Family keen to start fortnightly visits.', intake);
        await note('2026-02-03T15:10:00+11:00', lee, 'Correction: visits agreed as weekly, not fortnightly.', null, first);
        await note('2026-11-27T11:15:00+11:00', alex, 'Did not attend the planned visit. Left a voicemail to rebook.', null);
        await tx.query(
          `insert into cases (org_id, reference, client_id, activity_type_id, status, opened_on, closed_on, closure_reason, worker_member_id)
           values ($1, 'K-000002', $2, $3, 'closed', '2025-05-14', '2025-08-29', 'Goals met', $4)`,
          [orgId, c!.id, familySupport!.id, lee],
        );
      }
    }
    await tx.query(`insert into org_counters (org_id, name, value) values ($1, 'client', $2), ($1, 'case', 2)`, [orgId, n]);
  });
}
