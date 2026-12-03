# CSnet 2.0 architecture

## Principles

1. **One set of rules for people and AI.** The web app and the MCP tools call the same `core` functions, so they share
   the same checks, previews and audit. There's no separate "AI API" to keep in step.
2. **Organisations are kept apart by the database.** Configuration tables use Postgres row-level security. Organisation
   data is only read or written inside `withOrganisation`, which switches to the `csnet_app` role and sets
   `app.org_id`. A query that forgets to filter still only sees that one organisation.
3. **Nothing changes without a preview.** Changes are planned (`propose`), shown, and applied by the same person in one
   transaction. Each step checks that the record's version is still the one the preview saw.
4. **Everything is recorded.** `audit_events` is append-only: a trigger refuses update, delete and truncate. A change and
   its audit records commit together.
5. **Fail closed.** Missing settings, an unreachable Microsoft, an unknown token or an expired preview all end in "no".

## Web app

- React, served as static files by the same server; there's no separate frontend host.
- Staff sign in through the same Microsoft sign-in as AI assistants. The web app is a first-party client (`csnet-web`)
  whose sign-in ends in a session cookie: HttpOnly, SameSite=Strict, 8 hours, with a 60-minute idle limit. Only a hash is stored.
- Requests that change anything need the `x-csnet-request` header and a same-origin `Origin`, so other sites can't
  submit them.
- The brand gradient (cool to warm: data to change) appears only where a change is reviewed and applied.

## Request flow

```
MCP client (Claude, ...)
   │  1. POST /mcp                   → 401 + resource metadata
   │  2. /register, /authorize       → consent page → Microsoft sign-in → code
   │  3. /token                      → access + refresh token (hashes stored in Postgres)
   │  4. POST /mcp  Bearer <token>   → tool call
   ▼
Express app ── bearer check ── rate limit (per connection) ── MCP server (stateless, per request)
                                                      │
                                                      ▼
                                       core/ (rules, previews, audit)
                                                      │
                                                      ▼
                                 Postgres (row-level security per organisation)
```

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Language | TypeScript everywhere | One language for UI, API and AI tools. It has the most complete MCP SDK and suits AI-assisted development. |
| Database | PostgreSQL | Row-level security for organisation separation, JSONB for flexible per-organisation setup later, managed on AWS, no licence cost. |
| MCP transport | Streamable HTTP, stateless, JSON responses | Works on Lambda and behind load balancers, with no sticky sessions. |
| Token store | Postgres tables, hashed | Survives restarts and works across instances. |
| Staff sign-in | Microsoft Entra ID (OIDC, PKCE, nonce) | CSnet staff already have Microsoft accounts. Access is limited by tenant and group. |
| Deletes | None: switch off instead | History and reporting keep working, and mistakes can be undone. |
| Client access | Organisation membership (`org_members`), keyed by sign-in subject | Client records belong to the organisation's workers. CSnet staff configure organisations but don't see their clients unless added as members. |
| Restricted clients | Admins, plus workers on one of the client's cases; hidden (not found) from everyone else | Matches how restricted access is used today, and doesn't reveal that a hidden record exists. The duplicate check counts hidden matches without naming them. |
| Client changes | Direct, with version checks and audit | Data entry happens all day; preview-then-apply stays for configuration, where one change affects everyone. |
| Case notes | Insert-only at the database level; corrections are new notes | A note is a record of what was known at the time. Fixing it in place would rewrite history. |
| AI access to client records | Read only, same rules as the app | Decided 4 Dec 2026. Writes stay with people in the app. |
| Adding members | By work email, linked on first sign-in | People can be added before they sign in. Safe while sign-in verifies email (CSnet's tenant, development sign-in); organisations' own tenants will need tenant + object id matching. |
| Personal data in logs | Before and after values only in the database audit table | Log streams (CloudWatch) are copied and kept more widely than the database. |

## Hosting (proposed)

- **Compute:** the container in `apps/server/Dockerfile`. On AWS Lambda, add the
  [AWS Lambda Web Adapter](https://github.com/awslabs/aws-lambda-web-adapter) to the image and put it behind API Gateway
  (HTTP API) or a function URL. App Runner and ECS Fargate also work with no code changes.
- **Database:** Amazon RDS for PostgreSQL 16, or Aurora Serverless v2. Use RDS Proxy if running on Lambda.
- **Secrets:** `DATABASE_URL` and `ENTRA_CLIENT_SECRET` in AWS Secrets Manager.
- **Logs:** stdout to CloudWatch. Every audit event is one JSON line (`"type":"audit"`).
- **Housekeeping:** `CsnetOAuthProvider.prune()` hourly. It runs in-process now; on Lambda, use an EventBridge schedule.

## Before production

- [ ] Register the Entra app in CSnet's tenant, and create the staff group (`ENTRA_ALLOWED_GROUP_IDS`).
- [ ] AWS account or environment for 2.0: database, secrets, compute, DNS and certificate.
- [ ] Deployment pipeline: build the image, run migrations, deploy dev, then UAT, then production.
- [ ] Security review / penetration test of the sign-in and MCP endpoints.
- [ ] Decide how long audit records are kept, and back them up.
- [ ] Monitoring: alarms on 5xx errors, refused sign-ins and replayed refresh tokens (`connection.revoked`).
- [ ] Privacy assessment before any real client personal data is stored. The clients slice runs on made-up data only.
- [ ] Sign-in for organisation workers from their own Microsoft tenants, matched on tenant and object id rather than email.
- [ ] Separate CSnet staff (configuration) from organisation workers: today anyone who can sign in can configure organisations.
- [ ] Client field configuration: editing an organisation's client fields through preview and apply (seeded for now).
- [ ] Decide whether and how AI tools may read or change client records.

## Next slices

1. Measures: bring in the CSnet Measure visual builder and document importer (the engine core is in `apps/server/src/measure`).
2. Plans and goals, documents, then reports (the rest of the >90% features).
3. Templates: switch on a new organisation from a template in one step.
