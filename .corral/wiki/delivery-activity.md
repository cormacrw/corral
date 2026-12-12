# The task's PR history in the Inbox

A parent task's branch and PR are its delivery, carried on the parent's own row: see [Tasks with subtasks](parent-tasks.md). Branches created before migration 0075 keep their old names, which stay valid because the branch name is stored.

`loadInbox` reads existing `delivery.pr` audit rows as `DeliveryActivityItem`
(`type: delivery_activity`), with the stored `event`, `parentId`, and null `taskId`
and `taskRef`. It never looks up a representative task: history remains visible
for empty tasks with subtasks and tasks with subtasks whose tasks have been deleted. Unknown event names
remain readable using the event name as the label. Reading rewrites nothing;
migration 0075 renamed the stored action and detail key once.

Human-authored events go to Resolved with their action and summary in
`resolution`; other task events go to `activity`, which the web app doesn't list (D33). Both lists still mix task and
task history (and dismissed releases in Resolved), sorted newest first before
the existing limit. A live conflict remains an `delivery_conflict` in Needs you.

The selected history item opens read-only in `InboxDeliveryPanel`, on desktop and on
a phone, with no task load and no actions.

Coverage: `apps/factory-svc/src/inbox-history.test.ts` checks existing raw audit
shapes, every task event, mixed ordering, empty/deleted tasks, human resolutions,
and the separate live conflict item using PGlite HTTP requests.
