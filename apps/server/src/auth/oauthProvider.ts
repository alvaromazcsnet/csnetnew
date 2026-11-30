import { createHash, randomBytes } from 'node:crypto';
import type { Response } from 'express';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Config } from '../config.js';
import type { Db } from '../db/db.js';
import { audit } from '../core/audit.js';
import type { StaffUser } from '../core/staff.js';

export const CONFIG_SCOPE = 'csnet.config';
export const SIGNIN_COOKIE = 'csnet_signin';
export const SESSION_COOKIE = 'csnet_session';
/** The CSnet 2.0 web app: a first-party client whose sign-ins end in a session cookie (migration 002). */
export const WEB_CLIENT_ID = 'csnet-web';
const WEB_SESSION_HOURS = 8;
const WEB_SESSION_IDLE_MINUTES = 60;

export const newSecret = () => randomBytes(32).toString('base64url');
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export type Signin = {
  id: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  state: string | null;
  scopes: string[];
  resource: string;
  browser_hash: string;
  provider_nonce: string | null;
  provider_verifier: string | null;
  expired: boolean;
  used: boolean;
};

/** The person behind an access token, as tools see it (AuthInfo.extra). */
export type TokenSubject = { staffId: string; subject: string; email: string; displayName: string; grantId: string };

/**
 * The OAuth 2.1 authorization server MCP clients (Claude and others) connect through. The MCP SDK's router handles
 * the protocol (metadata, registration, PKCE checks); this class stores everything in Postgres, so it works with
 * several server instances and on Lambda.
 *
 * Sign-in itself is handed to Microsoft Entra ID (see entra.ts and signin.ts): this class only starts it and, once
 * the person is known, issues the code.
 */
export class CsnetOAuthProvider implements OAuthServerProvider {
  constructor(
    private readonly db: Db,
    private readonly config: Config,
  ) {}

