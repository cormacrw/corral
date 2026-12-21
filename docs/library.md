# Library: the living documentation store (D38)

Library is the app that keeps Corral's knowledge current. Integrations bring raw information into **staging**; an agent, the **librarian**, turns it into a store of **pages** and keeps them up to date; every agent reads the pages through the Corral MCP (D37); and every read is **logged**, so the librarian can see what readers look for and reorganise. It's the "central documentation store" D34 planned, and a module of the web app, **Library**, where people read it too.

```
GitHub PRs ─┐                       ┌──────────── librarian turns (Stable agent capability, role pm) ──┐
branch head ┴─▶ sources ─▶ staged items ─▶ librarian ─▶ pages (+ revisions) ─▶ library.read ─▶ every agent
                 (sync)    library.items    library.curate        library.pages        │          (D37)
                                                                                       └─▶ query log ─▶ librarian
```

## Sources and staging

Library automatically adds pull requests and code for every Factory project with a repository, including paused projects. It reads Factory's projects on startup, every 15 seconds and before each sync. Registration needs no runner. A change to the project's default branch resets the sources' cursors so the librarian gets a fresh code survey.

Use **Add source** for repositories outside Factory. It checks the repository through a runner. Removing a source leaves the other sources and pages in place and turns off automatic setup for that repository. **Add source** restores missing sources and turns automatic setup back on.

A **source** is one kind of information from one repository. A source kind is a module with one function, `sync(context, cursor) → { items, cursor }`; adding Slack or Jira later means adding a module and registering it. Two kinds exist:

| Kind | What it stages | Cursor |
|---|---|---|
| `github_prs` | Each pull request (open, merged or closed) as one item, keyed by its number; its title, body, state, author, branches, merge time and changed files. A PR whose content changed is staged again. | The newest `updated_at` seen |
| `code` | The default branch moving: a `code_snapshot` the first time (the librarian surveys the repository), then a `code_change` per move, with the commits and changed files between the two heads | The head SHA |

- **GitHub through the runner.** Library never holds a GitHub credential (D8). It asks a runner for each read with a `github` job of the agent capability (`gh api -X GET`, read-only).
- **Staging** (`library.items`) is idempotent: an item is keyed by its source and external id, and a content hash says whether it changed. A changed item goes back to `pending`.
- **Sync** runs every `CORRAL_LIBRARY_SYNC_MINUTES` (default 15) and on **Sync now**. The first sync waits for a runner that can read GitHub. Setting the interval to 0 disables scheduled reads but keeps project discovery running. After a sync, pending items start a librarian turn if none is running.

## The librarian

An agent turn on Stable's runners, through the agent capability registered for app `library` (D36), on a runner taking `pm`. Its workspace is a read-only checkout of the source's repository at its default branch, so it reads the code itself; nothing of the code is copied into tables. One turn runs at a time.

In **Stable → Agents**, choose the librarian's provider and model or pause it. The next turn uses the saved settings: Library reads them last, in the transaction that records the turn as running and under the agent's row lock, so an edit saved while a turn is being prepared still applies to it. An unset or unavailable model uses the CLI default. Pausing lets a running turn finish and leaves source syncing and staging active. After resume the next sweep (within 15 seconds) checks pending work, even when scheduled sync is off.

Library seeds one librarian (Sage) on first startup or upgrade, using its own `CORRAL_LIBRARY_RUNTIME` if set, otherwise the default agent runtime. Later changes to the environment do not override saved settings. Factory never assigns board tasks to this role.

Its tools are `library.read` and `library.curate`:

| Tool | |
|---|---|
| `library_staged` | Pending items, oldest first |
| `library_mark` | Marks items `absorbed` or `discarded`, with a note |
| `library_write_page` | Creates or replaces a page: path, title, summary, and sections, each with a status and the items it came from |
| `library_move_page`, `library_delete_page` | Reorganise |
| `library_query_log` | What readers searched for and read, searches that found nothing, pages never read |
| `library_search`, `library_read`, `library_list` | As every reader has them |

It has full say over how pages are organised: paths, splits, merges, what a page covers.

