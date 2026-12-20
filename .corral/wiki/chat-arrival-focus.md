# Chat: the cursor on arrival

Opening Chat's new conversation page or a thread puts the cursor in the
composer, so typing works without a click. `usePlanArrivalFocus`
(`apps/reins-ui/app/features/plan/composables/`) does it for both
`PlanNewSession` and `PlanConversation`. Nothing else uses it: the Inbox's
embedded thread focuses its composer only on Request changes, and
`PromptComposer` itself never focuses on its own.

**Once per arrival.** It takes an `id` (the thread's id, or a constant for the
new conversation page) and focuses once per id. The thread page is keyed
`plan-session`, so going from one thread to another changes `sessionId` on the
same `PlanConversation`; the new id is a new arrival. It never focuses later:
a disabled composer (runner offline, the PM mid-turn) is left alone and not
focused when it becomes enabled, since by then the human may be elsewhere. For
the same reason it stands down if focus has moved to something other than
what had it on arrival (the link that was clicked) while the thread loaded.

**Desktop only.** On a phone (`useDevice().isMobile`) focusing would open the
keyboard over the thread on every navigation.

**Not beside a flyout.** `overlay` says a flyout is open or about to open, and
then focus is left alone: a `?task` or `?delivery` on either page, a `?plan`
that will stay in the flyout, and a proposed plan that the thread opens in the
flyout on arrival (narrow desktop, `plan-beside-thread.md`). Whether that plan
opens is only known once the session has loaded and the column is measured, so
the thread waits for both (`ready`) before deciding. A plan floating beside
the thread is not an overlay; the reply is focused.

**No scroll.** It focuses with `preventScroll`, so it doesn't fight
`usePlanThreadScroll`'s position restore. `PromptComposer.focus` and
`PlanReplyComposer.focus` pass `FocusOptions` through for this.
