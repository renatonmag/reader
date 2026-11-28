# PRD: LLM Wiki Agent

Nov 23, 2026 · @Renato Magalhães

## Overview

LLM Wiki Agent (working name) is a hosted app where an AI agent turns a person's sources into a living, interlinked markdown wiki, and keeps it current. It does for knowledge bases what Replit does for software: the workspace, the editor and the agent in one browser tab, with nothing to install.

**Problem.** People collect articles, PDFs, transcripts and notes faster than they can organize them. Chat-with-your-docs (RAG) tools re-derive answers from raw files on every question, so nothing compounds. Manual wikis compound, but they rot because the upkeep (summarizing, cross-linking, fixing contradictions) is tedious.

**Approach.** We productize Andrej Karpathy's [LLM Wiki pattern](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) (April 2026). The user supplies sources and questions. The agent does the bookkeeping: it compiles each source into wiki pages once, at ingest time, then answers from the compiled wiki and periodically health-checks it.

**Replit analogy.**

| Replit | LLM Wiki Agent |
| --- | --- |
| Repl (container with code) | Wiki workspace (a folder of markdown) |
| Code editor | Wiki reader/editor with links, backlinks, graph |
| Replit Agent | Wiki agent: ingest, query, lint |
| Snapshots and rollback | Not yet: every agent run is one entry in the activity log (history and revert are deferred) |
| Deployments | Publish as a site; expose as an MCP server |

Unlike Replit, the agent never runs user code, builds or installs. It gets a read-only shell for file discovery inside a sandbox with no network, which is far smaller and cheaper than Replit's per-project containers.

## Goals and non-goals

V1 succeeds if a single user can go from a pile of sources to a wiki they trust and return to, without touching a file.

**Goals (v1)**

1. Turn a URL, PDF or pasted text into well-structured, cross-linked wiki pages in under 2 minutes.
2. Make every agent change visible: each run is one activity-log entry listing the pages it touched. (Review before it lands and revert were dropped for now; see [Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md).)
3. Ground every claim in a cited source, so users can trust the wiki.
4. Answer questions from the wiki, and let good answers become pages.
5. Keep users unlocked: the wiki exports as plain markdown, compatible with Obsidian.
6. Keep total running cost (model plus hosting) under about $20/month for personal use.

**Non-goals (v1)**

- Running user code, builds or package installs; the shell is for file discovery only.
- Real-time multiplayer editing (single owner per wiki; read-only sharing is fine).
- Native mobile apps (responsive web only).
- Self-hosted or on-prem deployment.
- General chat assistant features unrelated to the wiki.

## Target users

The beachhead is individual knowledge workers who already read heavily and use AI daily. Teams come in v2.

| Persona | Who | Job to be done | Typical sources |
| --- | --- | --- | --- |
| The researcher | PhD student, analyst, journalist | "Build a map of this field I can cite from." | Papers (PDF), articles, interviews |
| The learner | Self-taught engineer, student | "Help me actually retain what I read and watch." | YouTube, blog posts, course notes |
| The founder / PM | Early-stage operator | "Keep a living brief on my market and competitors." | Competitor sites, reports, call notes |
| The AI power user | Uses Claude Code, Cursor, Obsidian | "Give my agents durable context about my projects." | Repos' docs, notes, specs |

The AI power user is the likeliest early adopter: they know the LLM-wiki pattern already and will pay to skip the setup.

## Core concepts

A wiki is a folder of markdown files with a fixed layout, and the agent works on it through three operations.

**Workspace layout (one per wiki)**

| Path | Contents | Who writes it |
| --- | --- | --- |
| `raw/` | Sources converted to markdown (immutable), plus `raw/sources.json`, a manifest of `{id, hash, url, title}`; original files (PDFs, images, attachments) live in R2 by content hash, not in the wiki folder | Ingest pipeline only |
| `wiki/` | Topic, entity and concept pages with `[[wikilinks]]` | Agent; user can edit |
| `index.md` | Table of contents: every page with a one-line summary | Agent |
| `SCHEMA.md` | Steering file: page types, naming, tone, citation rules | User, starting from a template |

