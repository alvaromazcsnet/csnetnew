import { withOrganisation, type Db, type Sql } from '../db/db.js';
import type { Actor } from './actor.js';
import { audit } from './audit.js';
import type { CaseUpdateInput, ClientUpdateInput, NewCaseInput, NewClientInput } from './clientSchemas.js';
import { conflict, forbidden, invalid, notFound } from './errors.js';
import type { Organisation } from './organisations.js';
import { same } from '../measure/engine.js';

/**
 * Client records and their cases, for an organisation's own workers.
 *
 * Who can do what:
 *   - Only members of the organisation (org_members) can see or change its clients. CSnet staff who configure the
 *     organisation are not members unless added.
 *   - Contact details (phone, mobile, email) are shown and changed only by members with can_see_contact_details.
 *   - Restricted clients are seen only by the organisation's admins and by workers on one of the client's cases.
 *     To everyone else they don't exist (not found, not "forbidden").
 *   - Marking a client restricted, and merging duplicates, are for admins.
 *
 * Every read of a client record and every change is audited. Changes use the record's version, so two people
 * editing at once can't silently overwrite each other.
 */

export type Member = { id: string; role: 'worker' | 'admin'; displayName: string; canSeeContactDetails: boolean };

export type ClientField = { key: string; label: string; type: 'text' | 'number' | 'date' | 'yes_no' | 'choice'; required: boolean; options: { value: string; label: string }[] };

export type ClientSummary = {
  id: string;
  reference: string;
  firstName: string;
  lastName: string;
  preferredName: string | null;
  dateOfBirth: string | null;
  restricted: boolean;
};

export type Client = ClientSummary & {
  dateOfBirthEstimated: boolean;
  gender: string | null;
  genderLabel: string | null;
  canSeeContactDetails: boolean;
  phone: string | null;
  mobile: string | null;
  email: string | null;
  custom: Record<string, string | number | boolean | null>;
  status: 'active' | 'merged';
  mergedInto: { id: string; reference: string } | null;
  version: number;
  cases: Case[];
};

export type Case = {
  id: string;
  reference: string;
  clientId: string;
  activityType: { key: string; name: string };
  status: 'waitlist' | 'open' | 'closed';
  openedOn: string;
  closedOn: string | null;
  closureReason: string | null;
  worker: { id: string; name: string } | null;
  version: number;
};

export type Workspace = {
  member: Member;
  fields: ClientField[];
  genders: { value: string; label: string }[];
  contactMethods: { value: string; label: string }[];
  activityTypes: { key: string; name: string }[];
  members: { id: string; name: string }[];
};

const NOT_MEMBER = "You're not a member of this organisation, so you can't see its clients. An organisation admin can add you.";
const CLIENT_GONE = 'No client record found that you can access.';

// ---------- membership ----------

/**
 * The signed-in person's membership. People added by email are linked to their sign-in the first time they come in
 * with that email. This relies on the email coming from a sign-in that verifies it (CSnet's Microsoft tenant, or
 * development sign-in); organisations' own tenants will need matching on tenant and object id instead.
 */
export async function memberFor(tx: Sql, actor: Actor): Promise<Member> {
  const columns = `id, role, display_name as "displayName", can_see_contact_details as "canSeeContactDetails"`;
  const [bySubject] = await tx.query<Member>(`select ${columns} from org_members where subject = $1 and active`, [actor.subject]);
  if (bySubject) return bySubject;
  const [byEmail] = await tx.query<Member>(
    `update org_members set subject = $1, updated_at = now()
     where subject is null and active and lower(email) = lower($2) and not exists (select 1 from org_members o where o.subject = $1)
     returning ${columns}`,
    [actor.subject, actor.email],
  );
  if (!byEmail) throw forbidden(NOT_MEMBER);
  return byEmail;
}

/** Runs fn in the organisation, as a member of it. Refuses people who aren't members. */
export function asMember<T>(db: Db, org: Organisation, actor: Actor, fn: (tx: Sql, member: Member) => Promise<T>): Promise<T> {
  return withOrganisation(db, org.id, async (tx) => fn(tx, await memberFor(tx, actor)));
}

/** SQL condition: the client (alias c) is one this member may see. $1 is the member id, $2 the role. */
const visible = `(not c.restricted or $2 = 'admin' or exists (select 1 from cases k where k.client_id = c.id and k.worker_member_id = $1))`;

