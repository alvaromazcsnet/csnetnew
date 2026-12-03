import type { Db, Sql } from '../db/db.js';
import type { Actor } from './actor.js';
import { audit } from './audit.js';
import { activeMember, asMember, caseFor, diff, isUuid, listOptions, type Case, type ClientSummary, type Member } from './clients.js';
import type { NewNoteInput, NewSessionInput, SessionUpdateInput } from './clientSchemas.js';
import { conflict, invalid, notFound } from './errors.js';
import type { Organisation } from './organisations.js';

/**
 * Work on a case: sessions (contact with the client) and case notes.
 *
 * Access follows the client: whoever may see the client may see and add to their cases.
 * Sessions can be corrected (with version checks). Case notes can't be edited or deleted, by the database itself;
 * a correction is a new note that points at the note it corrects.
 */

export type Session = {
  id: string;
  startedAt: string;
  durationMinutes: number;
  contactMethod: string | null;
  contactMethodLabel: string | null;
  status: 'attended' | 'did_not_attend' | 'cancelled';
  worker: { id: string; name: string } | null;
  recordedBy: string;
  version: number;
};

export type CaseNote = {
  id: string;
  writtenAt: string;
  author: string;
  body: string;
  sessionId: string | null;
  correctsNoteId: string | null;
  correctedBy: string[];
};

export type CaseDetail = {
  case: Case;
  client: ClientSummary & { status: 'active' | 'merged' };
  sessions: Session[];
  notes: CaseNote[];
};

const SESSION_LIMIT_MINUTES_AHEAD = 10;

export async function getCase(db: Db, actor: Actor, org: Organisation, caseId: string): Promise<CaseDetail> {
  return asMember(db, org, actor, async (tx, member) => {
    const detail = await loadDetail(tx, member, caseId);
    await audit(tx, { action: 'case.view', outcome: 'ok', actor, orgId: org.id, targetType: 'case', targetId: detail.case.reference, personal: true });
    return detail;
  });
}

async function loadDetail(tx: Sql, member: Member, caseId: string): Promise<CaseDetail> {
  const { case: k, client } = await caseFor(tx, member, caseId);
  const methods = await listOptions(tx, 'contact_method');
  const sessions = await tx.query<Omit<Session, 'worker' | 'contactMethodLabel'> & { workerId: string | null; workerName: string | null }>(
    `select s.id, to_char(s.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "startedAt", s.duration_minutes as "durationMinutes",
            s.contact_method as "contactMethod", s.status, s.version, w.id as "workerId", w.display_name as "workerName", r.display_name as "recordedBy"
     from sessions s left join org_members w on w.id = s.worker_member_id join org_members r on r.id = s.recorded_by_member_id
     where s.case_id = $1 order by s.started_at desc`,
    [caseId],
  );
  const notes = await tx.query<Omit<CaseNote, 'correctedBy'>>(
    `select n.id, to_char(n.written_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "writtenAt", a.display_name as author, n.body,
            n.session_id as "sessionId", n.corrects_note_id as "correctsNoteId"
     from case_notes n join org_members a on a.id = n.author_member_id
     where n.case_id = $1 order by n.written_at desc, n.id`,
    [caseId],
  );
  return {
    case: k,
    client: { id: client.id, reference: client.reference, firstName: client.firstName, lastName: client.lastName, preferredName: client.preferredName, dateOfBirth: client.dateOfBirth, restricted: client.restricted, status: client.status },
    sessions: sessions.map(({ workerId, workerName, ...s }) => ({
      ...s,
      contactMethodLabel: s.contactMethod ? (methods.find((m) => m.value === s.contactMethod)?.label ?? s.contactMethod) : null,
      worker: workerId ? { id: workerId, name: workerName! } : null,
    })),
    notes: notes.map((n) => ({ ...n, correctedBy: notes.filter((c) => c.correctsNoteId === n.id).map((c) => c.id) })),
  };
}