There is no `log.md`: the activity log is a Postgres table (`app.wiki_activity`), one row per change, recording what changed and why and which files it touched.

**Page conventions.** Each page has YAML front matter (`type`, `sources`, `updated`, `confidence`), a summary paragraph, a body, and a Sources list. Every factual sentence links to a file in `raw/`.

**Operations**

- **Ingest.** Read one new source, extract entities, concepts, facts and contradictions, then create or update pages and `index.md`, and write the run's summary.
- **Query.** Answer a question from the wiki (reading `index.md` first, then relevant pages) with citations. The user can file the answer as a new page.
- **Lint.** Health-check the wiki: broken links, orphan pages, duplicates, stale or contradictory claims, missing pages for frequently mentioned entities. Output is a list of proposed fixes.

**Run.** Every operation is a *run*. A run holds the wiki's lease (no other edits while it works), writes into a run stage, and when it ends its changes are applied as one change, without review. A failed or cancelled run changes nothing.

## User stories and key flows

The core loop is: add a source, watch pages appear, read them.

**Create a wiki**

1. User clicks New wiki, names it, and picks a template (Research topic, Learning notes, Market brief, Project context, Blank).
2. The template seeds `SCHEMA.md`, an empty `index.md` and a welcome page.
3. User lands in the workspace: page tree left, reader center, agent panel right.

**Ingest a source**

1. User pastes a URL, uploads a PDF, or pastes text into the agent panel; optional instruction ("focus on pricing").
2. The pipeline converts it to markdown and stores it in `raw/`.
3. The agent run starts; the panel streams its plan and each page as it is written.
4. When the run ends, its changes land in one step, and the activity log lists the pages created, updated and deleted.
5. The user reads the new pages and can edit them (F9).

**Ask a question**

1. User asks in the agent panel.
2. The agent answers with inline citations to wiki pages and raw sources.
3. User can click Save as page, which runs a small ingest-style run.

**Lint**

1. User clicks Health check, or it runs weekly on a schedule.
2. The agent returns a checklist of issues with proposed fixes, each one a changeset the user can apply.

**Export and connect**

1. Download the wiki as a zip (Obsidian-compatible vault).
2. Copy an MCP endpoint URL so Claude, Cursor or other agents can read the wiki (v1.1).

## Functional requirements

P0 ships in the MVP, P1 in v1 public launch, P2 later.

| ID | Requirement | Priority |
| --- | --- | --- |
| F1 | Single-user login (one password or passkey; no sign-up flow) | P0 |
| F2 | Create, rename, delete a wiki; choose a template | P0 |
| F3 | Ingest from URL (HTML to markdown, images saved locally) | P0 |
| F4 | Ingest from PDF upload (text extraction; up to 50 MB / 300 pages) | P0 |
| F5 | Ingest from pasted text | P0 |
| F6 | Agent ingest run with live streaming of plan and page writes ([PRD](./PRD%20F6%20Agent%20Ingest%20Run.md)) | P0 |
| ~~F7~~ | ~~Changeset review~~. Dropped: run changes apply without review ([Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md)) | — |
| F8 | Wiki reader: rendered markdown, `[[wikilinks]]`, backlinks, page tree, search | P0 |
| F9 | Manual page editing (Milkdown WYSIWYG markdown editor; saves plain markdown) | P0 |
| F10 | Query with citations; Save answer as page | P0 |
| F11 | Every claim links to a `raw/` source; click opens the source at the passage | P0 |
| F12 | Export wiki as zip (Obsidian-compatible) | P0 |
| ~~F13~~ | ~~Version history and revert~~. Dropped for now ([Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md)) | — |
| F14 | Lint / health check, manual and weekly scheduled | P1 |
| F15 | Editable `SCHEMA.md` with templates | P1 |
| F16 | Ingest YouTube transcripts, DOCX, EPUB | P1 |
| F17 | Browser extension: clip current page into a wiki | P1 |
| F18 | Graph view of pages and links | P1 |
| F19 | Read-only public link for a wiki | P1 |
| F20 | MCP server endpoint per wiki (read and query tools) | P1 |
| F21 | Usage and cost meter per wiki | P1 |
| F22 | Team workspaces, roles, comments | P2 |
| F23 | Connectors: Google Drive, Notion, Readwise, RSS auto-ingest | P2 |
| F24 | Publish wiki as a custom-domain site | P2 |
| F25 | Import an existing Obsidian vault | P2 |