/** Everything the client screens need to know about the organisation and the signed-in member. */
export async function workspace(db: Db, actor: Actor, org: Organisation): Promise<Workspace> {
  return asMember(db, org, actor, async (tx, member) => ({
    member,
    fields: await loadFields(tx),
    genders: await listOptions(tx, 'gender'),
    contactMethods: await listOptions(tx, 'contact_method'),
    activityTypes: await tx.query<{ key: string; name: string }>(`select key, name from activity_types where active order by name`),
    members: await tx.query<{ id: string; name: string }>(`select id, display_name as name from org_members where active order by display_name`),
  }));
}

// ---------- reading ----------

export async function searchClients(db: Db, actor: Actor, org: Organisation, text: string): Promise<{ clients: ClientSummary[] }> {
  const terms = text.trim().split(/\s+/).filter(Boolean).slice(0, 4);
  if (terms.length === 0 || terms.join('').length < 2) return { clients: [] };
  return asMember(db, org, actor, async (tx, member) => {
    const params: unknown[] = [member.id, member.role];
    const conditions = terms.map((term) => {
      params.push(escapeLike(term.toLowerCase()) + '%');
      const p = `$${params.length}`;
      params.push(term.toUpperCase());
      const r = `$${params.length}`;
      return `(lower(c.first_name) like ${p} or lower(c.last_name) like ${p} or lower(coalesce(c.preferred_name, '')) like ${p} or c.reference = ${r})`;
    });
    const clients = await tx.query<ClientSummary>(
      `select ${summaryColumns} from clients c
       where c.status = 'active' and ${visible} and ${conditions.join(' and ')}
       order by lower(c.last_name), lower(c.first_name), c.reference limit 25`,
      params,
    );
    await audit(tx, { action: 'client.search', outcome: 'ok', actor, orgId: org.id, detail: { results: clients.length }, personal: true });
    return { clients };
  });
}

export async function getClient(db: Db, actor: Actor, org: Organisation, clientId: string): Promise<Client> {
  return asMember(db, org, actor, async (tx, member) => {
    const client = await loadClient(tx, member, clientId);
    await audit(tx, { action: 'client.view', outcome: 'ok', actor, orgId: org.id, targetType: 'client', targetId: client.reference, personal: true });
    return client;
  });
}

const summaryColumns = `c.id, c.reference, c.first_name as "firstName", c.last_name as "lastName", c.preferred_name as "preferredName",
  to_char(c.date_of_birth, 'YYYY-MM-DD') as "dateOfBirth", c.restricted`;

type ClientRow = Omit<Client, 'cases' | 'genderLabel' | 'canSeeContactDetails' | 'mergedInto'> & { mergedIntoId: string | null; mergedIntoReference: string | null };

export async function loadClient(tx: Sql, member: Member, clientId: string): Promise<Client> {
  if (!isUuid(clientId)) throw notFound(CLIENT_GONE);
  const [row] = await tx.query<ClientRow>(
    `select ${summaryColumns}, c.date_of_birth_estimated as "dateOfBirthEstimated", c.gender, c.phone, c.mobile, c.email, c.custom,
            c.status, c.version, m.id as "mergedIntoId", m.reference as "mergedIntoReference"
     from clients c left join clients m on m.id = c.merged_into
     where c.id = $3 and ${visible}`,
    [member.id, member.role, clientId],
  );
  if (!row) throw notFound(CLIENT_GONE);
  const genders = await listOptions(tx, 'gender');
  const contact = member.canSeeContactDetails;
  const { mergedIntoId, mergedIntoReference, ...rest } = row;
  return {
    ...rest,
    genderLabel: genders.find((g) => g.value === row.gender)?.label ?? row.gender,
    canSeeContactDetails: contact,
    phone: contact ? row.phone : null,
    mobile: contact ? row.mobile : null,
    email: contact ? row.email : null,
    mergedInto: mergedIntoId ? { id: mergedIntoId, reference: mergedIntoReference! } : null,
    cases: await loadCases(tx, clientId),
  };
}

