-- F6: agent ingest runs (docs/PRD F6 Agent Ingest Run.md, *Data model*).
--
-- A run is a queued job: the worker claims the oldest queued run, takes the
-- wiki's lease, runs the agent on a copy of the wiki, and applies the result
-- as one run.applied change. Events are what the run card shows, numbered
-- per run so the SSE route can resume from Last-Event-ID.

set search_path to app;

create table app.agent_run (
  id                 text primary key check (id ~ '^[a-z0-9]{12}$'),
  wiki_id            text not null references app.wiki (id) on delete cascade,
  operation          text not null check (operation in ('ingest')),
  source_id          text references app.source (id) on delete set null,
  source_hash        text check (source_hash ~ '^[0-9a-f]{64}$'),
  instruction        text check (char_length(instruction) <= 500),
  retry_of           text references app.agent_run (id) on delete set null,
  status             text not null default 'queued'
                     check (status in ('queued', 'running', 'applied', 'discarded', 'failed', 'cancelled')),
  reason             text,
  summary            text,
  warnings           jsonb not null default '[]',
  files              jsonb not null default '[]',
  change_id          text references app.wiki_activity (id) on delete set null,
  model              text,
  auth               text check (auth in ('subscription', 'api_key')),
  image              text,
  runtime            text check (runtime in ('sdk', 'fake')),
  turns              integer not null default 0,
  cost_usd_estimate  numeric(10, 4),
  tool_calls         integer not null default 0,
  input_tokens       integer not null default 0,
  output_tokens      integer not null default 0,
  cache_read_tokens  integer not null default 0,
  cache_write_tokens integer not null default 0,
  cancel_requested   boolean not null default false,
  created_at         timestamptz not null default now(),
  started_at         timestamptz,
  ended_at           timestamptz
);

create index agent_run_queue on app.agent_run (created_at) where status = 'queued';
create index agent_run_wiki on app.agent_run (wiki_id, created_at desc);
create index agent_run_source on app.agent_run (source_id, created_at desc);
-- Concurrency 1: at most one running run in total.
create unique index agent_run_one_running on app.agent_run ((true)) where status = 'running';

create table app.agent_run_event (
  run_id  text not null references app.agent_run (id) on delete cascade,
  seq     integer not null check (seq > 0),
  at      timestamptz not null default now(),
  type    text not null,
  data    jsonb not null default '{}',
  primary key (run_id, seq)
);

-- A worker started with `npm run agent:worker` beats here, so the web
-- process can tell whether anything will pick a queued run up.
create table app.agent_worker (
  id       text primary key,
  mode     text not null check (mode in ('inline', 'separate')),
  pid      integer not null,
  beat_at  timestamptz not null default now()
);

alter table app.source
  add column ingested_hash   text check (ingested_hash ~ '^[0-9a-f]{64}$'),
  add column ingested_run_id text references app.agent_run (id) on delete set null;

-- URL and PDF sources get a content hash too (F3 and F4 set it from now on),
-- so every run can record what it read. The hash is of the markdown file as
-- written; sources are immutable, so it never changes.
-- (Backfilled by the app at boot from the files: Postgres can't read them.)

alter table app.agent_run enable row level security;
alter table app.agent_run_event enable row level security;
alter table app.agent_worker enable row level security;

do $$
declare r text;
declare t text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      foreach t in array array['agent_run', 'agent_run_event', 'agent_worker'] loop
        execute format('revoke all on app.%I from %I', t, r);
      end loop;
    end if;
  end loop;
end $$;
