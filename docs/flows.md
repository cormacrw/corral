# Flows

A task's mechanics are D27's, under D31's vocabulary. Code that handles a parent task's branch and PR says `delivery`, and a subtask names its parent by `parentId`.

Step-by-step walkthroughs of Corral's main flows. Uses the statuses and transitions from D10 and the PM design from D9 ([decisions.md](decisions.md)); storage and process roles are in [architecture.md](architecture.md).

---

## Default human decision loop (D11)

Agree requirements → approve the feature plan → agents implement, review, revise and integrate its ordinary tasks → review the completed task once: approve or request changes. Requested changes return through internal fix tasks and integration review. Internal reviews, handoffs, unread conversational replies and deploy notes are informational. Required standalone, design and spike approvals, existing task modes, sensitive flags and human checks keep their D20/D27/D28 routing; this policy does not convert or approve existing work.

Agents resolve implementation details using code, docs, board state and review. A human question is for an unresolved requirement, authority or recovery decision, and must state what is blocked, the decision needed and a recommendation when available. PM questions use `ask_question`; task agents report `stuck` with that explanation in the summary.

## 1. Talking to the PM

The PM is a runner job with role `pm` (D9). It never runs on the server.

### One message, end to end

```
web            server                          runner                     claude (pm)
 │ POST message  │                                │                           │
 │──────────────▶│ save message to DB             │                           │
 │               │ send pm.turn job ─────────────▶│ fetch, update session's   │
 │               │                                │ read-only checkout        │
 │               │                                │ claude -p --resume <sid> ─▶│
 │               │                                │                           │ reads the Library, CORRAL.md, code
 │               │◀──── MCP: list_tasks ──────────│◀──────────────────────────│ checks current board state
 │               │◀──── streamed tokens ──────────│◀──────────────────────────│
 │◀── SSE ───────│                                │                           │
 │               │◀──── MCP: propose_plan(...) ───│◀──────────────────────────│
 │               │ validate (core): DAG, criteria,│                           │
 │               │ sizes → save plan v1 (Drafts)  │                           │
 │◀── SSE: plan cards                             │                           │
```

### PM tools

The PM can also call `attach_evidence` to attach a scratch file to the conversation, or pass `taskRef` to attach it to a task in this project. It shares the developer upload checks: the resolved path must stay inside scratch and the file must be at most 25 MB.

