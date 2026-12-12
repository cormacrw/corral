# Task fixes and fix tasks

A parent task's branch and PR are its delivery, carried on the parent's own row: see [Tasks with subtasks](parent-tasks.md). Branches created before migration 0075 keep their old names, which stay valid because the branch name is stored.

D29 splits task fixes in two. A human's Request changes is new work, so it's a
task. Conflicts, CI failures and integration review changes are developer runs on
the task, with no separate subtask.

## Developer runs on the task

Each fix is a `rebase` row in `task_integration_operations` with `fix` set to
`conflict`, `ci` or `review`, so it's on the same writer lock, and everything that
checks `activeRebase` waits for it. `DeliverySynchronizer` drives it like a rebase. A
new kind of operation would have meant teaching every lock check about it.

The run has `parentId` and `operationId` and no task. Code that sees `ctx.run.parentId`
must also look at the role: a developer run isn't an integration review. The
candidate is `corral/delivery-rebase/<operation>`. For `ci` and `review`, `ontoSha` is
the task's head, so the publish check holds the fix to the head it's fixing.

A CI fix with `behaviourChanged: false` keeps approval while the PR's head can read
stale just after the push. The merge pass must not take that as an unknown head,
so `startReview` compares with the branch before it drops approval.

A fix has no reviewer before it publishes, so the push guard's target-only rule
(`delivery-rebases.md`) lets an edit through only on a review fix or one reported with
`behaviourChanged: true`: those send the task back to integration review. A CI or
review fix has `ontoSha` at the task's head, so history can't separate the sides;
the guard then counts any already-present file outside the task's diff. The server
keeps each such diff on `fixReport.targetFiles` before pushing, and `deliveryReviewPrompt`
lists them until a review approves.

A run that never reached a runner (`neverStarted` in `run-stops.ts`) costs no attempt, and the task
waits on the scheduler's backoff. `claim` skips a task whose PR isn't open, and
`job` sends the candidate's head as `continueFrom`, so a kept worktree on another
runner catches up or fails instead of overwriting newer work.

`fixAttempts` counts refused publishes, failed developer runs and non-human
interruptions (including lease expiry, runner shutdown and reconnect loss). The
run's conditional terminal write counts each interruption once, so a replayed
exit cannot count it twice. A human Stop instead sets `syncError` immediately,
holding the operation until Retry; its saving-work heartbeats keep push permission
until a newer run starts or the operation ends. Three set `syncError`. Completed CI fixes (three) and review fixes
(`reviewRoundCap`) since the last Retry are bounded too, and the next one's
operation opens stopped. Retry resets all of them.

A review fix ends with the task back in integration review, like any behaviour
change. An integration review can't report while an operation is active: its
verdict is stale, and the review runs again.

## Fix tasks

A human's Request changes creates a Ready subtask in the task and sets `reviewState`
to `changes_requested` in one transaction. `feedbackPoints` and `feedbackFixTitle`
in `packages/shared/core/src/review-feedback.ts` derive the criteria and title: list items
are the points, or paragraphs when the feedback has no list.

`changes_requested` is sticky. `invalidateDeliveryReview` leaves it alone, so the fix
task's own creation and other board changes can't downgrade it to `open`. Only
`DeliveryPullRequests.reconcile` leaves it, moving to `in_review` once every board task
has merged. That also covers a deleted fix task, at the same head, so the task
can't get stuck.

Human approval requires `human_review`, so it returns 409 while changes are
outstanding.

A stopped task is a Needs you item (D11): `waitingDeliveries` selects on `syncError`, so the Inbox and its count agree with the task, and `sync_failed` is its arrival. It's an `delivery_conflict` item with `stopped` set, and its Retry is the same `rebase` action as the task page's.

## CI output

`githubLog` (`apps/runner/src/factory/jobs.ts`) streams the job log through `CiLogScanner` (`apps/runner/src/factory/ci-log.ts`) rather than holding it: `exec`'s `onStdout` skips `MAX_OUTPUT_CHARS`, so only the last `tailChars`, the bounded `failureLines` and a tail per package stay in memory. CI logs run past 30M characters.

In CI, turbo groups passing packages under `##[group]pkg:task`, but a failing package can start with a bare `pkg:task` line and run ungrouped until the next group. Its failure can sit far ahead of the log's end. The scanner recognises both section starts, and preserves the lines before `[ELIFECYCLE]` as well as the section's end. A failing package can print `[ELIFECYCLE]` twice, the first right after turbo's `ERROR run failed` and the second hundreds of thousands of lines later at its true exit, so the last one is what counts. `FAIL` blocks have a separate budget from progress verdicts such as `×`; only `FAIL` gets context, excluding passing test lines. `Failed:    pkg#task` near the end names which section to keep; locally turbo prefixes lines with `pkg:task: ` instead, and the scanner reads both. `--allow-escape-sequences` goes on this request only, with one retry without it for a `gh` too old to know the flag. `ciExcerpt` (contracts `ci-log.ts`) strips the colours on the server.

## Task kinds

Tasks expose a persisted `kind` (`normal`, `fix`, `conflict`), independent of `type`. It's server-owned, not an editable input. `createFixTask` (`tasks.ts`) sets `fix` for a human's Request changes. Nothing sets `conflict` now that conflicts run with no task (D29); the migration that added the column classifies older rows by what marks them (`corral/delivery-rebase/` branches and the old rebase-task titles on the task's branch are `conflict`; `Fix integration:` and `CI failed:` titles in a task are `fix`, a title match that only affects the label), so the Inbox's Tasks tab reads them correctly.

The human's `delivery.pr` / `human_changes_requested` audit record stores their feedback in `summary`, the reviewed `headSha`, its `createdAt`, and a `fixTasks` snapshot of the created tasks' IDs, refs and titles, in the same transaction as the tasks and review-state change. Each request keeps its own record. Inbox round-two context reads the latest record's links rather than matching titles or creation times. Renaming or removing a task does not erase that link; older audit records without links read as an empty list.
