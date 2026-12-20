# Flow metrics

`GET /api/projects/:slug/metrics/flow?window=7d|30d|90d` defaults to `30d`.
Invalid windows return 400; an unknown project returns 404. The cohort is
non-deleted tasks currently Merged with `mergedAt` in the inclusive interval
`[now - window, now]`. Spikes completed as Merged count; Approved designs do not.
Every metric uses this cohort's lifetime up to merge, including history before
the selected window. No schema changes are needed.

All durations are milliseconds. `leadTime` and `cycleTime` contain `medianMs`
and `p90Ms`, using continuous linear interpolation on sorted samples (like
`percentile_cont`). Empty samples return zero. `mergedTaskCount` is the cohort
size. With no merged tasks, the scalar metrics are zero and lists are empty.

`leadTime` measures creation to merge. `cycleTime` starts at the first recorded
transition (including task.claimed) out of Draft/Backlog/Ready into a working status, and never resets on
rework. Time between author runs counts as Ready wait. A task initially in a working status starts at creation. A direct merge
without a recorded start contributes zero cycle time.

`timeInStatus` contains `{ status, medianMs, p90Ms }` per visited status. Each
sample is a task's total time in that status, summed across repeated visits;
tasks that never visited it aren't samples. Human review (`human_review`) is
separate from agent review and development. Self-transitions do not reset or
lose time. Merged is terminal and never gets a sample, even though the merge
audit row can predate `mergedAt` within its transaction. Initial status comes from the first transition's `from`; absent
history defaults to Backlog. Time after `mergedAt` is excluded.

`runsByRole` contains `{ role, queueWait, duration }`. Queue wait uses
`startedAt - queuedAt` for started runs, so it includes worktree and session
preparation (`startedAt` is recorded after them). Duration uses `endedAt - startedAt`
for ended runs, rather than the runner's phase timings (see `run-timings.md`).
Missing or inverted timestamps are omitted from the corresponding sample.
Only runs of cohort tasks queued by merge count; queue samples require a start
by merge. Completed run durations include runs ending just after merge (for
example the reviewer that finishes a spike). Roles with no timing samples are omitted.
`averageDeveloperRuns` counts all developer run records queued by merge,
including failed/interrupted/unstarted runs, divided by merged task count.

`slowestTasks` contains up to ten `{ ref, leadTimeMs, dominantStatus }` rows,
sorted by descending lead time, then ref. Dominant status is the largest summed
status duration; ties use first visited status. Refs use the current project
prefix, as the rest of the API does.

`fixes`, `deliveryReviews` and `tokens` (D29) are about runs that ended in the window,
not the merged cohort, because a fix or a review on an open task is rework worth
seeing before anything merges. A fix counts when its round set `reReviewed`: true
or false. A developer run on a task with no approval at stake stays null and
counts in neither, though it still counts in `deliveryDeveloperRuns`. `perDelivery` is the
window's integration reviews with a verdict, over the tasks with subtasks they covered. Tokens
add input, cache reads and output. A task's first build runs to its first
submission, even if that was before the window; every later developer run on it,
and every run on a task, is follow-up.

## Project overview

Desktop and mobile share `ProjectFlow.vue`, defaulting to 30d with 7d/30d/90d
buttons, read through `flowQuery(slug, window)`. Changing window keeps the
previous chart, still naming its own window and marked `aria-busy`, until the
new data arrives; a window seen before shows from cache at once. Changing project
clears the figures. `task.updated`, `task.deleted` and `run.updated` events for
this project refresh every cached window in place through the event queue, keeping
the current figures (also if the refresh fails); other projects' events are
ignored. Errors offer retry; zero merged tasks show an empty state.

Status bars compare median durations on a shared scale. Human review is labelled
Human wait (warning), development and agent review Agent time (primary), and
remaining statuses Other wait (neutral). These are status residence times, not
measured active execution. Run duration and queue wait have separate percentiles;
queue wait uses the same label as the run page, `QUEUE_WAIT_LABEL`.
Slowest task refs link to task pages. Prototype fixtures vary all figures by
window; Marketing site's 7d window demonstrates no merges.