  get resource(): string {
    return new URL('/mcp', this.config.publicBaseUrl).href;
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: async (clientId) => {
        const [row] = await this.db.query<{ metadata: OAuthClientInformationFull }>('select metadata from oauth_clients where client_id = $1', [clientId]);
        return row?.metadata;
      },
      registerClient: async (client) => {
        const full = client as OAuthClientInformationFull;
        if (full.token_endpoint_auth_method !== 'none') {
          throw new InvalidClientMetadataError('Only public clients are supported: set token_endpoint_auth_method to "none" and use PKCE.');
        }
        if (!full.redirect_uris?.length || full.redirect_uris.length > 5) {
          throw new InvalidClientMetadataError('Give between one and five redirect_uris.');
        }
        for (const uri of full.redirect_uris) {
          if (!this.redirectAllowed(String(uri))) throw new InvalidClientMetadataError(`redirect_uri not allowed: ${String(uri)}`);
        }
        const name = (full.client_name ?? 'An MCP client').slice(0, 80);
        const stored: OAuthClientInformationFull = { ...full, client_name: name };
        delete (stored as { client_secret?: string }).client_secret;
        await this.db.query('insert into oauth_clients (client_id, client_name, redirect_uris, metadata) values ($1, $2, $3, $4)', [
          stored.client_id,
          name,
          JSON.stringify(stored.redirect_uris),
          JSON.stringify(stored),
        ]);
        return stored;
      },
    };
  }

  /** HTTPS to an allowed host, or HTTP to loopback for local tools. */
  redirectAllowed(uri: string): boolean {
    let url: URL;
    try {
      url = new URL(uri);
    } catch {
      return false;
    }
    if (url.hash) return false;
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return false;
    const host = url.hostname.toLowerCase();
    return this.config.allowedRedirectHosts.some((allowed) => host === allowed || (allowed.startsWith('*.') && host.endsWith(allowed.slice(1))));
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const scopes = params.scopes?.length ? params.scopes : [CONFIG_SCOPE];
    if (scopes.some((s) => s !== CONFIG_SCOPE)) throw new InvalidScopeError(`Only the ${CONFIG_SCOPE} scope is offered.`);
    const resource = params.resource?.href ?? this.resource;
    if (resource !== this.resource) throw new InvalidTargetError('Unknown resource.');

    const id = newSecret();
    const browser = newSecret();
    await this.db.query(
      `insert into oauth_signins (id, client_id, redirect_uri, code_challenge, state, scopes, resource, browser_hash, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, now() + interval '10 minutes')`,
      [sha256(id), client.client_id, params.redirectUri, params.codeChallenge, params.state ?? null, scopes, resource, sha256(browser)],
    );

    this.sendToSignin(res, id, browser);
  }

  /** Starts a sign-in for the web app. It ends with a session cookie instead of a code. */
  async startWebSignin(res: Response): Promise<void> {
    const id = newSecret();
    const browser = newSecret();
    await this.db.query(
      `insert into oauth_signins (id, client_id, redirect_uri, code_challenge, state, scopes, resource, browser_hash, expires_at)
       values ($1, $2, $3, 'web-session', null, $4, $5, $6, now() + interval '10 minutes')`,
      [sha256(id), WEB_CLIENT_ID, new URL('/', this.config.publicBaseUrl).href, [CONFIG_SCOPE], this.resource, sha256(browser)],
    );
    this.sendToSignin(res, id, browser);
  }

  private sendToSignin(res: Response, id: string, browser: string): void {
    // The cookie ties the sign-in to this browser: the callback only completes in the browser that started it.
    res.cookie(SIGNIN_COOKIE, browser, {
      httpOnly: true,
      secure: this.config.publicBaseUrl.protocol === 'https:',
      sameSite: 'lax',
      path: '/signin',
      maxAge: 10 * 60 * 1000,
    });
    res.redirect(302, `/signin/start?request=${encodeURIComponent(id)}`);
  }

  /** The signed-in staff member for a web session cookie, or undefined. Extends the idle timeout. */
  async findWebSession(cookie: string | undefined): Promise<(StaffUser & { sessionHash: string }) | undefined> {
    if (!cookie) return undefined;
    const [row] = await this.db.query<StaffUser & { sessionHash: string }>(
      `update web_sessions w set last_seen_at = now()
       from staff_users s
       where w.token_hash = $1 and s.id = w.staff_id and w.revoked_at is null and w.expires_at > now()
         and w.last_seen_at > now() - make_interval(mins => $2)
       returning s.id, s.subject, s.email, s.display_name as "displayName", w.token_hash as "sessionHash"`,
      [sha256(cookie), WEB_SESSION_IDLE_MINUTES],
    );
    return row;
  }

  async endWebSession(cookie: string | undefined): Promise<void> {
    if (cookie) await this.db.query('update web_sessions set revoked_at = now() where token_hash = $1 and revoked_at is null', [sha256(cookie)]);
  }

  /** Looks up a sign-in in progress. Returns undefined unless it exists and belongs to this browser. */
  async findSignin(requestId: string | undefined, browserCookie: string | undefined): Promise<Signin | undefined> {
    if (!requestId || !browserCookie) return undefined;
    const [row] = await this.db.query<Signin>(
      `select id, client_id, redirect_uri, code_challenge, state, scopes, resource, browser_hash, provider_nonce, provider_verifier,
              expires_at <= now() as expired, used_at is not null as used
       from oauth_signins where id = $1`,
      [sha256(requestId)],
    );
    if (!row || row.expired || row.used || row.browser_hash !== sha256(browserCookie)) return undefined;
    return row;
  }

  async findSigninByProviderState(state: string | undefined, browserCookie: string | undefined): Promise<Signin | undefined> {
    if (!state || !browserCookie) return undefined;
    const [row] = await this.db.query<{ id: string }>('select id from oauth_signins where provider_state_hash = $1', [sha256(state)]);
    if (!row) return undefined;
    const [signin] = await this.db.query<Signin>(
      `select id, client_id, redirect_uri, code_challenge, state, scopes, resource, browser_hash, provider_nonce, provider_verifier,
              expires_at <= now() as expired, used_at is not null as used
       from oauth_signins where id = $1`,
      [row.id],
    );
    if (!signin || signin.expired || signin.used || signin.browser_hash !== sha256(browserCookie)) return undefined;
    return signin;
  }

  async recordProviderRequest(signinIdHash: string, state: string, nonce: string, verifier: string): Promise<void> {
    await this.db.query(
      'update oauth_signins set provider_state_hash = $2, provider_nonce = $3, provider_verifier = $4 where id = $1 and used_at is null',
      [signinIdHash, sha256(state), nonce, verifier],
    );
  }

  /** Finishes a sign-in: marks it used (once only) and returns the URL to send the browser back to, with a code. */
  async completeSignin(signin: Signin, staff: StaffUser, res: Response): Promise<string> {
    const rows = await this.db.query('update oauth_signins set used_at = now() where id = $1 and used_at is null returning id', [signin.id]);
    if (rows.length === 0) throw new InvalidGrantError('This sign-in was already used.');
    res.clearCookie(SIGNIN_COOKIE, { path: '/signin' });
    if (signin.client_id === WEB_CLIENT_ID) {
      const session = newSecret();
      await this.db.query(
        `insert into web_sessions (token_hash, staff_id, expires_at) values ($1, $2, now() + make_interval(hours => $3))`,
        [sha256(session), staff.id, WEB_SESSION_HOURS],
      );
      res.cookie(SESSION_COOKIE, session, {
        httpOnly: true,
        secure: this.config.publicBaseUrl.protocol === 'https:',
        sameSite: 'strict',
        path: '/',
        maxAge: WEB_SESSION_HOURS * 60 * 60 * 1000,
      });
      return '/';
    }
    const code = newSecret();
    await this.db.query(
      `insert into oauth_codes (code_hash, client_id, staff_id, redirect_uri, code_challenge, scopes, resource, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7, now() + interval '2 minutes')`,
      [sha256(code), signin.client_id, staff.id, signin.redirect_uri, signin.code_challenge, signin.scopes, signin.resource],
    );
    return withQuery(signin.redirect_uri, { code, state: signin.state });
  }

  async cancelSignin(signin: Signin): Promise<string> {
    await this.db.query('update oauth_signins set used_at = now() where id = $1 and used_at is null', [signin.id]);
    return withQuery(signin.redirect_uri, { error: 'access_denied', error_description: 'The person cancelled.', state: signin.state });
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const [row] = await this.db.query<{ code_challenge: string }>(
      'select code_challenge from oauth_codes where code_hash = $1 and client_id = $2 and used_at is null and expires_at > now()',
      [sha256(code), client.client_id],
    );
    if (!row) throw new InvalidGrantError('The code is invalid, expired or already used.');
    return row.code_challenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _verifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ staff_id: string; redirect_uri: string; scopes: string[]; resource: string }>(
        `update oauth_codes set used_at = now()
         where code_hash = $1 and client_id = $2 and used_at is null and expires_at > now()
         returning staff_id, redirect_uri, scopes, resource`,
        [sha256(code), client.client_id],
      );
      if (!row) throw new InvalidGrantError('The code is invalid, expired or already used.');
      if (redirectUri !== undefined && redirectUri !== row.redirect_uri) throw new InvalidGrantError('redirect_uri does not match.');
      if (resource && resource.href !== row.resource) throw new InvalidTargetError('The code was issued for a different resource.');
      const [grant] = await tx.query<{ id: string }>(
        'insert into oauth_grants (client_id, staff_id, scopes, resource) values ($1, $2, $3, $4) returning id',
        [client.client_id, row.staff_id, row.scopes, row.resource],
      );
      return this.issueTokens(tx, grant!.id, row.scopes);
    });
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const hash = sha256(refreshToken);
    const outcome = await this.db.transaction(async (tx) => {
      // Mark the refresh token used and read its grant in one statement, so two concurrent refreshes can't both succeed.
      const [row] = await tx.query<{ grant_id: string; scopes: string[]; resource: string }>(
        `update oauth_tokens t set used_at = now()
         from oauth_grants g
         where t.token_hash = $1 and t.kind = 'refresh' and t.used_at is null and t.expires_at > now()
           and g.id = t.grant_id and g.client_id = $2 and g.revoked_at is null
         returning t.grant_id, g.scopes, g.resource`,
        [hash, client.client_id],
      );
      if (!row) return { replayedGrant: await this.usedRefreshGrant(tx, hash, client.client_id) };
      if (scopes?.some((s) => !row.scopes.includes(s))) throw new InvalidScopeError('Refresh can only keep or narrow the scopes.');
      if (resource && resource.href !== row.resource) throw new InvalidTargetError('The token was issued for a different resource.');
      return { tokens: await this.issueTokens(tx, row.grant_id, scopes?.length ? scopes : row.scopes) };
    });

    if (outcome.tokens) return outcome.tokens;
    if (outcome.replayedGrant) {
      // A used refresh token came back: assume it was stolen and end that whole connection.
      await this.revokeGrant(outcome.replayedGrant, 'refresh token replayed');
    }
    throw new InvalidGrantError('The refresh token is invalid, expired or already used.');
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const [row] = await this.db.query<{
      client_id: string;
      scopes: string[];
      resource: string;
      expires_at: Date;
      grant_id: string;
      staff_id: string;
      subject: string;
      email: string;
      display_name: string;
    }>(
      `select g.client_id, g.scopes, g.resource, t.expires_at, g.id as grant_id, s.id as staff_id, s.subject, s.email, s.display_name
       from oauth_tokens t join oauth_grants g on g.id = t.grant_id join staff_users s on s.id = g.staff_id
       where t.token_hash = $1 and t.kind = 'access' and t.expires_at > now() and g.revoked_at is null`,
      [sha256(token)],
    );
    if (!row) throw new InvalidTokenError('The access token is invalid or expired.');
    const extra: TokenSubject = { staffId: row.staff_id, subject: row.subject, email: row.email, displayName: row.display_name, grantId: row.grant_id };
    return {
      token,
      clientId: row.client_id,
      scopes: row.scopes,
      expiresAt: Math.floor(new Date(row.expires_at).getTime() / 1000),
      resource: new URL(row.resource),
      extra,
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const [row] = await this.db.query<{ grant_id: string }>(
      `select t.grant_id from oauth_tokens t join oauth_grants g on g.id = t.grant_id where t.token_hash = $1 and g.client_id = $2`,
      [sha256(request.token), client.client_id],
    );
    if (row) await this.revokeGrant(row.grant_id, 'revoked by client');
  }

  async revokeGrant(grantId: string, reason: string): Promise<void> {
    const [grant] = await this.db.query<{ client_id: string; subject: string; email: string }>(
      `update oauth_grants g set revoked_at = now(), revoked_reason = $2
       from staff_users s where g.id = $1 and g.revoked_at is null and s.id = g.staff_id
       returning g.client_id, s.subject, s.email`,
      [grantId, reason],
    );
    if (grant) {
      await audit(this.db, {
        action: 'connection.revoked',
        outcome: 'ok',
        actor: { subject: grant.subject, email: grant.email, clientId: grant.client_id },
        targetType: 'connection',
        targetId: grantId,
        detail: { reason },
      });
    }
  }

  /** Removes finished sign-ins, codes and tokens. Run on a schedule (see README). */
  async prune(): Promise<void> {
    await this.db.query(`delete from oauth_codes where expires_at < now() - interval '1 day'`);
    await this.db.query(`delete from oauth_signins where expires_at < now() - interval '1 day'`);
    await this.db.query(
      `delete from oauth_tokens t using oauth_grants g
       where g.id = t.grant_id and (t.expires_at < now() - interval '1 day' or g.revoked_at < now() - interval '30 days')`,
    );
    await this.db.query(`delete from pending_changes where status = 'pending' and expires_at < now() - interval '7 days'`);
  }

  private async usedRefreshGrant(tx: { query: Db['query'] }, hash: string, clientId: string): Promise<string | undefined> {
    const [row] = await tx.query<{ grant_id: string }>(
      `select t.grant_id from oauth_tokens t join oauth_grants g on g.id = t.grant_id
       where t.token_hash = $1 and t.kind = 'refresh' and t.used_at is not null and g.client_id = $2 and g.revoked_at is null`,
      [hash, clientId],
    );
    return row?.grant_id;
  }

  private async issueTokens(tx: { query: Db['query'] }, grantId: string, scopes: string[]): Promise<OAuthTokens> {
    const accessToken = newSecret();
    const refreshToken = newSecret();
    await tx.query(
      `insert into oauth_tokens (token_hash, grant_id, kind, expires_at) values
       ($1, $3, 'access', now() + make_interval(mins => $4)),
       ($2, $3, 'refresh', now() + make_interval(hours => $5))`,
      [sha256(accessToken), sha256(refreshToken), grantId, this.config.accessTokenMinutes, this.config.refreshTokenHours],
    );
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: this.config.accessTokenMinutes * 60,
      refresh_token: refreshToken,
      scope: scopes.join(' '),
    };
  }
}

function withQuery(base: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined) url.searchParams.set(key, value);
  }
  return url.href;
}
