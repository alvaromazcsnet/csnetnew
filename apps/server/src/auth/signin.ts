import express, { type Request, type Response, Router } from 'express';
import type { Config } from '../config.js';
import type { Db } from '../db/db.js';
import { demo } from '../db/seed.js';
import { audit } from '../core/audit.js';
import { upsertStaff } from '../core/staff.js';
import { EntraSignIn, SignInRefused } from './entra.js';
import { CsnetOAuthProvider, SIGNIN_COOKIE, WEB_CLIENT_ID, type Signin } from './oauthProvider.js';

/**
 * The pages between "Connect" in an MCP client and the code going back to it:
 *   GET  /signin/start              consent page: which app wants access, then "Continue with Microsoft"
 *   GET  /signin/microsoft          sends the browser to Microsoft
 *   GET  /signin/microsoft/callback Microsoft sends the browser back here
 *   POST /signin/dev                development only: sign in as a made-up test staff member
 *   POST /signin/cancel             back to the app with access_denied
 * Every step checks the cookie set when sign-in started, so a sign-in can only be finished in the browser that began it.
 */
export function signinRouter(db: Db, config: Config, provider: CsnetOAuthProvider, entra: EntraSignIn | undefined): Router {
  const router = Router();
  router.use(express.urlencoded({ extended: false, limit: '8kb' }));
  router.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://login.microsoftonline.com; frame-ancestors 'none'; base-uri 'none'",
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    });
    next();
  });

  const cookie = (req: Request) => (req.cookies as Record<string, string> | undefined)?.[SIGNIN_COOKIE];
  const expiredPage = (res: Response) =>
    page(res, 400, '<h1>Sign-in expired</h1><p>This sign-in has expired or was opened in a different browser. Go back to the app and connect again.</p>');

  router.get('/signin/start', async (req, res) => {
    const requestId = String(req.query.request ?? '');
    const signin = await provider.findSignin(requestId, cookie(req));
    if (!signin) return expiredPage(res);
    const isWebApp = signin.client_id === WEB_CLIENT_ID;
    const client = await provider.clientsStore.getClient(signin.client_id);
    const appName = client?.client_name ?? 'An app';
    const returnTo = new URL(signin.redirect_uri).origin;
    const intro = isWebApp
      ? `<h1>Sign in to CSnet 2.0</h1><p>For CSnet staff setting up client organisations.</p>`
      : `<h1>Connect to CSnet 2.0</h1>
       <p><b>${enc(appName)}</b> wants to work on CSnet configuration as you: view and change organisations' lists and activity types.
       Every change is shown to you first and recorded.</p>
       <p class="muted">It will return to <code>${enc(returnTo)}</code>.</p>`;

    const microsoft = entra
      ? `<a class="button primary" href="/signin/microsoft?request=${enc(requestId)}">Continue with Microsoft</a>`
      : '';
    const dev = config.devSignIn
      ? `<div class="dev"><b>Development only.</b> Sign in as a made-up test staff member:</div>` +
        demo.devStaff
          .map(
            (s) => `<form method="post" action="/signin/dev"><input type="hidden" name="request" value="${enc(requestId)}">
              <input type="hidden" name="account" value="${enc(s.key)}"><button class="button">${enc(s.displayName)}</button></form>`,
          )
          .join('')
      : '';

    page(
      res,
      200,
      `${intro}
       ${microsoft}${dev}
       <form method="post" action="/signin/cancel"><input type="hidden" name="request" value="${enc(requestId)}"><button class="link">Cancel</button></form>`,
    );
  });

  router.get('/signin/microsoft', async (req, res) => {
    if (!entra) return page(res, 404, '<h1>Not available</h1>');
    const requestId = String(req.query.request ?? '');
    const signin = await provider.findSignin(requestId, cookie(req));
    if (!signin) return expiredPage(res);
    try {
      const started = await entra.start();
      await provider.recordProviderRequest(signin.id, started.state, started.nonce, started.verifier);
      res.redirect(302, started.url);
    } catch (error) {
      await refuse(db, signin, error);
      page(res, 503, `<h1>Can't sign in</h1><p>${enc(publicMessage(error))}</p>`);
    }
  });

  router.get('/signin/microsoft/callback', async (req, res) => {
    if (!entra) return page(res, 404, '<h1>Not available</h1>');
    const state = typeof req.query.state === 'string' ? req.query.state : undefined;
    const signin = await provider.findSigninByProviderState(state, cookie(req));
    if (!signin || !signin.provider_nonce || !signin.provider_verifier) {
      await audit(db, { action: 'signin', outcome: 'refused', detail: { reason: 'unknown, used or other-browser state' } });
      return expiredPage(res);
    }
    if (typeof req.query.error === 'string') {
      await refuse(db, signin, new SignInRefused('Microsoft sign-in was cancelled.', `microsoft returned ${req.query.error}`));
      return res.redirect(302, await provider.cancelSignin(signin));
    }
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    try {
      const identity = await entra.finish(code, signin.provider_verifier, signin.provider_nonce);
      const staff = await upsertStaff(db, identity.subject, identity.email, identity.displayName);
      await audit(db, { action: 'signin', outcome: 'ok', actor: { subject: staff.subject, email: staff.email, clientId: signin.client_id }, detail: { method: 'microsoft' } });
      res.redirect(302, await provider.completeSignin(signin, staff, res));
    } catch (error) {
      await refuse(db, signin, error);
      page(res, 403, `<h1>Can't sign in</h1><p>${enc(publicMessage(error))}</p>`);
    }
  });

  router.post('/signin/dev', async (req, res) => {
    if (!config.devSignIn) return page(res, 404, '<h1>Not available</h1>');
    const body = req.body as Record<string, string>;
    const signin = await provider.findSignin(body.request, cookie(req));
    if (!signin) return expiredPage(res);
    const account = demo.devStaff.find((s) => s.key === body.account);
    if (!account) return page(res, 400, '<h1>Unknown test account</h1>');
    const staff = await upsertStaff(db, `dev:${account.key}`, account.email, account.displayName);
    await audit(db, { action: 'signin', outcome: 'ok', actor: { subject: staff.subject, email: staff.email, clientId: signin.client_id }, detail: { method: 'development' } });
    res.redirect(302, await provider.completeSignin(signin, staff, res));
  });

  router.post('/signin/cancel', async (req, res) => {
    const signin = await provider.findSignin((req.body as Record<string, string>).request, cookie(req));
    if (!signin) return expiredPage(res);
    res.redirect(302, await provider.cancelSignin(signin));
  });

  return router;
}

