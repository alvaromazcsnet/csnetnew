import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Browser, newClientId, pkce, REDIRECT_URI, startServer, startSignin, token, type TestServer } from './helpers.js';

const TENANT = '11111111-1111-4111-8111-111111111111';
const CLIENT_ID = 'csnet2-entra-app';
const CLIENT_SECRET = 'test-secret-not-real';
const STAFF_GROUP = 'aaaaaaaa-0000-4000-8000-000000000001';

/**
 * A stand-in for Microsoft Entra ID: discovery, signing keys, an authorize page that signs straight in, and a token
 * endpoint that checks the client secret and PKCE before returning a signed ID token.
 */
async function fakeMicrosoft() {
  const signing = await generateKeyPair('RS256');
  const impostor = await generateKeyPair('RS256');
  const jwk: JWK = { ...(await exportJWK(signing.publicKey)), kid: 'key-1', alg: 'RS256', use: 'sig' };
  const pending = new Map<string, { nonce: string; challenge: string }>();
  const state: { claims: Record<string, unknown>; signWithImpostor: boolean; tamperNonce: boolean; discoveryDown: boolean } = {
    claims: {},
    signWithImpostor: false,
    tamperNonce: false,
    discoveryDown: false,
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, base);
    if (url.pathname === `/${TENANT}/v2.0/.well-known/openid-configuration`) {
      if (state.discoveryDown) return res.writeHead(503).end();
      return json(res, {
        issuer: `${base}/{tenantid}/v2.0`,
        authorization_endpoint: `${base}/${TENANT}/oauth2/v2.0/authorize`,
        token_endpoint: `${base}/${TENANT}/oauth2/v2.0/token`,
        jwks_uri: `${base}/keys`,
      });
    }
    if (url.pathname === '/keys') return json(res, { keys: [jwk] });
    if (url.pathname.endsWith('/authorize')) {
      const code = `code-${Math.random().toString(36).slice(2)}`;
      pending.set(code, { nonce: url.searchParams.get('nonce')!, challenge: url.searchParams.get('code_challenge')! });
      const back = new URL(url.searchParams.get('redirect_uri')!);
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state')!);
      return res.writeHead(302, { location: back.href }).end();
    }
    if (url.pathname.endsWith('/token') && req.method === 'POST') {
      const body = new URLSearchParams(await read(req));
      const entry = pending.get(body.get('code') ?? '');
      pending.delete(body.get('code') ?? '');
      const verifierOk = entry && createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url') === entry.challenge;
      if (!entry || !verifierOk || body.get('client_secret') !== CLIENT_SECRET) return json(res, { error: 'invalid_grant' }, 400);
      const idToken = await new SignJWT({
        tid: TENANT,
        oid: 'staff-object-id-1',
        preferred_username: 'sam.staff@example.org',
        name: 'Sam Staff (test)',
        nonce: state.tamperNonce ? 'not-the-nonce' : entry.nonce,
        groups: [STAFF_GROUP],
        ...state.claims,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
        .setIssuer(`${base}/${String(state.claims.tid ?? TENANT)}/v2.0`)
        .setAudience(CLIENT_ID)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(state.signWithImpostor ? impostor.privateKey : signing.privateKey);
      return json(res, { id_token: idToken, token_type: 'Bearer' });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, state, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

function json(res: http.ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function read(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });
}

describe('Microsoft sign-in for CSnet staff', () => {
  let microsoft: Awaited<ReturnType<typeof fakeMicrosoft>>;
  let s: TestServer;

  beforeAll(async () => {
    microsoft = await fakeMicrosoft();
    s = await startServer({
      DEV_SIGNIN: 'false',
      ENTRA_TENANT_ID: TENANT,
      ENTRA_CLIENT_ID: CLIENT_ID,
      ENTRA_CLIENT_SECRET: CLIENT_SECRET,
      ENTRA_ALLOWED_GROUP_IDS: STAFF_GROUP,
      ENTRA_AUTHORITY: microsoft.base,
    });
  });
  afterAll(async () => {
    await s.close();
    await microsoft.close();
  });
  beforeEach(() => {
    Object.assign(microsoft.state, { claims: {}, signWithImpostor: false, tamperNonce: false, discoveryDown: false });
  });

  /** Goes through consent → Microsoft → callback in one browser. Returns the final response. */
  async function signIn(browser = new Browser()) {
    const clientId = await newClientId(s.baseUrl);
    const { verifier, challenge } = pkce();
    const request = await startSignin(s.baseUrl, browser, clientId, challenge);
    const toMicrosoft = await browser.fetch(`${s.baseUrl}/signin/microsoft?request=${request}`);
    if (toMicrosoft.status !== 302) return { response: toMicrosoft, clientId, verifier, browser };
    const fromMicrosoft = await browser.fetch(toMicrosoft.headers.get('location')!);
    const callback = fromMicrosoft.headers.get('location')!;
    const response = await browser.fetch(callback);
    return { response, clientId, verifier, browser, callback };
  }

  async function lastRefusal(): Promise<string> {
    const [row] = await s.db.query<{ detail: { reason: string } }>(`select detail from audit_events where action = 'signin' and outcome = 'refused' order by id desc limit 1`);
    return row?.detail.reason ?? '';
  }

  it('signs in an approved staff member and connects the app', async () => {
    const { response, clientId, verifier } = await signIn();
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location')!);
    expect(location.origin + location.pathname).toBe(REDIRECT_URI);

    const tokens = await token(s.baseUrl, {
      grant_type: 'authorization_code',
      client_id: clientId,
      code: location.searchParams.get('code')!,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
    });
    expect(tokens.status).toBe(200);
    const [staff] = await s.db.query<{ subject: string; email: string }>(`select subject, email from staff_users`);
    expect(staff).toEqual({ subject: `entra:${TENANT}:staff-object-id-1`, email: 'sam.staff@example.org' });
  });

  it('offers no test accounts when development sign-in is off', async () => {
    const clientId = await newClientId(s.baseUrl);
    const browser = new Browser();
    const request = await startSignin(s.baseUrl, browser, clientId, pkce().challenge);
    const html = await (await browser.fetch(`${s.baseUrl}/signin/start?request=${request}`)).text();
    expect(html).toContain('Continue with Microsoft');
    expect(html).not.toContain('Development only');
    const dev = await browser.postForm(`${s.baseUrl}/signin/dev`, { request, account: 'alex' });
    expect(dev.status).toBe(404);
  });

  it('refuses accounts from another tenant', async () => {
    microsoft.state.claims = { tid: '22222222-2222-4222-8222-222222222222' };
    const { response } = await signIn();
    expect(response.status).toBe(403);
    expect(await lastRefusal()).toMatch(/id_token rejected|wrong tenant/);
  });

  it('refuses staff outside the allowed group', async () => {
    microsoft.state.claims = { groups: ['bbbbbbbb-0000-4000-8000-000000000002'] };
    const { response } = await signIn();
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('not approved');
    expect(await lastRefusal()).toBe('not in an allowed group');
  });

  it('refuses an ID token not signed by Microsoft', async () => {
    microsoft.state.signWithImpostor = true;
    const { response } = await signIn();
    expect(response.status).toBe(403);
    expect(await lastRefusal()).toMatch(/id_token rejected/);
  });

  it('refuses a token issued for a different sign-in (nonce)', async () => {
    microsoft.state.tamperNonce = true;
    const { response } = await signIn();
    expect(response.status).toBe(403);
    expect(await lastRefusal()).toBe('nonce mismatch');
  });

  it("can't be finished in another browser, or twice", async () => {
    const first = await signIn();
    expect(first.response.status).toBe(302);
    const replay = await first.browser.fetch(first.callback!);
    const elsewhere = await new Browser().fetch(first.callback!);
    expect(replay.status).toBe(400);
    expect(elsewhere.status).toBe(400);
  });

  it('fails closed, and records it, when Microsoft is unreachable', async () => {
    // A fresh server, so Microsoft's settings haven't been read and cached yet.
    const fresh = await startServer({
      DEV_SIGNIN: 'false',
      ENTRA_TENANT_ID: TENANT,
      ENTRA_CLIENT_ID: CLIENT_ID,
      ENTRA_CLIENT_SECRET: CLIENT_SECRET,
      ENTRA_AUTHORITY: microsoft.base,
    });
    try {
      microsoft.state.discoveryDown = true;
      const clientId = await newClientId(fresh.baseUrl);
      const browser = new Browser();
      const request = await startSignin(fresh.baseUrl, browser, clientId, pkce().challenge);
      const response = await browser.fetch(`${fresh.baseUrl}/signin/microsoft?request=${request}`);
      expect(response.status).toBe(503);
      const [row] = await fresh.db.query<{ detail: { reason: string } }>(`select detail from audit_events where action = 'signin' and outcome = 'refused'`);
      expect(row!.detail.reason).toMatch(/discovery failed/);

      // Once Microsoft is back, sign-in works again: a failure isn't cached.
      microsoft.state.discoveryDown = false;
      const retry = await browser.fetch(`${fresh.baseUrl}/signin/microsoft?request=${request}`);
      expect(retry.status).toBe(302);
    } finally {
      await fresh.close();
    }
  });
});
