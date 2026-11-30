import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { hostHeaderValidation } from '@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Config } from './config.js';
import type { Db } from './db/db.js';
import { log } from './core/audit.js';
import type { Actor } from './core/actor.js';
import { EntraSignIn } from './auth/entra.js';
import { CONFIG_SCOPE, CsnetOAuthProvider, type TokenSubject } from './auth/oauthProvider.js';
import { signinRouter } from './auth/signin.js';
import { apiRouter } from './http/api.js';
import { buildMcpServer, SERVER_VERSION } from './mcp/tools.js';

/** The built web app (apps/web/dist), served by this server so the whole product is one deployable. */
const WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url));

export type App = { app: express.Express; provider: CsnetOAuthProvider };

export function createApp(config: Config, db: Db): App {
  const provider = new CsnetOAuthProvider(db, config);
  const entra = config.entra ? new EntraSignIn(config.entra, config.publicBaseUrl) : undefined;
  const mcpUrl = new URL('/mcp', config.publicBaseUrl);

  const app = express();
  app.disable('x-powered-by');
  // Behind API Gateway or a load balancer, the client IP (for rate limits) comes from the first proxy hop.
  app.set('trust proxy', config.nodeEnv === 'production' ? 1 : false);

  // DNS rebinding protection: only answer requests addressed to this server's own host name.
  app.use(hostHeaderValidation([...new Set([config.publicBaseUrl.hostname, 'localhost', '127.0.0.1'])]));
  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    if (config.publicBaseUrl.protocol === 'https:') res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });
  app.use(cookieParser());

  // Housekeeping: at most once an hour, remove finished sign-ins, codes and tokens. Triggered by traffic rather than a
  // timer, so it also runs on Lambda, where nothing runs between requests.
  let lastPrune = 0;
  app.use((_req, _res, next) => {
    if (Date.now() - lastPrune > 60 * 60 * 1000) {
      lastPrune = Date.now();
      void provider.prune().catch((e: Error) => log({ type: 'error', where: 'prune', message: e.message }));
    }
    next();
  });

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', version: SERVER_VERSION });
  });

  // OAuth for MCP clients: metadata (RFC 8414 and RFC 9728), dynamic registration, authorize, token, revoke.
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: config.publicBaseUrl,
      resourceServerUrl: mcpUrl,
      scopesSupported: [CONFIG_SCOPE],
      resourceName: 'CSnet 2.0',
    }),
  );
  app.use(signinRouter(db, config, provider, entra));

  const originAllowed = (origin: string) => origin === config.publicBaseUrl.origin || config.allowedOrigins.includes(origin);
  const checkOrigin = (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && !originAllowed(origin)) {
      res.status(403).json({ error: 'Origin not allowed' });
      return;
    }
    if (origin) {
      res.set({ 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id' });
    }
    next();
  };

  app.options('/mcp', checkOrigin, (_req, res) => {
    res
      .set({
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version',
        'Access-Control-Max-Age': '600',
      })
      .status(204)
      .end();
  });

  const bearer = requireBearerAuth({
    verifier: provider,
    requiredScopes: [CONFIG_SCOPE],
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
    expectedResource: mcpUrl,
  });

  const toolLimit = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    // Per connection (validated token), not per raw header, so header tricks don't get fresh quotas.
    keyGenerator: (req) => `grant:${(req.auth?.extra as TokenSubject | undefined)?.grantId ?? 'none'}`,
  });

  app.post('/mcp', checkOrigin, bearer, toolLimit, express.json({ limit: '256kb' }), async (req, res) => {
    const subject = req.auth!.extra as TokenSubject;
    const actor: Actor = { staffId: subject.staffId, subject: subject.subject, email: subject.email, displayName: subject.displayName, clientId: req.auth!.clientId };
    const server = buildMcpServer(db, config, actor);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      log({ type: 'error', where: 'mcp', message: (error as Error).message });
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
    }
  });

  app.use('/api', apiRouter(db, config, provider));

  if (existsSync(WEB_DIST)) {
    const appHeaders = (res: Response) =>
      res.set({
        'Content-Security-Policy':
          "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'same-origin',
      });
    app.use(express.static(WEB_DIST, { index: false, setHeaders: (res) => appHeaders(res as unknown as Response), maxAge: '1h' }));
    // Any other page address belongs to the web app, which routes in the browser.
    app.get(/^\/(?!api\/|mcp|signin|authorize|token|register|revoke|\.well-known|health).*/, (_req, res) => {
      appHeaders(res).set('Cache-Control', 'no-cache').sendFile(`${WEB_DIST}/index.html`);
    });
  }

  // Stateless server: no server-to-client stream and no sessions to end.
  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  };
  app.get('/mcp', methodNotAllowed);
  app.delete('/mcp', methodNotAllowed);

  app.use((error: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (error.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request too large' });
      return;
    }
    if (error.status && error.status < 500) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    log({ type: 'error', message: error.message, stack: error.stack });
    res.status(500).json({ error: 'Internal error' });
  });

  return { app, provider };
}