## Agent design

The agent runs on the Claude Agent SDK. It explores the wiki with a read-only shell (`ls`, `rg`, `find`, `cat`) inside a sandbox, and it can change the wiki only through custom tools that run outside that sandbox.

**SDK configuration**

- Auth: the owner's Claude subscription, through a `claude setup-token` token in `CLAUDE_CODE_OAUTH_TOKEN`, with `ANTHROPIC_API_KEY` as the fallback. The model proxy on the host holds the credential, and it never enters the sandbox. This works only while the app has one user; see [F6](./PRD%20F6%20Agent%20Ingest%20Run.md), *Auth*.
- **First version (F6):** the SDK runs in a Docker container per run, with Claude Code's built-in tools (`Read`, `Write`, `Edit`, `Glob`, `Grep`, `Bash`) working on a copy of the wiki. When the run ends, the host keeps only the changes to `wiki/` and `index.md` and applies them as one change. The custom `wiki` tools, write-time checks and the Bash rules below are later hardening (F6.24). See [F6](./PRD%20F6%20Agent%20Ingest%20Run.md), *The sandbox*.
- `permissionMode: "dontAsk"`: anything not allowed is denied, never prompted.
- `allowedTools`: `mcp__wiki__*`, `Read`, `Glob`, `Grep`, plus scoped Bash rules for discovery: `Bash(ls *)`, `Bash(tree *)`, `Bash(find *)`, `Bash(rg *)`, `Bash(grep *)`, `Bash(cat *)`, `Bash(head *)`, `Bash(tail *)`, `Bash(wc *)`. The sandbox gets the wiki folder mounted read-only (see Wiki storage).
- `disallowedTools`: `Write`, `Edit`, `NotebookEdit`, `WebFetch`, `WebSearch`, `Agent`, plus Bash deny patterns for writes, network and interpreters, such as `Bash(rm *)`, `Bash(curl *)`, `Bash(python *)`, `Bash(node *)`, `Bash(find * -exec *)`, `Bash(find * -delete*)`.
- `settingSources: []`, so no settings file inside a workspace can change permissions.
- A `PreToolUse` hook re-validates every Bash command (see Bash policy) and every wiki write.
- The SDK process runs inside the sandbox described in Security; the wiki tools server runs outside it.

**Custom tools (MCP server `wiki`)**

| Tool | Does | Guardrails |
| --- | --- | --- |
| `list_pages` | Returns page tree with summaries | Read-only |
| `read_page(slug)` | Returns page markdown | Read-only |
| `read_source(id, range?)` | Returns a `raw/` source or a slice of it | Read-only |
| `search(query)` | BM25 search over pages and sources | Read-only |
| `write_page(slug, markdown)` | Creates or replaces a page in the run stage | `.md` only; slug regex; 200 KB cap; front matter and Sources list required |
| `edit_page(slug, old, new)` | Targeted string replace | Same as above |
| `update_index(entries)` | Rewrites `index.md` | Schema-validated |
| `set_run_summary(summary)` | Sets the run's activity-log title: what changed and why | Plain text; size cap; one per run (last call wins) |
| `propose_fix(issue, changeset)` | Lint output | Never auto-applied |

