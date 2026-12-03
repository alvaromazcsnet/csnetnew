import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../src/core/actor.js';
import { addNote, getCase, recordSession, updateSession } from '../src/core/caseWork.js';
import { getClient, openCase, searchClients, updateCase } from '../src/core/clients.js';
import { addMember, listMembers, updateMember } from '../src/core/members.js';
import { resolveOrganisation, type Organisation } from '../src/core/organisations.js';
import { withOrganisation, type Db } from '../src/db/db.js';
import { logLines, testActor, testDb } from './helpers.js';

const now = () => new Date(Date.now() - 60_000).toISOString();

describe('sessions and case notes', () => {
  let db: Db;
  let org: Organisation;
  let alex: Actor;
  let lee: Actor;
  let caseId: string;

  beforeEach(async () => {
    db = await testDb();
    org = await resolveOrganisation(db, 'harbourside');
    alex = await testActor(db, 'alex');
    lee = await testActor(db, 'lee');
    const jordan = (await searchClients(db, lee, org, 'jordan')).clients[0]!;
    caseId = (await getClient(db, lee, org, jordan.id)).cases.find((k) => k.reference === 'K-000001')!.id;
  });

  it('shows a case with its sessions (newest first) and notes, including corrections', async () => {
    const detail = await getCase(db, lee, org, caseId);
    expect(detail.client.reference).toBe('C-000001');
    expect(detail.sessions.map((s) => [s.startedAt, s.status, s.contactMethodLabel])).toEqual([
      ['2026-11-26T23:00:00Z', 'did_not_attend', 'Face to face'],
      ['2026-11-19T23:00:00Z', 'attended', 'Phone'],
      ['2026-02-03T02:00:00Z', 'attended', 'Face to face'],
    ]);
    const original = detail.notes.find((n) => n.body.startsWith('Intake completed'))!;
    const correction = detail.notes.find((n) => n.body.startsWith('Correction'))!;
    expect(correction.correctsNoteId).toBe(original.id);
    expect(original.correctedBy).toEqual([correction.id]);
    const [event] = await db.query<{ actor_subject: string }>(`select actor_subject from audit_events where action = 'case.view' order by id desc limit 1`);
    expect(event!.actor_subject).toBe('dev:lee');
  });

  it('records a session with a note, the worker defaulting to the person recording it', async () => {
    const detail = await recordSession(db, lee, org, caseId, { startedAt: now(), durationMinutes: 45, contactMethod: 'video', status: 'attended', note: 'Talked through the rent plan.' });
    const session = detail.sessions[0]!;
    expect(session).toMatchObject({ durationMinutes: 45, contactMethodLabel: 'Video call', worker: { name: 'Lee Okafor (test)' }, recordedBy: 'Lee Okafor (test)' });
    expect(detail.notes[0]).toMatchObject({ body: 'Talked through the rent plan.', sessionId: session.id, author: 'Lee Okafor (test)' });
    const line = logLines.filter((l) => l.includes('"session.record"')).at(-1)!;
    expect(line).not.toContain('video');
  });

  it('refuses sessions in the future, before the case opened, on closed cases, or with an unknown contact method', async () => {
    const base = { durationMinutes: 30, status: 'attended' as const };
    await expect(recordSession(db, lee, org, caseId, { ...base, startedAt: new Date(Date.now() + 3600_000).toISOString() })).rejects.toThrow("can't be recorded for a time in the future");
    await expect(recordSession(db, lee, org, caseId, { ...base, startedAt: '2025-01-01T10:00:00+11:00' })).rejects.toThrow("can't be before the case opened (2026-02-03)");
    await expect(recordSession(db, lee, org, caseId, { ...base, startedAt: now(), contactMethod: 'pigeon' })).rejects.toThrow('Contact method must be one of: Face to face, Phone, Video call, Outreach visit');

    const k = (await getCase(db, lee, org, caseId)).case;
    await updateCase(db, lee, org, caseId, { action: 'close', version: k.version, closedOn: new Date().toISOString().slice(0, 10), reason: 'Done' });
    await expect(recordSession(db, lee, org, caseId, { ...base, startedAt: now() })).rejects.toThrow('Reopen it to record a session');
    // Notes can still be written on a closed case.
    expect((await addNote(db, lee, org, caseId, { body: 'Closing summary.' })).notes[0]!.body).toBe('Closing summary.');
  });

  it('corrects a session with version checks, and audits only what changed', async () => {
    const s = (await getCase(db, lee, org, caseId)).sessions[0]!;
    const after = await updateSession(db, lee, org, s.id, { version: s.version, status: 'cancelled' });
    expect(after.sessions[0]).toMatchObject({ status: 'cancelled', version: s.version + 1 });
    await expect(updateSession(db, lee, org, s.id, { version: s.version, durationMinutes: 5 })).rejects.toThrow('Someone else changed this session');
    const [event] = await db.query<{ before: unknown; after: unknown }>(`select before, after from audit_events where action = 'session.update' order by id desc limit 1`);
    expect(event).toEqual({ before: { status: 'did_not_attend' }, after: { status: 'cancelled' } });
  });

  it("never edits or deletes a note: corrections are new notes, and the database refuses changes", async () => {
    const detail = await getCase(db, lee, org, caseId);
    const target = detail.notes.at(-1)!;
    const corrected = await addNote(db, alex, org, caseId, { body: 'Correction: the referral came from the GP.', correctsNoteId: target.id });
    expect(corrected.notes.find((n) => n.id === target.id)!.correctedBy).toHaveLength(2);
    await expect(withOrganisation(db, org.id, (tx) => tx.query(`update case_notes set body = 'changed'`))).rejects.toThrow(/permission denied/);
    await expect(withOrganisation(db, org.id, (tx) => tx.query(`delete from case_notes`))).rejects.toThrow(/permission denied/);
    const [event] = await db.query<{ after: Record<string, unknown> }>(`select after from audit_events where action = 'note.correct' order by id desc limit 1`);
    expect(event!.after).toMatchObject({ correctsNoteId: target.id, characters: 42 });
    expect(JSON.stringify(event!.after)).not.toContain('GP');
  });

  it("refuses notes linked to another case's session or note", async () => {
    const riley = (await searchClients(db, lee, org, 'riley')).clients[0]!;
    const other = await openCase(db, lee, org, riley.id, { activityTypeKey: 'family_support', status: 'open', openedOn: '2026-11-01' });
    const detail = await getCase(db, lee, org, caseId);
    await expect(addNote(db, lee, org, other.id, { body: 'x', sessionId: detail.sessions[0]!.id })).rejects.toThrow('That session is not on this case.');
    await expect(addNote(db, lee, org, other.id, { body: 'x', correctsNoteId: detail.notes[0]!.id })).rejects.toThrow('not on this case');
  });

  it("keeps a restricted client's case work away from workers who can't see the client", async () => {
    const alexCasey = (await searchClients(db, alex, org, 'casey')).clients[0]!;
    const k = await openCase(db, alex, org, alexCasey.id, { activityTypeKey: 'family_support', status: 'open', openedOn: '2026-11-01' });
    await recordSession(db, alex, org, k.id, { startedAt: now(), durationMinutes: 10, status: 'attended', note: 'Private.' });
    await expect(getCase(db, lee, org, k.id)).rejects.toThrow('No case found that you can access.');
    await expect(addNote(db, lee, org, k.id, { body: 'x' })).rejects.toThrow('No case found that you can access.');
    const s = (await getCase(db, alex, org, k.id)).sessions[0]!;
    await expect(updateSession(db, lee, org, s.id, { version: 1, status: 'cancelled' })).rejects.toThrow('No session found that you can access.');
  });
});