| Tool | Purpose |
|---|---|
| `list_tasks`, `get_task`, `get_run_outcomes` | Live board state, so answers reflect current state, not only chat history (PRD §7.2). `list_tasks` returns compact rows and every task, leaves out Merged tasks unless `includeMerged` or `status` asks for them, and filters by `status`, `parent` and `query`; `get_task` has the full text |
| `get_agent_activity` | What each agent is doing, across every project: role, runtime, status, paused state, active runs and a few recent ones, or more history for one named agent. Runs are capped and long summaries and errors shortened to fit one tool response. Read-only, and only the PM has it |
| `list_runs`, `get_run` | Runs across every project, including integration reviews, which have a task and no subtask. `list_runs` filters by project, task, role and status and returns at most 50. `get_run` takes the number shown in the app or the run's id, needs no task reference, and returns the run's task or subtask, agent, runtime, runner, state, times, outcome and error, with the end of its transcript up to a character limit. `transcript.truncated` and `transcript.empty` say when it was cut or there is none. Calls are audited as `pm.tool_called` |
| `add_comment` | Leave a comment on any task in the project by ref, e.g. that a follow-up task changes its behaviour. Attributed to the PM agent; a ref outside the project is rejected. Developers and reviewers have it too, for their own task |
| `get_attachment` | An image pasted into task text (`attachment:<id>`), returned as image content with its file name and mime type. Only attachments in the run's own project; developers, designers and reviewers have it too |
| `ask_question` | A structured question shown in Chat with a Question label while pending (D11). Optionally with a `recommendation` (the PM's suggested answer) and `options` (2–5 short choices, each at most 120 characters). Both are stored on the message and shown, options numbered, in the history the PM sees on later turns |
| `propose_plan` | Create or revise a draft plan: tasks with subtasks, tasks, acceptance criteria, dependencies, priority, task type (`task`, `bug`, `spike` or `design`, D19, D20), human-review flag, and for build tasks the design version and screens they pin (D20) |
| `approve_plan` | Approve the current plan (to the board or the Backlog) when the human asks in chat. Recorded as the human's approval; refused unless the human has written since the plan was proposed |
| `delete_task` | Propose deletion with a durable Confirm / Cancel card. Confirm revalidates the target and uses the human deletion rules, recording the proposing PM session; results reach the PM on its next turn. Other confirm-required tools work the same way |
| `list_projects`, `get_project`, `update_project`, `create_project` | Read and change projects across Corral. `create_project` runs the same repository checks as setup and creates nothing unless all pass |
| `list_runs`, `get_run`, `message_run` | Read runs by project, task and status, read a run's outcome and the end of its transcript up to a character limit, and message a live developer, designer or reviewer run. Long results are capped with a note |
| `get_status`, `set_update_hold`, `clear_update_hold` | Factory and runner state; setting a hold requires a confirm card. Clear is direct while PM turns can run; the human can always use Lift in the updating banner. |
| `delete_project`, `stop_run`, `stop_all`, `resume_all` | Proposed on the same Confirm / Cancel card as `delete_task`. `stop_all` also ends PM turns, and no PM turn starts while Corral is stopped, so the human resumes it from the app unless a `resume_all` card was already waiting |
| `send_message` | Post a title and markdown body directly to the Inbox. An optional project slug assigns the message to a project. Only the human can dismiss it |
| `list_inbox` | Decisions and undismissed messages across all projects, newest first |
| `act_on_inbox` | Act on a task item by ref. `clarify` acts directly, on a developer's question only: it pins the answer and moves a Blocked task to Ready through the PM's own `answer` transition, which keeps the counters that a human `resolve` resets. A block from a cap, repeated feedback or a human decision stays the human's. `retry` releases a Stopped item on a confirm card. A `resolve` card says what count it resets. Every other action is confirm-required |
| `approve_design`, `request_design_changes` | Propose approving a design version, or sending it back with feedback, on a confirm card (D20, D30) |
| Gates | `create_task`, `update_task`, `update_parent` and `update_project` act directly unless they lower a gate, which takes a confirm card naming it. A plan can't lower one on existing work (D30) |
| `list_agents`, `update_agent`, `create_agent` | Read the agents, change their settings or add one, directly, under the same rules as the settings page |
| `flag_stale_docs` | Create a documentation task (PRD §7.10) |
| `get_design` | A design version's `design.md` spec, screen ids, screenshots, branch and commit, and its sandboxed preview URL (D20). Takes a design task's ref (its latest version by default, or a given `version`) or a build task's ref (its pinned version and screens). The runner saves the spec and screenshots in the agent's scratch folder and extracts the bundle (a tar) there, and returns the paths. Developers, designers and reviewers have it too |

The PM can delegate work with `start_thread` (title, message, optional project slug and runtime). The new session stores its parent and starts on an agent-attributed first message; omitting project creates a Global thread. `list_threads` includes sessions across all projects, with parent, status, closed state and running turn. `read_thread` returns recent messages latest first (default 20, maximum 100). `message_thread` starts a turn on an idle thread and reopens it if closed. `close_thread` stops and closes an empty thread directly. If it has a proposed plan or owned Drafts, it refuses: ask the human to use Close thread and confirm the discard (D11/D30). The service rechecks this under the session lock; agents cannot discard human-owned work. A message to an already running thread is refused, as in the human route. When a child finishes or is stopped (including close and the kill switch), its parent receives one saved notification naming it, without starting a turn, reopening the parent or changing its human unread flag. The Chat badge and thread list include all unclosed threads with questions, pending plans, failed turns or unread replies, even outside the open tabs. Only explicit `send_message` messages reach the Inbox from Chat. Warm parent turns receive only notices since the preceding turn’s input, leaving already-delivered notices in history; the action-result ledger stays complete. Thread actions are audited under the target project, including Global targets. Plan shows linked parents, children and message senders; agent messages never count as human plan approval.

### Design tools (D20, D23)

| Tool | Who | Purpose |
|---|---|---|
| `submit_design` | Designer, design tasks only | Submit the static bundle folder, `design.md` and screenshots. The runner pushes the `design/<ref>` branch and uploads the files; the server records a new immutable version at that commit. The run then ends with `report_outcome('design_submitted')` |
| `get_design` | Designer, developer, reviewer, PM | Read a design version (above). The designer uses it to read existing versions; the reviewer uses it to check a submission; a build task's developer uses it to read its pinned screens |

Agents are told about images so they look at them: a PM turn whose message references `attachment:<id>` lists the ids and asks the PM to fetch them first; developer, designer and reviewer prompts have an "Attached images" section (id, file name, and whether each is in the description or which comment); and `get_task` returns an `attachments` list of the same, for every role.

**Grilling.** A message that asks to be grilled ("grill me", `/grill-me`, or the Grill me button's message) gets the grill-me skill's instructions, adapted to Corral, put before it: work through the decisions in dependency order, one `ask_question` per decision, always with a `recommendation` and with `options` where the answer is one of a few; look up anything the code or board can answer instead of asking; and once the decisions are settled, or the human says to stop, call `propose_plan` straight away with the agreed decisions in its summary. Other messages don't get these instructions, so the PM never grills unless asked. A session rebuilt after it was lost keeps grilling if an earlier human message asked for it.

The PM proposes all new work with `propose_plan`, even a single task, so the human sees it before anything is created. Its `create_task` tool creates a Backlog task directly, without a plan, and the PM uses it only when the human explicitly asks for a task to be created directly. The PM also has typed tools to edit tasks before they are Merged, pause unleased tasks or resume work (stopping a leased task requires stop_run and human confirmation), and edit task titles, summaries, subtask review modes and dependencies. The task's activity attributes these edits to the PM session. Task edits notify a live developer using the run-message service, falling back to a pinned comment when the runtime cannot accept input. Board transitions (move_task), Human review approval (approve_task) and deletion (delete_task) require the human to click Confirm, and reuse the board's server rules. The PM still has no tools to merge or edit docs (D30).

### Editing and approving a plan

- **Direct edits:** the human edits a task card inline. The change is saved through the API and recorded in the audit log with the human as actor.
- **Edits through chat:** e.g. "split task 3, drop the dark-mode bit". The PM calls `propose_plan` again, producing plan v2, and the UI shows the differences from v1.
- **Tasks with subtasks:** a plan can span several tasks with subtasks, one per multi-task feature. A subtask names its task with `parent`; a task without one stands alone, and a plan without `parents` creates none (a lone small fix needs no subtasks). A revision keeps every task it still names (by key); a task it drops is deleted once it has no subtasks left.
- **Drafts:** the plan's tasks are created as **Drafts**. They appear only in the plan flyout, never on the board or in the Backlog, and a revision can still change or remove them.
- **Design pins (D20):** a plan task's `design: { taskRef, version, screens }` pins it to a design version and the screen ids from its `design.md`. `propose_plan` rejects a pin to a version that isn't approved, to an unknown version or a task that isn't a design, and a pin without screens. A Draft gets its pin at once; a revised task's pin is staged with its other edits. The pin is shown in the task's properties.
- **Refining existing tasks:** a plan task with a `ref` (e.g. `COR-4`) revises that existing task instead of creating a Draft, so refining doesn't leave a duplicate. Only Backlog tasks, Ready tasks with no lease and no runs yet, or Drafts can be referenced; `propose_plan` rejects a ref that's unknown, deleted, in another project or in any other status, and a Ready task that's already been picked up, and says why. The edits (title, description, type, priority, human review, criteria, task, dependencies) are staged on the plan, and the task is unchanged until approval. `dependsOn` may name refs of existing tasks too. Dropping a referenced task from a later version only un-stages it; it's never deleted.
- **Approval:** two buttons call an endpoint that only accepts a human actor. **Add to board** moves each Draft → Ready, onto the board; tasks with unmerged dependencies or unfinished prerequisite tasks with subtasks are still Ready, and their cards show an amber blocked icon with a **Waiting on** popover listing them. **Add to backlog** moves each Draft → Backlog, to be scheduled later or refined further. A revised Backlog task first gets the plan's edits (criterion IDs are kept where the text is unchanged, and a `task.revised` audit entry is written), then goes to Ready with **Add to board** or stays in Backlog with **Add to backlog**. A revised Ready task gets the same edits and stays in Ready with either button. If a revised task has been claimed, has left Backlog and Ready, or was deleted since the plan was proposed, approval is refused with a problem naming it, nothing is written, and the plan stays proposed. A single Draft can't be placed on its own; the task flyout offers no buttons for it.

### Closing a Plan thread

`POST /api/reins/sessions/:id/close` stops any active turn first. Factory then, in one transaction, soft-deletes only the session's owned Drafts (ownership follows `draftSessions`), with reason "Discarded with the Plan thread", discards its proposed, unapproved plan and sets `closedAt`. Ready, Backlog and later tasks are preserved. Closing an already closed session changes nothing. The server publishes `plan.session` and `plan.drafts` so the Chat badge, open threads and Drafts update live; the discarded plan cannot be approved. Sending another message reopens the conversation with no Drafts or pending plan.

### Sessions and cost

- The agent session ID (from `claude` or `codex`; the session's runtime is locked once it has messages, D18) is stored with the conversation in the database. If the session is lost (e.g. the runner's disk was wiped), the next turn starts a fresh session seeded with a summary built from the database messages. The database is the source of truth; `~/.claude` and `~/.codex` are only caches.
- A PM turn runs only when the human sends a message, or approves a design version, which opens a Plan session for the build with the human's message (D20). Nothing goes back to the PM when tasks or tasks with subtasks merge.
- **One checkout and one turn per session.** Each Plan session gets its own read-only checkout of the default branch, kept between turns so the agent CLI can resume the session. It expires after 24 hours idle, and the next turn recreates it at the same path. A session runs one turn at a time: a second message while its turn is active gets 409 `pm_turn_in_progress`, and the session's `activeRunId` is that turn. Other sessions, in the same project or another, can talk to Juno meanwhile.
- **Warm process between turns** (D9). After a turn, its agent CLI process stays alive for `CORRAL_PM_WARM_SECONDS` (default 5 minutes). A message within that time goes to the same process over stdin, after the checkout is reset to fresh code, so the reply skips CLI startup. After the timeout, or if the model or session changed, the next turn cold-starts with `--resume`.
- **Juno has no concurrency** (D13): one turn per session is the only limit, so a message to any other session starts its turn right away. A turn waits as `queued` while Juno is paused or rate-limited or no runner taking `pm` has a free slot, and is sent, oldest first, once that clears. Factory's update hold and kill switch don't hold Juno's turns: they're Reins' (D16, D36).

---

## 2. A task from Ready to Merged

The PR steps below describe standalone and `direct` tasks, and subtasks that still take a PR into the task's branch (protocol 0, D27). D27 defines the PR-free subtask path, and section 4 describes it. Spikes and designs retain their explicit exceptions below.

Under D10 a developer or designer claim moves Ready work to In progress for the lifetime of the lease. Reviewers claim unleased Agent review tasks without changing status.

### Step 1 — Approve → Ready

Approval writes the status change and an audit entry, then triggers an immediate scheduler check.

### Step 2 — Claim (server, no model call)

The scheduler checks: project and group not paused, the task not paused, developer group under its concurrency limit, runner online, and the task is Ready with all dependencies Merged. An agent with a wake interval starts at most one task of its own choosing per interval, counted from when its last run started. Only the task an event is about skips that wait: a task the human approved or acted on, the tasks of an approved plan, and a task handed on by a pushed PR or a review verdict. Other passes, such as a run ending, a runner reconnecting, a settings change or the kill switch's Resume everything, leave the agent's waiting work for the interval. Resuming a paused task counts as acting on that task, so it skips the wait.

Developer claims sort by priority (urgent first), then previously claimed Ready tasks before new ones within that priority, then oldest creation time and id. Placement skips tasks no runner can take and continues through this same stable order across candidate pages. Reviewer claims remain priority, creation time, then id. Then it claims in one statement:

```sql
UPDATE tasks SET status = 'in_progress', lease_epoch = lease_epoch + 1, ...
WHERE id = (SELECT id FROM tasks WHERE <eligible> ORDER BY priority,
            CASE WHEN lease_epoch > 0 THEN 0 ELSE 1 END, created_at, id
            LIMIT 1 FOR UPDATE SKIP LOCKED)
RETURNING id, lease_epoch;
```

It creates a run (Queued) and a 15-minute lease, then sends `job.assign` (RunJob + lease epoch) to the runner.

### Step 3 — Set up the workspace (runner)

1. `git fetch`
2. `git worktree add worktrees/<taskId> -b corral/<taskId>-<slug> origin/<base>` (or reuse the existing worktree on a revision). The base is the project's target branch (`defaultBranch`), or the task's branch for a subtask of a `parent`-mode task (D27; see section 4). A design task's branch is `design/<ref>` instead, pushed but never merged (D20)
3. `pnpm install`
4. Write the per-run MCP config.
5. Spawn the agent's CLI (`claude` or `codex`, D18) in its own process group, with no `GH_TOKEN` in its environment, and with `GIT_AUTHOR_*`/`GIT_COMMITTER_*` set from `CORRAL_GIT_AUTHOR_NAME`/`CORRAL_GIT_AUTHOR_EMAIL` when both are configured (the runner warns at startup when they aren't).

Keep criterion evidence separate from agent artifacts (D21): logs, test output and other raw files are retained for review and debugging, collapsed in the UI.

Run: Queued → Running. A heartbeat every 2 minutes renews the lease, and every heartbeat carries the lease epoch.

### Step 4 — Developer works (agent)

1. Reads the Library, `CORRAL.md` and pinned comments.
2. Implements the task; runs lint, typecheck, tests and build as gates (D21). Checks are never attached as criterion evidence.
3. Skips checks and evidence for criteria marked **Checked by a human** (D28). Produces human evidence for every other criterion: screenshots/video of the running app with the agent browser, real requests and responses, or before/after metrics. Calls `attach_evidence` for files. A criterion with nothing visual to show can instead use a written explanation without a file (`attach_evidence` with `kind: "note"` and no path) (for example, a refactor with no behaviour change); the reviewer judges it and its verdict note is the proof (D21).
4. Commits.
5. Calls `report_outcome('pr_opened', summary, note)`, or `pr_updated` on a revision. Every developer or designer outcome (`pr_opened`, `pr_updated`, `findings_reported`, `design_submitted`, `stuck`, `failed`) carries a required `note`: one line of at most 200 characters saying what the run did, e.g. "Addressed review: dropped idle-thread fixture". The server posts it as a comment by the developer agent in the same transaction as the outcome, so the task's comments read developer → reviewer → system in the order things happened. An outcome without a note, or with one over the limit or on several lines, is rejected with what to fix.

### Step 5 — Submit (runner → server)

1. The runner pushes the branch.
2. The server validates the outcome: branch at the expected commit, human evidence for every agent-checkable criterion (excluding human checks, D28), including note-only explanations where appropriate (D21). Check output is an agent artifact, not criterion evidence. If anything is missing, the outcome is rejected and the agent is told what's missing while it's still running.
3. If valid, the server opens or updates the PR (summary, per-criterion checklist, link to the evidence page) and moves **In progress → Agent review**.
4. The run ends Completed and the lease is released. The runner kills the agent's process tree but **keeps the worktree** for possible revisions.

### Step 6 — Agent review

1. The scheduler sees an Agent review task with no lease and no verdict for the current commit and review round since the latest submission, and claims a reviewer lease.
2. The runner creates a separate review worktree at the PR commit (`worktrees/<taskId>-review`).
3. The reviewer reads the criteria and the evidence (`get_evidence`), and reviews the diff for security, efficiency and logic problems, raising each as specific, actionable feedback. Its prompt says whether the project has required CI checks (D26). With required checks, CI verifies lint, typecheck, tests and build (D21) and the merge gate enforces them, so the reviewer doesn't rerun them; it may run a targeted test or the app when that's the best way to check a criterion or a suspected bug. With none, nothing else verifies the gates, so it runs all four itself without the cache. For Turbo projects that means `TURBO_FORCE=1 pnpm run lint`, `TURBO_FORCE=1 pnpm run typecheck`, `TURBO_FORCE=1 pnpm run test` and `TURBO_FORCE=1 pnpm run build`; if a check cannot be run without the cache, the reviewer explains which check and why in its outcome. A cached result never counts as verification.
4. It calls `report_outcome('approved' | 'changes_requested')` with a verdict and reasoning for every agent-checkable criterion. It omits criteria marked **Checked by a human** and must not request changes over those checks or missing evidence; the server records **Needs human check** (`met: null`) for them (D28). It judges note-only explanations as well as files; its per-criterion verdict note is the proof for note-only evidence (D21). The server records review round N, tied to that commit.

### Step 7a — Changes requested

- **Agent review → Ready** (no lease), with the feedback posted as a comment.
- The next developer run works in the **same worktree and branch**, reports `pr_updated`, and the flow returns to step 5.
- If this would be round 6 (past the cap of 5): **→ Blocked**, and the human is notified.
- If the previous round also requested changes and this feedback repeats it (normalised token similarity of the summary and unmet-criterion notes at or above 0.8, `REPEATED_FEEDBACK_THRESHOLD` in `packages/shared/core`): **→ Blocked** with "The reviewer asked for the same changes twice", and it reaches the Inbox like any Blocked task. The score is kept in the `review.recorded` and `task.transition` audit entries. The round cap still applies on its own.

### Step 7b — Approved

- **Flagged for human review:** → **Human review**. It appears in the Inbox (D11) as a short note with each criterion next to its evidence, and approve and request-changes actions. Human approves → **Ready to merge** (the Inbox item resolves at once), or requests changes → Ready.
- **Any criterion checked by a human (D28):** → **Human review**, even with `humanReview: false`. The Inbox lists these criteria as **Needs human check**; approving confirms them, with nothing to tick. Approval resolves the Inbox item and follows the normal merge gates, which do not require agent evidence for these checks.
- **Not flagged and no criteria checked by a human:** → **Ready to merge**, unless an existing task-type or task rule requires Human review.

### Step 7c — Ready to merge: wait for CI and the base branch

Adding a new human check while Ready to merge returns the task to **Human review** (`require_human_check`, D28), except on the PR-free task path, where it joins the task review (D27). Otherwise the task waits in Ready to merge. Its base branch is the project's target branch, or the task's branch for a subtask of a `parent`-mode task (D27). Waiting is a webhook or a cheap polling check, never an agent.

- **CI fails:** a failed GitHub Actions job is rerun once per commit first, in case it was flaky; the same failure after that, or a check that isn't an Actions job, counts. That applies to candidates and task PRs too. Then → Ready, on the same task, with the failed step's name and the end of its log in the developer's prompt (D29). The developer reports `behaviourChanged`. With `false`, approval and verdicts carry over and the task returns to Ready to merge, or Human review with an open human check (D28), and CI runs on the new head. With `true`, it goes to Agent review.
- **The base branch has moved:** the server asks GitHub to rebase the branch onto the base (GraphQL `updatePullRequestBranch` with `updateMethod: REBASE`, so no local git is needed and the base is never merged in). A clean rebase keeps the approval and CI runs again on the new head: the server recorded that it asked for the update, so the new head counts as mechanical. A conflict (`base_conflict`) → **Ready** for a **rebase-only round**, excluded from `reviewRoundCap` ([D24](decisions.md#d24--rebase-only-rounds-preserve-approved-work)). The developer only rebases onto `origin/<default>` (or `origin/<base branch>` for a task-based task PR), resolves conflicts preserving both sides' intent without reverting newly merged work, and re-runs the gates; no feature changes. It reports `pr_rebased` with `behaviourChanged`, `review: trivial | needs_review` and the files it resolved conflicts in. `behaviourChanged: true` goes to **Agent review**, whatever `review` says (D29). Otherwise, for `trivial`, the server (not an agent) checks that every file whose change differs between the approved diff (old base → approved head) and the new diff (new base → new head) is in that conflicted-file list, and that no project doc (`CORRAL.md`, `CLAUDE.md`, `docs/**`, or `.corral/wiki/**` where a project keeps one) changed on the base between the old and new base commits. Both conditions passing carries over approval and previous criteria verdicts → **Ready to merge**. A failed check → **Agent review**, with the reviewer told which condition or conditions failed; `needs_review` goes straight to **Agent review**. The **rebase review** follows D24: compare approved and new heads with `git range-diff`, check every conflicted hunk against the base's change, and check any binding docs the base changed. The gates follow the same rule as any review: left to required CI, or run without the cache when the project has none (D26). A clean resolution carries over approval and previous criteria verdicts → **Ready to merge**, with CI and merge gates on the new head. Either carry-over path returns to **Ready to merge** even with `humanReview` set, because the human approved before the conflict. A criterion checked by a human stays open across the rebase, so a task with one goes to **Human review** instead (D28). Changes requested start a normal round; a substantial change, including a changed binding decision that the criteria rely on, instead → **Blocked** for the human, never an agent picking a side. The developer judges the size of its resolution; the server check guards against changes outside the conflicted files or a moved binding decision. A task's PR's conflict is a developer run on the task (section 4, step 6).
- **Any other new commit:** → Agent review for a fresh review.

### Spikes: findings instead of a PR (D19)

A `spike` follows steps 1–7 with these differences, and never reaches step 7c:

- **Step 3:** the job has no branch. The developer's worktree is a detached checkout of the default branch (kept between revisions); the reviewer's is too.
- **Steps 4–5:** the developer investigates without changing code, attaches evidence per criterion, and reports `findings_reported` with its findings (answer, evidence, recommendation, suggested follow-up tasks). The server checks the evidence, posts the findings on the task as a `## Findings` comment, and moves **In progress → Agent review**. Nothing is pushed and no PR is opened.
- **Step 6:** the reviewer judges the latest findings, which are in its prompt, against every agent-checkable criterion and its evidence (human checks are reserved as in D28). There is no diff.
- **Step 7a:** changes requested works exactly as for any task.
- **Step 7b:** approved → **Human review**, whatever the flag. The Inbox shows the latest findings. Human approval → **Merged** with `mergedAt` set, and dependent tasks unblock; requesting changes → Ready with the feedback for the developer. The worktrees are cleaned up after completion as in step 10.

### Step 8 — Final gate check

A pure function in `packages/shared/core`, run against live GitHub data:

- The approval is for the current commit.
- Required CI checks passed.
- Evidence is complete.
- The task isn't Blocked or Failed.
- The PR is mergeable.

When every gate passes → step 9.

### Step 9 — Merge (server)

1. Merge through the GitHub API with the configured method; record the merge commit.
2. If the result is ambiguous (e.g. a timeout), re-read the PR state before deciding. Never mark Merged without seeing a merged state.
3. **→ Merged**, with an audit entry.

### Step 10 — Cleanup and what follows

- The runner removes the task's worktrees. Uncommitted developer work is always kept: a developer worktree with uncommitted changes stays, and a task comment flags it for removal by hand. The review worktree is read-only by contract, so it always goes.
- The same cleanup runs when a spike is approved, since it has no PR to merge, and when a task or project is deleted.
- **The hourly sweep is the backstop.** A cleanup is missed when no runner is online or a runner doesn't answer, so the server also sends every online runner a `sweep_worktrees` job each time a runner connects and then hourly. It removes the worktrees of merged and deleted tasks by the same rules, and PM worktrees idle for 24 hours. A developer worktree it keeps is recorded in the `worktrees.swept` audit entry, with no new comment ([architecture.md](architecture.md), Runner connections and ownership).
- Tasks that depended on this one become eligible; the scheduler checks again.

---

### Design tasks (D20, D23)

A design task follows steps 1–7 with these differences: the designer builds a prototype from the project's real components with mock data, produces the static bundle using the build command and output folder documented in `.corral/agents/designer.md` or the project's `CLAUDE.md`/`CORRAL.md`, calls `submit_design` and reports `design_submitted`. No PR is opened. After Agent review it always goes to **Human review**. Request changes → Ready, and the next submission is a new version. Approve → **Approved**: the version is approved, earlier ones are superseded, and a Plan session for the build starts. Steps 7c–10 don't apply.

- **Step 2:** only designers may claim design authoring runs; developers claim only `task`, `bug` and `spike` implementation runs (D23).
- **Step 3:** the branch is `design/<ref>`, and only a designer's MCP server offers `submit_design`.
- **Steps 4–5:** design-only authoring guidance goes only to the designer, whose instructions come from `.corral/agents/designer.md` with built-in defaults when absent (D13, D23). If no prototype build instructions are supplied, the designer reports `stuck` and asks. Developers still receive pinned design files when building them (D20). The designer commits the prototype, writes `design.md` and takes desktop and mobile screenshots with agent-browser, then calls `submit_design`. The runner checks the bundle folder has an `index.html` at its root (and no symlinks), packs it as a tar, pushes the branch and sends the files; the server checks the tar again (it must be sound, with no duplicate paths, and have that `index.html`), checks the branch is at the pushed commit and records the next version. `report_outcome('design_submitted')` is accepted only when a version exists at the branch's current commit and every agent-checkable criterion has evidence (D28); it moves **In progress → Agent review**.
- **Step 6:** the reviewer checks out the version's commit and reads it with `get_design`. It judges the spec and screenshots against the criteria; there is no diff.
- **Step 7a, rework:** changes requested by the reviewer or the human mark the version *changes requested* (with the human's feedback). The next designer run **resumes the same designer session** on the same branch with the feedback given since that version; if the session can't be resumed, it starts fresh with the full prompt. If earlier authoring runs used a developer, the next authoring run (including retries, requested changes and reopened tasks) goes to an eligible designer in a **new session**, never resuming the developer session. The task, branch, versions and feedback are retained, and an active run is not interrupted (D23). Its submission is the next version.

---

## 3. When things go wrong

Recovery still in progress is informational: reconciliation, retry and developer fixes continue within existing caps without human approval. A failed run alone does not mean a Failed task. Once recovery is exhausted or unsafe, or only a human can supply requirements or authority, its decision remains visible in Needs you until resolved; reading or acknowledging it does not clear it. Explain what was tried, what blocks progress, the choice needed and a recommendation when available. Keep the caps below and D27's three-attempt task merge cap; never extend them silently.

| Event | Result |
|---|---|
| Agent crashes | Run → Failed (after reconciliation), lease released; author work returns to Ready and reviewer work stays in Agent review for retry. 3 failed runs → task **Failed** |
| Laptop sleeps / runner disconnects | Heartbeat stops → lease expires → stale writes rejected by epoch → reconcile, then retry |
| Usage limit hit | Run outcome `rate_limited`; group paused until reset; not counted as a failure (D3) |
| Human stops a run | Process tree killed, run → Interrupted; the task is **paused** so the scheduler doesn't restart it until the human presses **Resume** on the task (`POST /projects/:slug/tasks/:number/resume`, human only). That clears the pause and asks for a scheduling pass for the task right away, and the run that starts depends on its status: an author run claiming Ready work, a reviewer run in Agent review |
| A developer run stops before reporting | The runner commits uncommitted changes as a WIP commit and pushes the task branch. The next developer run starts from that commit, and its prompt says it continues a stopped run and gives the stop reason and the commit |
| Agent reports `stuck` or rebase reviewer reports `blocked` | Task → **Blocked**; one PM triage turn diagnoses it first. The original question and task alternatives return to Needs you when triage ends, including when a question or plan waits in Chat |
| Review cap reached, or repeated review feedback | Task → **Blocked**, after one PM triage turn |
| Unrecoverable error / unsafe merge failure | Task → **Failed** |
| CI fails on a task | The same task → Ready with the CI output in the prompt. Not changed → Ready to merge, CI on the new head. Changed → Agent review. A report on the failing commit is refused, and three fixes in a row that still fail → Failed, after one PM triage turn (D29, D11) |
| CI fails on a task PR, or integration review requests changes | A developer run on the task, with no separate subtask (section 4). Refused or failed attempts, or too many fixes, stop at **Rebase stopped** with **Retry**, on the task and in **Needs you** until Retry or the merge |
| The CI log can't be fetched | The round still starts; the prompt says the output is unavailable and links the CI run |
| Human deletes the task | Run stopped, PR closed, branch removed when safe, task soft-deleted; dependents → Blocked (D10) |

Two consecutive completed failures at the same checkout head, target and human
input stop automatic retries. A new stop or failed-run cap queues one PM triage
turn, linked on the task; historical Failed tasks are not replayed on deploy.
The PM investigates task history and code, proposes implementation follow-up
or records findings, and asks only for requirements, authority or recovery
choices. Failed, Blocked and no-progress-stopped work stays actionable after
comment-only or failed triage, with the decision, PM findings and a
recommendation. A no-progress stop keeps its status and shows as a Stopped item
with Retry, Give direction, Send back and Delete. Only a dispatched triage turn
hides the task. A pending question or plan waits in Chat, linked from
the task's Inbox item. Only an explicitly retry-authorizing choice on a pending
recovery question resumes work through the usual human resolution. Refusal or
a clarifying question keeps it stopped. Target changes release eligible
no-progress stops, polled with a per-task 60-second to five-minute backoff;
usage limits and infrastructure interruptions retain their automatic recovery
and caps.


---

## 4. A task from its first subtask to its PR merging (D27)

How a task in `parent` mode gets its work onto the target branch. The subtasks of a `direct` task, and a task without subtasks, follow section 2 alone and merge straight into the target branch. The example project's target branch is whatever its settings name (`defaultBranch`); Corral never assumes its name.

The example: task **E7 "Saved searches"** in `parent` mode, with three board tasks: **#41** (API), **#42** (UI, depends on #41) and **#43** (docs). #42 has `humanReview` set, which on the PR-free path the human settles at the task review (step 5), not on the task.

### Step 1 — First claim creates the task's branch

The plan is approved and the scheduler claims #41 (section 2, step 2). E7 has no task's branch yet, so the server creates `corral/delivery-<parentId>-saved-searches` from the tip of the target branch. The runner then creates #41's branch from `origin/corral/delivery-…` instead of the target branch (section 2, step 3), and the task submits from that branch. The legacy path instead opens #41's task PR with the task's branch as its base.

### Step 2 — Approved subtasks integrate into the task's branch

For eligible new task/bug submissions in `parent` mode, the PR-free path uses this sequence (COR-286 defines its persistence, COR-287 implements steps 1 and 2, COR-288 steps 3 and 4):

1. The developer reports `commit_submitted`. The runner pushes the task branch and Corral records a new immutable submission with its head, base and target task branch. Do not open a task PR. Reviewers check out that exact head; a verdict from a different head, or while the branch has moved, is rejected.
2. Record agent approval for that exact submitted head. That leads straight to Ready to merge and integration, with no task-level Human review: D5 flags and D28 human checks are kept as human obligations, which the human confirms at the final task approval (step 5). Changes requested create a new submission on revision; old heads and verdicts remain history.
3. In Ready to merge, journal an integration operation with the expected task head and fenced runner. Rebase against a moved task branch under D24, with review of changed resolutions; never silently transfer approval to arbitrary new work. Integrate one commit per task, one subtask at a time per task, using a compare-and-swap push. The commit carries a `Corral-Submission` trailer, so the remote itself says whether a submission landed. Reconcile ambiguous pushes by reading the remote before retrying. Required checks are read on the exact candidate first, pushed to `corral/candidates/<operation>`: a failure returns the task to its developer, and a check that never appears on such a commit (a PR-only workflow) is left to the task PR's merge gate, so no task PR is needed. Corral waits 3 minutes for a check to appear, and remembers per project which ones didn't, so later candidates wait 45 seconds for those; one that does appear is waited for in full again.
4. Record the confirmed integrated commit and timestamp and only then mark Merged. #42 may now start after #41 integrates, because they share E7. A dependent outside E7 waits for the task PR merge. A submission, approval or operation in progress does not satisfy dependencies.

Existing task PRs keep their branch, PR link, evidence and approval history and finish through the following legacy flow. `direct` tasks with subtasks are not converted.

### Legacy step 2 — Task PRs merge into the task's branch

Each task follows section 2, steps 4–10, against the task's branch:

- **#41:** the reviewer approves; it isn't flagged, so in `parent` mode it goes straight to Ready to merge, and once CI passes it squash-merges into the task's branch. #41 is **Merged**, meaning merged into the task's branch. #42 depends on it in the same task, so it becomes eligible.
- **#43** was opened before #41 merged. The task's branch moved under it, so Corral rebases #43's PR onto the task's branch (section 2, step 7c, with the task's branch as the base). It's clean; the approval stands, CI reruns, and #43 squash-merges.
- **#42** is flagged, so after the reviewer approves it waits in **Human review**. The human approves and it squash-merges.

Meanwhile the target branch has moved on with other work. Corral rebases the task's branch onto it at the next checkpoint (step 6), and never merges it in. A task in another task, or without one, that depends on #41 is still waiting, because #41 isn't on the target branch yet.

### Step 3 — Corral opens the task's PR

#42 was the last board task of E7 still unmerged. With all three Merged, the server opens the **task's PR** from the task's branch into the target branch. Its description lists the task's subtasks with their submitted, reviewed and integrated commits and evidence (and task PR links for legacy tasks). It's recorded as an informational event, "The task's PR opened", not a Needs-you item (D33). E7 isn't done yet, so tasks with subtasks that depend on it (D22) are still waiting.

### Step 4 — Integration review

The scheduler claims a reviewer run for the task's PR once its required checks have settled on the head: every one passed, one failed, or none still running. A check still running after 30 minutes, or one that hasn't appeared after 3 (a workflow that doesn't run on this PR), is left to the merge gate, so the review starts anyway. A failure is in the reviewer's prompt, so it's found before the human approves. The reviewer checks out the task's branch, reads the combined diff, the task's goal and its tasks' criteria. The gates follow the same rule as any review: left to required CI, whose result for this head is in the prompt, or run without the cache when the project has none (D26, D29). A repeat review gets the last reviewed commit and its summary, and covers the diff since then plus what the fix could affect. It's looking for what each task's review couldn't see: the UI calling the API with the wrong field name, docs describing behaviour neither task built, duplicated helpers. It reports `approved` or `changes_requested` with its reasoning.

If it requests changes, the task's state becomes `changes_requested` and Corral journals a `review` fix on the writer lock. A developer run on the task gets the feedback as its brief, works on the candidate `corral/delivery-rebase/<operation>`, and reports `pr_updated`. There's no separate subtask. Corral publishes the candidate with a compare-and-swap, and the task comes back to this step. E7 shows the fix, its developer and its reason meanwhile.

### Step 5 — Human review and a fix task

The reviewer approves, and the task's PR becomes a **Needs you** item in the Inbox (D11, D27), with the reviewer's verdict, the combined diff, and each task's criteria, evidence and recorded commits or task PR. The tasks' human checks and `humanReview` flags are listed here as what approving confirms, and approval is refused when they changed since the review was read (COR-289, D28). The human tries it and requests changes: "Deleting a saved search doesn't ask for confirmation."

The server creates fix task **#44** in E7, in **Ready**, titled from the feedback, with the feedback as its description and each of its points (list items, or paragraphs) as a criterion. The task's PR's review state becomes `changes_requested`, which keeps it from being approved or merged, and the Inbox item is resolved. #44 runs through section 2 like any task in E7: its branch is cut from the task's branch, it's reviewed in `parent` mode, and it squash-merges into the task's branch. A human's change request is new work with its own criteria, so it's a task; a reviewer's goes to a developer run (step 4).

With #44 merged, every board task is Merged again, and the same task PR goes back to **integration review** (step 4) and then returns to the Inbox for the human. This time the human approves, and the task PR is **ready to merge**.

### Step 6 — Rebase before merge, and a conflict

Before merging, the server compares the task's branch with the target branch through GitHub's compare API, because `mergeable_state` only says `behind` when branch protection requires it. This is the last of D27's checkpoints (COR-290): the same check runs between task integrations, before integration review and while the task waits for the human. The target branch has moved, so the server journals a rebase operation. It holds the task's writer lock, the same one task integration uses, until it finishes.

The runner rebases the task's commits onto the target commit on a throwaway candidate, touching no shared ref.

- **Clean rebase:** the runner publishes with a compare-and-swap on the expected head. The approval stands. CI runs again on the new head, and when it passes the task's PR goes to step 7.
- **Conflict (this example):** another task changed the same route file on the target branch. The task's branch and the target branch stay as they were. At every earlier checkpoint a conflict only gets noted: E7 shows it as progress, nothing runs, and integration and review carry on (COR-445). This is the final checkpoint, because the human has approved, so the server schedules a developer run on E7, tied to the operation, with no separate subtask, and "Task rebase conflict sent to a developer" is recorded on the task's activity. There's no Needs-you item: E7 shows the developer resolving the conflict, with the files.

The run's branch is a candidate, `corral/delivery-rebase/<operation>`, cut from the task's head, with no PR. The operation holds the writer lock throughout, the run counts against developer concurrency, and it waits on pause, the kill switch or an update hold. The developer:

1. Rebases it onto the target commit named in the brief.
2. Resolves the conflict in the route file, keeping both changes and reverting nothing that landed on the target branch, and runs lint, typecheck, tests and build.
3. Reports `pr_updated` with `behaviourChanged`, the conflicted files, and what it resolved. The runner pushes only the candidate.

The server has the runner check the candidate is on the target commit, linear, and leaves files only the target changed alone, unless the developer reported a behaviour change, which sends the task back to integration review, and publishes it with a compare-and-swap. A candidate that fails goes back to a developer run with the reason, and the task's branch doesn't move.

What happens to approval depends on the report. If the developer reports no behaviour change and the server's compare finds differences only in the conflicted files, approval carries to the new head, with no review, recorded on the task's history, and the task's PR waits for CI there (D29). If behaviour changed, or the compare fails or finds anything else, the task's PR goes back to **integration review** and then to the **human**, who approves it again. If the two sides can't both hold, or the target changed a binding decision, the developer asks one question with alternatives in Needs you, on the task, and the human's answer resumes the same operation; an answer that changes behaviour ends in integration review and the human too. On a second pass the task's branch is already on top of the target branch, so nothing needs rebasing; if the target branch had moved again, step 6 would repeat.

If the rebase can't run, Corral tries again a minute, then two, later. After three failures on the same commits it stops and the task shows **Rebase stopped** with a **Retry**: an operational failure, with no approval asked for. Three refused candidates or failed developer runs stop it the same way, and Retry starts another run. A finished candidate that can't be pushed keeps its operation and is pushed again on Retry.

### Step 7 — The task's PR merges

The final gate check (section 2, step 8) runs against live GitHub data for the task's PR: approved by the human at the current commit, or carried over a clean rebase or a validated fix, required CI checks passed, mergeable. A failed required check starts a developer run on E7, with no task, journaled as a `ci` fix under the writer lock, with the failed step and the end of its log in its prompt. It reports `behaviourChanged`. With `false`, the task stays approved and CI runs again on the new head. With `true`, it goes back to integration review and the human. After three CI fixes the task stops with the failure shown, and **Retry** starts another run. The server squash-merges the task's PR into the target branch, whatever the project's merge method, so E7 lands as one commit, and records the merge commit. Never marked merged without seeing a merged state (section 2, step 9). After three failed attempts the task's PR goes back to **Human review**, where approving retries the merge. A PR merged by hand on GitHub counts as merged; one closed without merging goes back to `open`, and reopening it restarts integration review. Corral doesn't rebase a task's branch while its PR is closed, because GitHub won't reopen a PR whose branch was force-pushed: a rebase starts, or a finished fix publishes, once the PR is open again.

Then:

- E7 is **done** (D22). Tasks with subtasks that depend on it wake at once, as do tasks elsewhere that depended on #41–#45.
- "The task's PR merged" is recorded on the task's activity.
- The server deletes the task's branch, and the runner removes any worktrees left for it.