**Bash policy.** Bash is for discovery only. `rg` and `find` let the agent locate related pages and passages in one call instead of reading `index.md` and many pages, which cuts tokens and tool calls on large wikis. Permission rules match commands as written and can be sidestepped (for example `/bin/rm`), so they are a filter; the sandbox is the boundary.

| Layer | Enforces |
| --- | --- |
| Allow and deny rules | Only the discovery commands above; writes, network tools, interpreters and package managers denied |
| `PreToolUse` hook | Every pipeline segment starts with an allowlisted binary; rejects `>`, `>>`, `$(`, backticks, `;`, `&&`, `sh -c`, `eval`, `xargs` |
| Sandbox | Workspace mounted read-only; no network interface; non-root; empty environment, so no API keys; `/tmp` scratch with `noexec` |
| Limits | 10 s timeout per command; 64 KB output cap (truncated, with a note to the agent); 2 CPUs, 1 GB memory, 100 processes per run |

**Run lifecycle.** A worker takes the wiki's lease as a run (adding sources, editing and deleting the wiki return `409 run_active` until it ends), opens a run stage, mounts the live wiki folder read-only for the sandbox (it can't change while the run holds the lease), and starts the SDK session with the operation prompt plus `SCHEMA.md` and `index.md`. Write tools change files in the stage only, checked against the agent's rules on every call. When the run ends, the worker applies the stage as one change, with the run summary as its activity-log title, and streams events to the client throughout. A failed or cancelled run discards its stage and logs `run.discarded`. Runs cap at 40 tool calls and a per-run token budget. Details: [Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md).

The sandbox snapshot is taken at run start, so pages written during the run are visible to the agent through `read_page` and `search` (which read through the stage), not through Bash.

**Model routing**

| Step | Model tier | Why |
| --- | --- | --- |
| Source conversion cleanup, chunk extraction | Small (Haiku class) | High volume, simple |
| Ingest synthesis, page writing | Mid (Sonnet class) | Quality of prose and linking |
| Query answers | Mid, small for short lookups | Latency matters |
| Lint passes | Mid via Batch API | Not interactive; 50% cheaper |

**Cost levers.** Prompt caching on the system prompt, `SCHEMA.md` and `index.md` (sent on every call); Batch API for lint; long sources processed chunk by chunk with only relevant pages loaded.

## System architecture

A thin web app and API in front of a job queue; the agent worker is the only component that calls the model, and its shell runs in a sandbox with no network and no write access.

&#91;embedded content: system architecture · 10 components\]

The API never runs the agent inline: it enqueues a run, the worker executes it and applies its changes to wiki storage, and events stream back to the browser over SSE.

**Tech stack**

| Layer | Choice | Why |
| --- | --- | --- |
| Frontend | Nuxt 4 (Vue 3), markdown-it or Nuxt Content with a wikilink plugin, Milkdown for editing (WYSIWYG markdown on ProseMirror, with a wikilink plugin) | Fast to build; strong markdown ecosystem |
| API | Nuxt server routes on Nitro (TypeScript); SSE for run events | One language end to end |
| Database | Postgres (Supabase or Neon) with row-level security | Auth, metadata, run state |
| Queue | Postgres-backed queue (pg-boss) for MVP; managed queue later | No extra infra at first |
| Agent worker | Separate Node process running the Claude Agent SDK (TypeScript) in a hardened container or sandbox-runtime, on one small VPS; never inside Nitro request handlers | Sandboxed Bash needs a host where you control containers |
| Wiki storage | A plain folder per wiki on a volume (markdown only), activity log and lease in Postgres; original source files and images in R2 by content hash | Simple to read, back up and zip; no history needed yet; R2 has no egress fees |
| Ingest | Readability-style HTML extraction, a PDF-to-markdown converter, transcript fetcher | Clean markdown in `raw/` |
| Search | BM25 (SQLite FTS or Postgres full-text) per wiki; embeddings in v2 | Enough under \~2,000 pages |
| Observability | Structured run logs, token and cost per run, error tracking | Cost control and debugging |

