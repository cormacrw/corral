# Corral docs

People see **tasks** and **subtasks**. A task can have subtasks, one level deep.
Both are rows in one `tasks` table; a subtask points at its parent task, whose
row also carries the task's branch and PR. “Parent” describes only the task a
subtask belongs to. Delivery prose says “the task's PR” and “the task's branch”
(D31, COR-520).

People see **Chat** where they talk to Juno. **Reins** is its internal name, kept in
packages, the `reins` schema, `/api/reins` and configuration (D36).

Reference material for agents building Corral. Read this file first.

## Files

| File | What it is | Binding? |
|---|---|---|
| [decisions.md](decisions.md) | How Corral works now: decisions D1–D41, grouped by area, overriding the PRD. | **Yes** |
| [architecture.md](architecture.md) | Processes, repo layout, stack, runner implementation rules, resource estimates (D7). | **Yes** |
| [flows.md](flows.md) | Walkthroughs: talking to the PM, a task from Ready to Merged, failure handling, a task from its first subtask to its PR merging. | **Yes** |
| [prd.md](prd.md) | The MVP Product Requirements Document (v1.0, 2026-10-26). | **Yes**, except where `decisions.md` overrides it |
| [design/](design/README.md) | Page-by-page UI specs for the web app, matching the design canvas. | **Yes** for UI, except where `decisions.md` overrides it |
| [agent-runtime-and-auth.md](agent-runtime-and-auth.md) | How Corral runs the AI agents (Claude Code and Codex), the auth/terms background, and the rules that keep the runtime swappable. | **Yes** (its rules follow from D2 and D18) |
| [stale-runners-and-fencing.md](stale-runners-and-fencing.md) | Plain explanation of the stale-runner problem and how leases, fencing tokens and scoped GitHub tokens solve it. | Background. Its POC suggestions are advisory, like `open-recommendations.md` (R10) |
| [open-recommendations.md](open-recommendations.md) | Review feedback on the PRD that hasn't been accepted or rejected yet, including known inconsistencies. | **No.** Raise these with Cormac before acting on them |
| [decisions-history.md](decisions-history.md) | When each decision was made, its earlier wordings and amendments, and the mechanisms and migrations that were replaced or removed. | **No.** History only |

[Reins](reins.md) is the design of the agent app and its break-out from Factory (D36). [Library](library.md) is the design of the living documentation store (D38). [Design](decisions.md#d41--design-a-standing-catalog-of-each-projects-components) is the decision for the component catalog module that sits beside design tasks (D41). [The Corral MCP](mcp.md) is the design of how every app's tools reach agents inside and outside Corral (D37). [Stable](stable.md) is the guide to the runner network every app shares: adding machines, updating them, and building another app on it (D34). [Runner-only deployment on WSL2](runner-wsl2.md) is the operator guide for a remote gaming-PC runner (D25). [Connecting agents outside Corral](operations/mcp-clients.md) sets up the MCP gateway's hostname, Access policy and clients (D37). [Operating PR-free subtasks](operations/pr-free-subtasks.md) covers activation, runner compatibility, waiting and failed operations, and telling task PRs from integrated tasks (D27).

Implementation notes (how the code works and why it is the way it is) are in the **Library** (D38), not in this repository: search it with `library_search` and read pages with `library_read` before reading the code. Not binding. The librarian writes them from the code and from pull requests, so explain the reasoning behind a change in its PR description; there is no wiki to update.

## Precedence

1. `decisions.md`
2. `architecture.md`, `flows.md`, `prd.md` and `agent-runtime-and-auth.md`
3. `open-recommendations.md` (advisory only)

If two binding documents conflict and the precedence order doesn't settle it, stop and ask. Don't pick one yourself.

## Current phase

We are building a **local-only proof of concept** for a single user (Cormac), running agents on the user's own Claude and ChatGPT subscriptions through their CLIs. See D1, D2 and D18 in `decisions.md`. It's developed on the laptop and deployed as Docker containers on the user's home server, behind a Cloudflare Tunnel and Cloudflare Access (D12). Hosted, multi-user and sellable concerns are deferred, but the architecture must not make them hard to add later.
