import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { Config } from '../config.js';

type Discovery = { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string };

export type MicrosoftIdentity = { subject: string; email: string; displayName: string; tenantId: string; objectId: string };

export class SignInRefused extends Error {
  constructor(
    message: string,
    /** Recorded in the audit log; never shown with sensitive detail. */
    readonly reason: string,
  ) {
    super(message);
  }
}

/**
 * Microsoft Entra ID sign-in for CSnet staff (OpenID Connect authorization code flow with PKCE and a nonce).
 * Only accounts in CSnet's tenant are accepted and, when ENTRA_ALLOWED_GROUP_IDS is set, only members of those groups.
 * The ID token is checked against Microsoft's published signing keys; unknown keys trigger a refresh of those keys.
 */
export class EntraSignIn {
  private discovery?: Promise<Discovery>;
  private jwks?: ReturnType<typeof createRemoteJWKSet>;

  constructor(
    private readonly entra: NonNullable<Config['entra']>,
    private readonly publicBaseUrl: URL,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get redirectUri(): string {
    return new URL('/signin/microsoft/callback', this.publicBaseUrl).href;
  }

  /** Starts sign-in: returns Microsoft's sign-in URL and the values to keep for the callback. */
  async start(): Promise<{ url: string; state: string; nonce: string; verifier: string }> {
    const discovery = await this.getDiscovery();
    const state = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const url = new URL(discovery.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: this.entra.clientId,
      response_type: 'code',
      response_mode: 'query',
      redirect_uri: this.redirectUri,
      scope: 'openid profile email',
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    return { url: url.href, state, nonce, verifier };
  }

  /** Completes sign-in: swaps the code for tokens and checks the ID token. Throws SignInRefused when not allowed. */
  async finish(code: string, verifier: string, nonce: string): Promise<MicrosoftIdentity> {
    const discovery = await this.getDiscovery();
    let response: Response;
    try {
      response = await this.fetchImpl(discovery.token_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: this.entra.clientId,
          client_secret: this.entra.clientSecret,
          code,
          redirect_uri: this.redirectUri,
          code_verifier: verifier,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new SignInRefused('Microsoft sign-in is not reachable right now. Try again shortly.', 'token endpoint unreachable');
    }
    if (!response.ok) throw new SignInRefused('Microsoft did not accept the sign-in. Try again.', `token endpoint returned ${response.status}`);
    const body = (await response.json().catch(() => ({}))) as { id_token?: string };
    if (!body.id_token) throw new SignInRefused('Microsoft did not return an identity. Try again.', 'no id_token');

    let claims: JWTPayload & Record<string, unknown>;
    try {
      const verified = await jwtVerify(body.id_token, this.getJwks(discovery), {
        issuer: discovery.issuer.replace('{tenantid}', this.entra.tenantId),
        audience: this.entra.clientId,
        algorithms: ['RS256'],
        clockTolerance: 60,
      });
      claims = verified.payload as typeof claims;
    } catch (error) {
      throw new SignInRefused('The Microsoft sign-in could not be verified.', `id_token rejected: ${(error as Error).message}`);
    }

    if (claims.nonce !== nonce) throw new SignInRefused('The Microsoft sign-in could not be verified.', 'nonce mismatch');
    if (claims.tid !== this.entra.tenantId) throw new SignInRefused('Only CSnet staff accounts can sign in.', `wrong tenant ${String(claims.tid)}`);
    const objectId = typeof claims.oid === 'string' ? claims.oid : undefined;
    if (!objectId) throw new SignInRefused('The Microsoft sign-in could not be verified.', 'no oid claim');

    const email = String(claims.preferred_username ?? claims.email ?? '');
    const displayName = String(claims.name ?? email);
    if (this.entra.allowedGroupIds.length > 0) {
      const groups = Array.isArray(claims.groups) ? (claims.groups as unknown[]).map(String) : undefined;
      if (!groups) {
        throw new SignInRefused('Your account is not approved for this app.', 'no groups claim (configure the app to emit groups, or the account has too many groups)');
      }
      if (!groups.some((g) => this.entra.allowedGroupIds.includes(g))) {
        throw new SignInRefused('Your account is not approved for this app.', 'not in an allowed group');
      }
    }

    return { subject: `entra:${this.entra.tenantId}:${objectId}`, email, displayName, tenantId: this.entra.tenantId, objectId };
  }

  private getDiscovery(): Promise<Discovery> {
    if (!this.discovery) {
      const url = `${this.entra.authority}/${encodeURIComponent(this.entra.tenantId)}/v2.0/.well-known/openid-configuration`;
      this.discovery = this.fetchImpl(url, { signal: AbortSignal.timeout(10_000) })
        .then(async (r) => {
          if (!r.ok) throw new Error(`discovery returned ${r.status}`);
          const d = (await r.json()) as Discovery;
          if (!d.issuer || !d.authorization_endpoint || !d.token_endpoint || !d.jwks_uri) throw new Error('discovery document incomplete');
          return d;
        })
        .catch((error: Error) => {
          // Don't cache a failure: the next sign-in tries again. Fail closed in the meantime.
          this.discovery = undefined;
          throw new SignInRefused('Microsoft sign-in is not reachable right now. Try again shortly.', `discovery failed: ${error.message}`);
        });
    }
    return this.discovery;
  }

  private getJwks(discovery: Discovery) {
    if (!this.jwks) this.jwks = createRemoteJWKSet(new URL(discovery.jwks_uri), { cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 });
    return this.jwks;
  }
}