**Wiki storage**

Each wiki is a plain folder of markdown at `<WIKI_DATA_DIR>/<id>/`. The design is in [Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md); in short:

| Rule | Why |
| --- | --- |
| Only markdown and the `raw/sources.json` manifest go in the wiki folder; PDFs, images and other originals go to R2 by content hash | The folder stays small and plain text |
| Every write goes through one `change()`: rules, then a journal, then the files, then one activity row | A multi-file change is all-or-nothing, and a crash mid-change is finished at boot |
| One writer per wiki at a time, through a lease in Postgres | No merges: an ingest, a run or an edit has the wiki to itself |
| No history | Not needed yet; the activity log says what changed, not what it was before |

Export (F12) assembles the zip from the wiki folder plus the originals fetched from R2, so the vault stays complete.

## Security, safety and trust

The worst a misbehaving or prompt-injected agent can do is write bad pages under `wiki/` and `index.md`. It can't touch sources or `SCHEMA.md`, and with no review or history those pages stay until someone fixes them (see Risks).

| Threat | Mitigation |
| --- | --- |
| Agent runs harmful shell commands | Bash limited to read-only discovery commands by rules and a hook; commands run in the sandbox with the workspace read-only, no network, non-root, and resource limits (see Agent design) |
| Writes outside the wiki | Bash sees the workspace read-only, so all writes go through custom tools that accept slugs, not paths; hook rejects anything outside `wiki/` and `index.md` |
| Prompt injection in a source ("ignore instructions...") | Sources wrapped as untrusted data in the prompt; no network tool for the agent; agent writes limited to `wiki/` and `index.md` by the storage rules |
| Data exfiltration via fetch | No fetch tool, and the sandbox has no network, so \`curl\` or a script inside Bash cannot reach out. Only the ingest pipeline fetches, and only URLs you submitted |
| XSS through agent-written markdown | Render with raw HTML disabled; sanitize with DOMPurify; block `javascript:` and `data:` links |
| Hallucinated facts | Citation required per claim; lint flags uncited sentences; pages carry a `confidence` field |
| Cross-tenant access | Each run mounts only its own wiki; storage keys scoped per user; row-level security in Postgres |
| Secrets in the worker | Credentials stay outside the sandbox: the model proxy adds the API credential and the wiki tools server holds the storage token; Bash runs with an empty environment |
| Abuse (spam wikis, copyrighted dumps) | Rate limits per account; public links require verified email; DMCA takedown flow |

**Sandbox setup.** Run the agent worker in a hardened container (`--cap-drop ALL`, `--read-only`, `--network none`, `--user 1000:1000`, `--pids-limit 100`, `--memory 2g`, workspace mounted `:ro`) or under Anthropic's [sandbox-runtime](https://github.com/anthropics/sandbox-runtime) (bubblewrap on Linux). Model traffic leaves through a proxy on a mounted Unix socket, set as `ANTHROPIC_BASE_URL`; the proxy adds your credential, so no key or token lives inside the sandbox. The wiki MCP server runs outside the sandbox, holds write access to storage, and is reached over a socket too. Following Anthropic's [secure deployment guide](https://code.claude.com/docs/en/agent-sdk/secure-deployment), this is enough for a single-user app with your own sources; move to gVisor or Firecracker if you ever host other people's wikis.

**Privacy.** Sources and wikis are private by default. We never train on user content, and we use model providers' zero-retention options where available. Users can delete a wiki and all its sources permanently.

## Non-functional requirements

Targets for your own daily use; the security targets apply even with one user.

| Area | Target |
| --- | --- |
| Ingest latency | First page streamed within 15 s; a 5,000-word article fully ingested in under 2 min (p50) |
| Large sources | 300-page PDF ingested in under 15 min, in the background, with progress shown |
| Query latency | First token under 3 s (p50) |
| Reader performance | Page render under 200 ms for wikis up to 2,000 pages |
| Model cost | Under $0.10 per 5,000-word source ingested; under $0.02 per query (p50) |
| Infra cost | Under $5/month excluding model spend |
| Availability | Best effort; agent runs retry after provider outages |
| Durability | Every change journaled and applied all-or-nothing, plus nightly backup of the wiki folder and Postgres; source originals in R2 by content hash |
| Storage size | Wiki folder holds only markdown and the manifest (binaries excluded) |
| Scale | One user, up to 20 wikis, one agent run at a time |
| Accessibility | WCAG 2.1 AA for reader and review screens |
| Browsers | Latest Chrome, Safari, Firefox, Edge; responsive down to 375 px wide |

## Success criteria

You are the only user, so success means a wiki you trust and keep using.

| Check | How to measure | Target |
| --- | --- | --- |
| Changeset acceptance | Share of agent changes you accept without rewriting | 80% |
| Citation coverage | Factual sentences with a source link (sampled by lint) | 95% |
| Ingest time | 5,000-word article, end to end | Under 2 min |
| Cost per source | Tokens times price, logged per run | Under $0.10 |
| Habit | Days per week you add a source or ask a question | 4+ |

Acceptance rate is the main quality signal: if you find yourself rewriting most pages, fix the schema and prompts before adding features.

## Running cost

Running it for yourself should cost about $15 a month, mostly model spend.

| Item | Assumption | Monthly cost |
| --- | --- | --- |
| Model: ingest | 60 sources at $0.10 each | \~$6 |
| Model: queries | 200 queries at $0.02 each | \~$4 |
| Model: lint | Weekly, through the Batch API | \~$1 |
| Hosting | One small VPS or scale-to-zero container, plus R2 storage | \~$5 |
| **Total** |  | **\~$16** |

These use the cost targets in Non-functional requirements. Check them against real token logs after the first few weeks, and set a monthly spend cap on your API key.

## Build plan

Building solo for personal use: the core loop works in about 4 weeks and a daily-driver version by week 12. No beta, launch or billing work is planned.

**Solo simplifications**

- One user: a single password or passkey, no sign-up, no multi-tenant isolation beyond one storage bucket.
- One deploy target: a small VPS or one scale-to-zero container running API and worker together.
- No rate limits, abuse handling, public links or pricing until you decide to open it to others.

&#91;embedded content: solo build plan · 4 phases, 3 gates\]

Move to the next phase when the gate below its left edge holds; the gates are about your own use, not other users.

## Risks and open questions

The biggest risk is trust: if users stop reading diffs and the wiki drifts from its sources, the product loses its reason to exist.

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Hallucinated or subtly wrong pages | High | High | Mandatory citations, lint for uncited claims, review UI, confidence field |
| A bad run can't be undone (no review, no history) | Medium | High | Agent can't touch sources or the schema; activity log shows what each run touched; P2 "undo last run" if it bites |
| Model cost exceeds your budget | Medium | High | Caching, routing, Batch lint, monthly spend cap |
| Wiki quality degrades past \~500 pages | Medium | Medium | Index summaries, hierarchical index, search tool, page merge in lint |
| Big players ship the same pattern (Notion, Obsidian, Google, Taskade) | High | Medium | Win on review UX, citations, MCP access and openness (plain markdown export) |
| Copyright exposure from ingested content | Low | Medium | Private by default; public links reviewed; takedown flow |

**Open questions**

- [x] Store wikis as real git repos per wiki, or as versioned rows in Postgres with a git-compatible export? **Decided (Nov 26, 2026): real git repos. Reversed (Nov 27, 2026): plain folders, no history**, see [Wiki Storage Without Git](./PRD%20Wiki%20Storage%20Without%20Git.md).
- [x] Is review-before-merge always on? **Decided (Nov 27, 2026): no review**; run changes apply when the run ends.
- [ ] Do you need non-English wikis (templates and lint rules are English-first)?