describe('members', () => {
  let db: Db;
  let org: Organisation;
  let alex: Actor;
  let lee: Actor;

  beforeEach(async () => {
    db = await testDb();
    org = await resolveOrganisation(db, 'harbourside');
    alex = await testActor(db, 'alex');
    lee = await testActor(db, 'lee');
  });

  it('lets admins add members by email, who are linked when they first sign in', async () => {
    const view = await addMember(db, alex, org, { email: 'Zoe@Example.org', displayName: 'Zoe Park (test)', role: 'worker', canSeeContactDetails: false });
    expect(view.members.find((m) => m.email === 'zoe@example.org')).toMatchObject({ signedIn: false, role: 'worker' });
    await expect(addMember(db, alex, org, { email: 'zoe@example.org', displayName: 'Zoe again', role: 'worker', canSeeContactDetails: false })).rejects.toThrow('already a member');

    // testActor('zoe') signs in as zoe@example.org.
    const zoe = await testActor(db, 'zoe');
    expect((await searchClients(db, zoe, org, 'jordan')).clients).toHaveLength(1);
    const after = await listMembers(db, alex, org);
    expect(after.members.find((m) => m.email === 'zoe@example.org')!.signedIn).toBe(true);
  });

  it('is for admins only', async () => {
    await expect(listMembers(db, lee, org)).rejects.toThrow('Only organisation admins can manage members.');
    await expect(addMember(db, lee, org, { email: 'x@example.org', displayName: 'X', role: 'admin', canSeeContactDetails: true })).rejects.toThrow('Only organisation admins');
  });

  it('changes roles and contact access, switches members off, and keeps at least one admin', async () => {
    let view = await listMembers(db, alex, org);
    const leeRow = view.members.find((m) => m.displayName.startsWith('Lee'))!;
    view = await updateMember(db, alex, org, leeRow.id, { version: leeRow.version, canSeeContactDetails: false });
    expect((await getClient(db, lee, org, (await searchClients(db, lee, org, 'jordan')).clients[0]!.id)).mobile).toBeNull();

    const alexRow = view.members.find((m) => m.displayName.startsWith('Alex'))!;
    await expect(updateMember(db, alex, org, alexRow.id, { version: alexRow.version, role: 'worker' })).rejects.toThrow('at least one active admin');
    await expect(updateMember(db, alex, org, alexRow.id, { version: alexRow.version, active: false })).rejects.toThrow('at least one active admin');

    const leeNow = view.members.find((m) => m.id === leeRow.id)!;
    view = await updateMember(db, alex, org, leeRow.id, { version: leeNow.version, active: false });
    await expect(searchClients(db, lee, org, 'jordan')).rejects.toThrow("You're not a member");
    const [event] = await db.query<{ before: unknown; after: unknown }>(`select before, after from audit_events where action = 'member.update' order by id desc limit 1`);
    expect(event).toEqual({ before: { active: true }, after: { active: false } });
  });

  it('lets a CSnet staff member add the first admin to an organisation with none, and only an admin', async () => {
    const northside = await resolveOrganisation(db, 'northside');
    const staff = await testActor(db, 'lee');
    const view = await listMembers(db, staff, northside);
    expect(view).toMatchObject({ needsFirstAdmin: true, members: [] });
    await expect(addMember(db, staff, northside, { email: 'w@example.org', displayName: 'W', role: 'worker', canSeeContactDetails: false })).rejects.toThrow('Add an admin first');
    await addMember(db, staff, northside, { email: 'nadia@example.org', displayName: 'Nadia (test)', role: 'admin', canSeeContactDetails: true });
    // Now the organisation has an admin, so the staff member can't manage it any more.
    await expect(listMembers(db, staff, northside)).rejects.toThrow("You're not a member");
    const [event] = await db.query<{ action: string }>(`select action from audit_events where action like 'member.%' order by id desc limit 1`);
    expect(event!.action).toBe('member.first_admin');
  });
});
