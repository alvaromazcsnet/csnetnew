import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import type { Actor } from '../src/core/actor.js';
import { setLogSink } from '../src/core/audit.js';
import { upsertStaff } from '../src/core/staff.js';
import { createPgDb, createPgliteDb, type Db } from '../src/db/db.js';
import { migrate } from '../src/db/migrations.js';
import { seedDemoData } from '../src/db/seed.js';

export const REDIRECT_URI = 'https://claude.ai/api/mcp/auth_callback';

/** Keep test output quiet; tests that care read the audit table instead. */
export const logLines: string[] = [];
setLogSink((line) => logLines.push(line));

/**
 * A fresh, migrated database with demo data. Embedded Postgres (PGlite) by default; set TEST_DATABASE_URL to run the
 * same tests against a real Postgres server (CI does this for the database tests). That database is wiped first.
 */
export async function testDb(): Promise<Db> {
  const url = process.env.TEST_DATABASE_URL;
  let db: Db;
  if (url) {
    db = createPgDb(url);
    await db.exec('drop schema if exists public cascade; create schema public;');
  } else {
    db = await createPgliteDb('memory');
  }
  await migrate(db);
  await seedDemoData(db);
  return db;
}

export async function testActor(db: Db, key = 'alex', clientId = 'test-client'): Promise<Actor> {
  const staff = await upsertStaff(db, `dev:${key}`, `${key}@example.org`, `${key} (test)`);
  return { staffId: staff.id, subject: staff.subject, email: staff.email, displayName: staff.displayName, clientId };
}

export type TestServer = { baseUrl: string; db: Db; config: Config; close: () => Promise<void> };

export async function startServer(env: Record<string, string> = {}, existingDb?: Db): Promise<TestServer> {
  const db = existingDb ?? (await testDb());
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const config = loadConfig({ NODE_ENV: 'test', DEV_SIGNIN: 'true', PUBLIC_BASE_URL: `http://127.0.0.1:${port}`, ...env });
  const { app } = createApp(config, db);
  server.on('request', app);
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    db,
    config,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    },
  };
}

export function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/** A browser: keeps cookies between requests, never follows redirects. */
export class Browser {
  private cookies = new Map<string, string>();

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size > 0) headers.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    const response = await fetch(url, { ...init, headers, redirect: 'manual' });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const index = pair!.indexOf('=');
      this.cookies.set(pair!.slice(0, index), decodeURIComponent(pair!.slice(index + 1)));
    }
    return response;
  }

  postForm(url: string, form: Record<string, string>): Promise<Response> {
    return this.fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  }
}

export async function registerClient(baseUrl: string, body: Record<string, unknown> = {}): Promise<Response> {
  return fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: 'none', ...body }),
  });
}

export async function newClientId(baseUrl: string): Promise<string> {
  const response = await registerClient(baseUrl);
  if (response.status !== 201) throw new Error(`register failed: ${response.status} ${await response.text()}`);
  return ((await response.json()) as { client_id: string }).client_id;
}

export function authorizeUrl(baseUrl: string, clientId: string, challenge: string, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'state-123',
    scope: 'csnet.config',
    resource: `${baseUrl}/mcp`,
    ...extra,
  });
  return `${baseUrl}/authorize?${params}`;
}

/** Starts sign-in in a browser and returns the sign-in request id from the consent page link. */
export async function startSignin(baseUrl: string, browser: Browser, clientId: string, challenge: string): Promise<string> {
  const authorize = await browser.fetch(authorizeUrl(baseUrl, clientId, challenge));
  if (authorize.status !== 302) throw new Error(`authorize returned ${authorize.status}: ${await authorize.text()}`);
  const location = new URL(authorize.headers.get('location')!, baseUrl);
  return location.searchParams.get('request')!;
}

export async function devSignIn(baseUrl: string, account = 'alex'): Promise<{ clientId: string; code: string; verifier: string; browser: Browser }> {
  const clientId = await newClientId(baseUrl);
  const { verifier, challenge } = pkce();
  const browser = new Browser();
  const request = await startSignin(baseUrl, browser, clientId, challenge);
  const done = await browser.postForm(`${baseUrl}/signin/dev`, { request, account });
  if (done.status !== 302) throw new Error(`dev sign-in returned ${done.status}`);
  const code = new URL(done.headers.get('location')!).searchParams.get('code')!;
  return { clientId, code, verifier, browser };
}

export async function token(baseUrl: string, form: Record<string, string>): Promise<Response> {
  return fetch(`${baseUrl}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
}

export async function signInTokens(baseUrl: string, account = 'alex') {
  const { clientId, code, verifier } = await devSignIn(baseUrl, account);
  const response = await token(baseUrl, {
    grant_type: 'authorization_code',
    client_id: clientId,
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT_URI,
    resource: `${baseUrl}/mcp`,
  });
  if (response.status !== 200) throw new Error(`token returned ${response.status}: ${await response.text()}`);
  const body = (await response.json()) as { access_token: string; refresh_token: string };
  return { clientId, accessToken: body.access_token, refreshToken: body.refresh_token };
}

/** The official MCP client, connected with an access token. */
export async function mcpClient(baseUrl: string, accessToken: string): Promise<Client> {
  const client = new Client({ name: 'csnet-2-tests', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  await client.connect(transport);
  return client;
}

export function resultData(result: unknown): any {
  return (result as { structuredContent?: unknown }).structuredContent;
}

export function resultText(result: unknown): string {
  return ((result as { content: { text: string }[] }).content[0]?.text ?? '') as string;
}
