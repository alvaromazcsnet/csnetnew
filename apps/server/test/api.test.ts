import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, mcpClient, resultData, signInTokens, startServer, type TestServer } from './helpers.js';

/** Signs a browser in to the web app with a development account. */
async function webSignIn(baseUrl: string, account = 'alex'): Promise<Browser> {
  const browser = new Browser();
  const start = await browser.fetch(`${baseUrl}/api/auth/start`);
  expect(start.status).toBe(302);
  const request = new URL(start.headers.get('location')!, baseUrl).searchParams.get('request')!;
  const done = await browser.postForm(`${baseUrl}/signin/dev`, { request, account });
  expect(done.status).toBe(302);
  expect(done.headers.get('location')).toBe('/');
  return browser;
}

const json = (body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-csnet-request': '1' },
  body: JSON.stringify(body),
});

describe('web app API', () => {
  let s: TestServer;
  let browser: Browser;

  beforeAll(async () => {
    s = await startServer();
    browser = await webSignIn(s.baseUrl);
  });
  afterAll(() => s.close());

  it('needs a session', async () => {
    const response = await fetch(`${s.baseUrl}/api/me`);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ signIn: '/api/auth/start' });
  });

  it('signs in with a session cookie that scripts and other sites cannot use', async () => {
    const started = new Browser();
    const start = await started.fetch(`${s.baseUrl}/api/auth/start`);
    const request = new URL(start.headers.get('location')!, s.baseUrl).searchParams.get('request')!;

    // A different browser can't finish a sign-in this one started.
    expect((await new Browser().postForm(`${s.baseUrl}/signin/dev`, { request, account: 'alex' })).status).toBe(400);

    const done = await started.postForm(`${s.baseUrl}/signin/dev`, { request, account: 'alex' });
    const cookie = done.headers.getSetCookie().find((c) => c.startsWith('csnet_session='))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
  });

  it('shows who is signed in', async () => {
    const me = await (await browser.fetch(`${s.baseUrl}/api/me`)).json();
    expect(me).toEqual({ name: 'Alex Rivera (test)', email: 'alex.rivera@example.org' });
  });

  it('refuses changes without the request header, or from another site', async () => {
    const noHeader = await browser.fetch(`${s.baseUrl}/api/changes/list`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ organisation: 'northside', listKey: 'x_list', name: 'X' }),
    });
    const otherSite = await browser.fetch(`${s.baseUrl}/api/changes/list`, {
      ...json({ organisation: 'northside', listKey: 'x_list', name: 'X' }),
      headers: { 'content-type': 'application/json', 'x-csnet-request': '1', origin: 'https://evil.example.com' },
    });
    expect(noHeader.status).toBe(403);
    expect(otherSite.status).toBe(403);
  });

  it('previews and applies a change, then shows it in the activity log', async () => {
    const preview: any = await (await browser.fetch(`${s.baseUrl}/api/changes/list`, json({
      organisation: 'harbourside',
      listKey: 'referral_source',
      updateItems: [{ value: 'gp', label: 'General practitioner' }],
    }))).json();
    expect(preview.organisations[0].changes[0]).toMatchObject({ action: 'Update item', before: { label: 'GP' }, after: { label: 'General practitioner' } });

    const applied = await browser.fetch(`${s.baseUrl}/api/changes/${preview.changeId}/apply`, json({}));
    expect(applied.status).toBe(200);

    const activity: any = await (await browser.fetch(`${s.baseUrl}/api/organisations/harbourside/activity`)).json();
    expect(activity.events[0]).toMatchObject({ action: 'config.update_list_item', who: 'alex.rivera@example.org', via: 'CSnet 2.0 web app', target: 'referral_source/gp' });
  });

  it('shows changes made through an AI assistant in the same activity log', async () => {
    const { accessToken } = await signInTokens(s.baseUrl, 'lee');
    const client = await mcpClient(s.baseUrl, accessToken);
    const preview = resultData(await client.callTool({ name: 'csnet_propose_activity_type_change', arguments: { organisation: 'harbourside', key: 'outreach', name: 'Outreach' } }));
    await client.callTool({ name: 'csnet_apply_change', arguments: { changeId: preview.changeId } });
    await client.close();

    const activity: any = await (await browser.fetch(`${s.baseUrl}/api/organisations/harbourside/activity`)).json();
    expect(activity.events[0]).toMatchObject({ action: 'config.create_activity_type', who: 'lee.okafor@example.org', via: 'Claude' });
  });

  it('explains problems with the right status', async () => {
    const missing = await browser.fetch(`${s.baseUrl}/api/organisations/nowhere/configuration`);
    const badInput = await browser.fetch(`${s.baseUrl}/api/changes/list`, json({ organisation: 'harbourside', listKey: 'Bad Key' }));
    const system = await browser.fetch(`${s.baseUrl}/api/changes/list`, json({ organisation: 'harbourside', listKey: 'gender', addItems: [{ value: 'x', label: 'X' }] }));
    expect(missing.status).toBe(404);
    expect(badInput.status).toBe(400);
    expect(system.status).toBe(403);
  });

  it('times out idle sessions', async () => {
    const idle = await webSignIn(s.baseUrl, 'lee');
    await s.db.query(`update web_sessions set last_seen_at = now() - interval '61 minutes' where staff_id = (select id from staff_users where subject = 'dev:lee')`);
    expect((await idle.fetch(`${s.baseUrl}/api/me`)).status).toBe(401);
  });

  it('signs out', async () => {
    const other = await webSignIn(s.baseUrl);
    expect((await other.fetch(`${s.baseUrl}/api/auth/logout`, json({}))).status).toBe(200);
    expect((await other.fetch(`${s.baseUrl}/api/me`)).status).toBe(401);
  });
});
