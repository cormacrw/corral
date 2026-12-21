# Inbox

**Canvas frames:** `App shell · Inbox`, `Inbox (component)`
**Route:** `/inbox` and `/inbox/:itemId`
**Scope:** global. Items are tagged with their project, or **Global** for global PM messages.

## Purpose

One place for PM messages and everything an agent needs you to decide, from every project, with the means to resolve it right there (D11). It works like an email client: a list on the left, the selected message on the right, with its actions and a composer.

Items include the following.

- **Messages from Juno** appear immediately. Opening one clears its dot and shows the markdown body, task links and a link to the source conversation if it still exists. Only Dismiss moves the message to Resolved and lowers the count.

- **Developer and reviewer runs:** human reviews, blocked, failed and stopped tasks, and questions. Their informational events aren't listed (D33).
- **Chat threads** wait in Chat. A stopped task links to its recovery conversation when available.

There's no separate notifications feed.

A criterion marked **Checked by a human** always sends an approved task here, even if its task-level human-review flag is off, except a PR-free subtask, whose checks appear on the task review. Its evidence card says **Needs human check**, with no checkbox: approving is the attestation (D28). One line by the actions says what approving confirms (`InboxHumanChecks`: **Approving confirms 2 human checks**, which opens to list each check), and **Approve and merge** sends on one click. If a check was added or reworded while the item was open, the approval is refused, the task refreshes, the **Criteria** tab opens and the message says the human checks changed. Requesting changes remains available and confirms nothing. After approval the criterion reads **Checked by you** and counts as met, on the task page and in evidence lists; approval uses the usual merge gates.

## Layout

There are three columns. The list divider can be resized (280–560px, default 380px). The task flyout docks on the right and can be resized from its own edge.

### 1. Message list

- **Search** input.
- **Filter tabs** (`UTabs`, pill): **Inbox** (with count; the Needs you list, decisions and undismissed PM messages) and **Resolved** (with count). There is no Activity tab (D33): agent progress and undismissed release notes aren't shown in the Inbox.
  - Each tab has an icon: inbox tray, pulse, check circle.
  - Below 360px of list width the labels hide. Only icons and counts remain; the names move to tooltips and `aria-label`, e.g. "Inbox, 4".
- **Rows**, each a button:
  - an unread dot
  - the sender's avatar
  - the sender name and time (bold when unread)
  - the subject, which is the task title (bold when unread), prefixed with what the item is in muted text: **Task Review**, **Question**, **Blocked**, **Failed**, **Stopped**, **Conflict**, **Runner Update** or **Activity** (`inboxTitlePrefix`). Release notes have no prefix; their subject says it already.
  - a two-line preview
  - the project tag (a colour dot and project name)
  - no badges or tags beyond these
- The selected row uses `bg-muted`.
- **Empty state:** the Inbox tab says "Your Inbox is clear. Agents may still be working." It never implies that background work has finished. The detail pane says the same. Resolved and a search with no matches each have their own line.
- **Live updates:** an Activity item arriving adds no Inbox row, doesn't change the count or badge, and doesn't move the selection. It isn't listed (D33).
- **A link to an item:** a resolved item opens with the list on Resolved. A link to something no longer listed, including an informational item, shows "This isn't waiting on you any more" with, when known, its source: **Open task** or **Open task**. It's never presented as a new request. Old links to sessions open in Chat.

### 2. Selected message

Task items (human review, question, blocked, failed, stopped, Activity and Resolved) use **Option D** (`InboxPanel`, with `useInboxPanel` deriving what it shows). What's needed to decide sits up front, and everything else is one click away in tabs. On a phone the actions and composer move to a bottom bar ([mobile.md](mobile.md#inbox)). Task items and release notes have their own layouts.

