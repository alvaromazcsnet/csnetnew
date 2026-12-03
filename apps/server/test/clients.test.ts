import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../src/core/actor.js';
import { createClient, getClient, mergeClient, openCase, PossibleDuplicates, searchClients, updateCase, updateClient, workspace } from '../src/core/clients.js';
import { resolveOrganisation, type Organisation } from '../src/core/organisations.js';
import { withOrganisation, type Db } from '../src/db/db.js';
import { Browser, logLines, startServer, testActor, testDb } from './helpers.js';

const today = new Date().toISOString().slice(0, 10);
const newClient = { firstName: 'Morgan', lastName: 'Trial', dateOfBirth: '2001-03-04', custom: { referral_source: 'self' } };

describe('clients and cases', () => {
  let db: Db;
  let org: Organisation;
  let alex: Actor; // admin, sees contact details
  let lee: Actor; // worker, sees contact details
  let sam: Actor; // worker, no contact details

  beforeEach(async () => {
    db = await testDb();
    org = await resolveOrganisation(db, 'harbourside');
    alex = await testActor(db, 'alex');
    lee = await testActor(db, 'lee');
    sam = await testActor(db, 'sam');
  });

  const find = async (actor: Actor, text: string) => (await searchClients(db, actor, org, text)).clients;
  const jordan = async () => (await find(alex, 'jordan'))[0]!;
  const casey = async () => (await find(alex, 'casey'))[0]!;

  it('is only for members of the organisation', async () => {
    const outsider = await testActor(db, 'zoe');
    await expect(searchClients(db, outsider, org, 'jordan')).rejects.toThrow("You're not a member of this organisation");
    // Being a member of one organisation gives nothing in another.
    const template = await resolveOrganisation(db, 'template');
    await expect(workspace(db, alex, template)).rejects.toThrow("You're not a member");
  });

  it('keeps organisations apart in the database itself', async () => {
    const template = await resolveOrganisation(db, 'template');
    const seen = await withOrganisation(db, template.id, (tx) => tx.query('select id from clients'));
    expect(seen).toEqual([]);
    const own = await withOrganisation(db, org.id, (tx) => tx.query('select id from clients'));
    expect(own).toHaveLength(3);
  });

  it("can't delete client or case records, even by mistake", async () => {
    await expect(withOrganisation(db, org.id, (tx) => tx.query('delete from cases'))).rejects.toThrow(/permission denied/);
    await expect(withOrganisation(db, org.id, (tx) => tx.query('delete from clients'))).rejects.toThrow(/permission denied/);
  });

  it('finds clients by name or reference', async () => {
    expect((await find(lee, 'jor exa')).map((c) => c.reference)).toEqual(['C-000001']);
    expect((await find(lee, 'c-000003')).map((c) => c.firstName)).toEqual(['Riley']);
    expect(await find(lee, 'j')).toEqual([]);
    expect(await find(lee, '%')).toEqual([]);
  });

  it('hides restricted clients from workers who are not on one of their cases', async () => {
    expect(await find(lee, 'casey')).toEqual([]);
    const id = (await casey()).id;
    await expect(getClient(db, lee, org, id)).rejects.toThrow('No client record found that you can access.');
    expect((await getClient(db, alex, org, id)).restricted).toBe(true);

    // Once lee is the worker on one of Casey's cases, lee can see Casey.
    const ws = await workspace(db, alex, org);
    const leeMember = ws.members.find((m) => m.name.startsWith('Lee'))!;
    await openCase(db, alex, org, id, { activityTypeKey: 'family_support', status: 'open', openedOn: today, workerMemberId: leeMember.id });
    expect((await find(lee, 'casey')).map((c) => c.reference)).toEqual(['C-000002']);
  });

  it("shows contact details only to people whose role includes them", async () => {
    const id = (await jordan()).id;
    expect(await getClient(db, lee, org, id)).toMatchObject({ canSeeContactDetails: true, mobile: '0400 000 101' });
    expect(await getClient(db, sam, org, id)).toMatchObject({ canSeeContactDetails: false, phone: null, mobile: null, email: null });
    const version = (await getClient(db, sam, org, id)).version;
    await expect(updateClient(db, sam, org, id, { version, mobile: '0400 999 999' })).rejects.toThrow("doesn't include them");
  });

  it('checks custom fields and gender against the organisation set-up', async () => {
    await expect(createClient(db, lee, org, { ...newClient, custom: {} })).rejects.toThrow('Referral source is required.');
    await expect(createClient(db, lee, org, { ...newClient, custom: { referral_source: 'nope' } })).rejects.toThrow('Referral source must be one of: Self-referred, GP, School');
    await expect(createClient(db, lee, org, { ...newClient, custom: { ...newClient.custom, interpreter_needed: 'yes' } })).rejects.toThrow('Interpreter needed must be yes or no.');
    await expect(createClient(db, lee, org, { ...newClient, custom: { ...newClient.custom, made_up: 'x' } })).rejects.toThrow('no client field "made_up"');
    await expect(createClient(db, lee, org, { ...newClient, gender: 'unknown' })).rejects.toThrow('Gender must be one of');
    const created = await createClient(db, lee, org, { ...newClient, gender: 'not_stated', custom: { ...newClient.custom, interpreter_needed: true } });
    expect(created).toMatchObject({ reference: 'C-000004', genderLabel: 'Not stated', custom: { referral_source: 'self', interpreter_needed: true } });
  });

  it('warns about possible duplicates before adding, and records the decision', async () => {
    const dupe = { ...newClient, firstName: 'jordan', lastName: 'EXAMPLE', dateOfBirth: null };
    const error = await createClient(db, lee, org, dupe).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PossibleDuplicates);
    expect((error as PossibleDuplicates).matches.map((m) => m.reference)).toEqual(['C-000001']);

    // Same date of birth and last name counts too.
    const byBirth = await createClient(db, lee, org, { ...newClient, firstName: 'Jo', lastName: 'Example', dateOfBirth: '1990-04-12' }).catch((e: unknown) => e);
    expect((byBirth as PossibleDuplicates).matches).toHaveLength(1);

    const created = await createClient(db, lee, org, { ...dupe, confirmedNotDuplicate: true });
    const [event] = await db.query<{ detail: unknown }>(`select detail from audit_events where action = 'client.create' and target_id = $1`, [created.reference]);
    expect(event!.detail).toEqual({ confirmedNotDuplicateOf: ['C-000001'], hiddenMatches: 0 });
  });

  it("doesn't reveal a restricted possible duplicate, and won't let a worker add over it", async () => {
    const error = (await createClient(db, lee, org, { ...newClient, firstName: 'Casey', lastName: 'Sample' }).catch((e: unknown) => e)) as PossibleDuplicates;
    expect(error.matches).toEqual([]);
    expect(error.hidden).toBe(1);
    expect(error.message).toContain("restricted record you can't open");
    await expect(createClient(db, lee, org, { ...newClient, firstName: 'Casey', lastName: 'Sample', confirmedNotDuplicate: true })).rejects.toBeInstanceOf(PossibleDuplicates);
  });

  it('only admins mark clients restricted', async () => {
    const j = await getClient(db, lee, org, (await jordan()).id);
    await expect(updateClient(db, lee, org, j.id, { version: j.version, restricted: true })).rejects.toThrow('Only organisation admins');
    await expect(createClient(db, lee, org, { ...newClient, restricted: true })).rejects.toThrow('Only organisation admins');
    expect((await updateClient(db, alex, org, j.id, { version: j.version, restricted: true })).restricted).toBe(true);
  });

  it("won't overwrite someone else's change, and audits only what changed, keeping values out of the log", async () => {
    const j = await getClient(db, lee, org, (await jordan()).id);
    const updated = await updateClient(db, lee, org, j.id, { version: j.version, preferredName: 'Jordie', custom: { school: 'Harbourside High (test)' } });
    expect(updated).toMatchObject({ preferredName: 'Jordie', version: j.version + 1, custom: { referral_source: 'self', main_language: 'english', school: 'Harbourside High (test)' } });
    await expect(updateClient(db, alex, org, j.id, { version: j.version, preferredName: 'J' })).rejects.toThrow('Someone else changed this client');

    const [event] = await db.query<{ before: unknown; after: unknown }>(`select before, after from audit_events where action = 'client.update' order by id desc limit 1`);
    expect(event!.before).toEqual({ preferredName: 'Jo', custom: { referral_source: 'self', main_language: 'english' } });
    expect(event!.after).toMatchObject({ preferredName: 'Jordie' });
    const line = logLines.filter((l) => l.includes('"client.update"')).at(-1)!;
    expect(line).not.toContain('Jordie');
    expect(line).not.toContain('Harbourside High');
  });

  it('records who looked at a client', async () => {
    await getClient(db, sam, org, (await jordan()).id);
    const [event] = await db.query<{ actor_subject: string; target_id: string }>(`select actor_subject, target_id from audit_events where action = 'client.view' order by id desc limit 1`);
    expect(event).toEqual({ actor_subject: 'dev:sam', target_id: 'C-000001' });
  });

  it('opens, starts, closes and reopens cases', async () => {
    const id = (await jordan()).id;
    await expect(openCase(db, lee, org, id, { activityTypeKey: 'made_up', status: 'open', openedOn: today })).rejects.toThrow('no active activity type');
    await expect(openCase(db, lee, org, id, { activityTypeKey: 'family_support', status: 'open', openedOn: '2999-01-01' })).rejects.toThrow("can't be in the future");

    let k = await openCase(db, lee, org, id, { activityTypeKey: 'family_support', status: 'waitlist', openedOn: '2026-11-01' });
    expect(k).toMatchObject({ reference: 'K-000003', status: 'waitlist', activityType: { name: 'Family Support' } });
    await expect(updateCase(db, lee, org, k.id, { action: 'reopen', version: k.version })).rejects.toThrow('Only a closed case');
    k = await updateCase(db, lee, org, k.id, { action: 'start', version: k.version });
    expect(k.status).toBe('open');
    await expect(updateCase(db, lee, org, k.id, { action: 'close', version: k.version, closedOn: '2026-10-01', reason: 'Moved away' })).rejects.toThrow("can't be before the case opened");
    await expect(updateCase(db, lee, org, k.id, { action: 'close', version: k.version - 1, closedOn: today, reason: 'x' })).rejects.toThrow('Someone else changed this case');
    k = await updateCase(db, lee, org, k.id, { action: 'close', version: k.version, closedOn: today, reason: 'Moved away' });
    expect(k).toMatchObject({ status: 'closed', closedOn: today, closureReason: 'Moved away' });
    k = await updateCase(db, lee, org, k.id, { action: 'reopen', version: k.version });
    expect(k).toMatchObject({ status: 'open', closedOn: null, closureReason: null });

    const client = await getClient(db, lee, org, id);
    expect(client.cases.map((c) => [c.reference, c.status])).toEqual([['K-000003', 'open'], ['K-000001', 'open'], ['K-000002', 'closed']]);
  });

  it("keeps cases on restricted clients away from people who can't see the client", async () => {
    const caseOnCasey = await openCase(db, alex, org, (await casey()).id, { activityTypeKey: 'family_support', status: 'open', openedOn: today });
    await expect(updateCase(db, lee, org, caseOnCasey.id, { action: 'start', version: 1 })).rejects.toThrow('No case found that you can access.');
  });

  it('merges a duplicate into the record to keep (admins only)', async () => {
    const keep = await jordan();
    const duplicate = await createClient(db, lee, org, { ...newClient, firstName: 'Jordan', lastName: 'Example', confirmedNotDuplicate: true });
    const extra = await openCase(db, lee, org, duplicate.id, { activityTypeKey: 'family_support', status: 'open', openedOn: today });

    await expect(mergeClient(db, lee, org, duplicate.id, keep.id)).rejects.toThrow('Only organisation admins');
    await expect(mergeClient(db, alex, org, keep.id, keep.id)).rejects.toThrow("can't be merged into itself");
    const merged = await mergeClient(db, alex, org, duplicate.id, keep.id);
    expect(merged.cases.map((c) => c.reference)).toContain(extra.reference);

    const old = await getClient(db, alex, org, duplicate.id);
    expect(old).toMatchObject({ status: 'merged', mergedInto: { reference: keep.reference }, cases: [] });
    expect((await find(alex, 'jordan example')).map((c) => c.reference)).toEqual([keep.reference]);
    await expect(updateClient(db, alex, org, duplicate.id, { version: old.version, preferredName: 'x' })).rejects.toThrow('merged into C-000001');
  });
});