async function refuse(db: Db, signin: Signin, error: unknown): Promise<void> {
  const reason = error instanceof SignInRefused ? error.reason : (error as Error).message;
  await audit(db, { action: 'signin', outcome: 'refused', detail: { reason, clientId: signin.client_id } });
}

function publicMessage(error: unknown): string {
  return error instanceof SignInRefused ? error.message : 'Something went wrong. Try again.';
}

function enc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function page(res: Response, status: number, body: string): void {
  res
    .status(status)
    .type('html')
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CSnet 2.0</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f4f1;color:#2b2724;margin:0;padding:24px 16px}
main{max-width:440px;margin:8vh auto;background:#fff;border:1px solid #e4ddd6;border-radius:12px;padding:24px}
h1{font-size:22px;margin:0 0 8px}p{line-height:1.5}.muted{color:#6b625b;font-size:14px}code{font-size:13px}
.button{display:block;width:100%;box-sizing:border-box;text-align:center;padding:10px 14px;margin:8px 0;border-radius:8px;border:1px solid #2b2724;background:#fff;color:#2b2724;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.primary{background:#2b2724;color:#fff}.link{background:none;border:0;color:#6b625b;text-decoration:underline;font:inherit;cursor:pointer;padding:8px 0}
.dev{background:#fff1d6;color:#6b4300;border-radius:8px;padding:8px 10px;font-size:13px;margin:14px 0 4px}
form{margin:0}
</style></head><body><main>${body}</main></body></html>`,
    );
}
