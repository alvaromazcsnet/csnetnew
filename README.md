# CSnet 2.0

The new CSnet platform: a modern, multi-organisation case management system that switches on in seconds and that
organisations build out themselves. It's designed for AI from the start: everything staff can do in the app, an AI
assistant can also do through the same rules, previews and audit trail.

It has two slices so far: **configuring client organisations** (for CSnet staff) and **clients and cases** (for each
organisation's own workers).

| | |
|---|---|
| **Language** | TypeScript, end to end |
| **Web app** | React 19, Vite, CSnet brand (Bricolage Grotesque, Public Sans) |
| **API** | Node.js 22, Express 5 |
| **Database** | PostgreSQL 16+. Organisations are kept apart by Postgres row-level security, not just by application code. |
| **AI connection** | [Model Context Protocol](https://modelcontextprotocol.io) (MCP), via the official TypeScript SDK. It works with Claude and any other MCP client. |
| **Sign-in** | Microsoft Entra ID for CSnet staff. |
| **Tests** | Vitest. Embedded Postgres (PGlite) locally, and real Postgres in CI. |

## What works now

- **Organisations, lists, list items and activity types**, each organisation's data separate in the database.
- **Preview, then apply.** Every change is previewed first, with before and after values, and applied only when the
  person confirms. Applying is all-or-nothing. If anything changed since the preview, nothing is applied.
  Items are switched off, never deleted.
- **Copy configuration** (a list or an activity type) from one organisation to up to 20 others. It creates what's missing,
  adds missing items, and reports anything different without overwriting it.
- **Audit everything.** Sign-ins, refused sign-ins, every tool call and every change, with who, which app, which
  organisation, and before and after values. The log is append-only in the database and written to stdout for CloudWatch.
- **MCP server** at `/mcp`, with nine tools, and an OAuth 2.1 server for MCP clients (dynamic registration, PKCE,
  rotating refresh tokens, replay detection, revocation). Tokens are stored only as hashes in Postgres.
- **Microsoft sign-in**, limited to CSnet's tenant and optionally to staff groups. The sign-in is tied to the browser that started it.

- **Measurement instruments (measures)** in the csnet-measure/1 format, sharing scoring rules with CSnet Measure 1.2.0:
  - a draft plus numbered published versions that never change
  - checks that explain problems before saving
  - "Try it" scoring with made-up answers
  - copying a measure to other organisations as a draft
  - AI tools, so Claude can turn a questionnaire document into a measure for you to review
- **Clients and cases**, for each organisation's own workers (members), in the web app:
  - find a client by name or client number; add and edit clients, including the organisation's own client fields
  - a possible-duplicate check before adding someone (same name, or same date of birth with the same first or last name)
  - cases (one activity type per case): open or waitlist, start, close with a reason, reopen, assign a worker
  - merge a duplicate record into the one to keep (admins): its cases move across
  - sessions on a case: when, how long, contact method, outcome (attended, did not attend, cancelled), worker, with an optional note
  - case notes: written once and never edited or deleted (the database refuses it); a correction is a new note linked to the one it corrects
  - contact details only for members whose role includes them; restricted clients only for admins and workers on one of their cases
  - every view, search and change audited; personal values stay in the database audit table and out of the log stream
  - CSnet staff who configure an organisation can't see its clients unless they're also members of it
- **Members** (organisation admins): add people by work email (they're linked when they first sign in), set worker or admin,
  choose who sees contact details, switch people off. An organisation always keeps an active admin. A CSnet staff member can add
  the first admin to an organisation that has none; after that only its admins manage members.
- **Read-only AI tools for client records:** `csnet_search_clients`, `csnet_get_client` and `csnet_get_case` follow the same
  access rules as the app. There are no AI tools that change client records, by decision (4 Dec 2026).
- **Web app** for CSnet staff:
  - find an organisation
  - edit its lists and activity types: rename, reorder, add, switch off
  - review exactly what will change before applying it
  - copy setup to other organisations
  - see every change made, by people in the app or through an AI assistant
  It uses the same rules and audit trail as the AI tools. It's served by the same server, so the product is one deployable.

## Run it locally

Needs Node.js 22 and npm 11 (`npm install -g npm@11`).

```bash
npm install
cp apps/server/.env.example apps/server/.env
npm run dev
```

It starts on http://localhost:3000 with an embedded Postgres in `apps/server/.data/`, made-up demo organisations, and
development sign-in, where you pick a made-up test staff member. No Microsoft setup is needed.
In Harbourside's Clients tab: Alex is an admin, Lee a worker, and Sam a worker whose role leaves out contact details.
Nobody is a member of the other demo organisations.

To use the web app at the same address, build it once with `npm run build -w @csnet2/web`. For hot reload while working
on the screens, run the server with `PUBLIC_BASE_URL=http://localhost:5173` in `apps/server/.env`, run `npm run dev:web`
in a second terminal, and open http://localhost:5173.

### Connect an MCP client

- **MCP Inspector:** run `npx @modelcontextprotocol/inspector`, choose "Streamable HTTP", and enter
  `http://localhost:3000/mcp`. It runs the sign-in for you.
- **Claude:** Claude needs a public HTTPS address. Use a tunnel such as `cloudflared tunnel --url http://localhost:3000`,
  then set `PUBLIC_BASE_URL` to the tunnel address and restart. In Claude, add a custom connector with
  `<tunnel address>/mcp`.

Then try something like: *"In Northside, create a referral source list with Self-referred, GP and School, and
copy the Financial Counselling activity type from the template to Harbourside and Northside."*

## Tests

```bash
npm test                      # server tests, on embedded Postgres
npm run e2e                   # browser tests: builds the web app, starts the server, runs on desktop and phone sizes
npm run typecheck
```

To run the database tests on a real Postgres server, use a database that gets wiped:

```bash
cd apps/server
TEST_DATABASE_URL=postgres://owner:password@localhost:5432/csnet2_test \
  npx vitest run test/database.test.ts test/changes.test.ts test/replicate.test.ts --no-file-parallelism
```

## Layout

```
apps/server/
  src/config.ts          settings and the startup safety rules
  src/db/                Postgres access, migrations (row-level security, audit), demo data
  src/core/              the business rules: organisations, configuration, previews and changes, copying, audit
  src/auth/              OAuth for MCP clients, Microsoft sign-in, the sign-in pages
  src/mcp/tools.ts       the MCP tools
  src/app.ts             HTTP routes and security middleware
  src/http/api.ts        the web app's API (session cookie, same core functions)
  test/                  tests (a fake Microsoft is in entra.test.ts)
apps/web/
  src/pages/             lists, activity types, changes made, sign-in
  src/components/        the review panel, copy dialog, toast
e2e/                     browser tests (Playwright)
docs/                    architecture and decisions
```

## Production

AWS dev environment (Terraform, Lambda, RDS, deploys from GitHub): see [infra/README.md](infra/README.md).
See [docs/architecture.md](docs/architecture.md) for security and what's needed before go-live. In short:

- It refuses to start in production without all of these:
  - HTTPS
  - a real database
  - Microsoft sign-in
  - development sign-in and demo data switched off
- It runs as one container image: on AWS Lambda (with the Lambda Web Adapter), App Runner or ECS.
- The database should be Amazon RDS or Aurora PostgreSQL. Connect as a non-superuser that owns the tables.
