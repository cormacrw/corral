# Evidence rounds

`features/evidence/utils/evidenceRounds.ts` classifies evidence for the task
Evidence tab, Inbox Criteria and Tasks, both Overview carousels and the file
viewer. The task tab counts all items, even when older rounds are folded.

- **Outdated** marks every item replaced by a later run on the same criterion.
  Evidence for the task as a whole has its own group. Within a task, rank runs
  by their first attachment time. Consecutive earlier runs with the same round
  share a heading. Round numbers can repeat after a request or a Blocked resolve.
- **New** marks unreplaced items attached strictly after the latest human
  request for changes. **Before your change request** marks the rest of the
  unreplaced items when there was a request. These include carried human checks
  and original subtasks whose fixes were submitted on a separate subtask.
  Without a request, current evidence has no badge.
- The task evidence endpoint adds `changesRequestedAt` from the latest human
  task transition or parent PR change request (`taskEvidence` in `runs.ts`).
  Inbox `since` on a single task can also describe a resolve. Delivery rows use
  the review's `lastFeedback.at`, falling back to the delivery item's `since.at`.
  Agent reads and reviewer eligibility are unchanged.
- Agent artifacts stay collapsed by default under D21. A labelled group shows
  its badge and round on the summary and on each file when expanded.
- The list shows current evidence first, with the latest visible outdated
  screenshots beside it on desktop and below it on phones. With more than two
  outdated rounds, only the most recent stays open initially. The viewer and
  carousels include all rounds. Images pair in the supplied order within a
  criterion because there is no explicit link between replacement files.

In `pnpm dev:demo`, SHOP-8 carries a phone check across a human request and
Wishlist has a fix subtask after integration review. Reseed older demos to
see these examples.
