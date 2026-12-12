# Task review in the Inbox

A parent task's branch and PR are its delivery, carried on the parent's own row: see [Tasks with subtasks](parent-tasks.md). Branches created before migration 0075 keep their old names, which stay valid because the branch name is stored.

`InboxDeliveryPanel` renders every task item: `delivery_review`, `delivery_conflict` and `delivery_activity`. It reads `GET /api/deliveries/:id/review` (`apps/factory-svc/src/delivery-review.ts`), which is live from GitHub, so it answers 503 with the runner offline. The item alone still carries the tasks and human checks owed, so approval works when the review can't load; the Tasks tab falls back to the item's tasks.

The panel builds its own `InboxPanelContext` so `InboxPanelTray` and `InboxPanelThumbBar` work unchanged. Only the fields those two read are real.

Task history has its own `delivery_activity` type with no task, so a task with no subtasks left still has a history. `ActionableInboxItem` excludes it, so it never counts in Needs you.

`getDeliveryReview` reports `conflictPending` from the deferred rebase row (D27); it isn't a Needs you item.

Review rounds live in `delivery_review_rounds`, one per reporting run, with structured findings. A review from before that table has a summary in the item and no rounds, so its Review tab is absent.
