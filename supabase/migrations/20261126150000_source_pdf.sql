-- F4: PDF sources. The page count is shown in the source list and card
-- without reading git; the original's blob name (its SHA-256) is the
-- duplicate check for uploads, like canonical_url is for URLs.

set search_path to app;

alter table app.source add column page_count integer check (page_count > 0);

create index source_wiki_original on app.source (wiki_id, original) where original is not null;
