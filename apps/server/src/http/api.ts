import express, { type NextFunction, type Request, type Response, Router } from 'express';
import { z, ZodError } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db/db.js';
import type { Actor } from '../core/actor.js';
import { applyChange, cancelChange, proposeActivityTypeChange, proposeListChange } from '../core/changes.js';
import { getConfiguration, getList } from '../core/configuration.js';
import { UserError } from '../core/errors.js';
import { listOrganisations, resolveOrganisation } from '../core/organisations.js';
import { proposeReplication } from '../core/replicate.js';
import { activityTypeChangeInput, changeId, configKey, instrumentActiveInput, instrumentSaveInput, instrumentTryInput, listChangeInput, replicationInput } from '../core/schemas.js';
import { getInstrument, listInstruments, proposeInstrumentActive, proposeInstrumentPublish, proposeInstrumentSave, tryInstrument } from '../core/instruments.js';
import { exampleInstrument } from '../measure/format.js';
import { CsnetOAuthProvider, SESSION_COOKIE, WEB_CLIENT_ID } from '../auth/oauthProvider.js';
import { createClient, getClient, mergeClient, openCase, PossibleDuplicates, searchClients, updateCase, updateClient, workspace } from '../core/clients.js';
import { caseUpdateInput, clientUpdateInput, memberUpdateInput, mergeInput, newCaseInput, newClientInput, newMemberInput, newNoteInput, newSessionInput, sessionUpdateInput } from '../core/clientSchemas.js';
import { addNote, getCase, recordSession, updateSession } from '../core/caseWork.js';
import { addMember, listMembers, updateMember } from '../core/members.js';

/** Every state-changing request from the web app carries this header. A cross-site form can't set it. */
export const CSRF_HEADER = 'x-csnet-request';

type AuthedRequest = Request & { actor?: Actor; sessionCookie?: string };

/**
 * The JSON API the web app uses. It runs the same core functions as the MCP tools, so people and AI assistants
 * share one set of rules, previews and audit records. Signed in with a session cookie (HttpOnly, SameSite=Strict).
 */
