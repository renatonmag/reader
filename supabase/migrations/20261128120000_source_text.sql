-- F5: pasted-text sources, edited in place (docs/PRD F5 Pasted Text Ingest.md,
-- docs/PRD Wiki Storage Without Git.md S.14–S.15).

set search_path to app;

-- A text source's body hash (for the same-text notice), its save revision
-- (for the two-tab conflict check), and when it was last saved.
alter table app.source
  add column content_hash text check (content_hash ~ '^[0-9a-f]{64}$'),
  add column revision integer not null default 1 check (revision > 0),
  add column updated_at timestamptz;

create index source_wiki_content_hash on app.source (wiki_id, content_hash) where content_hash is not null;

-- Saves of a text source are logged as source.edited (merged per editing
-- session); deleting one is source.deleted.
alter table app.wiki_activity drop constraint wiki_activity_kind_check;
alter table app.wiki_activity add constraint wiki_activity_kind_check check (kind in (
  'wiki.created', 'wiki.renamed', 'wiki.deleted', 'wiki.restored',
  'source.added', 'source.edited', 'source.deleted',
  'run.applied', 'run.discarded', 'page.edited'));