- **Top block**, which fits at 1280×800 without scrolling:
  - the title, with one quiet line (`InboxPanelMeta`) under it: kind (Code, Design or Spike review, Question, Blocked, Failed, Stopped, Activity, Resolved) · project · ref · sender · time. Task review items put the same line under their titles. The flyout is closed whenever an item opens.
  - shared `InboxMessage` in place of a TL;DR: the short `message` clamped to three lines. Items with no message show **TL;DR** and the first paragraph of the body, cut to two lines.
  - the verdict on reviews (`InboxPanelVerdict`): reviewer and round, gates passed, criteria met. It's red only when a criterion is unmet; a human check waiting for approval isn't unmet.
  - the links (`InboxPanelArtifacts`): **PR #n**, or **Preview vN** and **Review design** on a design, then **Task {ref}** (`aria-pressed`), which opens the task in the docked flyout with one click and closes it with another. Spikes have no PR link. On a phone, which has no flyout, Activity has **Open task** or **Open task** instead.
- **Bottom bar**, pinned to the bottom of an item you can act on: the actions (`InboxPanelActions`), with the composer above them once an action opens it (below).
- **Tabs:** **Overview · Criteria n/m · Review · PR description · Code diff N · Message**. Criteria and Review show on reviews that have them. The tab resets when another item opens. A panel with only one tab shows no tab bar (`InboxPanelLayout`).
  - **Overview:** on a review, a screenshot carousel (`InboxEvidenceCarousel`): one large screenshot at a time, with "n of m", arrows and a swipe on phones. The other files follow it. One click opens any of them in the evidence viewer, which fills the screen on a dark backdrop and flips through all of the review's files, screenshots first, with large arrows at its left and right edges, the arrow keys or a swipe. An image opens fitted, whole and no larger than its own size; one with room at its sides, such as a tall phone screenshot, goes to the full width and scrolls with a click, a double tap or **Fit width**, and back the same way. A pinch zooms a fitted image. Closing it leaves the carousel, and focus, on the last screenshot viewed. The Criteria tab's viewer flips through its files the same way. On other items, or a review with no evidence, what each action does. A read-only item shows its resolution, or "For your information. Nothing to do."
  - **Criteria:** `EvidenceList`, with its notes, evidence and human checks.
  - **Review:** every round's verdict and summary, newest first.
  - **Message:** the full `body`, including spike findings.
  - **PR description, Code diff:** show on an item with a PR, once its task says it isn't a design or spike, whatever the item's type. N is the PR's changed files, and is left off until the PR arrives. Each file shows its additions and deletions and opens to its diff, the first starting open. Past the cap (20 files and 1,000 changed lines), the tab says how much is shown and links to the PR on GitHub. If the PR can't be loaded, both tabs show the error with **Retry** and the rest of the panel carries on.
- **Actions:**

  | Item | Actions | One click |
  |---|---|---|
  | Human review | Approve and merge (Accept findings on spikes, Approve design on designs) · Request changes | Approve sends with no note, and the Inbox moves on. An unmet criterion doesn't stop it. |
  | Question, Blocked | Answer · Send back to Backlog · Delete task | Send back sends |
  | Failed | Retry, with its status picker beside it · Send back to Backlog · Delete task | Retry and Send back send, Retry with whatever note is in the composer. An empty note still retries. |
  | Stopped | Retry · Give direction · Send back to Backlog · Delete task | Retry and Send back send |
  | Activity, Resolved | None, and no composer | |

  **Request changes**, **Answer**, **Give direction** and **Delete task** open the composer instead, with **Cancel** above it. Delete waits for it because it can't be undone, and takes an optional reason.
