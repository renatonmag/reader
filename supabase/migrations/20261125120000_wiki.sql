-- F2: one row per wiki. Content lives in a bare git repo on disk at
-- <WIKI_DATA_DIR>/<id>.git; this table holds only metadata.

set search_path to app;

create table app.wiki (
  id             text primary key check (id ~ '^[a-z0-9]{12}$'),
  owner_id       text not null references app."user" (id) on delete cascade,
  name           text not null check (char_length(name) between 1 and 80),
  slug           text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 60),
  template       text not null,
  -- Slugs this wiki had before a rename, so old links redirect (F2.12).
  previous_slugs text[] not null default '{}',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz
);

create unique index wiki_owner_slug_live on app.wiki (owner_id, slug) where deleted_at is null;
create index wiki_owner_updated on app.wiki (owner_id, updated_at desc) where deleted_at is null;

-- Same lockdown as the auth tables: RLS on, no policies, no API-role grants.
alter table app.wiki enable row level security;

do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on app.wiki from %I', r);
    end if;
  end loop;
end $$;
