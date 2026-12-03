import { withOrganisation, type Db, type Sql } from '../db/db.js';
import type { Actor } from './actor.js';
import { audit } from './audit.js';
import { diff, isUuid, memberFor } from './clients.js';
import type { MemberUpdateInput, NewMemberInput } from './clientSchemas.js';
import { conflict, forbidden, notFound } from './errors.js';
import type { Organisation } from './organisations.js';

/**
 * Who works in an organisation, and what they can see.
 *
 *   - Organisation admins add members (by work email), change roles and contact-details access, and switch members
 *     off. Members are never deleted, so their names stay on the sessions and notes they recorded.
 *   - An organisation always keeps at least one active admin.
 *   - An organisation with no active admin can be given its first admin by a CSnet staff member. That's how a new
 *     organisation gets started, and it's audited separately.
 */

export type MemberRow = {
  id: string;
  displayName: string;
  email: string | null;
  role: 'worker' | 'admin';
  canSeeContactDetails: boolean;
  active: boolean;
  signedIn: boolean;
  version: number;
};

export type MembersView = {
  /** The signed-in person can add and change members. */
  canManage: boolean;
  /** No active admin: a CSnet staff member can add the first one. */
  needsFirstAdmin: boolean;
  members: MemberRow[];
};

const columns = `id, display_name as "displayName", email, role, can_see_contact_details as "canSeeContactDetails", active, (subject is not null) as "signedIn", version`;

async function activeAdmins(tx: Sql): Promise<number> {
  const [row] = await tx.query<{ n: number }>(`select count(*)::int as n from org_members where role = 'admin' and active`);
  return row!.n;
}

async function adminOrBootstrap(tx: Sql, actor: Actor): Promise<'admin' | 'first-admin'> {
  if ((await activeAdmins(tx)) === 0) return 'first-admin';
  const me = await memberFor(tx, actor);
  if (me.role !== 'admin') throw forbidden('Only organisation admins can manage members.');
  return 'admin';
}

export async function listMembers(db: Db, actor: Actor, org: Organisation): Promise<MembersView> {
  return withOrganisation(db, org.id, async (tx) => {
    const mode = await adminOrBootstrap(tx, actor);
    const members = await tx.query<MemberRow>(`select ${columns} from org_members order by active desc, lower(display_name)`);
    return { canManage: true, needsFirstAdmin: mode === 'first-admin', members };
  });
}

export async function addMember(db: Db, actor: Actor, org: Organisation, input: NewMemberInput): Promise<MembersView> {
  input = { ...input, email: input.email.trim().toLowerCase() };
  return withOrganisation(db, org.id, async (tx) => {
    const mode = await adminOrBootstrap(tx, actor);
    if (mode === 'first-admin' && input.role !== 'admin') throw forbidden('This organisation has no admin yet. Add an admin first.');
    const [existing] = await tx.query<{ active: boolean }>(`select active from org_members where lower(email) = lower($1)`, [input.email]);
    if (existing) {
      throw conflict(existing.active ? `${input.email} is already a member.` : `${input.email} was a member before. Switch them back on instead of adding them again.`);
    }
    const [row] = await tx.query<{ id: string }>(
      `insert into org_members (org_id, email, display_name, role, can_see_contact_details) values ($1, $2, $3, $4, $5) returning id`,
      [org.id, input.email, input.displayName, input.role, input.canSeeContactDetails],
    );
    await audit(tx, {
      action: mode === 'first-admin' ? 'member.first_admin' : 'member.add', outcome: 'ok', actor, orgId: org.id, targetType: 'member', targetId: row!.id,
      after: { email: input.email, displayName: input.displayName, role: input.role, canSeeContactDetails: input.canSeeContactDetails },
    });
    return { canManage: true, needsFirstAdmin: false, members: await tx.query<MemberRow>(`select ${columns} from org_members order by active desc, lower(display_name)`) };
  });
}

export async function updateMember(db: Db, actor: Actor, org: Organisation, memberId: string, input: MemberUpdateInput): Promise<MembersView> {
  return withOrganisation(db, org.id, async (tx) => {
    const me = await memberFor(tx, actor);
    if (me.role !== 'admin') throw forbidden('Only organisation admins can manage members.');
    if (!isUuid(memberId)) throw notFound('No such member.');
    const [before] = await tx.query<MemberRow>(`select ${columns} from org_members where id = $1`, [memberId]);
    if (!before) throw notFound('No such member.');
    if (before.version !== input.version) throw conflict('Someone else changed this member since you opened the page. Reload, then try again.');

    const losesAdmin = before.role === 'admin' && before.active && (input.role === 'worker' || input.active === false);
    if (losesAdmin && (await activeAdmins(tx)) <= 1) throw conflict('An organisation needs at least one active admin. Make someone else an admin first.');

    const set: [string, unknown][] = [];
    if (input.displayName !== undefined) set.push(['display_name', input.displayName]);
    if (input.role !== undefined) set.push(['role', input.role]);
    if (input.canSeeContactDetails !== undefined) set.push(['can_see_contact_details', input.canSeeContactDetails]);
    if (input.active !== undefined) set.push(['active', input.active]);
    if (set.length > 0) {
      const params: unknown[] = [memberId, input.version];
      const assignments = set.map(([column, value]) => (params.push(value), `${column} = $${params.length}`));
      const updated = await tx.query(`update org_members set ${assignments.join(', ')}, version = version + 1, updated_at = now() where id = $1 and version = $2 returning id`, params);
      if (updated.length === 0) throw conflict('Someone else changed this member since you opened the page. Reload, then try again.');
      const [after] = await tx.query<MemberRow>(`select ${columns} from org_members where id = $1`, [memberId]);
      const pick = (m: MemberRow) => ({ displayName: m.displayName, role: m.role, canSeeContactDetails: m.canSeeContactDetails, active: m.active });
      const changed = diff(pick(before), pick(after!));
      await audit(tx, { action: 'member.update', outcome: 'ok', actor, orgId: org.id, targetType: 'member', targetId: memberId, before: changed.before, after: changed.after });
    }
    return { canManage: true, needsFirstAdmin: false, members: await tx.query<MemberRow>(`select ${columns} from org_members order by active desc, lower(display_name)`) };
  });
}