- **Composer** (`InboxPanelTray`, on the shared `PromptComposer`, built on shadcn's input group), just above the actions: it's only for actions, so it's hidden until one that takes words is chosen, and closes on **Cancel** or once sent. There's no reply box: a comment belongs on the task. A failed item opens on Retry: the composer is labelled **Note to send with Retry (optional)**, its hint says the note guides the agent's next run, and its send button retries with the chosen status. Cancelling any action on a failed item returns to the Retry note.

### What each kind shows

- Needs-you task and task items show the short `message` from shared `InboxMessage`, with no row of files under it: a review's files are in the Overview tab's carousel and the Criteria tab. Evidence is untrusted, so the viewer never frames HTML: images, video and text show in the app, a PDF in an iframe, and anything else is a download link.
- The complete `body`, including spike findings, is in the **Message** tab, and the tab resets when another item opens. Items without `message` keep their existing rendering, including release notes, Activity and Resolved.
- **Spikes always stop in Human review**, whatever their human-review flag says. They appear under Needs you and add one to its count. The **Message** tab renders the latest `## Findings` comment as markdown; criteria verdicts and evidence remain below it. Desktop and mobile label approval **Accept findings**, keep **Request changes**, and hide PR links and check badges. The success toast and Resolved entry say **You accepted the findings**. The preview is the start of the short message; approval finishes the spike in Merged; requesting changes returns it to the developer with the feedback.
- **Designs** use **Approve design** on desktop and mobile. Approval marks the latest submitted version Approved, supersedes earlier versions and moves the task to Approved, then advances to the next item. There is no PR to merge; approval opens a Plan session and starts the PM’s build-planning turn.

PM activity can have no task, including activity for a deleted task. It keeps its project tag (or **Global**) and PM conversation link in the **Message** tab, with no **Open task** or **Task {ref}** controls and no task-loading error. This applies on desktop and mobile.

### 3. Task flyout

Docked, stacked layout, from [task.md](task.md). It's closed when an item opens, including when acting moves on to the next one; the **Task {ref}** button beside the PR link opens it, and it closes with its own × or the same button. A shared link with `?task=` still opens it.

## Task items (D27)

A task fix's question (D29) is a `delivery_conflict` item whose Overview leads with the question, any binding decision, each alternative with its effect and a **Choose** button, and the affected changes. Choosing resumes the fix; **Answer** writes a free-form answer, which counts as a behaviour change.

Every task item uses `InboxDeliveryPanel`, Option D for a task, on desktop and mobile: a task's PR waiting on the human, what stopped a task, and the read-only moments in Activity and Resolved. It reads `GET /api/deliveries/:id/review`. The top block shows at once, from the item, with skeletons in the tab body until the review arrives.

- **Up front:** the kind, project, sender and time, the task's name linking to it, and `InboxMessage` (a TL;DR with no message). On a review the verdict reads **Rita approved the task · lint, test passed · 3 of 3 tasks merged · You saw 1 of 3**, or says there's no reviewer approval on this head when the review stopped or a merge was refused. *You saw* counts tasks that had their own human review. Then the actions and the task's PR's link. A line under the actions names the target branch, how many commits it has moved when it has, and that approving runs CI and squash-merges; with a pending conflict (D27) it says approving sends the conflict to a developer first.
- **Tabs:** Overview · Tasks n/m · Review · PR description · Code diff N · Message.
- **Overview:** a later round leads with one line naming the fix tasks from the human's last feedback, with **See only these changes (N files)**. The feedback itself is quoted only when no fix task's title already says it. Then non-blocking notes, screenshots labelled by task, then the review mode and size. With no screenshots, only the notes and the size. A first review has no such block.
- **Tasks:** one row per task with who passed it, criteria met, its PR or, for a PR-free task, its commit, and whether it's a **Fix task** or **Conflict task**. A row opens the task. Owed human checks and subtasks marked for human review are listed here as what approving confirms; a line by the actions opens to the same list. Conflict and CI fixes have no task (D29), so these labels come from a human's Request changes, or from before D29.
- **Review:** the integration findings first, then the reviewer's summary, for every round, newest first.
- **Code diff:** switches between **Since your last review** and **Whole task** in a later round. After a rebase a file's patch is its whole change on the task, not the change since.
- **Approve task:** one click when nothing is owed, and the Inbox moves on. A non-blocking note doesn't ask for confirmation. With checks owed it's still one click: approving confirms every owed human check and flagged subtask shown. If they changed since the review was read, it's refused, Tasks opens and the message says to check the refreshed review.
- **Request changes:** opens the composer, and its text becomes a fix task in Ready in the task, titled by `feedbackFixTitle`.
- **The head moved while open:** the action carries the head the human was looking at, so it fails with a message, the feedback text is kept and the panel refreshes. If the item leaves the Inbox while open, the panel stays on it with the message and nothing can be sent.
- **What stopped a task:** a `delivery_conflict` item shows the failure or the fix's question. **Retry** goes round the automatic path again; a question is answered with a **Choose** button or in the composer.
- **Read-only:** opened, conflict, approved and merged items show *For your information. Nothing to do.* in place of the actions, and Resolved items show the resolution. A merged task shows its squash commit, and an approved one says what happens next.

## What each action does (D10)

| Action | Task moves to | Notes |
|---|---|---|
| Answer (question) | In progress | The answer is added to the task's acceptance criteria and sent to the developer |
| Approve and merge / Accept findings | Merged (PR gates are re-checked for non-spikes) | Only on Human review; spikes finish without a merge |
| Request changes | In progress | The text becomes the change request for the developer |
| Answer (blocked) | In progress | The guidance is added to the task; the review-round counter resets |
| Send back to Backlog | Backlog | Leaves the board |
| Delete task | Soft-deleted | Stops the run, closes the PR, deletes the branch when safe; dependents become Blocked |

## Data

- **Items:** id, project, task ref, type (question / human review / blocked / failed / stopped / activity), sender agent and role, time, subject, preview, body, unread, resolved outcome.
- **Type-specific fields:** PR, checks, criteria with evidence, positions, suggested answers. A stopped task can carry `recoverySessionId` for **Open recovery in Chat**.
- **What changed since the last review:** a needs-you task or subtask item carries `since` and `newArtifacts`. `since` is null until the human has acted, then holds when they last requested changes or answered, what they said, the developers' one-line notes after it, and a task's fix tasks. `newArtifacts` lists the files added after that action, plus a design's latest version with its preview link, and on a task each file names its task. Before any action everything is new. Written (`note`) evidence is never listed. Actions and artifacts are compared by time, because review rounds reset when a task is resolved.
- **Counts per filter.**
- New items stream in over SSE.

## States

- **Loading:** skeleton rows in the list. An item's top block shows at once from the Inbox data, with skeletons for its verdict and tab body until the task and its evidence arrive; Approve reads **Loading task…** and the actions wait.
- **An action fails:** an inline error above the composer, or above the action bar on a phone with the composer closed. The draft is kept, and an action that opens the composer stays chosen.
- **The task fails to load:** an inline error at the end of the top block with **Retry**, instead of a spinner. Approval stays blocked, because it confirms the task's human checks and needs the task to show them, and its action reads **Task not loaded**. The other actions still work.
- **A task changed status elsewhere:** the item shows "Already resolved. This task changed status elsewhere." in Overview, with no actions and no composer, and no action bar on a phone.

## Responsive

- **Below 1100px:** the flyout moves under the message.
- **Below 768px:** the list stacks above the message, and its height is capped at 360px.
- **Mobile layout** ([mobile.md](mobile.md#inbox)): the list and the item are separate screens on the same routes, and the task opens as its own page instead of the flyout.

## Accessibility

- The tabs use `role="tablist"`. Actions are plain buttons named with their full label, so a phone's **Send back** is announced as "Send back to Backlog".
- Every icon-only control has an `aria-label`.
- Pane dividers are `role="separator"` with `aria-valuenow` and work with the arrow keys.

## Release notes (COR-129)

The latest 20 deployments appear as Release notes from the configured PM, with its avatar, project, time and short commit range. Undismissed notes were listed under **Activity**, which D33 removed from the Inbox, so the web app shows them nowhere for now; the server still records them. Dismissed notes stay in Resolved. They never appear in the default Inbox tab or add to its badge or count.

The shared detail pane renders markdown with task references linking to `/tasks/:ref`, and shows the commit range (or the first-deploy commit). Pending notes show “Writing release notes…” and refresh on `deployment.updated`, without a reload. Mobile uses its regular back header and the same detail pane, without a task-details button or reply composer.
