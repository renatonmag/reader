-- F3: one row per source. The source markdown and the manifest live in the
-- wiki's git repo (raw/<slug>.md, raw/sources.json); the original HTML and
-- images live in the blob store. This table is an index for listing, dedup and
-- the agent run's input, and can be rebuilt from the manifest.

set search_path to app;

create table app.source (
  id             text primary key check (id ~ '^[a-z0-9]{12}$'),
  wiki_id        text not null references app.wiki (id) on delete cascade,
  kind           text not null check (kind in ('url', 'pdf', 'text')),
  path           text not null check (path ~ '^raw/[a-z0-9]+(-[a-z0-9]+)*\.md$'),
  -- Blob file name of the original (<sha256>.<ext>); null for pasted text (F5).
  original       text check (original ~ '^[0-9a-f]{64}\.[a-z0-9]+$'),
  title          text not null,
  site_name      text,
  url            text,
  canonical_url  text,
  word_count     integer not null,
  image_count    integer not null default 0,
  instruction    text check (char_length(instruction) <= 500),
  snapshot_of    text references app.source (id),
  commit_sha     text not null,
  created_at     timestamptz not null default now()
);

create unique index source_wiki_path on app.source (wiki_id, path);
create index source_wiki_canonical on app.source (wiki_id, canonical_url) where canonical_url is not null;
create index source_wiki_url on app.source (wiki_id, url) where url is not null;
create index source_wiki_created on app.source (wiki_id, created_at desc);

-- Same lockdown as the other app tables: RLS on, no policies, no API-role grants.
alter table app.source enable row level security;

do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on app.source from %I', r);
    end if;
  end loop;
end $$;