export async function loadCases(tx: Sql, clientId: string): Promise<Case[]> {
  const rows = await tx.query<Omit<Case, 'activityType' | 'worker'> & { typeKey: string; typeName: string; workerId: string | null; workerName: string | null }>(
    `select k.id, k.reference, k.client_id as "clientId", k.status, to_char(k.opened_on, 'YYYY-MM-DD') as "openedOn",
            to_char(k.closed_on, 'YYYY-MM-DD') as "closedOn", k.closure_reason as "closureReason", k.version,
            t.key as "typeKey", t.name as "typeName", w.id as "workerId", w.display_name as "workerName"
     from cases k join activity_types t on t.id = k.activity_type_id left join org_members w on w.id = k.worker_member_id
     where k.client_id = $1
     order by (k.status = 'closed'), k.opened_on desc, k.reference desc`,
    [clientId],
  );
  return rows.map(({ typeKey, typeName, workerId, workerName, ...k }) => ({
    ...k,
    activityType: { key: typeKey, name: typeName },
    worker: workerId ? { id: workerId, name: workerName! } : null,
  }));
}

// ---------- duplicates ----------

/**
 * Possible duplicates of a new or edited client: same first and last name (ignoring case), or the same date of birth
 * with the same first or last name. Merged records are left out. Restricted records the member can't see are counted
 * but not named, so the check doesn't reveal them.
 */
async function possibleDuplicates(tx: Sql, member: Member, firstName: string, lastName: string, dateOfBirth: string | null | undefined, exceptId?: string) {
  const rows = await tx.query<ClientSummary & { canSee: boolean }>(
    `select ${summaryColumns}, ${visible} as "canSee" from clients c
     where c.status = 'active' and ($6::uuid is null or c.id <> $6)
       and ((lower(c.first_name) = lower($3) and lower(c.last_name) = lower($4))
         or ($5::date is not null and c.date_of_birth = $5::date and (lower(c.first_name) = lower($3) or lower(c.last_name) = lower($4))))
     order by c.reference limit 20`,
    [member.id, member.role, firstName.trim(), lastName.trim(), dateOfBirth ?? null, exceptId ?? null],
  );
  return { matches: rows.filter((r) => r.canSee).map(({ canSee: _, ...r }) => r), hidden: rows.filter((r) => !r.canSee).length };
}

export class PossibleDuplicates extends Error {
  constructor(
    readonly matches: ClientSummary[],
    readonly hidden: number,
  ) {
    super(
      hidden > 0 && matches.length === 0
        ? `This may be someone already recorded in a restricted record you can't open. Ask an organisation admin before adding them.`
        : 'This may be someone already recorded. Check the possible matches before adding a new record.',
    );
    this.name = 'PossibleDuplicates';
  }
}

// ---------- changes ----------

