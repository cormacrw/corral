# Task review endpoint

`GET /deliveries/:id/review` (`apps/factory-svc/src/delivery-review.ts`) returns `DeliveryReview`,
what the human needs to judge a task as a whole. Nothing is stored: the PR,
checks, target movement and diff are read live from GitHub on each request, so
an offline runner is 503, as it is for `readPullRequest`. Actions stay on
`POST /deliveries/:id/review`, and `headSha` here is what that needs. Unknown tasks with subtasks
are 404. `direct` tasks with subtasks are 409 `invalid_input` with a readable message.

`pr` is `readPullRequest`, with its cap, or null before the task has a PR, which
also leaves every `gateChecks` entry `missing`. `gateChecks` is the project's
required checks on the task's head. `targetMovedBy` is `behindBy(target, head)`,
and 0 once merged, when a squash leaves the old head behind for good.

A row's `reviewedBy` is `human` when the task has a `task.transition` audit entry
for `human_approve`, because that's all a human approval writes: `reviews` only
holds agent verdicts. It's `reviewer` for an approved review, else null.
`seenByHuman` counts the `human` rows, so a PR-free task never counts: its human
checks wait for the task's approval and show in `humanReview` and `humanChecks`.
`humanChecks` holds criterion IDs, with their text in the row's `criteria`.
`criteriaMet` counts a human-checked criterion as met once the human approved the
task, since such a criterion has no verdict.

`lastFeedback` reads the latest `human_changes_requested` record. Its `files` are
capped like a PR's. Two heads are compared directly while the reviewed head is
an ancestor of the current one. After a rebase, a direct compare would list
everything back to their merge base, including the target's changes, so each
head's own change against the target is compared, by the lines each adds and
removes (`changedLines`): context moves with the target. The trivial rebase
check's `changeOf` (`github-diff.ts`) is stricter on purpose. A patch in that case is the file's whole change on the task,
not the change since the review. When GitHub can't give the diff, `files` is
empty, `truncated` is true, and `diffUrl` points to the comparison.

The prototype serves the same shape from `deliveryReview` in its fixtures.
