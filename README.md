# CSnet 2.0

The new CSnet platform: a modern, multi-organisation case management system that switches on in seconds and that
organisations build out themselves. It's designed for AI from the start: everything staff can do in the app, an AI
assistant can also do through the same rules, previews and audit trail.

This repository starts with the first slice: **configuring client organisations**.

| | |
|---|---|
| **Language** | TypeScript, end to end |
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

The web app (React) is the next slice.

## Run it locally

Needs Node.js 22 and npm 11 (`npm install -g npm@11`).

```bash
npm install
cp apps/server/.env.example apps/server/.env
npm run dev
```

It starts on http://localhost:3000 with an embedded Postgres in `apps/server/.data/`, made-up demo organisations, and
development sign-in, where you pick a made-up test staff member. No Microsoft setup is needed.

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
npm test                      # everything, on embedded Postgres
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
  test/                  tests (a fake Microsoft is in entra.test.ts)
docs/                    architecture and decisions
```

## Production

See [docs/architecture.md](docs/architecture.md) for hosting, security and what's needed before go-live. In short:

- It refuses to start in production without all of these:
  - HTTPS
  - a real database
  - Microsoft sign-in
  - development sign-in and demo data switched off
- It runs as one container image: on AWS Lambda (with the Lambda Web Adapter), App Runner or ECS.
- The database should be Amazon RDS or Aurora PostgreSQL. Connect as a non-superuser that owns the tables.
