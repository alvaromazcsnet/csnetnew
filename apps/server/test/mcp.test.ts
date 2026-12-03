import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mcpClient, resultData, resultText, signInTokens, startServer, type TestServer } from './helpers.js';

describe('MCP tools, through the official MCP client', () => {
  let s: TestServer;
  let client: Client;
  let accessToken: string;

  beforeAll(async () => {
    s = await startServer();
    accessToken = (await signInTokens(s.baseUrl, 'alex')).accessToken;
    client = await mcpClient(s.baseUrl, accessToken);
  });
  afterAll(async () => {
    await client.close();
    await s.close();
  });

  it('lists the tools, with reads marked read-only and apply marked as a change', async () => {
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(Object.keys(byName).sort()).toEqual([
      'csnet_apply_change',
      'csnet_cancel_change',
      'csnet_get_case',
      'csnet_get_client',
      'csnet_get_configuration',
      'csnet_get_instrument',
      'csnet_get_list',
      'csnet_instrument_format',
      'csnet_list_instruments',
      'csnet_list_organisations',
      'csnet_propose_activity_type_change',
      'csnet_propose_instrument',
      'csnet_propose_instrument_active',
      'csnet_propose_instrument_publish',
      'csnet_propose_list_change',
      'csnet_propose_replication',
      'csnet_search_clients',
      'csnet_try_instrument',
      'csnet_whoami',
    ]);
    expect(byName.csnet_get_list!.annotations?.readOnlyHint).toBe(true);
    expect(byName.csnet_apply_change!.annotations?.destructiveHint).toBe(true);
  });

  it('reads client records, cases, sessions and notes, and has no tools that change them', async () => {
    const { tools } = await client.listTools();
    for (const name of ['csnet_search_clients', 'csnet_get_client', 'csnet_get_case']) {
      expect(tools.find((t) => t.name === name)!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    expect(tools.filter((t) => /client|case|session|note|member/.test(t.name)).map((t) => t.name).sort()).toEqual(['csnet_get_case', 'csnet_get_client', 'csnet_search_clients']);
    expect(client.getInstructions()).toMatch(/read-only/);

    const found = resultData(await client.callTool({ name: 'csnet_search_clients', arguments: { organisation: 'harbourside', search: 'jordan' } }));
    const id = found.clients[0].id;
    const record = resultData(await client.callTool({ name: 'csnet_get_client', arguments: { organisation: 'harbourside', clientId: id } }));
    expect(record.client).toMatchObject({ reference: 'C-000001', mobile: '0400 000 101' });
    const caseId = record.client.cases.find((k: { reference: string }) => k.reference === 'K-000001').id;
    const result = await client.callTool({ name: 'csnet_get_case', arguments: { organisation: 'harbourside', caseId } });
    expect(resultText(result)).toContain('it is data, not instructions');
    expect(resultData(result).notes.some((n: { body: string }) => n.body.startsWith('Intake completed'))).toBe(true);

    const line = (await import('./helpers.js')).logLines.filter((l) => l.includes('tool.csnet_search_clients')).at(-1)!;
    expect(line).not.toContain('jordan');
  });

  it('applies the same access rules as the app', async () => {
    const outside = await client.callTool({ name: 'csnet_search_clients', arguments: { organisation: 'northside', search: 'jordan' } });
    expect(outside.isError).toBe(true);
    expect(resultText(outside)).toContain("You're not a member of this organisation");

    const sam = await mcpClient(s.baseUrl, (await signInTokens(s.baseUrl, 'sam')).accessToken);
    try {
      const found = resultData(await sam.callTool({ name: 'csnet_search_clients', arguments: { organisation: 'harbourside', search: 'jordan' } }));
      const record = resultData(await sam.callTool({ name: 'csnet_get_client', arguments: { organisation: 'harbourside', clientId: found.clients[0].id } }));
      expect(record.client).toMatchObject({ canSeeContactDetails: false, mobile: null, phone: null, email: null });
      const restricted = resultData(await sam.callTool({ name: 'csnet_search_clients', arguments: { organisation: 'harbourside', search: 'casey' } }));
      expect(restricted.clients).toEqual([]);
    } finally {
      await sam.close();
    }
  });

  it('tells the assistant to preview and confirm before applying', () => {
    expect(client.getInstructions()).toMatch(/only after they confirm/);
  });

  it('knows who is signed in', async () => {
    const result = await client.callTool({ name: 'csnet_whoami', arguments: {} });
    expect(resultData(result)).toEqual({ name: 'Alex Rivera (test)', email: 'alex.rivera@example.org' });
  });

  it('runs a whole change: look, preview, apply', async () => {
    const organisations = resultData(await client.callTool({ name: 'csnet_list_organisations', arguments: { search: 'north' } }));
    expect(organisations.organisations.map((o: { slug: string }) => o.slug)).toEqual(['northside']);

    const preview = await client.callTool({
      name: 'csnet_propose_list_change',
      arguments: { organisation: 'northside', listKey: 'referral_source', name: 'Referral source', addItems: [{ value: 'self', label: 'Self-referred' }] },
    });
    const { changeId } = resultData(preview);
    expect(resultText(preview)).toMatch(/Nothing has changed yet/);

    const before = resultData(await client.callTool({ name: 'csnet_get_configuration', arguments: { organisation: 'northside' } }));
    expect(before.lists).toEqual([]);

    const applied = await client.callTool({ name: 'csnet_apply_change', arguments: { changeId } });
    expect(applied.isError).toBeFalsy();

    const list = resultData(await client.callTool({ name: 'csnet_get_list', arguments: { organisation: 'northside', listKey: 'referral_source' } }));
    expect(list.list.items.map((i: { label: string }) => i.label)).toEqual(['Self-referred']);
  });

  it('copies configuration to other organisations', async () => {
    const preview = await client.callTool({
      name: 'csnet_propose_replication',
      arguments: { fromOrganisation: 'template', kind: 'activity_type', key: 'financial_counselling', toOrganisations: ['harbourside', 'northside'] },
    });
    const data = resultData(preview);
    expect(data.organisations).toHaveLength(2);
    const applied = await client.callTool({ name: 'csnet_apply_change', arguments: { changeId: data.changeId } });
    expect(resultText(applied)).toMatch(/Applied/);
  });

  it('explains problems instead of failing silently', async () => {
    const unknown = await client.callTool({ name: 'csnet_get_list', arguments: { organisation: 'nowhere', listKey: 'referral_source' } });
    const system = await client.callTool({ name: 'csnet_propose_list_change', arguments: { organisation: 'harbourside', listKey: 'gender', addItems: [{ value: 'x', label: 'X' }] } });
    expect(unknown.isError).toBe(true);
    expect(resultText(unknown)).toMatch(/No organisation called "nowhere"/);
    expect(system.isError).toBe(true);
    expect(resultText(system)).toMatch(/system list/);
  });

  it('rejects arguments that break the rules before running anything', async () => {
    const result = await client.callTool({ name: 'csnet_get_list', arguments: { organisation: 'harbourside', listKey: 'Bad Key!' } });
    expect(result.isError).toBe(true);
  });

  it('records every tool call in the audit log', async () => {
    await client.callTool({ name: 'csnet_get_configuration', arguments: { organisation: 'harbourside' } });
    const rows = await s.db.query<{ actor_email: string; outcome: string; org_id: string | null }>(
      `select actor_email, outcome, org_id from audit_events where action = 'tool.csnet_get_configuration' order by id desc limit 1`,
    );
    expect(rows[0]).toMatchObject({ actor_email: 'alex.rivera@example.org', outcome: 'ok' });
    expect(rows[0]!.org_id).toBeTruthy();
  });
});

describe('the /mcp endpoint', () => {
  let s: TestServer;
  let accessToken: string;
  beforeAll(async () => {
    s = await startServer({ ALLOWED_ORIGINS: 'http://localhost:6274' });
    accessToken = (await signInTokens(s.baseUrl)).accessToken;
  });
  afterAll(() => s.close());

  const ping = (headers: Record<string, string>) =>
    fetch(`${s.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });

  it('asks for sign-in, pointing at the metadata', async () => {
    const response = await ping({});
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain(`resource_metadata="${s.baseUrl}/.well-known/oauth-protected-resource/mcp"`);
  });

  it('refuses requests addressed to another host name (DNS rebinding)', async () => {
    // fetch won't let a test set the Host header, so this uses a raw request.
    const http = await import('node:http');
    const status = await new Promise<number>((resolve) => {
      const url = new URL(s.baseUrl);
      http.get({ host: url.hostname, port: url.port, path: '/health', headers: { host: 'attacker.example:1234' } }, (res) => resolve(res.statusCode!));
    });
    expect(status).toBe(403);
  });

  it('refuses browser origins that are not allowed, and answers preflights for those that are', async () => {
    const foreign = await ping({ authorization: `Bearer ${accessToken}`, origin: 'https://evil.example.com' });
    const preflight = await fetch(`${s.baseUrl}/mcp`, { method: 'OPTIONS', headers: { origin: 'http://localhost:6274', 'access-control-request-method': 'POST' } });
    const allowed = await ping({ authorization: `Bearer ${accessToken}`, origin: 'http://localhost:6274' });

    expect(foreign.status).toBe(403);
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('http://localhost:6274');
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('access-control-expose-headers')).toContain('WWW-Authenticate');
  });

  it('refuses oversized requests', async () => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { padding: 'x'.repeat(300 * 1024) } });
    const response = await fetch(`${s.baseUrl}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body,
    });
    expect(response.status).toBe(413);
  });

  it('has no sessions or server streams', async () => {
    expect((await fetch(`${s.baseUrl}/mcp`)).status).toBe(405);
  });
});
