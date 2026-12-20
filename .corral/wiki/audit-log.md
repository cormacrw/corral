# Audit log

`apps/factory-svc/src/audit.ts` is the persistence boundary for `audit_log`. Add an
action or detail key to `AuditDetails` there, then write it with
`appendAudit(tx, scope, auditEvent(action, detail))`. A missing, extra or
misnamed key fails `tsc`, and the server's ESLint config rejects any other
insert, update or delete on the table.

`task.transition` details come from `TransitionDetail`. Human transitions store
the whole input as `event` (`{ type: 'resolve', to: 'ready' }`); every other
producer stores the event's name, so both shapes are current as well as
historical. Rows are never rewritten. Read them with `readAudit`, and name detail
keys in queries with `auditText(action, key)`, which is checked against the
action, instead of writing `detail->>'to'` by hand.

Add new shapes to `readAudit` rather than migrating stored rows.
`GET .../history` still returns details as stored.

## Who an entry is shown under

The stored actor is who was authorized. Developers, designers and reviewers
never change status themselves (D10): the server interprets their outcome, and
the scheduler claims for them, so those rows store `{ kind: 'system' }` with the
run in `detail.runId`. Read through `toAuditEntries` or `shownActors`
(`apps/factory-svc/src/actor-names.ts`), such a row comes back with the run's
agent as its actor (`{ kind: 'agent', role, runId }`) and `agentName` filled.
Nothing is rewritten, so old rows read the same as new ones.

`causingRunId` holds the rule, as an explicit list:

- `task.claimed`
- `task.transition` with event `pr_opened`, `pr_updated`, `pr_rebased`,
  `commit_submitted`, `findings_reported`, `design_submitted`, `review_approved`,
  `approval_carried`, `changes_requested`, `blocked` or `stuck`
- `run.ended` with state `completed` and an outcome the agent reported (not
  `rate_limited`)

Everything else stays Corral, even with a `runId`: `run_failed`, failed and
interrupted runs, `rebase.verified`, merges, CI failures, conflicts. So does an
event not on the list, and a row whose run no longer exists. Add a new
agent-caused event to the list when you add it to `TransitionDetail`.

The task history, the project overview's recent activity and the Inbox all
read through it. A task's Inbox item is sent by the agent whose report moved
the task to where it waits, and by the last agent to run on it otherwise.

TaskActivityFeed merges comments and run errors with the task events in
`FEED_ACTIONS`. **Show all events** uses the full history already fetched for the
task. A visible `run.ended` replaces the separate error row for its `detail.runId`.
TaskDetail keys TaskActivity by task ref, resetting the switch on navigation.

The delivery Activity tab lists every row whose detail has that `parentId`, so an action
that stores `parentId` also needs wording in `deliveryHistoryText` (`apps/factory-ui/app/utils/labels.ts`).