export async function createClient(db: Db, actor: Actor, org: Organisation, input: NewClientInput): Promise<Client> {
  return asMember(db, org, actor, async (tx, member) => {
    if (input.restricted && member.role !== 'admin') throw forbidden('Only organisation admins can mark a client restricted.');
    if (!member.canSeeContactDetails && (input.phone || input.mobile || input.email)) {
      throw forbidden("You can't record contact details because your role doesn't include them.");
    }
    const fields = await loadFields(tx);
    const custom = await checkCustom(tx, fields, input.custom ?? {}, {}, true);
    const gender = await checkGender(tx, input.gender);
    const dupes = await possibleDuplicates(tx, member, input.firstName, input.lastName, input.dateOfBirth);
    if ((dupes.matches.length > 0 || dupes.hidden > 0) && !input.confirmedNotDuplicate) throw new PossibleDuplicates(dupes.matches, dupes.hidden);
    if (dupes.hidden > 0 && member.role !== 'admin') throw new PossibleDuplicates(dupes.matches, dupes.hidden);

    const reference = await nextReference(tx, org.id, 'client', 'C');
    const [row] = await tx.query<{ id: string }>(
      `insert into clients (org_id, reference, first_name, last_name, preferred_name, date_of_birth, date_of_birth_estimated, gender, phone, mobile, email, custom, restricted)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
      [org.id, reference, input.firstName, input.lastName, input.preferredName ?? null, input.dateOfBirth ?? null, input.dateOfBirthEstimated ?? false, gender,
        input.phone ?? null, input.mobile ?? null, input.email ?? null, JSON.stringify(custom), input.restricted ?? false],
    );
    const client = await loadClient(tx, member, row!.id);
    await audit(tx, {
      action: 'client.create', outcome: 'ok', actor, orgId: org.id, targetType: 'client', targetId: reference, after: auditable(client), personal: true,
      detail: dupes.matches.length || dupes.hidden ? { confirmedNotDuplicateOf: dupes.matches.map((m) => m.reference), hiddenMatches: dupes.hidden } : undefined,
    });
    return client;
  });
}

export async function updateClient(db: Db, actor: Actor, org: Organisation, clientId: string, input: ClientUpdateInput): Promise<Client> {
  return asMember(db, org, actor, async (tx, member) => {
    const before = await loadClient(tx, member, clientId);
    if (before.status === 'merged') throw conflict(`This record was merged into ${before.mergedInto!.reference}. Change that record instead.`);
    if (before.version !== input.version) throw conflict('Someone else changed this client since you opened it. Reload to see their changes, then try again.');
    if (input.restricted !== undefined && input.restricted !== before.restricted && member.role !== 'admin') {
      throw forbidden('Only organisation admins can change whether a client is restricted.');
    }
    if (!member.canSeeContactDetails && (input.phone !== undefined || input.mobile !== undefined || input.email !== undefined)) {
      throw forbidden("You can't change contact details because your role doesn't include them.");
    }
    const fields = await loadFields(tx);
    const custom = input.custom ? await checkCustom(tx, fields, input.custom, before.custom, false) : before.custom;
    const gender = input.gender !== undefined ? await checkGender(tx, input.gender) : before.gender;

    const set: [string, unknown][] = [];
    const maybe = (column: string, value: unknown) => value !== undefined && set.push([column, value]);
    maybe('first_name', input.firstName);
    maybe('last_name', input.lastName);
    maybe('preferred_name', input.preferredName);
    maybe('date_of_birth', input.dateOfBirth);
    maybe('date_of_birth_estimated', input.dateOfBirthEstimated);
    if (input.gender !== undefined) set.push(['gender', gender]);
    maybe('phone', input.phone);
    maybe('mobile', input.mobile);
    maybe('email', input.email);
    if (input.custom) set.push(['custom', JSON.stringify(custom)]);
    maybe('restricted', input.restricted);
    if (set.length === 0) return before;

    const params: unknown[] = [clientId, input.version];
    const assignments = set.map(([column, value]) => {
      params.push(value);
      return `${column} = $${params.length}`;
    });
    const updated = await tx.query(
      `update clients set ${assignments.join(', ')}, version = version + 1, updated_at = now() where id = $1 and version = $2 and status = 'active' returning id`,
      params,
    );
    if (updated.length === 0) throw conflict('Someone else changed this client since you opened it. Reload to see their changes, then try again.');
    const after = await loadClient(tx, member, clientId);
    const changed = diff(auditable(before), auditable(after));
    await audit(tx, { action: 'client.update', outcome: 'ok', actor, orgId: org.id, targetType: 'client', targetId: before.reference, before: changed.before, after: changed.after, personal: true });
    return after;
  });
}

/** Merges a duplicate record into the one to keep: its cases move across, and it's marked as merged. Admins only. */
export async function mergeClient(db: Db, actor: Actor, org: Organisation, duplicateId: string, intoClientId: string): Promise<Client> {
  return asMember(db, org, actor, async (tx, member) => {
    if (member.role !== 'admin') throw forbidden('Only organisation admins can merge client records.');
    if (duplicateId === intoClientId) throw invalid("A record can't be merged into itself.");
    const duplicate = await loadClient(tx, member, duplicateId);
    const keep = await loadClient(tx, member, intoClientId);
    if (duplicate.status !== 'active' || keep.status !== 'active') throw conflict('Both records must be active to merge them.');
    const moved = await tx.query<{ reference: string }>(`update cases set client_id = $2, version = version + 1, updated_at = now() where client_id = $1 returning reference`, [duplicateId, intoClientId]);
    await tx.query(`update clients set status = 'merged', merged_into = $2, version = version + 1, updated_at = now() where id = $1`, [duplicateId, intoClientId]);
    if (duplicate.restricted && !keep.restricted) await tx.query(`update clients set restricted = true, version = version + 1, updated_at = now() where id = $1`, [intoClientId]);
    await audit(tx, {
      action: 'client.merge', outcome: 'ok', actor, orgId: org.id, targetType: 'client', targetId: duplicate.reference, personal: true,
      before: auditable(duplicate), after: { mergedInto: keep.reference }, detail: { casesMoved: moved.map((m) => m.reference), restrictedKept: duplicate.restricted },
    });
    return loadClient(tx, member, intoClientId);
  });
}

export async function openCase(db: Db, actor: Actor, org: Organisation, clientId: string, input: NewCaseInput): Promise<Case> {
  return asMember(db, org, actor, async (tx, member) => {
    const client = await loadClient(tx, member, clientId);
    if (client.status !== 'active') throw conflict(`This record was merged into ${client.mergedInto!.reference}. Open the case there.`);
    const [type] = await tx.query<{ id: string }>(`select id from activity_types where key = $1 and active`, [input.activityTypeKey]);
    if (!type) throw invalid(`There's no active activity type "${input.activityTypeKey}" in this organisation.`);
    notInFuture(input.openedOn, 'The opening date');
    const worker = input.workerMemberId ? await activeMember(tx, input.workerMemberId) : null;
    const reference = await nextReference(tx, org.id, 'case', 'K');
    const [row] = await tx.query<{ id: string }>(
      `insert into cases (org_id, reference, client_id, activity_type_id, status, opened_on, worker_member_id) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [org.id, reference, clientId, type.id, input.status, input.openedOn, worker],
    );
    const opened = (await loadCases(tx, clientId)).find((k) => k.id === row!.id)!;
    await audit(tx, { action: 'case.open', outcome: 'ok', actor, orgId: org.id, targetType: 'case', targetId: reference, after: { ...auditableCase(opened), client: client.reference }, personal: true });
    return opened;
  });
}

/** A case the member may see: one whose client they may see. Anything else is "not found". */
export async function caseFor(tx: Sql, member: Member, caseId: string): Promise<{ case: Case; client: Client }> {
  const missing = () => notFound('No case found that you can access.');
  if (!isUuid(caseId)) throw missing();
  const [ref] = await tx.query<{ clientId: string }>(`select client_id as "clientId" from cases where id = $1`, [caseId]);
  if (!ref) throw missing();
  const client = await loadClient(tx, member, ref.clientId).catch(() => {
    throw missing();
  });
  return { case: client.cases.find((k) => k.id === caseId)!, client };
}

export async function updateCase(db: Db, actor: Actor, org: Organisation, caseId: string, input: CaseUpdateInput): Promise<Case> {
  return asMember(db, org, actor, async (tx, member) => {
    if (!isUuid(caseId)) throw notFound('No case found that you can access.');
    const [ref] = await tx.query<{ clientId: string }>(`select client_id as "clientId" from cases where id = $1`, [caseId]);
    if (!ref) throw notFound('No case found that you can access.');
    // Access to a case follows access to its client.
    await loadClient(tx, member, ref.clientId).catch(() => {
      throw notFound('No case found that you can access.');
    });
    const before = (await loadCases(tx, ref.clientId)).find((k) => k.id === caseId)!;
    if (before.version !== input.version) throw conflict('Someone else changed this case since you opened it. Reload, then try again.');

    let sql: string;
    let params: unknown[];
    switch (input.action) {
      case 'close':
        if (before.status === 'closed') throw conflict('This case is already closed.');
        notInFuture(input.closedOn, 'The closing date');
        if (input.closedOn < before.openedOn) throw invalid(`The closing date can't be before the case opened (${before.openedOn}).`);
        sql = `status = 'closed', closed_on = $3, closure_reason = $4`;
        params = [input.closedOn, input.reason];
        break;
      case 'reopen':
        if (before.status !== 'closed') throw conflict('Only a closed case can be reopened.');
        sql = `status = 'open', closed_on = null, closure_reason = null`;
        params = [];
        break;
      case 'start':
        if (before.status !== 'waitlist') throw conflict('Only a case on the waitlist can be started.');
        sql = `status = 'open'`;
        params = [];
        break;
      case 'assign':
        sql = `worker_member_id = $3`;
        params = [input.workerMemberId ? await activeMember(tx, input.workerMemberId) : null];
        break;
    }
    const updated = await tx.query(`update cases set ${sql}, version = version + 1, updated_at = now() where id = $1 and version = $2 returning id`, [caseId, input.version, ...params]);
    if (updated.length === 0) throw conflict('Someone else changed this case since you opened it. Reload, then try again.');
    const after = (await loadCases(tx, ref.clientId)).find((k) => k.id === caseId)!;
    const changed = diff(auditableCase(before), auditableCase(after));
    await audit(tx, { action: `case.${input.action}`, outcome: 'ok', actor, orgId: org.id, targetType: 'case', targetId: before.reference, before: changed.before, after: changed.after, personal: true });
    return after;
  });
}

// ---------- helpers ----------

async function loadFields(tx: Sql): Promise<ClientField[]> {
  const rows = await tx.query<Omit<ClientField, 'options'> & { listKey: string | null }>(
    `select key, label, type, required, list_key as "listKey" from client_fields where active order by sort_order, label`,
  );
  return Promise.all(rows.map(async ({ listKey, ...f }) => ({ ...f, options: listKey ? await listOptions(tx, listKey) : [] })));
}

export async function listOptions(tx: Sql, listKey: string): Promise<{ value: string; label: string }[]> {
  return tx.query(
    `select i.value, i.label from list_items i join lists l on l.id = i.list_id where l.key = $1 and i.active order by i.sort_order, i.label`,
    [listKey],
  );
}

async function checkGender(tx: Sql, gender: string | null | undefined): Promise<string | null> {
  if (gender === undefined || gender === null || gender === '') return null;
  const options = await listOptions(tx, 'gender');
  if (options.length > 0 && !options.some((o) => o.value === gender)) throw invalid(`Gender must be one of: ${options.map((o) => o.label).join(', ')}.`);
  return gender;
}

/** Checks custom field values against the organisation's field definitions. null clears a value. */
async function checkCustom(
  _tx: Sql,
  fields: ClientField[],
  input: Record<string, string | number | boolean | null>,
  current: Record<string, string | number | boolean | null>,
  isNew: boolean,
): Promise<Record<string, string | number | boolean | null>> {
  const result = { ...current };
  for (const [key, value] of Object.entries(input)) {
    const field = fields.find((f) => f.key === key);
    if (!field) throw invalid(`There's no client field "${key}" in this organisation.`);
    if (value === null || value === '') {
      delete result[key];
      continue;
    }
    const wrong = (what: string) => invalid(`${field.label} ${what}.`);
    switch (field.type) {
      case 'text':
        if (typeof value !== 'string') throw wrong('must be text');
        result[key] = value.trim();
        break;
      case 'number':
        if (typeof value !== 'number') throw wrong('must be a number');
        result[key] = value;
        break;
      case 'yes_no':
        if (typeof value !== 'boolean') throw wrong('must be yes or no');
        result[key] = value;
        break;
      case 'date':
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) throw wrong('must be a date like 2026-12-03');
        result[key] = value;
        break;
      case 'choice':
        if (typeof value !== 'string' || !field.options.some((o) => o.value === value)) throw wrong(`must be one of: ${field.options.map((o) => o.label).join(', ')}`);
        result[key] = value;
        break;
    }
  }
  for (const field of fields) {
    if (field.required && (result[field.key] === undefined || result[field.key] === null)) {
      if (isNew || field.key in input) throw invalid(`${field.label} is required.`);
    }
  }
  return result;
}

