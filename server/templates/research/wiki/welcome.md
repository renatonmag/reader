---
type: guide
sources: []
updated: {{createdDate}}
confidence: high
---
# Welcome to {{wikiName}}

A map of a research field you can cite from: papers, people, claims, and the questions still open.

This page is a guide, not knowledge, so it is the one page without sources. Delete it whenever you like.

## How this wiki works

1. **Add a source** in the agent panel: paste a URL, upload a PDF, or paste text. The original is kept in `raw/` and never changed.
2. **The agent writes pages** in `wiki/`, links them to each other with `[[wikilinks]]`, and cites the source for every fact.
3. **The changes land when the run ends.** While the agent works, adding sources and editing pages wait for it.
4. **Ask questions.** Answers come from these pages, with citations, and a good answer can become a page.

## Good first sources

- A survey or review paper: it gives the agent the field's structure in one pass.
- Two or three papers you rely on most.
- An interview or talk with someone central to the field.

## Files you can edit

- `SCHEMA.md` tells the agent what kinds of pages to write and how. Change it if the pages aren't what you want.
- `index.md` lists every page with a one-line summary. The agent keeps it up to date.
- Each agent run is one entry in the wiki's activity log, saying what changed and why.
