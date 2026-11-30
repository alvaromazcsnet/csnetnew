import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, authorizeUrl, devSignIn, newClientId, pkce, REDIRECT_URI, registerClient, signInTokens, startServer, startSignin, token, type TestServer } from './helpers.js';

describe('OAuth for MCP clients', () => {
  let s: TestServer;
  beforeAll(async () => {
    s = await startServer();
  });
  afterAll(() => s.close());

  it('publishes metadata that points clients at this server', async () => {
    const resource = await (await fetch(`${s.baseUrl}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(resource).toMatchObject({ resource: `${s.baseUrl}/mcp`, scopes_supported: ['csnet.config'] });
    const server = (await (await fetch(`${s.baseUrl}/.well-known/oauth-authorization-server`)).json()) as { code_challenge_methods_supported: string[]; registration_endpoint: string };
    expect(server.code_challenge_methods_supported).toEqual(['S256']);
    expect(server.registration_endpoint).toBe(`${s.baseUrl}/register`);
  });

  it.each([
    ['plain http', 'http://claude.ai/callback'],
    ['a host not on the list', 'https://evil.example.com/callback'],
    ['a fragment', 'https://claude.ai/callback#x'],
  ])('refuses to register a redirect with %s', async (_name, uri) => {
    const response = await registerClient(s.baseUrl, { redirect_uris: [uri] });
    expect(response.status).toBe(400);
  });

  it('refuses confidential clients', async () => {
    const response = await registerClient(s.baseUrl, { token_endpoint_auth_method: 'client_secret_post' });
    expect(response.status).toBe(400);
  });

  it('completes a sign-in and issues tokens', async () => {
    const tokens = await signInTokens(s.baseUrl);
    expect(tokens.accessToken).toBeTruthy();
    const [row] = await s.db.query<{ n: number }>(`select count(*)::int as n from audit_events where action = 'signin' and outcome = 'ok'`);
    expect(row!.n).toBeGreaterThan(0);
  });

  it('only finishes a sign-in in the browser that started it', async () => {
    const clientId = await newClientId(s.baseUrl);
    const { challenge } = pkce();
    const request = await startSignin(s.baseUrl, new Browser(), clientId, challenge);

    const otherBrowser = new Browser();
    const page = await otherBrowser.fetch(`${s.baseUrl}/signin/start?request=${request}`);
    const finish = await otherBrowser.postForm(`${s.baseUrl}/signin/dev`, { request, account: 'alex' });

    expect(page.status).toBe(400);
    expect(finish.status).toBe(400);
  });

  it('shows the app asking for access on the consent page, with no scripts or framing', async () => {
    const clientId = await newClientId(s.baseUrl);
    const browser = new Browser();
    const request = await startSignin(s.baseUrl, browser, clientId, pkce().challenge);
    const page = await browser.fetch(`${s.baseUrl}/signin/start?request=${request}`);
    const html = await page.text();
    expect(html).toContain('<b>Claude</b> wants to work on CSnet configuration');
    expect(html).not.toContain('<script');
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  it('can be cancelled', async () => {
    const clientId = await newClientId(s.baseUrl);
    const browser = new Browser();
    const request = await startSignin(s.baseUrl, browser, clientId, pkce().challenge);
    const response = await browser.postForm(`${s.baseUrl}/signin/cancel`, { request });
    const location = new URL(response.headers.get('location')!);
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(location.searchParams.get('state')).toBe('state-123');
  });

  it('refuses scopes it does not offer', async () => {
    const clientId = await newClientId(s.baseUrl);
    const response = await new Browser().fetch(authorizeUrl(s.baseUrl, clientId, pkce().challenge, { scope: 'csnet.config csnet.admin' }));
    expect(new URL(response.headers.get('location')!).searchParams.get('error')).toBe('invalid_scope');
  });

  it('needs the right PKCE verifier, and each code works once', async () => {
    const { clientId, code, verifier } = await devSignIn(s.baseUrl);
    const form = (v: string) => ({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: v, redirect_uri: REDIRECT_URI });

    const wrong = await token(s.baseUrl, form(pkce().verifier));
    const right = await token(s.baseUrl, form(verifier));
    const again = await token(s.baseUrl, form(verifier));

    expect(wrong.status).toBe(400);
    expect(right.status).toBe(200);
    expect(again.status).toBe(400);
  });

  it('rotates refresh tokens, and a replayed one ends the whole connection', async () => {
    const tokens = await signInTokens(s.baseUrl);
    const refresh = (t: string) => token(s.baseUrl, { grant_type: 'refresh_token', client_id: tokens.clientId, refresh_token: t });

    const first = await refresh(tokens.refreshToken);
    expect(first.status).toBe(200);
    const rotated = (await first.json()) as { access_token: string; refresh_token: string };
    expect(rotated.refresh_token).not.toBe(tokens.refreshToken);

    expect((await refresh(tokens.refreshToken)).status).toBe(400);
    expect((await refresh(rotated.refresh_token)).status).toBe(400);
    const mcp = await fetch(`${s.baseUrl}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${rotated.access_token}`, 'content-type': 'application/json' }, body: '{}' });
    expect(mcp.status).toBe(401);
  });

  it('survives two refreshes at the same moment without leaving extra tokens working', async () => {
    const tokens = await signInTokens(s.baseUrl);
    const refresh = () => token(s.baseUrl, { grant_type: 'refresh_token', client_id: tokens.clientId, refresh_token: tokens.refreshToken });
    const results = await Promise.all([refresh(), refresh()]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 400]);
    const issued = (await results.find((r) => r.status === 200)!.json()) as { access_token: string };
    const mcp = await fetch(`${s.baseUrl}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${issued.access_token}`, 'content-type': 'application/json' }, body: '{}' });
    expect(mcp.status).toBe(401);
  });

  it('revokes a connection', async () => {
    const tokens = await signInTokens(s.baseUrl);
    const revoke = await fetch(`${s.baseUrl}/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: tokens.clientId, token: tokens.refreshToken }),
    });
    expect(revoke.status).toBe(200);
    const mcp = await fetch(`${s.baseUrl}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tokens.accessToken}`, 'content-type': 'application/json' }, body: '{}' });
    expect(mcp.status).toBe(401);
  });

  it('expires access tokens', async () => {
    const tokens = await signInTokens(s.baseUrl);
    await s.db.query(`update oauth_tokens set expires_at = now() - interval '1 second' where kind = 'access'`);
    const mcp = await fetch(`${s.baseUrl}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tokens.accessToken}`, 'content-type': 'application/json' }, body: '{}' });
    expect(mcp.status).toBe(401);
  });

  it('stores only hashes of tokens and codes', async () => {
    const tokens = await signInTokens(s.baseUrl);
    const rows = await s.db.query<{ token_hash: string }>('select token_hash from oauth_tokens');
    expect(rows.some((r) => r.token_hash === tokens.accessToken || r.token_hash === tokens.refreshToken)).toBe(false);
  });
});