export async function activeMember(tx: Sql, memberId: string): Promise<string> {
  const [m] = await tx.query<{ id: string }>(`select id from org_members where id = $1 and active`, [memberId]);
  if (!m) throw invalid('That worker is not an active member of this organisation.');
  return m.id;
}

async function nextReference(tx: Sql, orgId: string, counter: string, prefix: string): Promise<string> {
  const [row] = await tx.query<{ value: number }>(
    `insert into org_counters (org_id, name, value) values ($1, $2, 1)
     on conflict (org_id, name) do update set value = org_counters.value + 1 returning value`,
    [orgId, counter],
  );
  return `${prefix}-${String(row!.value).padStart(6, '0')}`;
}

/** Dates can't be in the future. A day's leeway allows for time zones. */
export function notInFuture(date: string, what: string) {
  const tomorrow = new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 10);
  if (date > tomorrow) throw invalid(`${what} can't be in the future.`);
}

function auditable(c: Client) {
  return {
    reference: c.reference, firstName: c.firstName, lastName: c.lastName, preferredName: c.preferredName, dateOfBirth: c.dateOfBirth,
    dateOfBirthEstimated: c.dateOfBirthEstimated, gender: c.gender, phone: c.phone, mobile: c.mobile, email: c.email, custom: c.custom, restricted: c.restricted,
  };
}

function auditableCase(k: Case) {
  return { reference: k.reference, activityType: k.activityType.key, status: k.status, openedOn: k.openedOn, closedOn: k.closedOn, closureReason: k.closureReason, worker: k.worker?.name ?? null };
}

export function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!same(before[key], after[key])) {
      b[key] = before[key];
      a[key] = after[key];
    }
  }
  return { before: b, after: a };
}

export function isUuid(v: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => '\\' + c);
}
