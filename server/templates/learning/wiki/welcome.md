---
type: guide
sources: []
updated: {{createdDate}}
confidence: high
---
# Welcome to {{wikiName}}

Notes that help you understand and remember what you study, written to teach.

This page is a guide, not knowledge, so it is the one page without sources. Delete it whenever you like.

## How this wiki works

1. **Add a source** in the agent panel: paste a URL, upload a PDF, or paste text. The original is kept in `raw/` and never changed.
2. **The agent writes pages** in `wiki/`, links them to each other with `[[wikilinks]]`, and cites the source for every fact.
3. **The changes land when the run ends.** While the agent works, adding sources and editing pages wait for it.
4. **Ask questions.** Answers come from these pages, with citations, and a good answer can become a page.

## Good first sources

- The syllabus or table of contents of the course or book you're working through.
- The lesson, chapter or video you finished most recently.
- A post that explains a topic you found hard.

## Files you can edit

- `SCHEMA.md` tells the agent what kinds of pages to write and how. Change it if the pages aren't what you want.
- `index.md` lists every page with a one-line summary. The agent keeps it up to date.
- Each agent run is one entry in the wiki's activity log, saying what changed and why.
