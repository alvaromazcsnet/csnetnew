import type { Db, Sql } from './db.js';

/**
 * Database migrations, applied in order and recorded in schema_migrations. Never edit one that has shipped:
 * add a new one instead.
 */
export const migrations: { id: string; sql: string }[] = [
  {
    id: '001_initial',
    sql: /* sql */ `
-- The role organisation data is accessed as. Row-level security applies to it (see db.ts, inOrganisation).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'csnet_app') then
    create role csnet_app nologin;
  end if;
end
$$;
grant csnet_app to current_user;
grant usage on schema public to csnet_app;

create or replace function current_org_id() returns uuid
language sql stable as $$ select nullif(current_setting('app.org_id', true), '')::uuid $$;

-- ---------- organisations and staff ----------

create table organisations (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,59}$'),
  name text not null check (length(name) between 1 and 200),
  created_at timestamptz not null default now()
);

-- CSnet staff who configure organisations. subject is "entra:<tenant>:<object id>" or, in development, "dev:<key>".
create table staff_users (
  id uuid primary key default gen_random_uuid(),
  subject text not null unique,
  email text not null,
  display_name text not null,
  created_at timestamptz not null default now(),
  last_sign_in_at timestamptz
);

-- ---------- configuration: one organisation's rows, separated by row-level security ----------

create table lists (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id),
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,59}$'),
  name text not null check (length(name) between 1 and 200),
  description text check (length(description) <= 2000),
  is_system boolean not null default false,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, key),
  unique (org_id, id)
);

create table list_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  list_id uuid not null,
  value text not null check (value ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}$'),
  label text not null check (length(label) between 1 and 200),
  sort_order integer not null default 0,
  active boolean not null default true,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (list_id, value),
  foreign key (org_id, list_id) references lists (org_id, id)
);

create table activity_types (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id),
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,59}$'),
  name text not null check (length(name) between 1 and 200),
  description text check (length(description) <= 2000),
  active boolean not null default true,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, key)
);

alter table lists enable row level security;
alter table lists force row level security;
create policy organisation_only on lists
  using (org_id = current_org_id()) with check (org_id = current_org_id());

alter table list_items enable row level security;
alter table list_items force row level security;
create policy organisation_only on list_items
  using (org_id = current_org_id()) with check (org_id = current_org_id());

alter table activity_types enable row level security;
alter table activity_types force row level security;
create policy organisation_only on activity_types
  using (org_id = current_org_id()) with check (org_id = current_org_id());

-- No delete: configuration is switched off (active = false), so history and reporting keep working.
grant select on organisations to csnet_app;
grant select, insert, update on lists, list_items, activity_types to csnet_app;

-- ---------- audit: append-only ----------

create table audit_events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_subject text,
  actor_email text,
  client_id text,
  action text not null,
  org_id uuid,
  target_type text,
  target_id text,
  outcome text not null check (outcome in ('ok', 'refused', 'error')),
  before jsonb,
  after jsonb,
  detail jsonb
);
create index audit_events_org_at on audit_events (org_id, at);
create index audit_events_actor_at on audit_events (actor_subject, at);

create or replace function audit_events_append_only() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_events is append-only';
end
$$;
create trigger audit_events_append_only
  before update or delete or truncate on audit_events
  for each statement execute function audit_events_append_only();

grant insert on audit_events to csnet_app;

-- ---------- previewed changes waiting to be applied ----------

create table pending_changes (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references staff_users (id),
  client_id text not null,
  kind text not null,
  summary text not null,
  org_ids uuid[] not null,
  steps jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'applied', 'failed', 'cancelled')),
  finished_at timestamptz,
  result jsonb
);

-- ---------- OAuth for MCP clients (tokens are stored only as SHA-256 hashes) ----------

create table oauth_clients (
  client_id text primary key,
  client_name text not null,
  redirect_uris jsonb not null,
  metadata jsonb not null,
  created_at timestamptz not null default now()
);

-- A sign-in in progress, tied to the browser that started it by a cookie (browser_hash).
create table oauth_signins (
  id text primary key,
  client_id text not null references oauth_clients (client_id),
  redirect_uri text not null,
  code_challenge text not null,
  state text,
  scopes text[] not null,
  resource text not null,
  browser_hash text not null,
  provider_state_hash text unique,
  provider_nonce text,
  provider_verifier text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create table oauth_codes (
  code_hash text primary key,
  client_id text not null references oauth_clients (client_id),
  staff_id uuid not null references staff_users (id),
  redirect_uri text not null,
  code_challenge text not null,
  scopes text[] not null,
  resource text not null,
  expires_at timestamptz not null,
  used_at timestamptz
);

-- One connection of one MCP client for one person. Revoking it ends every token issued from it.
create table oauth_grants (
  id uuid primary key default gen_random_uuid(),
  client_id text not null references oauth_clients (client_id),
  staff_id uuid not null references staff_users (id),
  scopes text[] not null,
  resource text not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_reason text
);

create table oauth_tokens (
  token_hash text primary key,
  grant_id uuid not null references oauth_grants (id),
  kind text not null check (kind in ('access', 'refresh')),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index oauth_tokens_grant on oauth_tokens (grant_id);
`,
  },
  {
    id: '002_web_sessions',
    sql: /* sql */ `
-- The CSnet 2.0 web app is a first-party client of the same sign-in. Its sign-ins end in a session cookie, not a code.
insert into oauth_clients (client_id, client_name, redirect_uris, metadata)
values ('csnet-web', 'CSnet 2.0 web app', '[]', '{"client_id":"csnet-web","client_name":"CSnet 2.0 web app","redirect_uris":[],"token_endpoint_auth_method":"none"}')
on conflict (client_id) do nothing;

-- Web app sessions. The cookie holds a random value; only its SHA-256 hash is stored.
create table web_sessions (
  token_hash text primary key,
  staff_id uuid not null references staff_users (id),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index web_sessions_staff on web_sessions (staff_id);
`,
  },
  {
    id: '003_measure_instruments',
    sql: /* sql */ `
-- Measurement instruments (definition format csnet-measure/1). Each organisation has its own copies.
-- The draft is the working copy; publishing freezes it as a numbered version that results will point at.
create table measure_instruments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id),
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,59}$'),
  name text not null check (length(name) between 1 and 200),
  licence_status text not null default 'own' check (licence_status in ('public-domain', 'permission', 'licensed', 'own')),
  draft jsonb not null,
  draft_version integer not null default 1,
  published_version integer,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, key),
  unique (org_id, id)
);

create table measure_instrument_versions (
  org_id uuid not null,
  instrument_id uuid not null,
  version integer not null check (version > 0),
  definition jsonb not null,
  published_at timestamptz not null default now(),
  published_by text not null,
  primary key (instrument_id, version),
  foreign key (org_id, instrument_id) references measure_instruments (org_id, id)
);

alter table measure_instruments enable row level security;
alter table measure_instruments force row level security;
create policy organisation_only on measure_instruments
  using (org_id = current_org_id()) with check (org_id = current_org_id());

alter table measure_instrument_versions enable row level security;
alter table measure_instrument_versions force row level security;
create policy organisation_only on measure_instrument_versions
  using (org_id = current_org_id()) with check (org_id = current_org_id());

grant select, insert, update on measure_instruments to csnet_app;
-- Published versions never change.
grant select, insert on measure_instrument_versions to csnet_app;
`,
  },
  {
    id: '004_clients_and_cases',
    sql: /* sql */ `
-- ---------- who works in each organisation ----------
-- Client records belong to an organisation's own workers. CSnet staff who configure an organisation can't see its
-- clients unless they're also members of it. subject matches staff_users.subject, so people can be added before
-- they first sign in.
create table org_members (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id),
  subject text not null,
  display_name text not null check (length(display_name) between 1 and 200),
  role text not null check (role in ('worker', 'admin')),
  can_see_contact_details boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, subject),
  unique (org_id, id)
);

-- ---------- custom client fields, configured per organisation ----------
create table client_fields (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id),
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,59}$'),
  label text not null check (length(label) between 1 and 200),
  type text not null check (type in ('text', 'number', 'date', 'yes_no', 'choice')),
  list_key text check (list_key ~ '^[a-z][a-z0-9_]{1,59}$'),
  required boolean not null default false,
  sort_order integer not null default 0,
  active boolean not null default true,
  version integer not null default 1,
  unique (org_id, key),
  check ((type = 'choice') = (list_key is not null))
);

-- ---------- clients ----------
create table clients (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations (id),
  reference text not null,
  first_name text not null check (length(first_name) between 1 and 100),
  last_name text not null check (length(last_name) between 1 and 100),
  preferred_name text check (length(preferred_name) <= 100),
  date_of_birth date,
  date_of_birth_estimated boolean not null default false,
  gender text check (length(gender) <= 60),
  phone text check (length(phone) <= 40),
  mobile text check (length(mobile) <= 40),
  email text check (length(email) <= 200),
  custom jsonb not null default '{}' check (jsonb_typeof(custom) = 'object'),
  -- Restricted clients are seen only by organisation admins and by workers on one of their cases.
  restricted boolean not null default false,
  status text not null default 'active' check (status in ('active', 'merged')),
  merged_into uuid,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, reference),
  unique (org_id, id),
  foreign key (org_id, merged_into) references clients (org_id, id),
  check ((status = 'merged') = (merged_into is not null))
);
create index clients_org_last_first on clients (org_id, lower(last_name), lower(first_name));
create index clients_org_dob on clients (org_id, date_of_birth);

-- ---------- cases (an activity of one activity type, for one client) ----------
create table cases (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  reference text not null,
  client_id uuid not null,
  activity_type_id uuid not null references activity_types (id),
  status text not null check (status in ('waitlist', 'open', 'closed')),
  opened_on date not null,
  closed_on date,
  closure_reason text check (length(closure_reason) between 1 and 500),
  worker_member_id uuid,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, reference),
  foreign key (org_id, client_id) references clients (org_id, id),
  foreign key (org_id, worker_member_id) references org_members (org_id, id),
  check ((status = 'closed') = (closed_on is not null and closure_reason is not null)),
  check (closed_on is null or closed_on >= opened_on)
);
create index cases_org_client on cases (org_id, client_id);

-- Readable, per-organisation reference numbers (C-000001, K-000001).
create table org_counters (
  org_id uuid not null references organisations (id),
  name text not null,
  value integer not null default 0,
  primary key (org_id, name)
);

alter table org_members enable row level security;
alter table org_members force row level security;
create policy organisation_only on org_members using (org_id = current_org_id()) with check (org_id = current_org_id());
alter table client_fields enable row level security;
alter table client_fields force row level security;
create policy organisation_only on client_fields using (org_id = current_org_id()) with check (org_id = current_org_id());
alter table clients enable row level security;
alter table clients force row level security;
create policy organisation_only on clients using (org_id = current_org_id()) with check (org_id = current_org_id());
alter table cases enable row level security;
alter table cases force row level security;
create policy organisation_only on cases using (org_id = current_org_id()) with check (org_id = current_org_id());
alter table org_counters enable row level security;
alter table org_counters force row level security;
create policy organisation_only on org_counters using (org_id = current_org_id()) with check (org_id = current_org_id());

-- No delete on any of them: records are closed, merged or switched off, never removed.
grant select, insert, update on org_members, client_fields, clients, cases, org_counters to csnet_app;
`,
  },
  {
    id: '005_sessions_notes_members',
    sql: /* sql */ `
-- ---------- members can be added by email before they first sign in ----------
-- The first time someone signs in with that email, the membership is linked to their sign-in (subject).
alter table org_members alter column subject drop not null;
alter table org_members add column email text check (email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$');
alter table org_members add column updated_at timestamptz not null default now();
alter table org_members add column version integer not null default 1;
alter table org_members add constraint org_members_subject_or_email check (subject is not null or email is not null);
create unique index org_members_org_email on org_members (org_id, lower(email)) where email is not null;

-- ---------- sessions: contact with a client on a case ----------
create table sessions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  case_id uuid not null,
  started_at timestamptz not null,
  duration_minutes integer not null check (duration_minutes between 0 and 1440),
  contact_method text check (length(contact_method) <= 60),
  status text not null check (status in ('attended', 'did_not_attend', 'cancelled')),
  worker_member_id uuid,
  recorded_by_member_id uuid not null,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, worker_member_id) references org_members (org_id, id),
  foreign key (org_id, recorded_by_member_id) references org_members (org_id, id)
);
alter table cases add constraint cases_org_id_id unique (org_id, id);
alter table sessions add foreign key (org_id, case_id) references cases (org_id, id);
create index sessions_org_case on sessions (org_id, case_id, started_at desc);

-- ---------- case notes: written once, never edited ----------
-- A correction is a new note that points at the one it corrects (corrects_note_id), so the record shows both.
create table case_notes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  case_id uuid not null,
  session_id uuid,
  corrects_note_id uuid,
  author_member_id uuid not null,
  written_at timestamptz not null default now(),
  body text not null check (length(body) between 1 and 20000),
  unique (org_id, id),
  foreign key (org_id, case_id) references cases (org_id, id),
  foreign key (org_id, session_id) references sessions (org_id, id),
  foreign key (org_id, corrects_note_id) references case_notes (org_id, id),
  foreign key (org_id, author_member_id) references org_members (org_id, id)
);
create index case_notes_org_case on case_notes (org_id, case_id, written_at desc);

alter table sessions enable row level security;
alter table sessions force row level security;
create policy organisation_only on sessions using (org_id = current_org_id()) with check (org_id = current_org_id());
alter table case_notes enable row level security;
alter table case_notes force row level security;
create policy organisation_only on case_notes using (org_id = current_org_id()) with check (org_id = current_org_id());

grant select, insert, update on sessions to csnet_app;
-- Notes can only be added and read: the database itself refuses edits and deletes.
grant select, insert on case_notes to csnet_app;
`,
  },
];