### Fact and work in progress

Every **section** of a page has a status:

| Status | Means | From |
|---|---|---|
| `established` | What the code on the default branch does | The code, merged PRs |
| `in_progress` | Being built: not on the default branch yet | Open PRs |
| `proposed` | Discussed or planned, not started | Later sources (Slack, Jira) |
| `superseded` | No longer true; kept while readers may look for it | A later change |

When a PR merges, the librarian moves what it described from `in_progress` to `established`; a PR closed unmerged takes its sections out or marks them `superseded`. Each section names the staged items it came from.

## Projects and the top level

The Library is split by **project**. Each repository it reads is a project (`library.projects`), keyed by the repository's name (`corral`; `owner-name` when two repositories share a name), and nearly every page belongs to one. A few pages are **top-level** (no project): only what spans projects, such as how they relate, shared conventions or a glossary. A page is addressed by its project and its path within it; the same path can exist in each project.

- Factory projects sharing a GitHub repository share one Library project and one set of sources. The oldest Factory project supplies the branch. When a Factory project changes repositories or is deleted, Library keeps the previous repository's sources and pages.
- Within a project, pages form a hierarchy by path: folders and sub-folders to any depth (`architecture/runner/worktrees`), and a folder can have its own page at its path (`architecture`) introducing what's under it.
- The librarian works on one repository's items per turn, and its pages go in that repository's project unless it names another, or null for the top level.
- `library_search` takes an optional project: that project's pages and the top level. Every hit names its project. `library_list` without a project lists the projects and the top-level pages; with one, that project's pages.
- Migration 0074 made a project for each repository already read, and filed existing pages under it when there was only one.

## Pages

`library.pages` holds the current version: a project (or none), a path within it (`architecture/runner-network`), title, summary and sections. Every write adds a row to `library.page_revisions` with the turn that wrote it and why. Search is Postgres full text over title, summary and sections, ranked, behind `library_search`; how it ranks can change without readers noticing.

## Readers and the query log

`library.read` (`library_search`, `library_read`, `library_list`, `library_feedback`) is given to Factory's developers, designers and reviewers (D37) and can be granted to agents outside Corral in Settings → MCP. Juno gets every toolset. Every call is logged in `library.queries` through `@corral/app-tools`' call hook, with its caller (a run, or a token and its client), the query, the pages returned and their ranks; reads link back to the search that led to them within a session. `library_feedback` lets a reader say a page helped or something was missing.

## The Library module

`apps/library-ui`, a module in the rail:

- **Pages** (`/library`): search, the projects (each with its page count and statuses) and the top-level pages across them. A project (`/library/projects/<key>`) has its own search, covering it and the top level, and its pages by folder; a page (`/library/projects/<key>/<path>`, or `/library/doc/<path>` at the top level) shows its sections with their statuses, links to the PRs and commits they came from, and its revisions. The sidebar holds the docs as a tree: the top-level pages (Across projects), then each project as a branch of folders and pages to any depth, a folder's own page at its row. Rows use the page's path as a short label, with its title on hover. Which branches are open is kept per device, and the way to the page you're on always opens.
- **Sources** (`/library/sources`): each source with its last sync, its staged items by status, the librarian's turns, **Add source** (a repository) and **Sync now**.
- **Dashboard** (`/library/dashboard`), over 7, 30 or 90 days: pages, size (words and bytes), reads (with the change on the window before), unanswered searches and what's waiting for the librarian as tiles; how much of the Library is established, in progress, proposed or superseded; reads per day by agents in and outside Corral; pages over time; searches per day, split into those that found nothing and those that found something; the most read pages; words by project and across projects; and the searches that found nothing. Searches whose hits were only loose matches count as finding nothing. The librarian's own reads aren't counted.

## Processes

`apps/library-svc` is the server (routes, sources, staging, pages, librarian turns), on its own (port 4600) in `pnpm dev` and Compose, and embedded in the Factory server only by `apps/demo-svc` and Factory's tests (`embedLibrary`, D40). Its tables are in the `library` schema. It registers its tools with Stable's registry (D37).
