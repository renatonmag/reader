-- Wiki storage without git (docs/PRD Wiki Storage Without Git.md).
--
-- Wikis become plain directories, so commit SHAs go away. Existing wikis are
-- dropped, not converted: their git repos on disk can't be read any more.
-- Delete WIKI_DATA_DIR and BLOB_DATA_DIR (./data/wikis, ./data/blobs) too.
-- This migration is not reversible.

set search_path to app;

-- Cascades to app.source.
delete from app.wiki;

-- One row per change to a wiki: the activity log. Replaces commit messages
-- and their trailers.
create table app.wiki_activity (
  id        text primary key check (id ~ '^[a-z0-9]{12}$'),
  wiki_id   text not null references app.wiki (id) on delete cascade,
  at        timestamptz not null default now(),
  kind      text not null check (kind in (
              'wiki.created', 'wiki.renamed', 'wiki.deleted', 'wiki.restored',
              'source.added', 'run.applied', 'run.discarded', 'page.edited')),
  actor     text not null check (actor in ('owner', 'ingest', 'agent', 'system')),
  title     text not null check (char_length(title) between 1 and 200),
  details   jsonb not null default '{}',
  -- [{ "path": "wiki/x.md", "op": "add" | "update" | "delete" }]
  files     jsonb not null default '[]'
);

create index wiki_activity_wiki_at on app.wiki_activity (wiki_id, at desc, id desc);

-- One writer per wiki at a time (an ingest, an agent run, an edit save). A
-- lease: the holder renews expires_at while it works; an expired row can be
-- taken over.
create table app.wiki_lock (
  wiki_id      text primary key references app.wiki (id) on delete cascade,
  holder_kind  text not null check (holder_kind in ('ingest', 'run', 'edit')),
  holder_id    text not null,
  acquired_at  timestamptz not null default now(),
  expires_at   timestamptz not null
);

alter table app.source drop column commit_sha;
-- Nullable: the boot sweep can re-create a row before it finds its change.
alter table app.source add column change_id text references app.wiki_activity (id) on delete set null;

-- Same lockdown as the other app tables: RLS on, no policies, no API-role grants.
alter table app.wiki_activity enable row level security;
alter table app.wiki_lock enable row level security;

do $$
declare r text;
declare t text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      foreach t in array array['wiki_activity', 'wiki_lock'] loop
        execute format('revoke all on app.%I from %I', t, r);
      end loop;
    end if;
  end loop;
end $$;
