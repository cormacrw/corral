# Actionable Inbox policy (COR-399)

D11 in `docs/decisions.md` is the binding classification and escalation contract; `docs/flows.md` describes the default feature loop and recovery boundary. Needs you includes unresolved human decisions and explicit PM messages. Ordinary unread conversation and internal progress stay unlisted. Exhausted recovery stays visible until resolved. Automatic recovery and caps are retained.

## Messages from Juno (COR-534)

`send_message` is a direct, audited Factory tool available in Chat. Omit the project slug for a global message, even in a project conversation. The Factory table `pm_messages` stores the title, markdown, sending turn and conversation. Deleting the conversation clears its link. Deleting the assigned project removes the message.

`loadInbox` includes every undismissed message in `needsYou` by send time. The shared desktop and mobile `InboxNotice` panel uses `MarkdownText` for task links. Opening clears unread through `POST /api/pm-messages/:id/read` and `inbox.read`. Only the human can dismiss through `POST /api/pm-messages/:id/dismiss`. Sending and dismissing publish `pm_message.updated` to refresh the list and badge. Resolved selects and sorts dismissed messages by their first dismissal time so a newly dismissed older message can be reopened even with a full 100-item history. `list_inbox` includes active messages and `act_on_inbox` refuses their IDs.

`HUMAN_DECISIONS_NOTE` in `packages/shared/core/src/human-decisions.ts` is the one copy of the escalation contract: questions explain the blocker, decision and recommendation when available. The server prompts that can reach a human (PM, developer, spike, designer, rebase, task rebase, rebase review) and the built-in role instructions (`DEFAULT_ROLE_INSTRUCTIONS` in `packages/shared/contracts/src/agent-instructions.ts`, D13) interpolate it, so projects with no role files get it too. `.corral/agents/{developer,reviewer,designer}.md` can't import it and repeat it verbatim; change them together. Ordinary implementation choices are resolved internally.

Existing review routing, sensitive flags, D20/D27/D28 obligations, approvals and recovery machinery are unchanged, and nothing historical is rewritten.

## The quiet default (COR-401)

`tabs` in `useInboxView.ts` maps the server's lists to the tabs, and anything reading a list for position or next item uses the Inbox tab: `moveToNext`, the phone's "n of m". Deleting a thread away from the default tab goes to `/inbox`, because moving on would open an update and mark it read.

A row can leave Needs you while open, when a question is answered. `openThread` keeps the pane, and the tab only follows an item on arrival, so the list doesn't jump. `InboxEmpty` handles links that outlive their item on both layouts. Its id can be a session, task or subtask, and activity rows carry `taskId`/`parentId`, which is how it finds the source.

## Derivation (COR-400)

`Inbox.needsYou` is `ActionableInboxItem[]`: release notes can't be put there, and `count` is its length, so there's no separate count query or filter to drift. Project counts are `projectNeedsYou`, its share of the same list. Reading never changes what's listed, so `markedRead` is a flag, not a new count.

Tasks are listed by status alone. `blocked` and `failed` are only reached once existing recovery has stopped: a run failing below the cap keeps the status, CI failures and conflicts return to the developer, and task review failures stay `in_review` until the cap. So the wording of a reason never decides membership.

Unread replies used to carry failed PM turns too: a failed turn is a `pm`/`error` message with `unread` set. Nothing retries a turn, so a session whose last message is an error is `failed` and stays in Needs you, read or not, until the human messages it or deletes the thread. That covers usage limits and runner shutdowns, which also end a turn this way. A turn the human stops doesn't: `HumanActions.stopRun` ends the run first, so the later `run.ended` isn't live, no error message is written and the session stays `none`. Sessions that already ended that way surface once, with no data change.

A question is read from the last human or question message, not the last message: `ask_question` tells the PM to finish its turn, and closing words are saved after it as a plain message. Only a human message clears it. A failure is read from the last message alone: when the server takes a PM run as lost and the runner then replays `run.ended`, the real reply lands after the error, and the turn didn't fail. An unanswered question under that reply comes back. The unread-reply row used to hide that gap.

Undismissed release notes are in `activity`, so anything reading `activity` must allow `ReleaseNotesItem`. The web app has no Activity tab (D33).
