# Tasks with subtasks (D31)

People see tasks and subtasks. “Parent” is appropriate only when a subtask
refers to the task it belongs to. Prompts and delivery messages say “the
task's PR” and “the task's branch”. In code, a parent's branch-and-PR is its
**delivery** (`DeliveryMerger`, `delivery-*.ts`), and a subtask's link to its
parent is `parentId`.

There is one `tasks` table. A task with subtasks is a row with status
`parent`, and each subtask's `tasks.parentId` points at it. The parent's own
row carries its delivery in its `delivery_*` columns, which server code reads
and writes through the `deliveries` mapping
(`packages/backend/db/src/delivery-rows.ts`) under the names a delivery's code
uses (`branch`, `prNumber`, `reviewState` and so on). One task delivering alone
has an *unlisted parent*: a parent row with no number, which people never see.
`apps/factory-svc/src/parents.ts` is the only module that reads that encoding:
promotion, creating and deleting parents, listing an unlisted one, the rollup,
syncing a plan's content onto the parent, and the dependency-cycle check. The
delivery rules themselves are core's (`hasPrToLand`, `holdsDeliveryOpen`,
`parentHolds`, `boardComplete` in `packages/shared/core/src/parent.ts`);
`delivery-sql.ts` has their SQL forms, held to them by `delivery-sql.test.ts`.

- `ensureParent` runs whenever a task joins a parent. The second subtask gives
  an unlisted parent its number, including when Corral adds an internal fix.
- `listTasks` hides a task whose subtasks are all Drafts, and shows it in
  Backlog until one leaves Backlog. Rollups are on the API; the Board recomputes
  the task's stage from live subtasks.
- `useProjectLists().tasks` leaves tasks with subtasks out. Use `parents`, or
  `searchable` from `useAllProjectLists`, to include them.
- A task a proposed plan will promote carries its delivery before approval
  changes its status. Dropping that delivery must not delete an ordinary task:
  `deleteDeliveryWithParent` deletes only a `parent` row (or the plan's own
  Draft) and otherwise just clears the delivery columns.
- Deleting a parent keeps its row, soft-deleted, while it has history, or while
  a deleted subtask with integrated commits still points at it. Starting work can
  create the task branch at the target tip. Once all subtasks are gone,
  `checkParentDeletion` allows a branch whose commits are all on the target.
  A missing branch also qualifies if the same GitHub API can read the target,
  since a 404 can mean lost repository access. Any recorded delivery PR
  (even closed), unmerged work or a failed GitHub check blocks deletion.
  The locked row is checked again before deletion. A retained row stops
  participating in delivery. The remote branch stays intact because deleting
  by name could discard a concurrent push.
- The migration that added the `parent` status rebuilt `task_status`: a value
  added with `ALTER TYPE` cannot be used in the transaction that adds it.
- PM arguments are `update_parent`, `parentId`, `parents` and
  `defaultReviewMode`, and these are the stored names too; there is no wire
  translation.
- Stored operation errors are compared by text. `ENDINGS` in `operations.ts`
  names each ending once with its stored text and the legacy wordings of older
  vocabularies; newly generated messages use task/subtask wording (COR-520).