export function apiRouter(db: Db, config: Config, provider: CsnetOAuthProvider): Router {
  const router = Router();
  const previewOptions = { previewMinutes: config.changePreviewMinutes };
  router.use(express.json({ limit: '600kb' }));
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // Starting web sign-in is a top-level navigation (a link), so it sits outside the authenticated routes.
  router.get('/auth/start', async (_req, res) => {
    await provider.startWebSignin(res);
  });

  router.use(async (req: AuthedRequest, res, next) => {
    // Cross-site request protection: same-origin only, and a custom header on anything that changes state.
    const origin = req.headers.origin;
    if (origin && origin !== config.publicBaseUrl.origin) {
      res.status(403).json({ error: 'Origin not allowed' });
      return;
    }
    if (req.method !== 'GET' && req.headers[CSRF_HEADER] !== '1') {
      res.status(403).json({ error: `Missing ${CSRF_HEADER} header` });
      return;
    }
    const cookie = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
    const staff = await provider.findWebSession(cookie);
    if (!staff) {
      res.status(401).json({ error: 'Sign in to continue.', signIn: '/api/auth/start' });
      return;
    }
    req.actor = { staffId: staff.id, subject: staff.subject, email: staff.email, displayName: staff.displayName, clientId: WEB_CLIENT_ID };
    req.sessionCookie = cookie;
    next();
  });

  const handle =
    (fn: (req: AuthedRequest, res: Response) => Promise<unknown>) =>
    async (req: AuthedRequest, res: Response, next: NextFunction) => {
      try {
        const body = await fn(req, res);
        if (!res.headersSent) res.json(body);
      } catch (error) {
        next(error);
      }
    };

  router.get('/me', handle(async (req) => ({ name: req.actor!.displayName, email: req.actor!.email })));

  router.post(
    '/auth/logout',
    handle(async (req, res) => {
      await provider.endWebSession(req.sessionCookie);
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      return { signedOut: true };
    }),
  );

  router.get(
    '/organisations',
    handle(async (req) => ({ organisations: await listOrganisations(db, z.string().max(100).optional().parse(req.query.search)) })),
  );

  router.get(
    '/organisations/:org/configuration',
    handle(async (req) => {
      const org = await resolveOrganisation(db, String(req.params.org));
      return { organisation: org, ...(await getConfiguration(db, org.id)) };
    }),
  );

  router.get(
    '/organisations/:org/lists/:key',
    handle(async (req) => {
      const org = await resolveOrganisation(db, String(req.params.org));
      return { organisation: org, list: await getList(db, org.id, configKey.parse(req.params.key)) };
    }),
  );

  router.get(
    '/organisations/:org/activity',
    handle(async (req) => {
      const org = await resolveOrganisation(db, String(req.params.org));
      const limit = z.coerce.number().int().min(1).max(200).default(50).parse(req.query.limit);
      const events = await db.query(
        `select e.id, e.at, e.action, e.outcome, e.actor_email as "who", e.target_type as "targetType", e.target_id as "target",
                e.before, e.after, coalesce(c.client_name, e.client_id) as "via"
         from audit_events e left join oauth_clients c on c.client_id = e.client_id
         where e.org_id = $1 and e.action like 'config.%'
         order by e.id desc limit $2`,
        [org.id, limit],
      );
      return { organisation: org, events };
    }),
  );

  router.get(
    '/organisations/:org/instruments',
    handle(async (req) => {
      const org = await resolveOrganisation(db, String(req.params.org));
      return { organisation: org, instruments: await listInstruments(db, org.id) };
    }),
  );

  router.get(
    '/organisations/:org/instruments/:key',
    handle(async (req) => {
      const org = await resolveOrganisation(db, String(req.params.org));
      return { organisation: org, instrument: await getInstrument(db, org.id, configKey.parse(req.params.key)) };
    }),
  );

  router.post(
    '/organisations/:org/instruments/:key/try',
    handle(async (req) => {
      const org = await resolveOrganisation(db, String(req.params.org));
      const input = instrumentTryInput.parse({ ...(req.body as object), organisation: org.slug, key: req.params.key });
      return tryInstrument(db, org.id, input.key, input.responses, input.version);
    }),
  );

  // ---------- clients and cases: for members of the organisation only (see core/clients.ts) ----------

  router.get(
    '/organisations/:org/clients-workspace',
    handle(async (req) => workspace(db, req.actor!, await resolveOrganisation(db, String(req.params.org)))),
  );
  router.get(
    '/organisations/:org/clients',
    handle(async (req) => searchClients(db, req.actor!, await resolveOrganisation(db, String(req.params.org)), z.string().max(200).default('').parse(req.query.search))),
  );
  router.post(
    '/organisations/:org/clients',
    handle(async (req) => ({ client: await createClient(db, req.actor!, await resolveOrganisation(db, String(req.params.org)), newClientInput.parse(req.body)) })),
  );
  router.get(
    '/organisations/:org/clients/:id',
    handle(async (req) => ({ client: await getClient(db, req.actor!, await resolveOrganisation(db, String(req.params.org)), String(req.params.id)) })),
  );
  router.post(
    '/organisations/:org/clients/:id',
    handle(async (req) => ({ client: await updateClient(db, req.actor!, await resolveOrganisation(db, String(req.params.org)), String(req.params.id), clientUpdateInput.parse(req.body)) })),
  );
  router.post(
    '/organisations/:org/clients/:id/merge',
    handle(async (req) => ({
      client: await mergeClient(db, req.actor!, await resolveOrganisation(db, String(req.params.org)), String(req.params.id), mergeInput.parse(req.body).intoClientId),
    })),
  );
  router.post(
    '/organisations/:org/clients/:id/cases',
    handle(async (req) => ({ case: await openCase(db, req.actor!, await resolveOrganisation(db, String(req.params.org)), String(req.params.id), newCaseInput.parse(req.body)) })),
  );
  router.post(
    '/organisations/:org/cases/:id',
    handle(async (req) => ({ case: await updateCase(db, req.actor!, await resolveOrganisation(db, String(req.params.org)), String(req.params.id), caseUpdateInput.parse(req.body)) })),
  );

  const orgOf = (req: { params: Record<string, unknown> }) => resolveOrganisation(db, String(req.params.org));

  router.get('/organisations/:org/cases/:id', handle(async (req) => getCase(db, req.actor!, await orgOf(req), String(req.params.id))));
  router.post('/organisations/:org/cases/:id/sessions', handle(async (req) => recordSession(db, req.actor!, await orgOf(req), String(req.params.id), newSessionInput.parse(req.body))));
  router.post('/organisations/:org/sessions/:id', handle(async (req) => updateSession(db, req.actor!, await orgOf(req), String(req.params.id), sessionUpdateInput.parse(req.body))));
  router.post('/organisations/:org/cases/:id/notes', handle(async (req) => addNote(db, req.actor!, await orgOf(req), String(req.params.id), newNoteInput.parse(req.body))));

  router.get('/organisations/:org/members', handle(async (req) => listMembers(db, req.actor!, await orgOf(req))));
  router.post('/organisations/:org/members', handle(async (req) => addMember(db, req.actor!, await orgOf(req), newMemberInput.parse(req.body))));
  router.post('/organisations/:org/members/:id', handle(async (req) => updateMember(db, req.actor!, await orgOf(req), String(req.params.id), memberUpdateInput.parse(req.body))));

  router.get('/instrument-example', handle(async () => ({ definition: exampleInstrument })));

  router.post('/changes/instrument', handle(async (req) => proposeInstrumentSave(db, req.actor!, instrumentSaveInput.parse(req.body), previewOptions)));
  router.post(
    '/changes/instrument-publish',
    handle(async (req) => proposeInstrumentPublish(db, req.actor!, z.object({ organisation: z.string().min(1).max(200), key: configKey }).strict().parse(req.body), previewOptions)),
  );
  router.post('/changes/instrument-active', handle(async (req) => proposeInstrumentActive(db, req.actor!, instrumentActiveInput.parse(req.body), previewOptions)));

  router.post('/changes/list', handle(async (req) => proposeListChange(db, req.actor!, listChangeInput.parse(req.body), previewOptions)));
  router.post('/changes/activity-type', handle(async (req) => proposeActivityTypeChange(db, req.actor!, activityTypeChangeInput.parse(req.body), previewOptions)));
  router.post('/changes/replication', handle(async (req) => proposeReplication(db, req.actor!, replicationInput.parse(req.body), previewOptions)));
  router.post('/changes/:id/apply', handle(async (req) => applyChange(db, req.actor!, changeId.parse(req.params.id))));
  router.post(
    '/changes/:id/cancel',
    handle(async (req) => {
      await cancelChange(db, req.actor!, changeId.parse(req.params.id));
      return { cancelled: true };
    }),
  );

  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof ZodError) {
      res.status(400).json({ error: error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') });
      return;
    }
    if (error instanceof PossibleDuplicates) {
      res.status(409).json({ error: error.message, code: 'possible_duplicates', matches: error.matches, hidden: error.hidden });
      return;
    }
    if (error instanceof UserError) {
      const status = { not_found: 404, invalid: 400, conflict: 409, forbidden: 403, expired: 410 }[error.code];
      res.status(status).json({ error: error.message, code: error.code });
      return;
    }
    next(error);
  });

  return router;
}