export async function migrate(db: Db): Promise<string[]> {
  // Several server instances can start at once (Lambda); a transaction-level advisory lock lets one migrate at a time.
  return db.transaction(async (tx) => {
    await tx.query('select pg_advisory_xact_lock(7316420021)');
    await tx.query(`create table if not exists schema_migrations (id text primary key, applied_at timestamptz not null default now())`);
    const applied = new Set((await tx.query<{ id: string }>('select id from schema_migrations')).map((r) => r.id));
    const ran: string[] = [];
    for (const migration of migrations) {
      if (applied.has(migration.id)) continue;
      if (!/^[0-9]{3}_[a-z0-9_]+$/.test(migration.id)) throw new Error(`Bad migration id ${migration.id}`);
      await runScript(tx, migration.sql);
      await tx.query('insert into schema_migrations (id) values ($1)', [migration.id]);
      ran.push(migration.id);
    }
    return ran;
  });
}

/** Runs a multi-statement script inside the current transaction (the extended query protocol allows one statement per query). */
async function runScript(tx: Sql, script: string): Promise<void> {
  for (const statement of splitStatements(script)) await tx.query(statement);
}

/** Splits SQL on semicolons outside quotes, dollar-quoted bodies and comments. Enough for this file's migrations. */
export function splitStatements(script: string): string[] {
  const out: string[] = [];
  let current = '';
  let i = 0;
  while (i < script.length) {
    const rest = script.slice(i);
    const dollar = /^\$[A-Za-z_]*\$/.exec(rest);
    if (rest.startsWith('--')) {
      const end = script.indexOf('\n', i);
      i = end === -1 ? script.length : end;
      continue;
    }
    if (dollar) {
      const end = script.indexOf(dollar[0], i + dollar[0].length);
      const stop = end === -1 ? script.length : end + dollar[0].length;
      current += script.slice(i, stop);
      i = stop;
      continue;
    }
    if (script[i] === "'") {
      let j = i + 1;
      while (j < script.length && !(script[j] === "'" && script[j + 1] !== "'")) j += script[j] === "'" ? 2 : 1;
      current += script.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (script[i] === ';') {
      if (current.trim()) out.push(current.trim());
      current = '';
      i++;
      continue;
    }
    current += script[i];
    i++;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}