export async function recordSession(db: Db, actor: Actor, org: Organisation, caseId: string, input: NewSessionInput): Promise<CaseDetail> {
  return asMember(db, org, actor, async (tx, member) => {
    const { case: k, client } = await caseFor(tx, member, caseId);
    if (client.status !== 'active') throw conflict(`This client's record was merged into ${client.mergedInto!.reference}.`);
    if (k.status === 'closed') throw conflict('This case is closed. Reopen it to record a session.');
    checkStart(input.startedAt, k.openedOn);
    const contactMethod = await checkContactMethod(tx, input.contactMethod);
    const worker = input.workerMemberId === undefined ? member.id : input.workerMemberId ? await activeMember(tx, input.workerMemberId) : null;
    const [session] = await tx.query<{ id: string }>(
      `insert into sessions (org_id, case_id, started_at, duration_minutes, contact_method, status, worker_member_id, recorded_by_member_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [org.id, caseId, input.startedAt, input.durationMinutes, contactMethod, input.status, worker, member.id],
    );
    if (input.note) {
      await tx.query(`insert into case_notes (org_id, case_id, session_id, author_member_id, body) values ($1, $2, $3, $4, $5)`, [org.id, caseId, session!.id, member.id, input.note]);
    }
    await audit(tx, {
      action: 'session.record', outcome: 'ok', actor, orgId: org.id, targetType: 'session', targetId: session!.id, personal: true,
      after: { case: k.reference, startedAt: input.startedAt, durationMinutes: input.durationMinutes, contactMethod, status: input.status, withNote: Boolean(input.note) },
    });
    return loadDetail(tx, member, caseId);
  });
}

export async function updateSession(db: Db, actor: Actor, org: Organisation, sessionId: string, input: SessionUpdateInput): Promise<CaseDetail> {
  return asMember(db, org, actor, async (tx, member) => {
    if (!isUuid(sessionId)) throw notFound('No session found that you can access.');
    const [row] = await tx.query<{ caseId: string }>(`select case_id as "caseId" from sessions where id = $1`, [sessionId]);
    if (!row) throw notFound('No session found that you can access.');
    const before = await loadDetail(tx, member, row.caseId).catch(() => {
      throw notFound('No session found that you can access.');
    });
    const session = before.sessions.find((s) => s.id === sessionId)!;
    if (session.version !== input.version) throw conflict('Someone else changed this session since you opened it. Reload, then try again.');
    if (input.startedAt) checkStart(input.startedAt, before.case.openedOn);

    const set: [string, unknown][] = [];
    if (input.startedAt !== undefined) set.push(['started_at', input.startedAt]);
    if (input.durationMinutes !== undefined) set.push(['duration_minutes', input.durationMinutes]);
    if (input.contactMethod !== undefined) set.push(['contact_method', await checkContactMethod(tx, input.contactMethod)]);
    if (input.status !== undefined) set.push(['status', input.status]);
    if (input.workerMemberId !== undefined) set.push(['worker_member_id', input.workerMemberId ? await activeMember(tx, input.workerMemberId) : null]);
    if (set.length === 0) return before;
    const params: unknown[] = [sessionId, input.version];
    const assignments = set.map(([column, value]) => (params.push(value), `${column} = $${params.length}`));
    const updated = await tx.query(`update sessions set ${assignments.join(', ')}, version = version + 1, updated_at = now() where id = $1 and version = $2 returning id`, params);
    if (updated.length === 0) throw conflict('Someone else changed this session since you opened it. Reload, then try again.');

    const after = await loadDetail(tx, member, row.caseId);
    const pick = (s: Session) => ({ startedAt: s.startedAt, durationMinutes: s.durationMinutes, contactMethod: s.contactMethod, status: s.status, worker: s.worker?.name ?? null });
    const changed = diff(pick(session), pick(after.sessions.find((s) => s.id === sessionId)!));
    await audit(tx, { action: 'session.update', outcome: 'ok', actor, orgId: org.id, targetType: 'session', targetId: sessionId, before: changed.before, after: changed.after, personal: true });
    return after;
  });
}

export async function addNote(db: Db, actor: Actor, org: Organisation, caseId: string, input: NewNoteInput): Promise<CaseDetail> {
  return asMember(db, org, actor, async (tx, member) => {
    const before = await loadDetail(tx, member, caseId);
    if (input.sessionId && !before.sessions.some((s) => s.id === input.sessionId)) throw invalid('That session is not on this case.');
    if (input.correctsNoteId && !before.notes.some((n) => n.id === input.correctsNoteId)) throw invalid('The note being corrected is not on this case.');
    const [note] = await tx.query<{ id: string }>(
      `insert into case_notes (org_id, case_id, session_id, corrects_note_id, author_member_id, body) values ($1, $2, $3, $4, $5, $6) returning id`,
      [org.id, caseId, input.sessionId ?? null, input.correctsNoteId ?? null, member.id, input.body],
    );
    // The note itself can't change, so the audit records that it was written, not its text again.
    await audit(tx, {
      action: input.correctsNoteId ? 'note.correct' : 'note.add', outcome: 'ok', actor, orgId: org.id, targetType: 'case_note', targetId: note!.id, personal: true,
      after: { case: before.case.reference, sessionId: input.sessionId ?? null, correctsNoteId: input.correctsNoteId ?? null, characters: input.body.length },
    });
    return loadDetail(tx, member, caseId);
  });
}

function checkStart(startedAt: string, openedOn: string) {
  const start = new Date(startedAt);
  if (start.getTime() > Date.now() + SESSION_LIMIT_MINUTES_AHEAD * 60_000) throw invalid("A session can't be recorded for a time in the future.");
  // A day's leeway for time zones: openedOn is a calendar date.
  if (start.getTime() < new Date(`${openedOn}T00:00:00Z`).getTime() - 24 * 3600_000) throw invalid(`The session can't be before the case opened (${openedOn}).`);
}

async function checkContactMethod(tx: Sql, value: string | null | undefined): Promise<string | null> {
  if (!value) return null;
  const options = await listOptions(tx, 'contact_method');
  if (options.length > 0 && !options.some((o) => o.value === value)) throw invalid(`Contact method must be one of: ${options.map((o) => o.label).join(', ')}.`);
  return value;
}