describe('clients over HTTP', () => {
  it('serves members, refuses others, and explains possible duplicates', async () => {
    const s = await startServer();
    try {
      const signIn = async (account: string) => {
        const browser = new Browser();
        const start = await browser.fetch(`${s.baseUrl}/api/auth/start`);
        const request = new URL(start.headers.get('location')!, s.baseUrl).searchParams.get('request')!;
        await browser.postForm(`${s.baseUrl}/signin/dev`, { request, account });
        return browser;
      };
      const lee = await signIn('lee');
      const found = (await (await lee.fetch(`${s.baseUrl}/api/organisations/harbourside/clients?search=jordan`)).json()) as { clients: { reference: string }[] };
      expect(found.clients.map((c: { reference: string }) => c.reference)).toEqual(['C-000001']);

      const outsider = await lee.fetch(`${s.baseUrl}/api/organisations/template/clients?search=jordan`);
      expect(outsider.status).toBe(403);

      const post = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json', 'x-csnet-request': '1' }, body: JSON.stringify(body) });
      const dupe = await lee.fetch(`${s.baseUrl}/api/organisations/harbourside/clients`, post({ firstName: 'Jordan', lastName: 'Example', custom: { referral_source: 'self' } }));
      expect(dupe.status).toBe(409);
      expect(await dupe.json()).toMatchObject({ code: 'possible_duplicates', matches: [{ reference: 'C-000001' }], hidden: 0 });

      const bad = await lee.fetch(`${s.baseUrl}/api/organisations/harbourside/clients`, post({ firstName: '', lastName: 'X', dateOfBirth: '2026-02-30' }));
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toMatch(/firstName: is required.*dateOfBirth: is not a real date/);
    } finally {
      await s.close();
    }
  });
});
